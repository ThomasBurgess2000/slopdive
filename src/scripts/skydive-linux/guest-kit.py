"""Build and read back a data ISO from committed, allowlisted sources."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

PROJECT = Path(__file__).resolve().parents[3]
SCRIPTS = Path("src/scripts/skydive-linux")
FILES = ("run-host.mjs", "host-patch.mjs", "renderer-patch.mjs", "verify-host.mjs", "guest-desktop.py",
         "launcher-ui.mjs", "launch-host.cjs", "launch-preflight.cjs", "window-desktop.mts", "window-consent.cjs",
         "local-companion.mts", "local-session.mts", "portal-adapter.cjs", "portal-permission.cjs",
         "portal-watch.py", "supervise.py", "virtual-desktop.py", "disposable.cjs", "guest-consent.cjs",
         "guest-surface.py", "manual-trial.mts", "live-voice.mts", "visible-label.cjs",
         "guard.py", "calculator-owner.cjs", "calculator-sandbox.py", "calculator-process.py",
         "calculator-surface.py", "trial-input.cjs", "open-voice", "browser-microphone.cjs")
PROVIDER = ("portal-consent.py", "portal-request.py", "guest-portal.py", "guest-portal-start.py", "guest-media.py")
PORTAL = "430df04e35ac867db8d46db2fd85cd507b462ae212af3654bc275478bd65762a"
MEDIA = "0e63ae6b5a8fcb86d6af610e4571975513f3d0a37d19950f97c2d23aa5c75cd1"
CONNECTION = ("stage.mjs", "session.mts", "owner.mts", "channel.mts", "decoder.mts",
              "presenter.mts", "receiver.mts", "linux-rtc.py", "native-peer.mjs",
              "challenge.py", "admission.mts", "outgoing.mts", "close.mts")


def git(*args):
    return subprocess.check_output(["git", *args], cwd=PROJECT)


def verified(source, destination, digest):
    if source.is_symlink() or not source.is_file():
        raise ValueError("Expected a regular file")
    destination.parent.mkdir(exist_ok=True, parents=True)
    with source.open("rb") as src, destination.open("xb") as dst:
        shutil.copyfileobj(src, dst)
    if hashlib.sha256(destination.read_bytes()).hexdigest() != digest:
        raise ValueError("Unverified " + source.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--portal-backend", type=Path)
    parser.add_argument("--media-packages", type=Path)
    args = parser.parse_args()
    if args.media_packages and not args.portal_backend:
        parser.error("Media packages require a candidate with a pinned backend")
    output = args.output.absolute()
    if output.exists() or output.suffix != ".iso":
        raise SystemExit("Expected a new .iso file")
    revision = git("rev-parse", "HEAD").decode().strip()
    selected = {SCRIPTS / name: SCRIPTS / name for name in FILES}
    if args.portal_backend:
        selected.update({SCRIPTS / name: SCRIPTS / name for name in PROVIDER})
    selected[SCRIPTS.parent / "asar-patch.mjs"] = SCRIPTS.parent / "asar-patch.mjs"
    selected[SCRIPTS / "guest-check.sh"] = Path("guest-check.sh")
    selected[SCRIPTS / "GUEST.md"] = Path("README.md")
    for name in CONNECTION:
        source = SCRIPTS / "connection" / name
        selected[source] = source

    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        tree, check = Path(tmp) / "kit", Path(tmp) / "readback"
        tree.mkdir()
        if args.portal_backend:
            verified(args.portal_backend, tree / SCRIPTS / "native/xdg-desktop-portal-gnome", PORTAL)
        if args.media_packages:
            manifest = tree / "media/media.json"
            verified(args.media_packages / "media.json", manifest, MEDIA)
            for name, package in json.loads(manifest.read_bytes()).items():
                filename = name + ".deb"
                verified(args.media_packages / filename, tree / "media" / filename, package["SHA256"])
        for source, dest in selected.items():
            target = tree / dest
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(git("show", f"{revision}:{source}"))
        (tree / "REVISION").write_text(revision + "\n")
        entries = sorted(path for path in tree.rglob("*") if path.is_file())
        (tree / "SHA256SUMS").write_text("".join(
            f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.relative_to(tree)}\n"
            for path in entries))
        image = Path(tmp) / "guest.iso"
        subprocess.run(["xorriso", "-as", "mkisofs", "-quiet", "-r", "-J", "-V", "SKYDIVE_CHECK",
                        "-o", image, tree], check=True)
        subprocess.run(["xorriso", "-report_about", "FAILURE", "-osirrox", "on", "-indev", image,
                        "-extract", "/", check], check=True)
        subprocess.run(["sha256sum", "--quiet", "-c", "SHA256SUMS"], cwd=check, check=True)
        if (check / "SHA256SUMS").read_bytes() != (tree / "SHA256SUMS").read_bytes():
            raise SystemExit("Manifest mismatch")
        subprocess.run(["sh", "-n", "guest-check.sh"], cwd=check, check=True)
        subprocess.run(["sh", "-n", str(SCRIPTS / "open-voice")], cwd=check, check=True)
        subprocess.run(["node", "--check", str(SCRIPTS / "run-host.mjs")], cwd=check, check=True)
        # Never overwrite another kit even if a competing build won the race.
        output.hardlink_to(image)
    print("Read-back verified", revision, len(entries), "files")
    print(hashlib.sha256(output.read_bytes()).hexdigest(), output.name)


if __name__ == "__main__":
    main()
