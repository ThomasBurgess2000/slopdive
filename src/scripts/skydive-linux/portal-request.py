"""Private ScreenCast operations. The standalone entry can only cancel.

The interactive provider imports the same request and session ownership code.
No command-line or pipe message can select a source or approve a request.
"""
from pathlib import Path
import json
import os
import runpy
import select
import sys
import secrets
import time

ROOT = "/org/freedesktop/portal/desktop"
SCREEN = "org.freedesktop.portal.ScreenCast"
REQUEST = "org.freedesktop.portal.Request"
SESSION = "org.freedesktop.portal.Session"


def wait_for(predicate, seconds):
    from gi.repository import GLib
    end = time.monotonic() + seconds
    context = GLib.MainContext.default()
    while True:
        for _ in range(40):
            if not context.iteration(False):
                break
        if predicate():
            return True
        if time.monotonic() >= end:
            return False
        time.sleep(.04)


def visible_window(backend_pid):
    """Only top-level roles and visibility of this portal process. No text."""
    from gi.repository import Atspi, GLib
    root = Atspi.get_desktop(0)
    if root is None:
        return None
    try:
        for index in range(root.get_child_count()):
            app = root.get_child_at_index(index)
            if app is None or app.get_process_id() != backend_pid:
                continue
            for i in range(app.get_child_count()):
                window = app.get_child_at_index(i)
                if window is None or window.get_role() not in (
                        Atspi.Role.DIALOG, Atspi.Role.FRAME, Atspi.Role.WINDOW, Atspi.Role.ALERT):
                    continue
                states = window.get_state_set()
                if states.contains(Atspi.StateType.VISIBLE) and (
                        states.contains(Atspi.StateType.SHOWING) or states.contains(Atspi.StateType.ACTIVE)):
                    return True
            return False
    except GLib.Error:
        return None
    return None


def withdrawn():
    if not select.select([0], [], [], 0)[0]:
        return False
    if os.read(0, 1):
        raise RuntimeError("unexpected permission input")
    return True


class ScreenCastRequest:
    restoring = False
    def __init__(self, bus, owner, emit, blocked):
        from gi.repository import Gio, GLib
        self.bus, self.owner, self.emit, self.blocked = bus, owner, emit, blocked
        self.sender = bus.get_unique_name()[1:].replace(".", "_")
        self.session = self.handle = None
        self.responses = {}
        self.session_closed = False
        self.listeners = []
        self.Gio, self.GLib = Gio, GLib

    def call(self, path, interface, method, args=None):
        # Pin all calls to the same portal instance on the same connection.
        return self.bus.call_sync(self.owner, path, interface, method, args, None,
                                  self.Gio.DBusCallFlags.NO_AUTO_START, 1600, None)

    def exported(self, path, interface):
        try:
            xml = self.call(path, "org.freedesktop.DBus.Introspectable", "Introspect").unpack()[0]
        except self.GLib.Error as exc:
            if self.Gio.DBusError.get_remote_error(exc) in (
                    "org.freedesktop.DBus.Error.UnknownObject", "org.freedesktop.DBus.Error.UnknownMethod"):
                return False
            raise
        return self.Gio.DBusNodeInfo.new_for_xml(xml).lookup_interface(interface) is not None

    def listen(self, path, interface, event, callback):
        self.listeners.append(self.bus.signal_subscribe(
            self.owner, interface, event, path, None, self.Gio.DBusSignalFlags.NONE,
            lambda _conn, _sender, _obj, _iface, _event, args: callback(args)))

    def start_result(self, args):
        # The cancellation diagnostic never consumes a stream or grant.
        pass

    def request(self, method, signature, prefix, options):
        if withdrawn():
            raise self.blocked("request-withdrawn")
        variant = self.GLib.Variant
        token = "probe_" + secrets.token_hex(10)
        path = f"{ROOT}/request/{self.sender}/{token}"

        def on_response(args):
            if method in self.responses or args.get_type_string() != "(ua{sv})":
                self.session_closed = True
                return
            code = args.get_child_value(0).get_uint32()
            self.responses[method] = code
            if method == "Start" and code == 0:
                self.start_result(args.get_child_value(1))
            if method == "CreateSession" and code == 0:
                self.session = args.get_child_value(1).unpack().get("session_handle")

        self.listen(path, REQUEST, "Response", on_response)
        self.handle = path
        args = variant(signature, (*prefix, dict(options, handle_token=variant("s", token))))
        result = self.call(ROOT, SCREEN, method, args)
        if result.unpack()[0] != path:
            raise self.blocked("request-handle-mismatch")
        if method == "Start":
            return
        if not wait_for(lambda: method in self.responses, 2.5):
            raise self.blocked(method + "-timeout")
        self.handle = None
        if self.responses[method] != 0:
            raise self.blocked(method + "-declined")

    def selection_options(self):
        variant = self.GLib.Variant
        return {
            "types": variant("u", 1), "multiple": variant("b", False), "persist_mode": variant("u", 0),
        }

    def begin(self):
        variant = self.GLib.Variant
        token = "session_" + secrets.token_hex(10)
        expected = f"{ROOT}/session/{self.sender}/{token}"
        self.listen(expected, SESSION, "Closed", lambda _: setattr(self, "session_closed", True))
        self.request("CreateSession", "(a{sv})", (), {"session_handle_token": variant("s", token)})
        if self.session != expected or not self.exported(expected, SESSION):
            self.session = None
            raise self.blocked("native-session-unverified")
        self.emit("SESSION_CREATED", exported=True)
        self.request("SelectSources", "(oa{sv})", (self.session,), self.selection_options())
        self.emit("SOURCES", monitorOnly=True)
        self.request("Start", "(osa{sv})", (self.session, ""), {})
        wait_for(lambda: True, 0)
        if self.restoring and ("Start" in self.responses or not self.exported(self.handle, REQUEST)):
            return
        if "Start" in self.responses or self.session_closed or not self.exported(self.handle, REQUEST):
            raise self.blocked("start-not-pending")
        self.emit("REQUEST_PENDING", exported=True)

    def cancel(self):
        wait_for(lambda: True, 0)
        if "Start" in self.responses or self.session_closed:
            raise self.blocked("start-resolved-before-cancel")
        self.call(self.handle, REQUEST, "Close")
        if not wait_for(lambda: not self.exported(self.handle, REQUEST), 1.5):
            raise self.blocked("request-still-exported")
        self.handle = None
        self.emit("REQUEST_CLOSED", closeReturned=True, removed=True)

    def finish(self):
        try:
            if self.handle is not None and self.exported(self.handle, REQUEST):
                self.call(self.handle, REQUEST, "Close")
        finally:
            try:
                if self.session is not None:
                    explicit = self.exported(self.session, SESSION)
                    if explicit:
                        self.call(self.session, SESSION, "Close")
                    if not wait_for(lambda: not self.exported(self.session, SESSION), 1.5):
                        raise self.blocked("session-still-exported")
                    wait_for(lambda: self.session_closed, .15)
                    self.emit("SESSION_CLOSED", closeCalled=explicit, removed=True,
                              closedSignal=self.session_closed)
            finally:
                for subscription in self.listeners:
                    self.bus.signal_unsubscribe(subscription)


