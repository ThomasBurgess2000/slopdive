"""Exercise actual GTK mouse hit-testing on a private Xvfb display only."""
from pathlib import Path
from types import SimpleNamespace
import json
import os
import re
import runpy
import subprocess
import sys
import tempfile
import time


def run_test(directory):
    # Never direct the test pointer to the user's X server.
    if not re.fullmatch(r":[0-9]+", os.environ.get("DISPLAY", "")) or not (
        os.environ.get("XAUTHORITY", "").startswith(os.environ["HOME"] + "/xvfb-run.")
    ):
        raise RuntimeError("Private Xvfb session required")
    import gi
    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    from gi.repository import Gdk, Gtk, GLib
    desktop = runpy.run_path(str(directory / "guest-desktop.py"))
    overlay = desktop["Overlay"]
    placement = desktop["mabel_position"]
    work = SimpleNamespace(x=1200, y=560, width=1280, height=800)
    assert placement(work, None) is None and placement(work, work) is None
    app = SimpleNamespace(x=1430, y=616, width=740, height=410)
    left, top, size, faces_left = placement(work, app)
    assert not faces_left and left > work.x and top > app.y + app.height
    app.x, app.height = 1200, 744
    right, _, _, faces_left = placement(work, app)
    assert faces_left and right > app.x + app.width
    print("PASS portrait follows available space and avoids foreground windows", file=sys.stderr)
    emit = runpy.run_path(str(directory / "native-portal.py"))["emit"]

    def settle():
        end = time.monotonic() + .10
        while time.monotonic() < end:
            for _ in range(24):
                if not GLib.MainContext.default().iteration(False):
                    break
            time.sleep(.005)

    def pointer(button, bar):
        x, y = bar.bar.get_position()
        dx, dy = button.translate_coordinates(bar.bar, 0, 0)
        x += dx + button.get_allocated_width() // 2
        y += dy + button.get_allocated_height() // 2
        # GTK reports logical coordinates. xdotool takes X server pixels.
        scale = bar.bar.get_scale_factor()
        assert scale == int(os.environ["GDK_SCALE"])
        subprocess.run(["xdotool", "mousemove", str(x * scale), str(y * scale)], check=True, timeout=2)
        settle()
        subprocess.run(["xdotool", "click", "1"], check=True, timeout=2)
        settle()
        return x, y

    confirm = runpy.run_path(str(directory / "native-portal.py"))["confirm_workspace"]
    for decision in ("cancel", "share", "close", "timeout", "withdraw"):
        def choose(predicate, seconds):
            assert seconds == 60
            settle()
            dialog, = [w for w in Gtk.Window.list_toplevels()
                       if isinstance(w, Gtk.MessageDialog) and w.get_visible()]
            cancel = dialog.get_widget_for_response(Gtk.ResponseType.CANCEL)
            accept = dialog.get_widget_for_response(Gtk.ResponseType.ACCEPT)
            assert dialog.get_default_widget() == cancel
            assert accept.get_label() == "Share all 3 displays"
            if decision == "timeout":
                return False
            if decision == "close":
                dialog.close()
                settle()
            elif decision != "withdraw":
                pointer(accept if decision == "share" else cancel, SimpleNamespace(bar=dialog))
            return predicate()

        assert confirm(Gtk, 3, choose, lambda: decision == "withdraw") == (decision == "share")
    print("PASS combined workspace confirmation, dismissal, timeout and withdrawal", file=sys.stderr)

    # Real GTK rendering and hit-testing for a separate window, including
    # after the media bar has gone away. The X server above is disposable.
    notice = runpy.run_path(str(directory / "usage-notice.py"))["show"]
    for name, data in [
        ("dismiss", dict(title="Weekly usage · 34%", detail="Resets Fri, 08:00", percent=34)),
        ("continue", dict(title="Paused at 54% weekly usage", confirm=True, percent=54,
                          detail="Choose Continue, then click Skydive to resume.")),
        ("action", dict(title="Out of usage", detail="Skydive stopped · limit_exceeded", action="View usage")),
    ]:
        replies = []
        win = notice(data, replies.append)
        try:
            settle()
            assert not win.get_accept_focus()
            button = next(b for b in win.get_child().get_children() if b.get_name() == name)
            x, y = pointer(button, SimpleNamespace(bar=win))
            assert replies == [name], replies
            print(f"PASS usage {name} at ({x},{y})", file=sys.stderr)
        finally:
            win.destroy()
            settle()

    # Primary display is offset right and down relative to a portrait monitor.
    screen = SimpleNamespace(x=1200, y=560, width=1920, height=1080)
    for edge, top, typed in [("center", 0, False), ("center", 40, False), ("left", 40, False),
                             ("right", 40, False), ("center", 40, True)]:
        bar = overlay.__new__(overlay)
        bar.geometry = screen
        bar.workarea = screen
        os.environ["CONDUX_MABEL_BAR"] = "1" if edge == "right" or typed else "0"
        bar.build(Gtk, Gdk, emit)
        assert any(child.get_name() == "mabel" for child in bar.box.get_children()) == (edge == "right" or typed)
        if bar.badge:
            assert isinstance(bar.badge.get_child(), Gtk.Image)
            bar.mabel_home(True)
            assert not bar.badge.get_visible()
            bar.mabel_home(False)
            assert bar.badge.get_visible()
        if typed:
            bar.text_mode()
            bar.text_mode()
        bar.edge = edge
        work = SimpleNamespace(x=screen.x, y=screen.y+top, width=1920, height=1080-top)
        bar.workarea_changed(SimpleNamespace(get_workarea=lambda:work))
        settle()
        panel = None
        intercepted = []
        try:
            if top:
                # A panel on top of the bar's old position receives any misplaced click.
                panel = Gtk.Window(type=Gtk.WindowType.POPUP)
                panel.set_accept_focus(False)
                panel.set_default_size(screen.width, top)
                panel.move(screen.x, screen.y)
                panel.add_events(Gdk.EventMask.BUTTON_PRESS_MASK)
                panel.connect("button-press-event", lambda *_: intercepted.append(True))
                panel.show_all()
                panel.get_window().raise_()
                settle()
            if bar.badge:
                pointer(bar.badge,bar)
                assert bar.stop.get_sensitive()
            pointer(bar.fold,bar)
            assert bar.collapsed
            pointer(bar.fold,bar)
            assert not bar.collapsed
            bar.draw({"type":"computer.label","at":[320,0],"text":"Test"})
            settle()
            assert bar.screen is screen
            assert bar.bar.get_position()[1] >= work.y
            x, y = pointer(bar.stop,bar)
            assert not intercepted and not bar.stop.get_sensitive(), (edge, x, y)
            # Ignore duplicate stop signals during asynchronous teardown.
            bar.finish()
            print(f"PASS {edge} inset={top} typed={typed} stop=({x},{y})", file=sys.stderr)
        finally:
            bar.close()
            if panel:
                panel.destroy()
            settle()


