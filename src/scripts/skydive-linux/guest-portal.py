"""Guest side of the user-selected monitor request.

Run in the private GNOME session, outside the application's inner PID
namespace. D-Bus and AT-SPI report guest PIDs, not inner sandbox PIDs.
No renderer arguments, source IDs, credentials or restore tokens enter here.
"""
import hashlib
import os
from pathlib import Path
import re
import runpy
import stat
import sys

HERE = Path("/opt/check/src/scripts/skydive-linux")
BACKEND = Path("/run/skydive-portal/xdg-desktop-portal-gnome")
HASH = "430df04e35ac867db8d46db2fd85cd507b462ae212af3654bc275478bd65762a"


def sealed(boot, revision, mounts, serial, uid):
    tags = ("skydive_visible", "skydive_online", "skydive_persistent", "kit_revision")
    if (uid != 1000 or serial != "SKYDIVE_PERSISTENT" or not re.fullmatch("[0-9a-f]{40}", revision)
            or any([s for s in boot if s.split("=", 1)[0] == tag] !=
                   [tag if tag != "kit_revision" else tag + "=" + revision] for tag in tags)
            or "skydive_check" in boot or "skydive_clipcheck" in boot):
        return False
    for target in ("/opt/check", "/usr/lib/chatgpt"):
        rows = [r for r in mounts if r.split()[4] == target]
        if len(rows) != 1 or "ro" not in rows[0].split()[5].split(",") or " - iso9660 " not in rows[0]:
            return False
    return True


def address():
    if (Path(__file__) != HERE / "guest-portal.py" or Path.cwd() != Path("/opt/check")
            or os.environ.get("HOME") != "/home/trial" or
            os.environ.get("XDG_RUNTIME_DIR") != "/run/user/1000" or
            os.environ.get("WAYLAND_DISPLAY") != "wayland-0"):
        raise RuntimeError("guest only")
    if not sealed(Path("/proc/cmdline").read_text().split(),
                  Path("/opt/check/REVISION").read_text().strip(),
                  Path("/proc/self/mountinfo").read_text().splitlines(),
                  Path("/sys/block/vda/serial").read_text().strip(), os.getuid()):
        raise RuntimeError("unverified guest")
    if any(Path(f"/sys/block/{disk}/ro").read_text().strip() != "1" for disk in ("vdb", "vdc")):
        raise RuntimeError("unsealed media")
    names = [s.split(":")[0].strip() for s in Path("/proc/net/dev").read_text().splitlines()[2:]]
    nics = [n for n in names if n != "lo"]
    if (len(names) != 2 or len(nics) != 1 or not re.fullmatch(r"[a-zA-Z0-9_-][a-zA-Z0-9_.-]*", nics[0])
            or (Path("/sys/class/net") / nics[0] / "device/driver").resolve().name != "virtio_net"):
        raise RuntimeError("guest interface")
    private = os.environ.get("DBUS_SESSION_BUS_ADDRESS", "")
    if not re.fullmatch("unix:path=/tmp/dbus-[a-zA-Z0-9]+", private):
        raise RuntimeError("guest bus")
    for sock in [private[10:], "/run/user/1000/wayland-0", "/run/user/1000/pipewire-0"]:
        info = Path(sock).lstat()
        if not stat.S_ISSOCK(info.st_mode) or info.st_uid != 1000:
            raise RuntimeError("guest runtime")
    info = BACKEND.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid or info.st_mode & 0o022
            or BACKEND.resolve() != BACKEND or hashlib.sha256(BACKEND.read_bytes()).hexdigest() != HASH):
        raise RuntimeError("unverified backend")
    return private


def serve(operation=None):
    private = address()
    # A separate guest-only bus contains the patched chooser. Do not expose
    # the user's ordinary accessibility tree to the permission observer.
    chooser = Path("/run/user/1000/skydive-chooser-bus")
    if chooser.exists():
        info = chooser.lstat()
        if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid():
            raise RuntimeError("Unexpected chooser registry")
        os.environ["AT_SPI_BUS_ADDRESS"] = "unix:path=" + str(chooser)
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi, Gio, GLib
    constants = runpy.run_path(str(HERE / "virtual-desktop.py"))
    flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION
    bus = Gio.DBusConnection.new_for_address_sync(private, flags, None, None)
    bus.set_exit_on_close(False)

    def lookup(method, name):
        return bus.call_sync(constants["BUS"], "/org/freedesktop/DBus", constants["BUS"], method,
                             GLib.Variant("(s)", (name,)), None,
                             Gio.DBusCallFlags.NO_AUTO_START, 1200, None).unpack()[0]

    def identity(name, binary):
        owner = lookup("GetNameOwner", name)
        pid = lookup("GetConnectionUnixProcessID", owner)
        exe = Path(f"/proc/{pid}/exe")
        if (lookup("GetConnectionUnixUser", owner) != os.getuid() or
                exe.resolve() != binary or not exe.samefile(binary)):
            raise RuntimeError("unexpected desktop owner")
        return owner, pid

    try:
        expected = {constants["FRONTEND"]: Path("/usr/libexec/xdg-desktop-portal"),
                    constants["BACKEND"]: BACKEND,
                    **{n: Path("/usr/bin/gnome-shell") for n in constants["MUTTER"]}}
        owners = {n: identity(n, exe) for n, exe in expected.items()}
        if len({owners[n][1] for n in constants["MUTTER"]}) != 1:
            raise RuntimeError("ambiguous compositor")

        check_api = runpy.run_path(str(HERE / "guest-portal-start.py"))["portal_api"]
        for service, iface in ((constants["BACKEND"], "org.freedesktop.impl.portal.ScreenCast"),
                               (constants["FRONTEND"], "org.freedesktop.portal.ScreenCast")):
            if check_api(bus, owners[service][0], iface, Gio) != "ready":
                raise RuntimeError("ScreenCast API unavailable")

        def same_desktop():
            return not bus.is_closed() and all(identity(n, exe) == owners[n] for n, exe in expected.items())

        if not same_desktop():
            raise RuntimeError("retired desktop")
        if operation is not None:
            import json
            def emit(stage, **data):
                print(json.dumps([stage, data], separators=(",", ":")), flush=True)
            operation(bus, owners[constants["FRONTEND"]][0], owners[constants["BACKEND"]][1],
                      same_desktop, emit, constants["Blocked"])
    finally:
        if not bus.is_closed():
            bus.close_sync(None)


if __name__ == "__main__":
    try:
        if sys.argv[1:] != ["--check"]:
            raise RuntimeError("inspection only")
        serve()
    except Exception:
        sys.exit(78)
    print("desktop-verified")
