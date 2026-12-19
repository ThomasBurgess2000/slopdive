"""Only run by --virtual-desktop in its own Bubblewrap namespace and bus."""
import json
import os
from pathlib import Path
import runpy
import signal
import subprocess
import sys
import tempfile
import time

FIXTURE = Path("/fixture/skydive-linux")
RUNTIME = Path("/fixture-home/runtime")
BUS = "org.freedesktop.DBus"
BACKEND = "org.freedesktop.impl.portal.desktop.gnome"
FRONTEND = "org.freedesktop.portal.Desktop"
DISPLAY = "org.gnome.Mutter.DisplayConfig"
MUTTER = (DISPLAY, "org.gnome.Mutter.ScreenCast", "org.gnome.Mutter.RemoteDesktop")


class Blocked(Exception):
    pass


def emit(event, **record):
    print("CONDUX_DESKTOP_" + event, json.dumps(record, separators=(",", ":")), flush=True)


def require_private(*, running=False):
    if Path(__file__) != FIXTURE / "virtual-desktop.py":
        raise Blocked("outside-fixture")
    address = runpy.run_path(str(FIXTURE / "portal-watch.py"))["private_address"]()
    mounts = Path("/proc/self/mountinfo").read_text().splitlines()
    for directory in ("/tmp", "/fixture-home"):
        if not any(line.split()[4] == directory and " - tmpfs " in line for line in mounts):
            raise Blocked("missing-private-mount")
    if any(Path(path).exists() for path in ("/dev/dri", "/dev/snd", "/dev/input", "/dev/video0",
                                          "/run/user", "/run/dbus", "/home", "/sys/class")):
        raise Blocked("unexpected-host-resource")
    if "DISPLAY" in os.environ or "DBUS_SYSTEM_BUS_ADDRESS" in os.environ:
        raise Blocked("unexpected-display-or-bus")
    if os.environ.get("WAYLAND_DISPLAY") != "wayland-0" or os.environ.get("XDG_RUNTIME_DIR") != str(RUNTIME):
        raise Blocked("unexpected-runtime-path")
    if running:
        if not all((RUNTIME / name).is_socket() for name in ("pipewire-0", "wayland-0")):
            raise Blocked("desktop-sockets-unavailable")
        return address
    # dbus-run-session may have created its activation directory in the new
    # tmpfs before this process starts. No preexisting display or media socket.
    for entry in RUNTIME.iterdir():
        if entry.name != "dbus-1" or not entry.is_dir() or entry.is_symlink():
            raise Blocked("unexpected-private-runtime-entry")
    return address


def wait_for(condition, service, seconds=6):
    deadline = time.monotonic() + seconds
    while not condition():
        if time.monotonic() >= deadline:
            raise Blocked(service + "-timeout")
        time.sleep(.08)


def classify(data):
    # Keep stderr inside tmpfs. Only fixed failure categories leave the namespace.
    for token, reason in [
        (b"unknown option", "unsupported-option"),
        (b"failed to initialize seat", "seat-unavailable"),
        (b"failed to create udev", "udev-unavailable"),
        (b"failed to open device", "device-unavailable"),
        (b"no gpus found", "no-gpu"),
        (b"failed to create renderer", "renderer-unavailable"),
        (b"failed to add virtual monitor", "virtual-monitor-unavailable"),
        (b"failed to initialize gtk", "gtk-unavailable"),
        (b"failed to open display", "display-unavailable"),
        (b"failed to connect to system bus", "system-bus-unavailable"),
        (b"could not connect: no such file", "required-socket-unavailable"),
        (b"egl_not_initialized", "egl-unavailable"),
        (b"failed to create backend", "backend-unavailable"),
        (b"permission denied", "access-denied"),
    ]:
        if token in data.lower():
            return reason
    return "exited"


