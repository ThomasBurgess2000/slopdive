"""Extract a minimal private runtime from the signed Debian package set.

No maintainer scripts, policy, device nodes, system installs or user files.
Only the fixed multimedia and Python paths are eligible for an overlay.
"""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
from tempfile import TemporaryDirectory

LOCK = "0e63ae6b5a8fcb86d6af610e4571975513f3d0a37d19950f97c2d23aa5c75cd1"
LIB = Path("usr/lib/x86_64-linux-gnu")
PY = Path("usr/lib/python3/dist-packages")
PLUGINS = set("dtls libav nice sctp srtp videoparsersbad webrtc x264".split())


def kind(path):
    if path == Path("usr/bin/ffmpeg"):
        return "runtime"
    if path != PY and path.is_relative_to(PY):
        if path.relative_to(PY).parts[0] not in ("PIL", "numpy", "gi") or "tests" in path.parts:
            return None
        return "runtime" if path.suffix in (".py", ".so") else None
    if path.parent == LIB / "gstreamer-1.0" and path.name in {"libgst" + p + ".so" for p in PLUGINS}:
        return "runtime"
    if path.parent == LIB / "girepository-1.0" and path.name.startswith("Gst") and path.suffix == ".typelib":
        return "runtime"
    if path.parent in (LIB, LIB / "lapack", LIB / "blas") and ".so" in path.name:
        return "library"
    return None


def extract(packages, dest):
    raw = (packages / "media.json").read_bytes()
    if sha256(raw).hexdigest() != LOCK:
        raise ValueError("Unexpected Debian media manifest")
    records = json.loads(raw)
    libs, required = {}, set()
    with TemporaryDirectory(dir=dest.parent) as folder:
        scratch = Path(folder)
        for name, record in records.items():
            pkg = packages / (name + ".deb")
            if pkg.is_symlink() or sha256(pkg.read_bytes()).hexdigest() != record["SHA256"]:
                raise ValueError("Unverified media package " + name)
            with subprocess.Popen(["/usr/bin/dpkg-deb", "--fsys-tarfile", pkg],
                                  stdout=subprocess.PIPE) as proc:
                with tarfile.open(fileobj=proc.stdout, mode="r|") as archive:
                    for item in archive:
                        path = Path(item.name)
                        if path.is_absolute() or ".." in path.parts:
                            raise ValueError("Invalid package path")
                        category = kind(path)
                        if not category or item.isdir():
                            continue
                        target = scratch / path
                        target.parent.mkdir(parents=True, exist_ok=True)
                        if item.issym() and category == "library" and "/" not in item.linkname:
                            target.symlink_to(item.linkname)
                        elif item.isfile():
                            with target.open("xb") as output:
                                shutil.copyfileobj(archive.extractfile(item), output)
                        else:
                            raise ValueError("Unexpected file type " + str(path))
                        if category == "runtime":
                            required.add(path)
                        else:
                            libs[path.name] = path
                if proc.wait():
                    raise RuntimeError("Package extraction failed")
        # GI dynamically opens these SONAMEs. Debian normally creates BLAS
        # alternatives during package configuration. Supply only local links.
        for file in ("libgstwebrtc-1.0.so.0", "libgstsctp-1.0.so.0", "libnice.so.10",
                     "liblapack.so.3", "libblas.so.3"):
            required.add(libs[file])
        visited = set()
        while required:
            path = required.pop()
            if path in visited:
                continue
            visited.add(path)
            file = scratch / path
            if file.is_symlink():
                required.add(path.parent / os.readlink(file))
                continue
            if path.suffix == ".so" or kind(path) == "library" or path.name == "ffmpeg":
                header = subprocess.check_output(["/usr/bin/readelf", "-d", file], env={"LC_ALL": "C"})
                for dependency in re.findall(rb"NEEDED.*?\[(.*?)\]", header):
                    if dependency.decode() in libs:
                        required.add(libs[dependency.decode()])
        dest.mkdir(mode=0o755)
        dest.chmod(0o755)
        for path in sorted(visited):
            target = dest / path
            target.parent.mkdir(parents=True, exist_ok=True)
            (scratch / path).rename(target)
            if not target.is_symlink():
                target.chmod(0o755 if path.name == "ffmpeg" else 0o644)
        for n in ("liblapack.so.3", "libblas.so.3"):
            (dest / LIB / n).symlink_to(libs[n].relative_to(LIB))
        for path in dest.rglob("*"):
            if path.is_dir():
                path.chmod(0o755)
            if path.is_symlink() and not path.resolve(strict=True).is_relative_to(dest.resolve()):
                raise ValueError("Escaping runtime link")
        (dest / "release").write_text(LOCK + "\n")
        (dest / "release").chmod(0o444)
