"""Native desktop. One approved portal stream, including a combined Plasma workspace.

Start's response from the pinned portal owner is the only source of a grant.
No automatic acceptance, accessibility-tree polling or guest bus is involved.
"""
import json
import math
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
    if position is not None and (not isinstance(position, (list, tuple)) or len(position) != 2 or
                                 any(type(v) is not int for v in position)):
        raise AmbiguousMonitor("Invalid KDE position")
    matches = [output["name"] for output in enabled
               if (output["pos"]["x"], output["pos"]["y"]) == tuple(position or ())]
    if position is None and len(enabled) == 1:
        return enabled[0]["name"]
    if len(matches) != 1:
        raise AmbiguousMonitor("Cannot identify selected KDE display")
    return matches[0]


def logical_rect(output):
    scale = output["scale"]
    x, y = output["pos"]["x"], output["pos"]["y"]
    width, height = output["size"]["width"], output["size"]["height"]
    if (type(scale) not in (int, float) or not math.isfinite(scale) or scale <= 0 or
            any(type(v) is not int for v in (x, y, width, height)) or min(width, height) <= 0):
        raise AmbiguousMonitor("Invalid KDE geometry")
    w, h = round(width / scale), round(height / scale)
    if min(w, h) <= 0:
        raise AmbiguousMonitor("Empty KDE display")
    return x, y, w, h


def bounds(rects):
    x0 = min(x for x, _, _, _ in rects)
    y0 = min(y for _, y, _, _ in rects)
    return (x0, y0, max(x + w for x, _, w, _ in rects) - x0,
            max(y + h for _, y, _, h in rects) - y0)


def workspace_size(outputs):
    active = [o for o in outputs if o.get("connected") and o.get("enabled")]
    if not active:
        raise AmbiguousMonitor("No active KDE displays")
    return bounds([logical_rect(o) for o in active])[2:]


def matches_size(stream, expected):
    # Pointer coordinates use this same logical size in guest-desktop.
    # An origin alone cannot distinguish a single display from a desktop.
    size = stream.get("logical_size", stream.get("size"))
    return (isinstance(size, (list, tuple)) and len(size) == 2 and
            all(type(a) is int and a > 0 and abs(a-b) <= 1 for a, b in zip(size, expected)))


def workspace_stream(outputs, stream):
    if stream.get("position") is not None:
        return False
    return matches_size(stream, workspace_size(outputs))


def map_outputs(outputs, monitors):
    # XWayland can translate and scale the entire workspace. Require a
    # one-to-one match of the normalized rectangles, including gaps. Its
    # connector names may be synthetic, e.g. XWAYLAND0.
    if not outputs or len(monitors) != len(outputs):
        raise AmbiguousMonitor("KDE and XWayland display counts differ")
    logical = [logical_rect(o) for o in outputs]
    physical = []
    for monitor in monitors:
        g = monitor.get_geometry()
        if min(g.width, g.height) <= 0:
            raise AmbiguousMonitor("Empty XWayland display")
        physical.append((g.x, g.y, g.width, g.height))
    x, y, w, h = bounds(logical)
    a, b, width, height = bounds(physical)
    scale = width / w
    tolerance = 2 * max(1, scale)
    if abs(height - h * scale) > tolerance:
        raise AmbiguousMonitor("KDE and XWayland aspect ratios differ")
    mapping = {}
    used = set()
    names = {o["name"] for o in outputs}
    for output, (left, top, ow, oh) in zip(outputs, logical):
        expected = (a + (left-x)*scale, b + (top-y)*scale, ow*scale, oh*scale)
        matches = [i for i, actual in enumerate(physical)
                   if all(abs(p-q) <= tolerance for p, q in zip(expected, actual))]
        name = output["name"]
        if len(matches) != 1 or matches[0] in used or not name or name in mapping:
            raise AmbiguousMonitor("Cannot uniquely match KDE layout")
        monitor = monitors[matches[0]]
        if monitor.get_model() in names and monitor.get_model() != name:
            raise AmbiguousMonitor("KDE and XWayland connectors disagree")
        used.add(matches[0])
        mapping[name] = monitor
    return mapping