def run():
    from gi.repository import Gio, GLib
    address = require_private()
    cancel_chooser = sys.argv[1:2] == ["--cancel-chooser"]
    host = sys.argv[2:] if cancel_chooser else sys.argv[1:]
    binary = FIXTURE / "xdg-desktop-portal-gnome"
    private_portal = binary.is_file()
    if cancel_chooser and not private_portal:
        raise Blocked("missing-private-portal")
    if "--no-sandbox" not in host and (cancel_chooser or (FIXTURE / "portal-request.py").exists()):
        raise Blocked("unexpected-permission-helper")
    if host[:5] != ["/usr/bin/python3", "-B", str(FIXTURE / "supervise.py"), "host", "/usr/lib/chatgpt/ChatGPT"]:
        raise Blocked("unexpected-host")
    flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION
    bus = Gio.DBusConnection.new_for_address_sync(address, flags, None, None)
    bus.set_exit_on_close(False)
    children = []

    def query(name, obj, interface, method, args=None, timeout=1800):
        return bus.call_sync(name, obj, interface, method, args, None,
                             Gio.DBusCallFlags.NO_AUTO_START, timeout, None).unpack()

    def daemon(method, name):
        return query(BUS, "/org/freedesktop/DBus", BUS, method, GLib.Variant("(s)", (name,)))[0]

    def owned(name):
        return daemon("NameHasOwner", name)

    def alive():
        for name, proc, log in children:
            status = proc.poll()
            if status is not None:
                # A fatal process signal is stronger evidence than an earlier
                # non-fatal startup warning in the same log.
                if status < 0:
                    raise Blocked(name + "-signal-" + str(-status))
                log.seek(0)
                raise Blocked(name + "-" + classify(log.read(65536)))
        return True

    def start(name, command):
        log = tempfile.TemporaryFile(dir="/tmp")
        proc = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=log)
        children.append((name, proc, log))
        return proc

    def verify_monitor():
        # Check actual compositor state. Do not export names, serials or modes.
        _, outputs, logical, _ = query(DISPLAY, "/org/gnome/Mutter/DisplayConfig", DISPLAY, "GetCurrentState")
        return (len(outputs) == len(logical) == 1 and
                any(tuple(mode[1:3]) == (1280, 720) and mode[-1].get("is-current") is True
                    for mode in outputs[0][1]))

    def wait_portal(name, prefix):
        # Owning a bus name precedes asynchronous registration of interfaces.
        previous = None

        def exported():
            nonlocal previous
            alive()
            xml = query(name, "/org/freedesktop/portal/desktop",
                        "org.freedesktop.DBus.Introspectable", "Introspect")[0]
            node = Gio.DBusNodeInfo.new_for_xml(xml)
            current = {key: node.lookup_interface(prefix + suffix) is not None
                       for key, suffix in (("screenCast", "ScreenCast"), ("remoteDesktop", "RemoteDesktop"))}
            if current != previous:
                emit("INTERFACES", layer=stage, **current)
                previous = current
            return all(current.values())
        wait_for(exported, stage)

    def ensure_portal(name):
        if not owned(name):
            query(BUS, "/org/freedesktop/DBus", BUS, "StartServiceByName",
                  GLib.Variant("(su)", (name, 0)), timeout=6000)
        if not owned(name):
            raise Blocked("portal-owner-missing")

    stage = "isolation"
    try:
        emit("ISOLATED", privateBus=True, privateHome=True, softwareOnly=True)
        stage = "pipewire"
        start(stage, ["/usr/bin/pipewire"])
        wait_for(lambda: alive() and (RUNTIME / "pipewire-0").is_socket(), stage)
        core = subprocess.run(["/usr/bin/pw-cli", "info", "0"], stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=3)
        if core.returncode or b"PipeWire:Interface:Core" not in core.stdout:
            raise Blocked("core-unconfirmed")
        emit("PIPEWIRE", core=True)

        stage = "mutter"
        compositor = start(stage, ["/usr/bin/mutter", "--wayland", "--headless", "--no-x11",
                                   "--sm-disable", "--virtual-monitor=1280x720", "--wayland-display=wayland-0"])
        wait_for(lambda: alive() and (RUNTIME / "wayland-0").is_socket() and owned(DISPLAY), stage)
        wait_for(lambda: alive() and verify_monitor(), "monitor")
        emit("MONITOR", virtual=True, oneOutput=True)
        stage = "mutter-interfaces"
        wait_for(lambda: alive() and all(owned(name) for name in MUTTER), stage)
        if not all(daemon("GetConnectionUnixProcessID", name) == compositor.pid for name in MUTTER):
            raise Blocked("unexpected-compositor-owner")
        stage = "gnome-portal"
        if private_portal:
            # Only the pinned, read-only staged copy may own the backend.
            # Track its process directly so a restart cannot hide a crash.
            if owned(BACKEND):
                raise Blocked("backend-already-running")
            backend = start(stage, [str(binary)])
            wait_for(lambda: alive() and owned(BACKEND), stage)
            if (daemon("GetConnectionUnixProcessID", BACKEND) != backend.pid or
                    Path(f"/proc/{backend.pid}/exe").resolve() != binary):
                raise Blocked("unexpected-portal-owner")
            emit("BACKEND_BOUND", privateCopy=True)
        else:
            ensure_portal(BACKEND)
        wait_portal(BACKEND, "org.freedesktop.impl.portal.")
        stage = "desktop-portal"
        ensure_portal(FRONTEND)
        wait_portal(FRONTEND, "org.freedesktop.portal.")
        alive()
        emit("READY", gnomeBackend=True, screenCast=True, remoteDesktop=True)
        stage = "host"
        if subprocess.run(host, stdin=subprocess.DEVNULL, timeout=20).returncode:
            raise Blocked("host-exit")
        alive()
        if not all(owned(name) for name in (*MUTTER, BACKEND, FRONTEND)) or not verify_monitor():
            raise Blocked("desktop-lost")
        if cancel_chooser:
            # Independent OS-level operation after the signed-out host and
            # every descendant have exited. No launch or account RPC can call it.
            stage = "chooser"
            owner = daemon("GetNameOwner", FRONTEND)
            backend_pid = daemon("GetConnectionUnixProcessID", BACKEND)

            def ownership():
                return dict(compositor=all(owned(name) and
                            daemon("GetConnectionUnixProcessID", name) == compositor.pid for name in MUTTER),
                            frontend=owned(FRONTEND) and daemon("GetNameOwner", FRONTEND) == owner,
                            backend=owned(BACKEND) and daemon("GetConnectionUnixProcessID", BACKEND) == backend_pid)

            def still_private():
                return alive() and all(ownership().values()) and verify_monitor()

            if not still_private():
                raise Blocked("desktop-lost-before-cancel")
            # Exercise the same native request owner as the guarded companion
            # after Codex exits. It has no authentication or host RPC.
            check = [str(FIXTURE / "node"), str(FIXTURE / "test-portal-cancel.cjs"),
                     "--condux-skydive-fixture"]
            driver = subprocess.run(check, stdin=subprocess.DEVNULL, timeout=16)
            time.sleep(.5)
            emit("OWNERS", **ownership())
            emit("BACKEND_STATUS", exitCode=backend.poll())
            if not still_private():
                raise Blocked("desktop-lost-during-cancel")
            # A name alone does not establish a responsive backend.
            wait_portal(BACKEND, "org.freedesktop.impl.portal.")
            if not still_private():
                raise Blocked("backend-replaced")
            emit("HEALTH", sameProcess=True, responsive=True)
            if driver.returncode:
                raise Blocked("permission-lifecycle-failed")
    except GLib.Error as exc:
        raise Blocked(stage + "-dbus-error-" + str(exc.code)) from None
    except subprocess.TimeoutExpired:
        raise Blocked(stage + "-timeout") from None
    finally:
        clean = True
        abnormal = False
        for name, proc, log in reversed(children):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    clean = False
                    proc.kill()
                    proc.wait()
                if private_portal and name == "gnome-portal" and proc.returncode not in (0, -signal.SIGTERM):
                    abnormal = True
            elif private_portal and name == "gnome-portal":
                abnormal = True
            log.close()
        if not bus.is_closed():
            bus.close_sync(None)
        if private_portal:
            emit("BACKEND_REAPED", clean=not abnormal and any(name == "gnome-portal" for name, _, _ in children))
        emit("STOPPED", processesReaped=all(p.poll() is not None for _, p, _ in children),
             forced=not clean)
        if not clean:
            raise Blocked("slow-child-exit")
        if abnormal and sys.exc_info()[0] is None:
            raise Blocked("abnormal-backend-shutdown")


if __name__ == "__main__":
    try:
        run()
    except Blocked as error:
        emit("BLOCKED", reason=str(error))
        sys.exit(1)
    except Exception as error:
        emit("BLOCKED", reason=type(error).__name__)
        sys.exit(1)
