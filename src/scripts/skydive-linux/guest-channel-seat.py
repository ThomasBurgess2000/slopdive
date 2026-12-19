#!/usr/bin/python3 -IB
"""Prepare the Codex-Linux management seat. Build from public, pinned files only."""
import argparse
import hashlib
import inspect
import mmap
import os
import re
import runpy
import shutil
from textwrap import indent
from pathlib import Path
import subprocess
import tempfile

SEAT = "fc82b7c8e2c60055f39d40980c2b207ae0ac9a24721377cf10c3f0a196de4a40"
FILES = {
    "qemu-ga": ("usr/sbin/qemu-ga", "ffaa27fa0ace4d0803c6c1393ecd1c382c2e0fb88bf81f72788a36fde33badea"),
    "libnuma.so.1": ("usr/lib/x86_64-linux-gnu/libnuma.so.1.0.0", "c3c046679e00b24819cc9410f9efb63a402a96ebd7cabf7f787234fc933ced0e"),
    "liburing.so.2": ("usr/lib/x86_64-linux-gnu/liburing.so.2.9", "27e394244c998e6deeff5f49d2cac4ee5c399d35f8d502e8adb86d12e6fa554f"),
}
PORT = "org.qemu.guest_agent.0"
ALLOWED = "guest-sync-delimited,guest-ping,guest-info,guest-exec,guest-exec-status"
INSTALL = """if grep -qw skydive_guest_debug /proc/cmdline; then
    # Only this boot's private RAM filesystem. No persistent service.
    install -d -m 755 /run/guest-qga /run/udev/rules.d
    install -m 755 /qemu-ga /run/guest-qga/qemu-ga
    install -m 644 /libnuma.so.1 /liburing.so.2 /run/guest-qga/
    printf '[general]\\n' >/run/guest-qga/agent.conf
    cat >/run/udev/rules.d/89-local-guest-qga.rules <<'RULE'
SUBSYSTEM=="virtio-ports", ATTR{name}=="org.qemu.guest_agent.0", OWNER="1000", MODE="0600", SYMLINK+="virtio-ports/org.qemu.guest_agent.0"
RULE
fi
"""
START = """    if 'skydive_guest_debug' in boot:
        # Run inside the existing guest session, never as root or in the app sandbox.
        from stat import S_ISCHR
        port = Path('/dev/virtio-ports/org.qemu.guest_agent.0')
        try:
            state = runtime / 'guest-qga'
            state.mkdir(mode=0o700, exist_ok=True)
            info = port.stat()
            if (os.getuid() != 1000 or not S_ISCHR(info.st_mode) or info.st_uid != os.getuid()
                    or info.st_mode & 0o077 or state.is_symlink() or state.stat().st_uid != 1000
                    or state.stat().st_mode & 0o077):
                raise RuntimeError('Unexpected session owner')
            args = ['/usr/bin/setpriv', '--no-new-privs', '/lib64/ld-linux-x86-64.so.2',
                    '--library-path', '/run/guest-qga', '/run/guest-qga/qemu-ga',
                    '-c', '/run/guest-qga/agent.conf', '-m', 'virtio-serial', '-p', str(port),
                    '-t', str(state), '-f', str(state / 'pid'),
                    '-a', 'guest-sync-delimited,guest-ping,guest-info,guest-exec,guest-exec-status']
            channel = sp.Popen(args, stdin=sp.DEVNULL, stdout=sp.DEVNULL, stderr=sp.DEVNULL,
                               cwd=home, close_fds=True, umask=0o077)
            children.append(channel)
            time.sleep(.12)
            print('GUEST_CONTROL', 'running' if channel.poll() is None else 'failed', flush=True)
        except (OSError, RuntimeError) as exc:
            print('GUEST_CONTROL unavailable', type(exc).__name__, getattr(exc,'errno',0), flush=True)
"""


def checked(src, digest):
    if src.is_symlink() or not src.is_file():
        raise ValueError("Expected a regular file " + src.name)
    data = src.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Unexpected source " + src.name)
    return data


def insert(source, anchor, change):
    if source.count(anchor) != 1:
        raise ValueError("Expected one guest startup seam")
    return source.replace(anchor, change + anchor)


