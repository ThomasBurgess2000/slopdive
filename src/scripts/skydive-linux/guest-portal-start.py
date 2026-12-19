"""Embedded in the private GNOME guest startup by guest-seat.py."""


def portal_api(bus, owner, interface, Gio):
    """Query the exact owner. A settings-only portal cannot present a chooser."""
    xml = bus.call_sync(owner, "/org/freedesktop/portal/desktop",
                        "org.freedesktop.DBus.Introspectable", "Introspect",
                        None, None, Gio.DBusCallFlags.NO_AUTO_START, 1200, None).unpack()[0]
    node = Gio.DBusNodeInfo.new_for_xml(xml)
    api = node.lookup_interface(interface)
    if api and all(api.lookup_method(m) for m in ("CreateSession", "SelectSources", "Start")):
        return "ready"
    if interface == "org.freedesktop.impl.portal.ScreenCast" and not api:
        names = {i.name for i in node.interfaces if i.name.startswith("org.freedesktop.impl.portal.")}
        if names == {"org.freedesktop.impl.portal.Settings"}:
            return "settings-only"
    return "missing"


def start_portals(bus, name_on, children, Gio, GLib, *, registry=False):
    from hashlib import sha256
    import os
    from pathlib import Path
    import subprocess
    import time

    backend = "org.freedesktop.impl.portal.desktop.gnome"
    frontend = "org.freedesktop.portal.Desktop"
    binary = Path("/run/skydive-portal/xdg-desktop-portal-gnome")
    expected = "430df04e35ac867db8d46db2fd85cd507b462ae212af3654bc275478bd65762a"

    def note(stage, state, code=0):
        print("GNOME_SEAT portal", stage, state, int(code or 0), flush=True)

    def call(method, args, kind, timeout=2000):
        return bus.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus",
                             "org.freedesktop.DBus", method, GLib.Variant(kind, args),
                             None, Gio.DBusCallFlags.NONE, timeout, None).unpack()[0]

    def activate(name, stage, *, start=True):
        try:
            if not name_on(name):
                if not start:
                    note(stage, "missing")
                    return False
                call("StartServiceByName", (name, 0), "(su)", 12000)
            owner = call("GetNameOwner", (name,), "(s)")
            iface = ("org.freedesktop.impl.portal." if name == backend else "org.freedesktop.portal.") + "ScreenCast"
            state = portal_api(bus, owner, iface, Gio)
            note(stage, state)
            return state == "ready" and call("GetNameOwner", (name,), "(s)") == owner
        except GLib.Error as error:
            note(stage, "activation-error", error.code)
            return False

    def spawn(args, env):
        p = subprocess.Popen(args, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL)
        children.append(p)
        return p

    def private_environment():
        env = dict(os.environ, GSK_RENDERER="cairo")
        if registry:
            # Only the verified chooser and its observer share this bus.
            endpoint = Path("/run/user/1000/skydive-chooser-bus")
            address = "unix:path=" + str(endpoint)
            daemon = spawn(["/usr/bin/dbus-daemon", "--session", "--nofork", "--address=" + address], env)
            until = time.monotonic() + 3
            while daemon.poll() is None and not endpoint.is_socket() and time.monotonic() < until:
                time.sleep(.04)
            if daemon.poll() is not None or not endpoint.is_socket():
                raise OSError("Private accessibility bus failed")
            env = dict(env, AT_SPI_BUS_ADDRESS=address, GTK_A11Y="atspi")
            spawn(["/run/skydive-calculator/usr/libexec/at-spi2-registryd"], env)
        return env

    def permitted_owner(previous):
        if not name_on(backend):
            return previous is None
        owner = call("GetNameOwner", (backend,), "(s)")
        uid = call("GetConnectionUnixUser", (owner,), "(s)")
        pid = call("GetConnectionUnixProcessID", (owner,), "(s)")
        path = Path(f"/proc/{pid}/exe").resolve()
        if uid != os.getuid() or call("GetNameOwner", (backend,), "(s)") != owner:
            return False
        if previous is None:
            return registry and path == Path("/usr/libexec/xdg-desktop-portal-gnome")
        return previous.poll() is None and pid == previous.pid and path == binary

    def launch():
        if not os.access(binary, os.X_OK) or binary.is_symlink() or sha256(binary.read_bytes()).hexdigest() != expected:
            return "unverified"
        if not permitted_owner(None):
            return "already-owned"
        env = private_environment()
        previous = None
        for attempt in range(2):
            if not permitted_owner(previous):
                return "owner-changed"
            proc = spawn([str(binary), '--replace'] if registry else [str(binary)], env)
            deadline = time.monotonic() + 30
            settings_since = None
            while proc.poll() is None and time.monotonic() < deadline:
                if name_on(backend) and call("GetConnectionUnixProcessID", (backend,), "(s)") == proc.pid:
                    owner = call("GetNameOwner", (backend,), "(s)")
                    if call("GetConnectionUnixProcessID", (owner,), "(s)") != proc.pid:
                        return "owner-changed"
                    state = portal_api(bus, owner, "org.freedesktop.impl.portal.ScreenCast", Gio)
                    if state == "ready" and call("GetNameOwner", (backend,), "(s)") == owner:
                        return "bound"
                    if state == "settings-only":
                        settings_since = settings_since or time.monotonic()
                        if time.monotonic() - settings_since >= 2:
                            break
                    else:
                        settings_since = None
                elif settings_since is not None:
                    return "owner-changed"
                time.sleep(.15)
            if proc.poll() is not None:
                return "exited"
            # During handover the old owner can hold Mutter's display
            # connection until it loses its name. Only a verified local
            # settings-only process may be replaced once, before app startup.
            if not registry or attempt or settings_since is None:
                proc.terminate()
                return "not-bound"
            previous = proc
            note("private", "settings-only")
        return "not-bound"

    if registry:
        # Finish the normal GNOME activation before replacing the stock
        # service. A later frontend activation can otherwise start stock
        # after our private process has already tried to take ownership.
        activate(backend, "initial-backend")
        activate(frontend, "initial-frontend")
    bound = False
    try:
        result = launch()
        bound = result == "bound"
        note("private", result)
    except (OSError, GLib.Error) as error:
        note("private", "start-error", getattr(error, "code", getattr(error, "errno", 0)))

    back = activate(backend, "backend", start=not registry)
    front = activate(frontend, "frontend")
    note("desktop", "ready" if back and front and (not registry or bound) else "degraded")
