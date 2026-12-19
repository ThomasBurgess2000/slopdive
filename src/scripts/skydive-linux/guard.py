"""Refuse to connect to anything except the throwaway Xvfb created by run."""
import os
import re
from pathlib import Path


def require_fixture(*, calculator=False):
    root = Path(os.environ.get("TMPDIR", "/")).resolve()
    display = os.environ.get("DISPLAY", "")
    auth = Path(os.environ.get("XAUTHORITY", "/")).resolve()
    if not (
        root.parent == Path("/tmp")
        and root.name.startswith("condux-display-proof-")
        and Path.home() == root
        and root.stat().st_mode & 0o077 == 0
        and auth.parent.parent == root
        and auth.parent.name.startswith("xvfb-run.")
        and re.fullmatch(":[0-9]+", display)
    ):
        raise RuntimeError("Not the disposable display. Use ./run.")

    lock = Path("/tmp") / (".X" + display[1:] + "-lock")
    command = (Path("/proc") / str(int(lock.read_text())) / "cmdline").read_bytes().split(b"\0")
    if not (
        Path(command[0].decode()).name == "Xvfb"
        and command[1].decode() == display
        and os.fsencode(auth) in command
        and (b"1280x720x24" if calculator else b"640x360x24") in command
    ):
        raise RuntimeError("Unexpected X server. No capture.")
    if calculator:
        # No fallback display, service bus or real input extension. A second
        # screen size allows the unmodified Calculator's minimum height.
        interfaces = Path("/proc/net/dev").read_text().splitlines()[2:]
        if (root.name != "condux-display-proof-calc" or not auth.is_file()
                or b"XTEST" not in command or b"-extension" not in command
                or os.environ.get("WAYLAND_DISPLAY") or os.environ.get("AT_SPI_BUS_ADDRESS")
                or not os.environ.get("DBUS_SESSION_BUS_ADDRESS", "").startswith("unix:path=/tmp/dbus-")
                or any(Path(x).exists() for x in ("/home", "/run/user", "/run/dbus", "/dev/input",
                                                 "/dev/dri", "/dev/snd", "/sys/class"))
                or [s.split(":")[0].strip() for s in interfaces] != ["lo"]
                or not any(" /tmp " in r and " - tmpfs " in r
                           for r in Path("/proc/self/mountinfo").read_text().splitlines())):
            raise RuntimeError("Private Calculator scope required")
