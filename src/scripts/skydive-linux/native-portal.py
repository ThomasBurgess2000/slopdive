"""Native GNOME desktop. One inherited pipe, one portal-selected display.

Start's response from the pinned portal owner is the only source of a grant.
No automatic acceptance, accessibility-tree polling or guest bus is involved.
"""
import json
import os
from pathlib import Path
import runpy
import sys

HERE = Path(__file__).resolve().parent
PORTAL = "org.freedesktop.portal.Desktop"


def emit(stage, **data):
    print(json.dumps([stage, data], separators=(",", ":")), flush=True)


def share(address):
    from gi.repository import Gio, GLib
    base = runpy.run_path(str(HERE / "portal-request.py"))
    desktop = runpy.run_path(str(HERE / "guest-desktop.py"))
    tokens = runpy.run_path(str(HERE / "portal-consent.py"))
    flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION
    bus = Gio.DBusConnection.new_for_address_sync(address, flags, None, None)
    bus.set_exit_on_close(False)

    def owner():
        return bus.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus",
                             "org.freedesktop.DBus", "GetNameOwner",
                             GLib.Variant("(s)", (PORTAL,)), GLib.VariantType.new("(s)"),
                             Gio.DBusCallFlags.NO_AUTO_START, 1500, None).unpack()[0]

    peer = owner()
    request = desktop["remote_request"](base)(bus, peer, emit, RuntimeError)
    request.presented = False
    request.replacement = None
    wait = base["wait_for"]
    withdrawn = base["withdrawn"]

    def current():
        return (not request.session_closed and not bus.is_closed() and owner() == peer and
                request.exported(request.session, base["SESSION"]))

    class Overlay(desktop["Overlay"]):
        def __init__(self, post):
            import gi
            gi.require_version("Gtk", "3.0")
            gi.require_version("Gdk", "3.0")
            from gi.repository import Gdk, Gtk
            display = Gdk.Display.get_default()
            position = request.stream[1].get("position")
            monitor = (display.get_monitor_at_point(*position) if position else
                       display.get_primary_monitor() or display.get_monitor(0))
            self.geometry = monitor.get_geometry()
            self.workarea = monitor.get_workarea()
            display.connect("monitor-removed", lambda *_: setattr(request, "session_closed", True))
            self.build(Gtk, Gdk, post)
            handler = monitor.connect("notify::workarea", self.workarea_changed)
            self.bar.connect("destroy", lambda *_: monitor.disconnect(handler))

    try:
        version = request.call(base["ROOT"], "org.freedesktop.DBus.Properties", "Get",
                               GLib.Variant("(ss)", (desktop["REMOTE"], "version"))).unpack()[0]
        if version >= 2:
            request.saved = Path.home() / ".skydive-remote-display"
            request.restore_token = tokens["take_token"](request.saved)
        request.begin()
        if "Start" not in request.responses and request.exported(request.handle, base["REQUEST"]):
            request.presented = True
            emit("AWAITING_PORTAL")
        if not wait(lambda: withdrawn() or request.session_closed or
                    "Start" in request.responses or bus.is_closed(), 90):
            return
        code = request.responses.get("Start")
        if code == 1:
            emit("DECLINED")
            return
        if code != 0 or not request.selected or withdrawn() or not current():
            return
        request.handle = None
        if not request.presented:
            if not request.restoring:
                return
            emit("RESTORED")
        if request.saved:
            tokens["store_token"](request.saved, request.replacement)
        emit("SELECTED")
        # Load libraries in parallel with the offer and transport setup.
        # No device, PipeWire stream or window opens during this warm-up.
        import gi
        gi.require_version("Gst", "1.0")
        gi.require_version("Gtk", "3.0")
        gi.require_version("Gdk", "3.0")
        from gi.repository import Gst, Gdk, Gtk
        Gst.init(None)
        if not current():
            return
        desktop["desktop_loop"](request, current, emit, Overlay)
    except Exception as error:
        scope = error.__traceback__
        while scope.tb_next:
            scope = scope.tb_next
        emit("DESKTOP_ERROR", reason=type(error).__name__, line=scope.tb_lineno,
             component=Path(scope.tb_frame.f_code.co_filename).name)
        raise
    finally:
        emit("REVOKED")
        try:
            request.finish()
        finally:
            if not bus.is_closed():
                bus.close_sync(None)


if __name__ == "__main__":
    runtime = os.environ["XDG_RUNTIME_DIR"]
    address = os.environ["DBUS_SESSION_BUS_ADDRESS"]
    if (not sys.flags.isolated or os.getuid() == 0 or runtime != f"/run/user/{os.getuid()}" or
            address.split(",")[0] != "unix:path=" + runtime + "/bus" or ";" in address):
        sys.exit(78)
    if sys.argv[1:] == ["watch"]:
        runpy.run_path(str(HERE / "portal-watch.py"))["watch"](address, runtime)
    elif sys.argv[1:] == ["share"]:
        share(address)
    else:
        sys.exit(64)
