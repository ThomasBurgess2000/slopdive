"""Guest desktop permission owner. Only voice boots use RemoteDesktop."""
from pathlib import Path
import os
import runpy
import stat
import sys
import tempfile

HERE = Path(__file__).resolve().parent
base = runpy.run_path(str(HERE / "portal-request.py"))
wait_for = base["wait_for"]
withdrawn = base["withdrawn"]
visible_window = base["visible_window"]


def monitor_selected(result, glib, persistent=False):
    """Inspect only typed selection metadata, never export node IDs."""
    if result.get_type_string() != "a{sv}" or (not persistent and result.lookup_value("restore_token", None) is not None):
        return False
    streams = result.lookup_value("streams", glib.VariantType.new("a(ua{sv})"))
    if streams is None or streams.n_children() != 1:
        return False
    stream = streams.get_child_value(0)
    node = stream.get_child_value(0).get_uint32()
    source = stream.get_child_value(1).lookup_value("source_type", glib.VariantType.new("u"))
    return 0 < node < 0xffffffff and source is not None and source.get_uint32() == 1


def take_token(path):
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
            info = os.fstat(f.fileno())
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid()
                    or info.st_mode & 0o077 or not 0 < info.st_size <= 4096):
                return
            token = f.read(4097).decode()
        path.unlink()
        if token.isprintable() and len(token) <= 4096:
            return token
    except (OSError, UnicodeError):
        return


def store_token(path, token):
    if not token or not token.isprintable() or len(token.encode()) > 4096:
        return
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
            f.write(token.encode())
        os.replace(f.name, path)
    except OSError:
        return


class MonitorRequest(base["ScreenCastRequest"]):
    presented = False
    selected = False
    saved = None
    replacement = None

    def selection_options(self):
        opts = super().selection_options()
        if self.saved:
            opts["persist_mode"] = self.GLib.Variant("u", 2)
            token = take_token(self.saved)
            if token:
                opts["restore_token"] = self.GLib.Variant("s", token)
                self.restoring = True
        return opts

    def start_result(self, result):
        # A response arriving before verified presentation or after
        # cancellation, owner change or session closure can never authorize.
        self.selected = False
        if (self.presented or self.restoring) and not self.session_closed and not withdrawn():
            self.selected = monitor_selected(result, self.GLib, self.saved is not None)
            if self.saved and self.selected:
                replacement = result.lookup_value("restore_token", self.GLib.VariantType.new("s"))
                self.replacement = replacement.get_string() if replacement else None


def user_selection(bus, owner, backend_pid, same_desktop, emit, blocked):
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi, Gio
    if not same_desktop() or withdrawn():
        raise blocked("private-desktop-required")
    persistent = sys.argv[1:] == ["--guest-persistent"] and os.getuid() == 1000
    desktop = None
    if persistent and "skydive_voice" in Path("/proc/cmdline").read_text().split():
        desktop = runpy.run_path(str(HERE / "guest-desktop.py"))
    factory = desktop["remote_request"](base) if desktop else MonitorRequest
    request = factory(bus, owner, emit, blocked)
    if persistent:
        interface = desktop["REMOTE"] if desktop else base["SCREEN"]
        version = request.call(base["ROOT"], "org.freedesktop.DBus.Properties", "Get",
                               request.GLib.Variant("(ss)", (interface, "version"))).unpack()[0]
        if desktop and version >= 2:
            request.saved = Path("/home/trial/.skydive-remote-display")
            request.restore_token = take_token(request.saved)
        elif not desktop and version >= 4:
            request.saved = Path("/home/trial/.skydive-display")
    display = "org.gnome.Mutter.DisplayConfig"
    display_path = "/org/gnome/Mutter/DisplayConfig"

    def monitor_serial():
        state = bus.call_sync(display, display_path, display, "GetCurrentState", None, None,
                              Gio.DBusCallFlags.NO_AUTO_START, 1200, None)
        if state.get_child_value(1).n_children() != 1 or state.get_child_value(2).n_children() != 1:
            raise blocked("single-private-monitor-required")
        return state.get_child_value(0).get_uint32()

    changed = bus.signal_subscribe(display, display, "MonitorsChanged",
                                   display_path, None, Gio.DBusSignalFlags.NONE,
                                   lambda *_: setattr(request, "session_closed", True))
    serial = monitor_serial()

    def invalid():
        return request.session_closed or bus.is_closed() or withdrawn()

    def terminal():
        return invalid() or "Start" in request.responses

    def live():
        return (not invalid() and same_desktop() and monitor_serial() == serial and
                request.exported(request.session, base["SESSION"]))

    Atspi.init()
    Atspi.set_timeout(250, 550)
    try:
        if visible_window(backend_pid) is True:
            raise blocked("existing-portal-dialog")
        request.begin()
        # Only the backend's own top-level visibility is used for consent.
        seen = wait_for(lambda: terminal() or visible_window(backend_pid) is True, 5)
        if not seen or not live():
            return
        if not terminal() and request.exported(request.handle, base["REQUEST"]):
            request.presented = True
            emit("PRESENTED")
            if not wait_for(terminal, 90):
                return
        elif not request.restoring or not wait_for(terminal, 2):
            return
        code = request.responses.get("Start")
        if code == 1:
            emit("DECLINED")
            return
        if code != 0 or invalid() or not request.selected or not live():
            return
        request.handle = None
        # Confirm that the system dialog actually departed before publishing.
        if request.presented and not wait_for(lambda: invalid() or visible_window(backend_pid) is False, 2):
            return
        if not live():
            return
        if not request.presented:
            if not request.restoring or not request.replacement:
                return
            emit("RESTORED")
        if request.saved:
            store_token(request.saved, request.replacement)
        emit("SELECTED")
        if desktop:
            # The initial verified layout is pinned by MonitorsChanged.
            # Querying the compositor on every heartbeat could revoke an
            # otherwise valid stream whenever the guest was busy drawing.
            desktop["desktop_loop"](request, lambda: same_desktop() and
                                    request.exported(request.session, base["SESSION"]), emit)
            return
        # Recheck the unique owner and exported session even if the service
        # disappears without sending a Closed signal. The parent also watches
        # service and login loss and can withdraw at any point.
        while not wait_for(invalid, .75):
            if not live():
                break
            emit("CURRENT")
    except Exception as error:
        if desktop:
            tb = error.__traceback__
            while tb.tb_next:
                tb = tb.tb_next
            emit("DESKTOP_ERROR", reason=type(error).__name__, line=tb.tb_lineno,
                 component=Path(tb.tb_frame.f_code.co_filename).name)
        raise
    finally:
        try:
            emit("REVOKED")
        finally:
            try:
                request.finish()
            finally:
                bus.signal_unsubscribe(changed)
                Atspi.exit()


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--guest-persistent"] and HERE == Path("/opt/check/src/scripts/skydive-linux"):
            runpy.run_path(str(HERE / "guest-portal.py"))["serve"](user_selection)
        elif sys.argv[1:] or HERE != Path("/fixture/skydive-linux"):
            raise RuntimeError("private fixture required")
        else:
            base["run_private"](user_selection)
    except Exception:
        sys.exit(1)
