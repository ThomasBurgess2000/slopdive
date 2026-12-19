"""Non-activating desktop portal discovery on the disposable bus only."""
import json
import os
import re
import stat
import sys
from pathlib import Path


REVISION = Path("/run/condux-guest-revision")


def observer_network(devices, mounts, *, observing, uid, revision, boot):
    if revision is None:
        return devices == ["lo"]
    # Only the online launcher binds this file from its read-only guest kit.
    # The observer gets neither a session client nor permission to capture.
    # virtual-desktop.py and the chooser import private_address(). Their
    # default remains loopback-only even if a marker is present.
    if (not observing or uid != 1000 or len(devices) != 2 or devices.count("lo") != 1
            or not all(re.fullmatch(r"[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,14}", name) for name in devices)):
        return False
    rows = [line for line in mounts if line.split()[4] == str(REVISION)]
    if (len(rows) != 1 or "ro" not in rows[0].split()[5].split(",")
            or " - iso9660 " not in rows[0]):
        return False
    return bool(re.fullmatch("[0-9a-f]{40}", revision) and
                boot.count("skydive_visible") == boot.count("skydive_online") == 1 and
                boot.count("skydive_persistent") <= 1 and
                not any(w.startswith(("skydive_visible=", "skydive_online=", "skydive_persistent=")) for w in boot) and
                "kit_revision" not in boot and
                [word for word in boot if word.startswith("kit_revision=")] == ["kit_revision=" + revision])


def private_address(*, observing=False):
    # Only a single Unix address on the existing dbus-run-session bus. Never
    # fall back to the login session, system bus, autolaunch or X11 discovery.
    address = os.environ.get("DBUS_SESSION_BUS_ADDRESS", "")
    if (__file__ != "/fixture/skydive-linux/portal-watch.py"
            or os.environ.get("HOME") != "/fixture-home"
            or os.environ.get("XDG_RUNTIME_DIR") != "/fixture-home/runtime"
            or not re.fullmatch(r"unix:(?:path|abstract)=/tmp/dbus-[A-Za-z0-9]+(?:,guid=[0-9a-f]+)?", address)):
        raise RuntimeError("private address required")
    with open("/proc/sys/kernel/hostname", encoding="ascii") as f:
        if f.read().strip() != "skydive-fixture":
            raise RuntimeError("private hostname required")
    with open("/proc/self/mountinfo", encoding="utf-8") as f:
        mounts = f.readlines()
        if not any(line.split()[4] == "/tmp" and " - tmpfs " in line for line in mounts):
            raise RuntimeError("private bus directory required")
    with open("/proc/net/dev", encoding="ascii") as f:
        devices = [line.split(":")[0].strip() for line in f if ":" in line]
    revision, boot = None, []
    if REVISION.exists():
        if not observing or not re.fullmatch(r"unix:path=/tmp/dbus-[A-Za-z0-9]+", address):
            raise RuntimeError("private observer required")
        bus = Path(address.removeprefix("unix:path=")).lstat()
        if not stat.S_ISSOCK(bus.st_mode) or bus.st_uid != os.getuid():
            raise RuntimeError("private bus socket required")
        revision = REVISION.read_text(encoding="ascii").strip()
        boot = Path("/proc/cmdline").read_text(encoding="ascii").split()
    if not observer_network(devices, mounts, observing=observing, uid=os.getuid(),
                            revision=revision, boot=boot):
        raise RuntimeError("isolated network required")
    return address


def emit(**values):
    print(json.dumps(values, separators=(",", ":")), flush=True)