def kde_layout(display, stream):
    import subprocess
    layout = subprocess.check_output(["/usr/bin/kscreen-doctor", "-j"], timeout=4,
                                     env=dict(os.environ, QT_QPA_PLATFORM="wayland", QT_ACCESSIBILITY="0"))
    outputs = [o for o in json.loads(layout)["outputs"] if o.get("connected") and o.get("enabled")]
    monitors = [display.get_monitor(i) for i in range(display.get_n_monitors())]
    mapping = map_outputs(outputs, monitors)
    # Plasma returns one positionless stream spanning the entire workspace
    # for a combined RemoteDesktop grant on a multi-output session.
    if len(monitors) > 1 and workspace_stream(outputs, stream):
        if any(matches_size(stream, logical_rect(o)[2:]) for o in outputs):
            raise AmbiguousMonitor("Desktop and single display sizes coincide")
        primary = display.get_primary_monitor() or monitors[0]
        geometry = monitors[0].get_geometry()
        for monitor in monitors[1:]:
            geometry = geometry.union(monitor.get_geometry())
        return primary, geometry, monitors
    connector = selected_connector(outputs, stream.get("position"))
    selected = next(o for o in outputs if o["name"] == connector)
    monitor = mapping[connector]
    if not matches_size(stream, logical_rect(selected)[2:]) or monitor.get_model() != connector:
        raise AmbiguousMonitor("Stream and selected connector disagree")
    return monitor, monitor.get_geometry(), [monitor]


def confirm_workspace(Gtk, count, wait, cancelled):
    """A KDE grant can cover several monitors without a source picker."""
    dialog = Gtk.MessageDialog(
        modal=True, message_type=Gtk.MessageType.WARNING, buttons=Gtk.ButtonsType.NONE,
        text=f"Share all {count} displays with Skydive?")
    try:
        dialog.set_title("Slopdive")
        dialog.format_secondary_text(
            "KDE grouped these displays into one desktop. Skydive will see the contents "
            "of every display and can control apps across them. Cancel to keep them private.")
        dialog.add_button("Cancel", Gtk.ResponseType.CANCEL)
        dialog.add_button(f"Share all {count} displays", Gtk.ResponseType.ACCEPT)
        dialog.set_default_response(Gtk.ResponseType.CANCEL)
        choices = []
        dialog.connect("response", lambda _, response: choices.append(response))
        dialog.show_all()
        answered = wait(lambda: cancelled() or bool(choices), 60)
        return answered and choices == [Gtk.ResponseType.ACCEPT] and not cancelled()
    finally:
        dialog.destroy()


def approve_layout(display, Gtk, request, wait, withdrawn, current):
    # Observe changes before asking KScreen. The sole owner of these signal
    # handlers is the short-lived portal process for this one call.
    def changed(*_):
        request.session_closed = True

    for event in ("monitor-added", "monitor-removed"):
        display.connect(event, changed)
    for i in range(display.get_n_monitors()):
        monitor = display.get_monitor(i)
        for event in ("notify::geometry", "notify::scale-factor"):
            monitor.connect(event, changed)

    def cancelled():
        return request.session_closed or request.bus.is_closed() or withdrawn()

    layout = kde_layout(display, request.stream[1])
    count = len(layout[2])
    if cancelled() or not current():
        return None
    if count > 1 and not confirm_workspace(Gtk, count, wait, cancelled):
        return None
    # Drain queued monitor and portal notifications, including during a
    # restored selection. The app has not yet received SELECTED.
    wait(lambda: True, 0)
    return layout if not cancelled() and current() else None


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
    plasma = os.getenv("XDG_SESSION_TYPE") == "wayland" and os.getenv("XDG_CURRENT_DESKTOP") == "KDE"
    approved = None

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
            if plasma:
                monitor, self.geometry, self.monitors = approved
            else:
                monitor = (display.get_monitor_at_point(*position) if position else
                           display.get_primary_monitor() or display.get_monitor(0))
                self.geometry = monitor.get_geometry()
                display.connect("monitor-removed", lambda *_: setattr(request, "session_closed", True))
            self.workarea = monitor.get_workarea()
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
        if plasma:
            import gi
            gi.require_version("Gtk", "3.0")
            gi.require_version("Gdk", "3.0")
            from gi.repository import Gdk, Gtk
            approved = approve_layout(Gdk.Display.get_default(), Gtk, request, wait, withdrawn, current)
            if approved is None:
                emit("DECLINED")
                return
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
