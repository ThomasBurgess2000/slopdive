"""Observe the GTK chooser from another X client while the host waits."""
from pathlib import Path
import subprocess
import sys
import tempfile


def verify():
    # The menu entry can remain alive indefinitely after dialog.run().
    # Inspect the server's windows without iterating GTK after selection.
    import gi
    import runpy
    from unittest.mock import patch
    gi.require_version("Gtk", "3.0")
    from gi.repository import Gtk, GLib

    select = runpy.run_path(sys.argv[1])["select_physical"]
    items = {"5": ("Test microphone", "a" * 64)}

    def chooser_visible():
        return b'Skydive microphone' in subprocess.check_output(
            ["/usr/bin/xwininfo", "-root", "-tree"], timeout=2)

    def respond(action):
        dialog = next(w for w in Gtk.Window.list_toplevels() if isinstance(w, Gtk.Dialog))
        assert chooser_visible()
        button = dialog.get_widget_for_response(action)
        assert button.get_sensitive()
        button.clicked()
        return False

    with patch.dict(select.__globals__, hardware=lambda: items):
        for action, expected in [(1, ("5", None)), (2, ("5", "a" * 64)), (3, None)]:
            GLib.timeout_add(100, respond, action)
            assert select(settings=action == 3) == expected
            assert not chooser_visible(), "Chooser left on screen during the blocking guest wait"
        assert not select.__globals__["remembered"]()
    print("PASS Allow once, Allow always and Forget close the X11 window before any guest wait")


if __name__ == "__main__":
    entry = Path(sys.argv[1]) if len(sys.argv) == 2 else Path(__file__).with_name("voice-input.py")
    with tempfile.TemporaryDirectory() as home:
        env = dict(PATH="/usr/bin:/bin", HOME=home, LANG="C.UTF-8", XDG_CONFIG_HOME=home,
                   XDG_RUNTIME_DIR=home, GDK_BACKEND="x11", NO_AT_BRIDGE="1",
                   GSETTINGS_BACKEND="memory", DBUS_SESSION_BUS_ADDRESS="unix:path=" + home + "/no-bus")
        subprocess.run(["/usr/bin/xvfb-run", "-a", "-s", "-screen 0 1024x720x24 -nolisten tcp",
                        sys.executable, "-IB", "-c", "import runpy,sys; runpy.run_path(sys.argv[2])['verify']()",
                        str(entry.resolve()), str(Path(__file__).resolve())],
                       env=env, check=True, timeout=10)
