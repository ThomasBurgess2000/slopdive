"""Native desktop. One approved portal stream, including a combined Plasma workspace.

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


class AmbiguousMonitor(RuntimeError):
    pass


def selected_connector(outputs, position):
    # KWin reports logical positions. XWayland can scale the entire layout.
    enabled = [output for output in outputs if output.get("enabled") and output.get("connected")]
    matches = [output["name"] for output in enabled
               if (output["pos"]["x"], output["pos"]["y"]) == tuple(position or ())]
    if not position and len(enabled) == 1:
        return enabled[0]["name"]
    if len(matches) != 1:
        raise AmbiguousMonitor("Cannot identify selected KDE display")
    return matches[0]


def workspace_size(outputs):
    active = [o for o in outputs if o.get("connected") and o.get("enabled")]
    if not active:
        raise AmbiguousMonitor("No active KDE displays")
    def extent(axis, dimension):
        start = min(o["pos"][axis] for o in active)
        end = max(o["pos"][axis] + round(o["size"][dimension] / o["scale"]) for o in active)
        return end - start
    return extent("x", "width"), extent("y", "height")


def workspace_stream(outputs, stream):
    if stream.get("position") is not None:
        return False
    size = stream.get("logical_size") or stream.get("size") or ()
    expected = workspace_size(outputs)
    return len(size) == 2 and all(abs(a-b) <= 1 for a, b in zip(size, expected))


def kde_layout(display, stream):
    import subprocess
    layout = subprocess.check_output(["/usr/bin/kscreen-doctor", "-j"], timeout=4,
                                     env=dict(os.environ, QT_QPA_PLATFORM="wayland", QT_ACCESSIBILITY="0"))
    outputs = json.loads(layout)["outputs"]
    monitors = [display.get_monitor(i) for i in range(display.get_n_monitors())]
    # Plasma returns one positionless stream spanning the entire workspace
    # for a combined RemoteDesktop grant on a multi-output session.
    if len(monitors) > 1 and workspace_stream(outputs, stream):
        primary = display.get_primary_monitor() or monitors[0]
        geometry = monitors[0].get_geometry()
        for monitor in monitors[1:]:
            geometry = geometry.union(monitor.get_geometry())
        return primary, geometry, monitors
    connector = selected_connector(outputs, stream.get("position"))
    matches = [monitor for monitor in monitors if monitor.get_model() == connector]
    if len(matches) != 1:
        raise AmbiguousMonitor("Cannot locate XWayland controls")
    return matches[0], matches[0].get_geometry(), matches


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
            if os.getenv("XDG_SESSION_TYPE") == "wayland" and os.getenv("XDG_CURRENT_DESKTOP") == "KDE":
                monitor, self.geometry, self.monitors = kde_layout(display, request.stream[1])
                for output in self.monitors:
                    output.connect("notify::geometry", lambda *_: setattr(request, "session_closed", True))
                display.connect("monitor-added", lambda *_: setattr(request, "session_closed", True))
            else:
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