def cancel_only(bus, owner, backend_pid, still_private, emit, blocked):
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
    if Path(__file__) != Path("/fixture/skydive-linux/portal-request.py") or not still_private():
        raise blocked("chooser-scope")
    Atspi.init()
    Atspi.set_timeout(250, 550)
    request = ScreenCastRequest(bus, owner, emit, blocked)
    try:
        baseline = visible_window(backend_pid)
        if baseline is True:
            raise blocked("preexisting-portal-window")
        request.begin()
        seen = wait_for(lambda: "Start" in request.responses or request.session_closed or
                        visible_window(backend_pid) is True, 2.2)
        if seen:
            # Exclude transient unmapped startup surfaces. Require a stable
            # visible top-level while the same request is still outstanding.
            wait_for(lambda: "Start" in request.responses or request.session_closed, .45)
            seen = visible_window(backend_pid) is True
        if "Start" in request.responses or request.session_closed or not still_private():
            raise blocked("request-interrupted")
        emit("CHOOSER", visible=seen, backendMatched=seen)
        if not wait_for(lambda: withdrawn() or "Start" in request.responses or request.session_closed, 2):
            raise blocked("withdrawal-timeout")
        request.cancel()
        gone = seen and wait_for(lambda: visible_window(backend_pid) is False, 1.3)
        wait_for(lambda: "Start" in request.responses, .15)
        response = {None: "none", 1: "cancelled", 2: "failed"}.get(request.responses.get("Start"))
        if response is None:
            raise blocked("unexpected-start-result")
        emit("CANCELLED", byCaller=True, startResponse=response, windowGone=gone)
    finally:
        try:
            request.finish()
            if request.responses.get("Start") == 0:
                raise blocked("unexpected-start-success")
        finally:
            Atspi.exit()


def run_private(operation=cancel_only):
    from gi.repository import Gio, GLib
    fixture = Path("/fixture/skydive-linux")
    if Path(__file__) != fixture / "portal-request.py":
        raise RuntimeError("not a private request")
    runtime = runpy.run_path(str(fixture / "virtual-desktop.py"))
    address = runtime["require_private"](running=True)
    flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION
    bus = Gio.DBusConnection.new_for_address_sync(address, flags, None, None)
    bus.set_exit_on_close(False)

    def lookup(method, name):
        return bus.call_sync(runtime["BUS"], "/org/freedesktop/DBus", runtime["BUS"], method,
                             GLib.Variant("(s)", (name,)), None,
                             Gio.DBusCallFlags.NO_AUTO_START, 1200, None).unpack()[0]

    def emit(stage, **data):
        print(json.dumps([stage, data], separators=(",", ":")), flush=True)

    try:
        owner = lookup("GetNameOwner", runtime["FRONTEND"])
        backend_pid = lookup("GetConnectionUnixProcessID", runtime["BACKEND"])
        compositor = lookup("GetConnectionUnixProcessID", runtime["DISPLAY"])

        def same_desktop():
            return (Path(f"/proc/{backend_pid}/exe").resolve() == fixture / "xdg-desktop-portal-gnome"
                    and Path(f"/proc/{compositor}/exe").resolve() == Path("/usr/bin/mutter")
                    and lookup("GetNameOwner", runtime["FRONTEND"]) == owner
                    and lookup("GetConnectionUnixProcessID", runtime["BACKEND"]) == backend_pid
                    and all(lookup("GetConnectionUnixProcessID", n) == compositor for n in runtime["MUTTER"]))

        operation(bus, owner, backend_pid, same_desktop, emit, runtime["Blocked"])
    finally:
        if not bus.is_closed():
            bus.close_sync(None)


if __name__ == "__main__":
    try:
        run_private()
    except Exception:
        sys.exit(1)