if __name__ == "__main__":
    here = Path(__file__).resolve()
    if sys.argv[1:2] == ["--private"]:
        run_test(Path(sys.argv[2]))
    else:
        source = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else here.parent
        scale = int(os.environ.get("SLOPDIVE_GTK_SCALE", "1"))
        assert 1 <= scale <= 4
        with tempfile.TemporaryDirectory() as home:
            result = subprocess.run(
                ["/usr/bin/xvfb-run","-a","-s",f"-screen 0 {3120*scale}x{1920*scale}x24 -nolisten tcp",
                 "/usr/bin/python3","-IB",str(here),"--private",str(source)],
                stdout=subprocess.PIPE, text=True, check=True, timeout=30,
                env=dict(HOME=home, TMPDIR=home, PATH="/usr/bin:/bin", LANG="C.UTF-8",
                         NO_AT_BRIDGE="1", GSETTINGS_BACKEND="memory", GDK_BACKEND="x11",
                         GDK_SCALE=str(scale), GDK_DPI_SCALE=str(1 / scale)))
            # Some xvfb-run wrappers combine child stdout and stderr.
            messages = []
            for line in result.stdout.splitlines():
                if line.startswith("PASS "):
                    print(line)
                else:
                    messages.append(json.loads(line))
            assert messages == [["DESKTOP_STOP", {}]] * 3 + [["MABEL_HOME", {}], ["DESKTOP_STOP", {}]] * 2, messages
            print("PASS Exactly one Stop per bar through the native control pipe")
