"""Build a separate private GNOME session for the approved candidate.

Input is the *source* of the previous guest seat builder. No disk, running
guest, user profile, system D-Bus service or installed file is accessed.
"""
import argparse
import os
import runpy
from hashlib import sha256
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

PINS = {
    "init": "1a288105081b29d14231574a9f648f9bfd99d33824013a993c3dcacb7d826ba5",
    "desktop.py": "576eab4812eef6a7428be1ef211e86ab889939f24608112220b9e77577090bbf",
    "online-net": "e15552cbd544e71adaa1dd5ec6fda07ce33bb5a2e3e5e26672fec7446a6be746",
    "trial": "035335960a5ec647c8fc10652041b6e9f24802114012ec4adaa5ab7a4d33894a",
    "open-codex": "eccc2be92a2a3000edf28a348f57fe44fc21a0c7eb563f217c3f1fed1790fd4b",
}
BACKEND = "430df04e35ac867db8d46db2fd85cd507b462ae212af3654bc275478bd65762a"

BOOT = """# Guest-private, transient executable. No change to D-Bus activation.
mkdir -p /run/skydive-portal
install -m 755 /verified-portal /run/skydive-portal/xdg-desktop-portal-gnome
"""


def activation():
    source = Path(__file__).with_name("guest-portal-start.py").read_text()
    return "".join("    " + line if line.strip() else line for line in source.splitlines(keepends=True)) + (
        "    start_portals(bus, name_on, children, Gio, GLib)\n")


def main():
    ACTIVATE = activation()
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("source", type=Path)
    p.add_argument("backend", type=Path)
    p.add_argument("output", type=Path)
    p.add_argument("--media-packages", type=Path,
                   help="signed Debian package cache from guest-media-packages.py")
    p.add_argument("--calculator-packages", type=Path, help="verified private Calculator package cache")
    args = p.parse_args()
    if args.calculator_packages and not args.media_packages:
        p.error("Private Calculator requires the media layer")
    with TemporaryDirectory(dir=args.output.parent) as folder:
        root = Path(folder)
        for name, digest in PINS.items():
            data = (args.source / name).read_bytes()
            if sha256(data).hexdigest() != digest:
                raise ValueError("Unexpected seat input " + name)
            text = data.decode()
            if name == "init":
                anchor = 'install -m 755 /trial /target/usr/local/bin/guest-trial'
                media = ""
                if args.media_packages:
                    # Move only the boot payload into RAM. No dpkg scripts,
                    # package database writes or changes to the guest /usr.
                    media = """if [ -d /media-layer ] && [ ! -e /run/skydive-media ]; then
    if cp -a /media-layer /run/skydive-media.pending; then
        mv /run/skydive-media.pending /run/skydive-media
    fi
fi
"""
                if args.calculator_packages:
                    calculator = runpy.run_path(str(Path(__file__).with_name("guest-calculator-layer.py")))
                    calculator["calculator_layer"](args.calculator_packages, root / "calculator-layer")
                    media += calculator["BOOT"]
                text = text.replace(anchor, BOOT + media + anchor)
            elif name == "desktop.py":
                start = text.index("    for n in ['org.freedesktop.impl.portal.desktop.gnome'")
                end = text.index("    # The QEMU GTK", start)
                text = text[:start] + ACTIVATE + text[end:]
                compile(text, name, "exec")
            file = root / name
            file.write_text(text)
            file.chmod(0o755)
            if name != "desktop.py":
                subprocess.run(["sh", "-n", file], check=True)
        if BOOT not in (root / "init").read_text() or ACTIVATE not in (root / "desktop.py").read_text():
            raise ValueError("Unexpected bootstrap")
        binary = args.backend.read_bytes()
        if sha256(binary).hexdigest() != BACKEND:
            raise ValueError("Unexpected backend")
        (root / "verified-portal").write_bytes(binary)
        icon = Path("/usr/share/pixmaps/chatgpt.png").read_bytes()
        if sha256(icon).hexdigest() != "cfe031774dd6aabdceca35338f329bc4844592767d043b7b4a56d8fb097dffd0":
            raise ValueError("Unexpected packaged icon")
        (root / "chatgpt.png").write_bytes(icon)
        if args.media_packages:
            layer = runpy.run_path(str(Path(__file__).with_name("guest-media-layer.py")))
            layer["extract"](args.media_packages, root / "media-layer")
        names = sorted(str(path.relative_to(root)) for path in root.rglob("*"))
        for name in names:
            os.utime(root / name, (1720000000, 1720000000), follow_symlinks=False)
        data = subprocess.check_output(["cpio", "--quiet", "--reproducible", "--owner=0:0", "-o", "-H", "newc"],
                                       input=("\n".join(names) + "\n").encode(), cwd=root)
        listing = subprocess.check_output(["cpio", "--quiet", "-it"], input=data).decode().splitlines()
        if listing != names:
            raise ValueError("Seat read-back failed")
        with args.output.open("xb") as out:
            out.write(data)
        print("Guest seat", sha256(data).hexdigest(), len(names), "members")


if __name__ == "__main__":
    main()
