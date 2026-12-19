"""Resolve the amd64 guest's synthetic A/V dependencies without touching host APT.

Inputs are the build's public Debian package lists and image manifests, never
a mounted guest or its package database. --fetch only retrieves pinned debs.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import lzma
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

ROOTS = """ffmpeg python3-numpy python3-pil python3-gst-1.0
gir1.2-gst-plugins-bad-1.0 gstreamer1.0-nice gstreamer1.0-libav
gstreamer1.0-plugins-ugly gstreamer1.0-plugins-bad""".split()
LOCK = "0e63ae6b5a8fcb86d6af610e4571975513f3d0a37d19950f97c2d23aa5c75cd1"
IMAGES = {
    "manifest.json": "bc1e46cb149af2cd70a9d75f8d9e1996a700fcaf2a50bdbf0026dd944a3eb5d8",
    "online/chosen.json": "252a910f88759b0067dbe8fdb986db2b57ec26efc90d99ecd5b9fc224097fd22",
    "online/store.json": "6937973439ea1f5a10a40fc43abf564e6a4b0d3efd0f87a59dfceb57532d8af7",
    "online/foot.json": "02404298933f31727dcdce234494d507753b8ae9e13fb5e13473bae8367d6a51",
}
REPOS = ((".", "debian", "trixie"), ("online", "debian-security", "trixie-security"))


def checked(path, digest):
    if not path.is_file() or path.is_symlink() or sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError("Unverified package input " + path.name)
    return path


def resolve(cache, tmp):
    import apt_pkg
    key = checked(cache / "keyring/usr/share/keyrings/debian-archive-keyring.pgp",
                  "506b815cbb32d9b6066b4a2aa524071e071761e7e7f68c3ac74f3061ba852017")
    if not re.fullmatch(r"[/a-zA-Z0-9._-]+", str(key)):
        raise ValueError("Unexpected keyring path")
    installed = {}
    for name, digest in IMAGES.items():
        installed.update(json.loads(checked(cache / name, digest).read_bytes()))

    for name in ("lists/partial", "archives/partial", "empty"):
        (tmp / name).mkdir(parents=True)
    (tmp / "status").touch()
    sources, lists = [], []
    for folder, repo, suite in REPOS:
        release = cache / folder / "InRelease"
        subprocess.run(["/usr/bin/gpgv", "--keyring", key, release], check=True)
        text = release.read_text()
        if "Codename: " + suite + "\n" not in text:
            raise ValueError("Incorrect release")
        # Reproduce a frozen snapshot. The resulting manifest is additionally
        # pinned below. Normal guest installs still use APT's live trust checks.
        hashes = dict((name, digest) for digest, name in re.findall(
            r"^ ([0-9a-f]{64}) +\d+ (main/binary-amd64/Packages(?:.xz)?)$", text, re.M))
        raw = lzma.decompress(checked(cache / folder / "Packages.xz",
                                     hashes["main/binary-amd64/Packages.xz"]).read_bytes())
        if sha256(raw).hexdigest() != hashes["main/binary-amd64/Packages"]:
            raise ValueError("Invalid package list")
        prefix = str(tmp / "lists" / ("deb.debian.org_" + repo + "_dists_" + suite))
        Path(prefix + "_InRelease").write_bytes(release.read_bytes())
        index = Path(prefix + "_main_binary-amd64_Packages")
        index.write_bytes(raw)
        lists.append(index)
        sources.append(f"deb [signed-by={key}] https://deb.debian.org/{repo} {suite} main\n")

    (tmp / "sources.list").write_text("".join(sources))
    config = tmp / "apt.conf"
    config.write_text(f'''Dir::Etc::parts "{tmp}/empty";
Dir::Etc::main "/dev/null";
Dir::Etc::sourcelist "{tmp}/sources.list";
Dir::Etc::sourceparts "{tmp}/empty";
Dir::Etc::preferences "/dev/null";
Dir::Etc::preferencesparts "{tmp}/empty";
Dir::State "{tmp}";
Dir::State::status "{tmp}/status";
Dir::State::lists "{tmp}/lists";
Dir::Cache "{tmp}";
Dir::Log "{tmp}";
Dir::Etc::trusted "{key}";
Dir::Etc::trustedparts "{tmp}/empty";
APT::Architecture "amd64";
''')
    env = dict(LC_ALL="C", PATH="/usr/bin:/bin", APT_CONFIG=str(config), TMPDIR=str(tmp))
    os.environ["APT_CONFIG"] = str(config)
    apt_pkg.init()
    plan = subprocess.check_output(
        ["/usr/bin/apt-get", "-s", "--no-install-recommends", "install", *ROOTS], env=env, text=True)
    wanted = {n: v for n, v in re.findall(r"^Inst ([a-z0-9.+-]+)(?::amd64)? \((\S+)", plan, re.M)
              if installed.get(n, {}).get("Version") != v}
    records = {}
    for (_, repo, suite), index in zip(REPOS, lists):
        for block in index.read_text().split("\n\n"):
            name = block.split("\n", 1)[0][9:]
            if name not in wanted:
                continue
            package = apt_pkg.TagSection(block + "\n")
            if package["Version"] == wanted[name]:
                record = {k: package[k] for k in ("Filename", "Version", "Size", "SHA256", "Installed-Size")}
                records[name] = dict(record, suite=suite, repo=repo)
    if records.keys() != wanted.keys():
        raise ValueError("Incomplete package closure")
    return records


def fetch(out, name, record):
    path = out / (name + ".deb")
    if not path.exists():
        with TemporaryDirectory(dir=out) as tmp:
            source = Path(tmp) / path.name
            subprocess.run(["/usr/bin/curl", "-q", "-fsSL", "--retry", "2", "--max-time", "120",
                            "--proto", "=https", "-o", source, "https://deb.debian.org/" +
                            record["repo"] + "/" + record["Filename"]], check=True)
            checked(source, record["SHA256"]).rename(path)
    checked(path, record["SHA256"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--fetch", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    with TemporaryDirectory(dir="/tmp") as work:
        packages = resolve(args.cache.resolve(), Path(work))
    encoded = json.dumps(packages, indent=1, sort_keys=True).encode()
    if sha256(encoded).hexdigest() != LOCK:
        raise SystemExit("Dependency selection changed. Review before repinning.")
    args.output.mkdir(exist_ok=True)
    manifest = args.output / "media.json"
    if not manifest.exists():
        with manifest.open("xb") as f:
            f.write(encoded)
    checked(manifest, LOCK)
    if args.fetch:
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda name: fetch(args.output, name, packages[name]), packages))
    print("Packages", len(packages), "download bytes", sum(int(p["Size"]) for p in packages.values()),
          "installed KiB", sum(int(p["Installed-Size"]) for p in packages.values()))