def watch(address, runtime="/fixture-home/runtime"):
    from gi.repository import Gio, GLib

    bus_name = "org.freedesktop.DBus"
    portal = "org.freedesktop.portal.Desktop"
    path = "/org/freedesktop/portal/desktop"
    screen = "org.freedesktop.portal.ScreenCast"
    remote = "org.freedesktop.portal.RemoteDesktop"
    connection = Gio.DBusConnection.new_for_address_sync(
        address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
        Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
    connection.set_exit_on_close(False)
    loop = GLib.MainLoop()

    def read(destination, obj, interface, name, args, reply):
        return connection.call_sync(destination, obj, interface, name, args,
                                    GLib.VariantType.new(reply), Gio.DBusCallFlags.NO_AUTO_START,
                                    1500, None).unpack()[0]

    def dbus(method, name, reply):
        return read(bus_name, "/org/freedesktop/DBus", bus_name, method,
                    GLib.Variant("(s)", (name,)), reply)

    def owned(name):
        return dbus("NameHasOwner", name, "(b)")

    def capabilities(owner):
        xml = read(owner, path, "org.freedesktop.DBus.Introspectable", "Introspect", None, "(s)")
        node = Gio.DBusNodeInfo.new_for_xml(xml)
        count = sum(iface.name.startswith("org.freedesktop.portal.") for iface in node.interfaces)
        if not count:
            raise RuntimeError("No portal interfaces returned")

        def interface_status(interface, property_name, required):
            found = node.lookup_interface(interface)
            if found is None:
                return None
            props = read(owner, path, "org.freedesktop.DBus.Properties", "GetAll",
                         GLib.Variant("(s)", (interface,)), "(a{sv})")
            return dict(version=props.get("version"), types=props.get(property_name),
                        methods=all(found.lookup_method(name) is not None for name in required))

        try:
            socket = stat.S_ISSOCK(os.stat(os.path.join(runtime, "pipewire-0"),
                                          follow_symlinks=False).st_mode)
        except FileNotFoundError:
            socket = False
        return dict(portalInterfaces=count,
                    screenCast=interface_status(screen, "AvailableSourceTypes",
                                                ("SelectSources", "OpenPipeWireRemote")),
                    remoteDesktop=interface_status(remote, "AvailableDeviceTypes",
                                                  ("CreateSession", "SelectDevices", "Start")),
                    pipeWireSocket=socket,
                    mutterScreenCast=owned("org.gnome.Mutter.ScreenCast"),
                    mutterRemoteDesktop=owned("org.gnome.Mutter.RemoteDesktop"))

    reason = "bus-closed"

    def retire(why):
        nonlocal reason
        reason = why
        loop.quit()
        return False

    def discover():
        try:
            if not owned(portal):
                if GLib.get_monotonic_time() >= deadline:
                    return retire("no-owner")
                return True
            owner = dbus("GetNameOwner", portal, "(s)")
            for name in (portal, "org.gnome.Mutter.ScreenCast", "org.gnome.Mutter.RemoteDesktop"):
                connection.signal_subscribe(bus_name, bus_name, "NameOwnerChanged",
                                            "/org/freedesktop/DBus", name, Gio.DBusSignalFlags.NONE,
                                            lambda *_: retire("owner-changed"))
            for interface in (screen, remote):
                connection.signal_subscribe(owner, "org.freedesktop.DBus.Properties",
                                            "PropertiesChanged", path, interface,
                                            Gio.DBusSignalFlags.NONE,
                                            lambda *_: retire("capabilities-changed"))
            report = capabilities(owner)
            if dbus("GetNameOwner", portal, "(s)") != owner:
                return retire("owner-changed")
            emit(event="discovery", **report)
        except Exception:
            return retire("query-failed")
        return False

    connection.connect("closed", lambda *_: retire("bus-closed"))
    GLib.io_add_watch(0, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR,
                      lambda *_: retire("disconnect"))
    deadline = GLib.get_monotonic_time() + 3000000
    GLib.timeout_add(60, discover)
    loop.run()
    if not connection.is_closed():
        connection.close_sync(None)
    emit(event="retired", reason=reason)


if __name__ == "__main__":
    try:
        address = private_address(observing=True)
    except Exception:
        emit(event="retired", reason="scope")
        sys.exit(1)
    try:
        watch(address)
    except Exception:
        emit(event="retired", reason="observer-error")
        sys.exit(1)
