"""Only the private Calculator child sees these verified Debian payloads."""
import hashlib
import json
from pathlib import Path
import runpy
import shutil
import subprocess

BOOT = """if [ -d /calculator-layer ] && [ ! -e /run/skydive-calculator ]; then
    if cp -a /calculator-layer /run/skydive-calculator.pending; then
        mv /run/skydive-calculator.pending /run/skydive-calculator
    fi
fi
"""

CALCULATOR = "45d7498607070c77d4d545e40c9d33778284447e6a2dc49c9644dbe58b235aba"
CALCULATOR_FILES = {
    "at-spi2-core": ("usr/libexec/at-spi-bus-launcher", "usr/libexec/at-spi2-registryd",
                     "usr/share/dbus-1/accessibility-services/org.a11y.atspi.Registry.service",
                     "usr/share/dbus-1/services/org.a11y.Bus.service",
                     "usr/share/defaults/at-spi2/accessibility.conf"),
    "xauth": ("usr/bin/xauth",),
    "xvfb": ("usr/bin/Xvfb", "usr/bin/xvfb-run"),
}
# The ISO uses regular files at the two upstream SONAMEs. Never unpack
# package links, service units, Xsession hooks or machine-wide defaults.
ALIASES = {
    "libunwind8": ("libunwind.so.8.1.0", "libunwind.so.8"),
    "libxmuu1": ("libXmuu.so.1.0.0", "libXmuu.so.1"),
}


def calculator_layer(packages, dest):
    from io import BytesIO
    import tarfile
    index = packages / "verified.json"
    if index.is_symlink() or not index.is_file() or index.stat().st_size > 8192:
        raise ValueError("Expected a regular package index")
    raw = index.read_bytes()
    if hashlib.sha256(raw).hexdigest() != CALCULATOR:
        raise ValueError("Unexpected private Calculator package index")
    for name, record in json.loads(raw).items():
        path = packages / (name + ".deb")
        if path.is_symlink() or not path.is_file() or path.stat().st_size != int(record["Size"]):
            raise ValueError("Expected pinned package " + name)
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != record["SHA256"]:
            raise ValueError("Package mismatch " + name)
        # GTK 3 and 4 use the guest's built-in bridge. No GTK 2 module,
        # Xsession or environment configuration from libatk-adaptor.
        if name == "libatk-adaptor":
            continue
        payload = subprocess.check_output(["/usr/bin/dpkg-deb", "--fsys-tarfile", "-"], input=data)
        with tarfile.open(fileobj=BytesIO(payload), mode="r:") as archive:
            for member in archive:
                source = Path(member.name)
                if not member.isfile() or source.is_absolute() or ".." in source.parts:
                    continue
                target = None
                if str(source) in CALCULATOR_FILES.get(name, ()):
                    target = source
                if name in ALIASES:
                    filename, alias = ALIASES[name]
                    if source == Path("usr/lib/x86_64-linux-gnu") / filename:
                        target = source.with_name(alias)
                python = {"python3-pyatspi": "pyatspi", "python3-xlib": "Xlib"}.get(name)
                if python and source.suffix == ".py" and source.is_relative_to(
                        Path("usr/lib/python3/dist-packages") / python):
                    target = source
                if target is None:
                    continue
                output = dest / target
                output.parent.mkdir(parents=True, exist_ok=True)
                with output.open("xb") as out:
                    shutil.copyfileobj(archive.extractfile(member), out)
                output.chmod(0o555 if target.parent in (Path("usr/bin"), Path("usr/libexec")) else 0o444)

    # Keep a deterministic read-only tree even under a restrictive umask.
    for directory in [dest, *dest.rglob("*")]:
        if directory.is_dir():
            directory.chmod(0o755)
    sandbox = runpy.run_path(str(Path(__file__).with_name("calculator-sandbox.py")))
    if sandbox["layer_digest"](dest) != sandbox["LAYER"]:
        raise ValueError("Private Calculator payload checksum mismatch")