# The media release is a sealed newc archive. Never unpack its library
# tree or run its content. Copy all untouched records with original modes,
# ownership, symlinks, timestamps and padding.
MEDIA_SEAT = "94543579c6d1e4337446515cb0fc53e2e07ae080409b15239e2c9aee8bb90178"
MEDIA_SIZE = 161295872
MEDIA_INIT = "3a53408a28ac1a0688ada40f1157aa92a148d75646386d4d64892e74646b951f"
MEDIA_DESKTOP = "89f1d8f5b792b97a6ec43c089198671f74230933047e271ba8b2fed698eefc67"
PORTAL = "430df04e35ac867db8d46db2fd85cd507b462ae212af3654bc275478bd65762a"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def pinned_kit(kit, revision, manifest):
    require(re.fullmatch("[0-9a-f]{40}", revision) and re.fullmatch("[0-9a-f]{64}", manifest),
            "Expected full kit and manifest pins")
    require(not kit.is_symlink() and kit.is_dir(), "Expected a read-back guest kit")
    content = checked(kit / "SHA256SUMS", manifest)
    checked(kit / "REVISION", hashlib.sha256((revision + "\n").encode()).hexdigest())
    entries = set()
    for line in content.decode("ascii").splitlines():
        digest, name = line.split("  ", 1)
        require(name not in entries and re.fullmatch("[a-zA-Z0-9._/-]+", name)
                and not name.startswith("/") and ".." not in Path(name).parts and
                (kit / name).resolve(strict=True) == kit.resolve() / name, "Invalid kit member")
        entries.add(name)
        checked(kit / name, digest)
    prefix = Path("src/scripts/skydive-linux")
    require("REVISION" in entries and all(str(prefix / member) in entries for member in
            ("native/xdg-desktop-portal-gnome", "guest-media.py", "guest-portal.py",
             "guest-consent.cjs", "portal-consent.py", "portal-request.py", "run-host.mjs")),
            "Expected portal and media kit")
    checked(kit / prefix / "native/xdg-desktop-portal-gnome", PORTAL)


# This pure check is also embedded in the normal guest session.
def target_tokens(revision):
    return ("skydive_guest_debug", "skydive_persistent", "skydive_visible", "skydive_online",
            "kit_revision=" + revision)


def target_boot(boot, revision):
    return all([item for item in boot if item.split("=", 1)[0] == token.split("=", 1)[0]] == [token]
               for token in target_tokens(revision))


def install_condition(revision):
    require(re.fullmatch("[a-f0-9]{40}", revision), "Expected exact revision")
    checks = ['count["' + v.split("=")[0] + '"]==1 && exact["' + v + '"]==1'
              for v in target_tokens(revision)]
    return ('{ for(i=1;i<=NF;i++){split($i,k,"="); count[k[1]]++; exact[$i]++} } '
            'END {exit !(' + " && ".join(checks) + ')}')


def compose(init, desktop, revision, manifest):
    require(hashlib.sha256(init).hexdigest() == MEDIA_INIT and
            hashlib.sha256(desktop).hexdigest() == MEDIA_DESKTOP, "Unexpected media bootstrap")
    # No management port ownership change unless the exact kernel tokens
    # are present once. The user-side agent also verifies the mounted kit.
    condition = "if awk '" + install_condition(revision) + "' /proc/cmdline; then\n"
    install = condition + INSTALL.split("\n", 1)[1]
    init = insert(init.decode(), "install -m 755 /trial /target/usr/local/bin/guest-trial", install)
    activation = indent(inspect.getsource(target_tokens) + inspect.getsource(target_boot), "    ") + (
        f"    if target_boot(boot, {revision!r}):\n"
        "        from hashlib import sha256 as kit_hash\n"
        "        try:\n"
        f"            matched = (Path('/opt/check/REVISION').read_bytes() == b'{revision}\\n' and\n"
        f"                       kit_hash(Path('/opt/check/SHA256SUMS').read_bytes()).hexdigest() == {manifest!r})\n"
        "        except OSError:\n"
        "            matched = False\n"
        "        if matched:\n" + indent(START.split("\n", 1)[1], "    ") +
        "        else:\n"
        "            print('GUEST_CONTROL wrong-kit', flush=True)\n")
    # The stock portal loop no longer exists on this seat. Keep the entire
    # verified portal startup and its independent degraded desktop path.
    desktop = insert(desktop.decode(), '    """Embedded in the private GNOME guest startup by guest-seat.py."""',
                     activation)
    compile(desktop, "desktop.py", "exec")
    subprocess.run(["/bin/sh", "-n"], input=init.encode(), check=True)
    return {"desktop.py": desktop.encode(), "init": init.encode()}


def records(archive):
    """Yield the member name, raw record bounds and payload bounds of a pinned newc stream."""
    offset = 0
    while True:
        header = archive[offset:offset + 110]
        require(len(header) == 110 and header[:6] == b"070701", "Unexpected newc header")
        end = offset + 110 + int(header[94:102], 16)
        start = (end + 3) & ~3
        stop = start + int(header[54:62], 16)
        after = (stop + 3) & ~3
        require(after <= len(archive) and end > offset + 110 and archive[end-1] == 0,
                "Truncated archive")
        name = archive[offset + 110:end - 1].decode("ascii")
        yield name, offset, after, start, stop
        offset = after
        if name == "TRAILER!!!":
            require(not any(archive[offset:]), "Unexpected appended archive")
            return


def member(name, inode, data, permissions, directory=False):
    fields = (inode, (0o040000 if directory else 0o100000) | permissions, 0, 0,
              2 if directory else 1, 1720000000, len(data),
              0, 0, 0, 0, len(name) + 1, 0)
    header = ("070701" + "".join(f"{value:08X}" for value in fields) + name).encode("ascii") + b"\0"
    return header + bytes(-len(header) % 4) + data + bytes(-len(data) % 4)


def with_portal_registry(desktop: bytes) -> bytes:
    """Provide a private accessibility registry for the real GNOME chooser only."""
    # Keep all non-portal startup logic from the signed-off source archive.
    program = desktop.decode()
    marker = '    """Embedded in the private GNOME guest startup by guest-seat.py."""'
    end = "    # The QEMU GTK"
    require(program.count(marker) == program.count(end) == 1, "Unexpected managed portal startup")
    portal = Path(__file__).with_name("guest-portal-start.py").read_text()
    program = (program[:program.index(marker)] + indent(portal, "    ") +
               "    start_portals(bus, name_on, children, Gio, GLib, registry=True)\n" +
               program[program.index(end):])
    # Optional one-boot pause for the approved private files. The default
    # launch does not wait. No recording or path is included in the kit.
    program = insert(program, "    if 'skydive_clipcheck' not in boot:", '''    if 'skydive_wait_clips' in boot:
        deadline = time.monotonic() + 70
        while (not (runtime / 'skydive-trial').is_dir() and
               not (runtime / 'end-guest').exists() and time.monotonic() < deadline):
            time.sleep(.25)
''')

    compile(program, "desktop.py", "exec")
    return program.encode()


def build_media(original, packages, destination, kit, revision, manifest, calculator_packages=None):
    pinned_kit(kit, revision, manifest)
    require(not original.is_symlink() and original.is_file() and original.stat().st_size == MEDIA_SIZE,
            "Expected the sealed media seat")
    parent = destination.parent if destination else Path(tempfile.gettempdir())
    require(shutil.disk_usage(parent).free > MEDIA_SIZE + 128 * 1024**2, "Insufficient staging space")
    require(destination is None or not os.path.lexists(destination), "Destination already exists")
    with original.open("rb") as src, mmap.mmap(src.fileno(), 0, access=mmap.ACCESS_READ) as archive, \
            tempfile.TemporaryDirectory(dir=parent) as tmp:
        require(hashlib.sha256(archive).hexdigest() == MEDIA_SEAT, "Unexpected media seat")
        entries = list(records(archive))
        require(len(entries) == 542 and len({item[0] for item in entries}) == len(entries),
                "Unexpected media members")
        scripts = {name: archive[a:b] for name, _, _, a, b in entries if name in ("init", "desktop.py")}
        change = compose(scripts["init"], scripts["desktop.py"], revision, manifest)
        for name, (path, digest) in FILES.items():
            change[name] = checked(packages / path, digest)
        layer = []
        if calculator_packages is not None:
            kit_scripts = kit / "src/scripts/skydive-linux"
            for name in ("calculator-sandbox.py", "run-host.mjs"):
                if (kit_scripts / name).read_bytes() != Path(__file__).with_name(name).read_bytes():
                    raise ValueError("Calculator runtime requires the matching kit")
            calculator = runpy.run_path(str(Path(__file__).with_name("guest-calculator-layer.py")))
            directory = Path(tmp, "calculator-layer")
            calculator["calculator_layer"](calculator_packages, directory)
            change["desktop.py"] = with_portal_registry(change["desktop.py"])
            layer = [directory, *sorted(directory.rglob("*"))]
            change["init"] = insert(change["init"].decode(), "install -m 755 /trial /target/usr/local/bin/guest-trial",
                                    calculator["BOOT"]).encode()
            subprocess.run(["/bin/sh", "-n"], input=change["init"], check=True)
        result = Path(tmp) / "seat.cpio"
        expected = {}
        with result.open("xb") as out:
            def write(name, block):
                require(name not in expected, "Guest archive collision")
                expected[name] = hashlib.sha256(block).digest()
                out.write(block)
            for index, (name, begin, end, _, _) in enumerate(entries):
                if name == "TRAILER!!!":
                    for i, key in enumerate(FILES, index):
                        write(key, member(key, i, change[key], 0o755 if key == "qemu-ga" else 0o644))
                    for i, item in enumerate(layer, index + len(FILES)):
                        key = str(item.relative_to(tmp))
                        data = b"" if item.is_dir() else item.read_bytes()
                        write(key, member(key, i, data, item.stat().st_mode & 0o777, item.is_dir()))
                if name in scripts:
                    write(name, member(name, index, change[name], 0o755))
                else:
                    write(name, memoryview(archive)[begin:end])
            out.write(bytes(-out.tell() % 512))
        result.chmod(0o400)
        # Verify both record hashes and GNU cpio's independent interpretation.
        with result.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as built:
            observed = [(n, hashlib.sha256(memoryview(built)[a:b]).digest())
                        for n, a, b, _, _ in records(built)]
            require(observed == list(expected.items()), "Unexpected guest readback")
            digest = hashlib.sha256(built).hexdigest()
        cmd = ["/usr/bin/cpio", "--quiet", "-F", str(result)]
        listing = subprocess.check_output(cmd + ["-it"]).decode().splitlines()
        require(listing == list(expected)[:-1], "Unexpected guest listing")
        for name, data in change.items():
            require(subprocess.check_output(cmd + ["-i", "--to-stdout", name]) == data,
                    "Guest member mismatch")
        require(hashlib.sha256(archive).hexdigest() == MEDIA_SEAT, "Source changed during composition")
        if destination is not None:
            destination.hardlink_to(result)
        print("Managed media seat", digest, len(listing), "members", result.stat().st_size, "bytes",
              "readback only" if destination is None else "written")
        return digest


def build(original, packages, destination):
    require(original.stat().st_size < 2 * 1024**2, "Expected original seat. Media mode requires explicit kit pins")
    checked(original, SEAT)
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        root = Path(temp)
        subprocess.run(["cpio", "--quiet", "--no-absolute-filenames", "-id", "-F", str(original.resolve())],
                       cwd=root, check=True)
        names = sorted(p.name for p in root.iterdir())
        if names != ["chatgpt.png", "desktop.py", "init", "online-net", "open-codex", "trial"]:
            raise ValueError("Unexpected guest seat contents")
        for name, (member, digest) in FILES.items():
            (root / name).write_bytes(checked(packages / member, digest))
        init = root / "init"
        init.write_text(insert(init.read_text(), "install -m 755 /trial /target/usr/local/bin/guest-trial", INSTALL))
        desktop = root / "desktop.py"
        # Bring management up after the compositor, before the portals.
        # A slow display portal must not hide diagnostics during startup.
        startup = insert(desktop.read_text(), "    for n in ['org.freedesktop.impl.portal.desktop.gnome'", START)
        desktop.write_text(startup.replace("),0,20000,None)", "),0,60000,None)"))
        compile(desktop.read_text(), "desktop.py", "exec")
        subprocess.run(["/bin/sh", "-n", init], check=True)
        members = sorted(root.iterdir())
        for f in members:
            f.chmod(0o644 if f.name.endswith((".so.2", ".so.1", ".png")) else 0o755)
            os.utime(f, (1720000000, 1720000000))
        blob = subprocess.check_output(["cpio", "--quiet", "--reproducible", "--owner=0:0", "-o", "-H", "newc"],
                                       input="".join(f.name+"\n" for f in members).encode(), cwd=root)
        for f in members:
            readback = subprocess.check_output(["cpio", "--quiet", "-i", "--to-stdout", f.name], input=blob)
            if readback != f.read_bytes():
                raise ValueError("Guest archive verification failed")
        with destination.open("xb") as out:
            out.write(blob)
        destination.chmod(0o400)
        print("Management seat", hashlib.sha256(blob).hexdigest(), len(blob), "bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("seat", type=Path)
    parser.add_argument("payload", type=Path)
    parser.add_argument("output", type=Path, nargs="?")
    parser.add_argument("--media-kit", type=Path, help="extracted readback of the full guest ISO")
    parser.add_argument("--revision", help="exact expected 40-digit guest kit commit")
    parser.add_argument("--manifest", help="expected SHA-256 of the kit's SHA256SUMS file")
    parser.add_argument("--calculator-packages", type=Path, help="pinned private Calculator payloads")
    parser.add_argument("--check-only", action="store_true", help="verify media composition without retaining it")
    options = parser.parse_args()
    if options.media_kit or options.revision or options.manifest or options.check_only or options.calculator_packages:
        if not (options.media_kit and options.revision and options.manifest and
                (options.output is None) == options.check_only):
            parser.error("Media mode requires kit, revision, manifest and exactly one of output or --check-only")
        build_media(options.seat, options.payload, options.output, options.media_kit,
                    options.revision, options.manifest, options.calculator_packages)
    elif options.output:
        build(options.seat, options.payload, options.output)
    else:
        parser.error("Specify a new output or the full --check-only media options")
