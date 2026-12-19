#!/usr/bin/python3 -IB
"""Host microphone choice for the private Codex-Linux voice window."""
from pathlib import Path
import argparse
import ctypes
import fcntl
import hashlib
import json
import os
import re
import runpy
import signal
import socket
import stat
import subprocess as sp
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
GUEST = runpy.run_path(str(HERE / "guest-command.py"))
RELEASE = None  # Pinned by the voice installer.

# No continuous screen observer. The VM app emits two fixed milestones
# on the existing private guest path. Watch that one process lifetime.
WATCH = r"""
from pathlib import Path
import ctypes, os, re, select, stat, sys, time
phase, identity = sys.argv[1:]
runtime = Path('/run/user/1000')
def active(f):
    try:
        if not re.fullmatch(r'skydive-start-[1-9][0-9]*', f.name):return False
        st=f.lstat()
        p=Path('/proc')/f.name.split('-')[-1]
        args=(p/'cmdline').read_bytes().split(b'\0')
        return (stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid()==1000 and
                not st.st_mode & 0o077 and st.st_size<1024*1024 and f.resolve()==f and
                (p/'exe').resolve()==Path('/usr/local/bin/node').resolve() and
                b'--guest-voice' in args and any(a.endswith(b'/run-host.mjs') for a in args))
    except OSError:return False
files=[f for f in runtime.glob('skydive-start-*') if active(f)]
assert len(files)==1
f=files[0]
pid=int(f.name.split('-')[-1])
token=str(pid)+'-'+str(f.stat().st_ino)
owner=os.pidfd_open(pid)
lib=ctypes.CDLL(None)
fd=lib.inotify_init1(os.O_CLOEXEC)
assert fd>=0 and lib.inotify_add_watch(fd,os.fsencode(f),2|8|1024|2048)>=0
end=time.monotonic()+100
while True:
    assert active(f)
    rows=f.read_text().splitlines()
    assert rows and rows[0]=='available'
    events=[s for s in rows if s in ('mic-ready','mic-live','mic-closed','mic-unavailable')]
    live=events[-2:]==['mic-ready','mic-live']
    if phase=='arm':
        assert not live
        print(token+'-'+str(len(rows)))
        break
    start,n=identity.rsplit('-',1)
    assert token==start and len(rows)>=int(n)
    changes=rows[int(n):]
    if phase in ('wait','listen'):
        ended=set(changes).intersection(('mic-closed','mic-unavailable','mic-gesture','mic-context',
            'mic-device','mic-permission','mic-track','mic-worklet','mic-stream','mic-read',
            'mic-cancelled','mic-unsupported','mic-error'))
        if ended and phase=='listen' and not live:
            print('idle')
            break
        assert not ended
        if live and 'mic-live' in changes:
            print(token+'-'+str(len(rows)))
            break
    else:
        assert phase=='hold'
        if not live or changes:
            print('released')
            break
    ready=select.select([fd,owner],[],[],max(0,end-time.monotonic()))[0]
    if not ready and phase in ('listen', 'hold'):
        print('renew')
        break
    assert fd in ready and owner not in ready
    os.read(fd,4096)
"""


def check(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def eligible(nodes):
    choices = {}
    for item in nodes:
        if item.get("type") != "PipeWire:Interface:Node":
            continue
        props = item.get("info", {}).get("props", {})
        name = str(props.get("node.name", ""))
        serial = str(props.get("object.serial", ""))
        if (props.get("media.class") != "Audio/Source" or not serial.isdecimal() or int(serial) < 1 or
                props.get("node.virtual") in (True, "true", 1) or name.endswith(".monitor") or
                not name.startswith(("alsa_input.", "bluez_input."))):
            continue
        label = str(props.get("node.description") or name)
        choices[serial] = re.sub(r"[^\w .()/-]", "", label)[:110]
    return choices


def identities(nodes):
    """PipeWire serials are temporary. Bind reuse to the hardware and endpoint."""
    devices = {d.get("id"): d.get("info", {}).get("props", {}) for d in nodes
               if d.get("type") == "PipeWire:Interface:Device" and d.get("id") is not None}
    labels = eligible(nodes)
    result = {}
    for item in nodes:
        if item.get("type") != "PipeWire:Interface:Node":
            continue
        props = item.get("info", {}).get("props", {})
        serial = str(props.get("object.serial", ""))
        if serial not in labels:
            continue
        device = devices.get(props.get("device.id"), {})
        stable = [props["node.name"]] + [str(device.get(key) or props.get(key) or "")
            for key in ("device.serial", "device.vendor.id", "device.product.id", "api.bluez5.address")]
        key = hashlib.sha256(json.dumps(stable).encode("utf-8")).hexdigest()
        result[serial] = (labels[serial], key)
    return result


def hardware():
    return identities(json.loads(sp.check_output(["/usr/bin/pw-dump"], timeout=4)))


def resolve(items, key):
    matches = [serial for serial, (_, identity) in items.items() if identity == key]
    return matches[0] if len(matches) == 1 else None


def preference_path():
    config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    check(config.is_absolute(), "Expected a host configuration directory")
    return config / "skydive-voice" / "microphone.json"


def remembered():
    path = preference_path()
    try:
        for member in (path.parent, path):
            st = member.lstat()
            if st.st_uid != os.getuid() or st.st_mode & 0o077 or member.is_symlink():
                return None
        if not stat.S_ISREG(st.st_mode) or st.st_size > 512:
            return None
        record = json.loads(path.read_bytes())
        if (isinstance(record, dict) and record.get("version") == 1 and
                re.fullmatch("[a-f0-9]{64}", str(record.get("device", "")))):
            return record["device"]
    except (OSError, ValueError):
        pass
    return None


def remember(key):
    path = preference_path()
    folder = path.parent
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = folder.lstat()
    check(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077,
          "Expected a private Skydive Voice settings directory")
    if key is None:
        path.unlink(missing_ok=True)
        return
    check(re.fullmatch("[a-f0-9]{64}", key), "Unexpected microphone identity")
    with tempfile.NamedTemporaryFile(mode="w", dir=folder, delete=False) as tmp:
        json.dump({"version": 1, "device": key}, tmp)
        tmp.flush()
        os.fsync(tmp.fileno())
    try:
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def choose(items, saved=None, *, settings=False):
    # A native list dialog returns the row and the action together. There
    # is no countdown, automatic acceptance or default permanent grant.
    import gi
    gi.require_version("Gtk", "3.0")
    from gi.repository import Gtk
    current = resolve(items, saved)
    dialog = Gtk.Dialog(title="Skydive microphone")
    dialog.set_default_size(530, -1)
    box = dialog.get_content_area()
    box.set_border_width(20)
    box.set_spacing(12)
    def label(text):
        line = Gtk.Label(label=text, xalign=0)
        line.set_max_width_chars(56)
        line.set_line_wrap(True)
        box.pack_start(line, False, False, 0)
    label("Choose the host microphone for Skydive Voice.")
    if saved and not current:
        label("The saved microphone is missing or ambiguous. Choose a device to continue.")
    devices = Gtk.ListBox()
    devices.set_selection_mode(Gtk.SelectionMode.SINGLE)
    if items:
        view = Gtk.ScrolledWindow()
        view.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        view.set_shadow_type(Gtk.ShadowType.IN)
        view.set_min_content_height(min(5, len(items)) * 44)
        for serial, (description, _) in items.items():
            row = Gtk.ListBoxRow()
            row.serial = serial
            row.set_size_request(-1, 42)
            name = Gtk.Label(label=description, xalign=0)
            name.set_margin_start(12)
            name.set_margin_end(12)
            name.set_line_wrap(True)
            row.add(name)
            devices.add(row)
            if serial == current:
                devices.select_row(row)
        view.add(devices)
        box.pack_start(view, True, True, 0)
    def selection():
        row = devices.get_selected_row()
        return row.serial if row else None
    label("Allow always remembers this microphone across calls and restarts. "
          "Audio starts only when you press Start microphone in guest Codex. Stop ends sharing.")
    if settings:
        label("Reopen Skydive Voice after changing the saved microphone.")
    if saved:
        dialog.add_button("Forget microphone", 3)
    dialog.add_button("Cancel", Gtk.ResponseType.CANCEL)
    once = None if settings else dialog.add_button("Allow once", 1)
    always = dialog.add_button("Allow always", 2)
    always.get_style_context().add_class("suggested-action")
    def refresh(*_):
        selected = selection()
        if once:
            once.set_sensitive(selected is not None)
        always.set_sensitive(bool(selected and resolve(items, items[selected][1]) == selected))
    devices.connect("row-selected", refresh)
    refresh()
    dialog.show_all()
    try:
        answer = dialog.run()
        return answer, selection()
    finally:
        # The bridge may now wait for a guest gesture indefinitely without
        # another GTK event loop. Deliver the destroy request before waiting.
        display = dialog.get_display()
        dialog.destroy()
        display.sync()


def select_physical(*, settings=False):
    items, saved = hardware(), remembered()
    if not settings and saved:
        current = resolve(items, saved)
        if current:
            return current, saved
    check(items or saved, "No eligible hardware microphone. Check the desktop sound settings.")
    action, serial = choose(items, saved, settings=settings)
    if action == 3:
        remember(None)
        return None
    if action not in (1, 2) or serial not in items:
        return None
    key = items[serial][1]
    if action == 2:
        check(resolve(hardware(), key) == serial, "Please reselect the microphone")
        remember(key)
        return serial, key
    if not settings:
        return serial, None


def bind_guest():
    path = GUEST["endpoint"]()
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
        conn.settimeout(2)
        conn.connect(str(path))
        pid, rev = GUEST["identify"](conn, path)
    args=(Path("/proc")/str(pid)/"cmdline").read_bytes().decode().strip("\0").split("\0")
    server = "unix:" + str(path.parent / "audio.sock")
    check("skydive_voice" in GUEST["exactly"](args, "-append").split() and
          GUEST["exactly"](args, "-audiodev") == "pa,id=voice,server="+server+",in.name=speech.monitor,out.name=discard"
          and (path.parent / "audio.sock").is_socket(), "The running guest is not the private voice build")
    return path, pid, rev, server


VIEWER = Path("/usr/bin/remote-viewer")


def viewer_processes(uri):
    matches = []
    for proc in Path("/proc").glob("[0-9]*"):
        try:
            if proc.stat().st_uid != os.getuid() or (proc / "exe").resolve() != VIEWER:
                continue
            args = (proc / "cmdline").read_bytes().split(b"\0")
            if os.fsencode(uri) in args:
                matches.append(proc.name)
        except OSError:
            continue  # A process exited during enumeration.
    return matches


def viewer_window(pid):
    rows = sp.check_output(["/usr/bin/wmctrl", "-lp"], text=True, errors="replace", timeout=3)
    for row in rows.splitlines():
        fields = row.split(None, 4)
        if len(fields) == 5 and fields[2] == pid and fields[4] == "Codex-Linux (1)":
            return fields[0]
    return None


def viewer_environment(directory, server):
    # Keep the same private home, session bus and muted viewer as cold boot.
    env = dict(HOME=str(directory), PATH="/usr/bin:/bin", LANG="C.UTF-8", TMPDIR=str(directory),
               XDG_RUNTIME_DIR=str(directory), XDG_DATA_HOME=str(directory), XDG_CONFIG_HOME=str(directory),
               XDG_CACHE_HOME=str(directory), DBUS_SESSION_BUS_ADDRESS="unix:path=" + str(directory / "no-bus"),
               GSETTINGS_BACKEND="memory", NO_AT_BRIDGE="1", SPICE_DISABLE_GL_SCANOUT="1", PULSE_SERVER=server)
    if os.environ.get("DISPLAY"):
        env.update(DISPLAY=os.environ["DISPLAY"], GDK_BACKEND="x11",
                   XAUTHORITY=os.environ.get("XAUTHORITY") or str(Path.home() / ".Xauthority"))
    else:
        check(os.environ.get("WAYLAND_DISPLAY"), "Open Skydive Voice from your desktop.")
        env["WAYLAND_DISPLAY"] = str(Path(os.environ["XDG_RUNTIME_DIR"]) / os.environ["WAYLAND_DISPLAY"])
    return env


def show_guest(target):
    """A running guest can outlive the window launched by QEMU."""
    path, _, _, server = target
    directory = path.parent
    screen = directory / "qemu/Codex-Linux/spice.sock"
    uri = "spice+unix://" + str(screen)
    lock = os.open(directory / "viewer.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock, "r+b") as owner:
        fcntl.flock(owner, fcntl.LOCK_EX)
        check(bind_guest() == target and screen.resolve() == screen and screen.is_socket() and
              screen.stat().st_uid == os.getuid(), "The private guest display is unavailable.")
        pids = viewer_processes(uri)
        check(len(pids) <= 1, "Multiple viewers are connected to the guest.")
        viewer = None
        if pids:
            pid = pids[0]
        else:
            viewer = sp.Popen([str(VIEWER), "--title=Codex-Linux", "--spice-disable-audio",
                               "--spice-disable-usbredir", uri], cwd=directory,
                              env=viewer_environment(directory, server), stdin=sp.DEVNULL,
                              stdout=sp.DEVNULL, stderr=sp.DEVNULL, start_new_session=True)
            pid = str(viewer.pid)
        if not os.environ.get("DISPLAY"):
            return  # Native Wayland window activation belongs to the compositor.
        deadline = time.monotonic() + 6
        while True:
            window = viewer_window(pid)
            if window:
                check(pid in viewer_processes(uri), "Guest viewer changed during startup.")
                sp.run(["/usr/bin/wmctrl", "-ia", window], check=True, timeout=3)
                return
            check((not viewer or viewer.poll() is None) and time.monotonic() < deadline,
                  "The VM is running, but its viewer did not open. Try Skydive Voice again.")
            time.sleep(.15)


def open_guest():
    # The installed user entry can bring up its own sealed VM. Never
    # replace another running release or restart an existing desktop.
    if RELEASE is None:
        target = bind_guest()
        show_guest(target)
        return target
    check(re.fullmatch("[0-9a-f]{40}", RELEASE), "Invalid voice release")
    launcher = HERE / ("Start-Skydive-" + RELEASE[:12])
    check(launcher.is_file() and launcher.resolve() == launcher and launcher.stat().st_uid == os.getuid()
          and not launcher.stat().st_mode & 0o222, "Unexpected VM launcher")
    existing = list(Path("/dev/shm").glob("guest-boot-*/guest.sock"))
    boot = None
    if not existing:
        boot = sp.Popen([str(launcher)], cwd=HERE, stdin=sp.DEVNULL, stdout=sp.DEVNULL,
                        stderr=sp.DEVNULL, start_new_session=True)
    deadline = time.monotonic() + 25
    while boot and not list(Path("/dev/shm").glob("guest-boot-*/guest.sock")):
        check(boot.poll() is None and time.monotonic() < deadline, "Voice VM did not start")
        time.sleep(.25)
    target = bind_guest()
    check(target[2] == RELEASE, "A different VM build is running. End that guest session first.")
    if boot:
        # Wait for the seat and the app's first startup event. This does
        # not arm a microphone, request a grant, or start a service call.
        ready = r"""
import ctypes,os,select,time
from pathlib import Path
p=Path('/run/user/1000')
lib=ctypes.CDLL(None)
fd=lib.inotify_init1(os.O_CLOEXEC)
assert fd>=0 and lib.inotify_add_watch(fd,os.fsencode(p),8|256)>=0
end=time.monotonic()+95
while not any(f.is_file() and not f.is_symlink() and f.stat().st_size for f in p.glob('skydive-start-*')):
    assert select.select([fd],[],[],max(0,end-time.monotonic()))[0]
    os.read(fd,65536)
"""
        result = GUEST["execute"](["/usr/bin/python3", "-IB", "-c", ready],
                                  readiness=180, seconds=100, expected_revision=RELEASE)
        check(result["exit"] == 0, "Guest Codex is still starting. Try again when it is ready.")
    show_guest(target)
    return target


def child_scope():
    # Do not outlive the one-call consent owner, even on abnormal exit.
    parent = os.getppid()
    if parent <= 1 or ctypes.CDLL(None).prctl(1, signal.SIGTERM, 0, 0, 0) or os.getppid() != parent:
        os._exit(125)


def microphone_command(device):
    check(re.fullmatch("[1-9][0-9]*", device), "Expected a selected device serial")
    return ["/usr/bin/pw-record", "--target="+device, "--rate=48000", "--channels=1", "--format=s16",
            "--latency=20ms", "--properties=node.dont-reconnect=true node.dont-fallback=true node.dont-move=true", "-"]


class PreferenceChanged(Exception):
    """The user changed or forgot the saved device during a wait."""


def require_choice(key):
    if key is not None and key != remembered():
        raise PreferenceChanged


def watch(target, phase, identity="none", *, key=None):
    path, pid, rev, server = target
    require_choice(key)
    check(bind_guest() == target, "Voice guest changed")
    while True:
        result = GUEST["execute"](["/usr/bin/python3", "-IB", "-c", WATCH, phase, identity],
                                  seconds=105, expected_revision=rev, share_idle=phase == "listen",
                                  waiting=(lambda: require_choice(key)) if key is not None else None)
        require_choice(key)
        check(result["qemu"] == pid and result["exit"] == 0 and not result["stderr"],
              "Voice permission ended, timed out, or was unavailable")
        token = result["stdout"].strip()
        # Preserve the cursor during a quiet renewal. An activation arriving
        # before the next inotify registration must still be observed.
        if phase not in ("listen", "hold") or token != "renew":
            break
    if phase == "listen" and token == "idle":
        return None
    check(token == "released" if phase == "hold" else re.fullmatch(r"[0-9]+-[0-9]+-[0-9]+", token),
          "Unexpected voice status")
    return token


def transmit(target, state, device, *, key=None):
    path, pid, revision, server = target
    env = dict(PATH="/usr/bin:/bin", HOME=str(path.parent), PULSE_SERVER=server,
               XDG_RUNTIME_DIR=str(path.parent), LANG="C.UTF-8")
    # The generated route never opens a desktop socket or sound device.
    if device is None:
        source = ["/usr/bin/ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i",
                  "flite=text=Open my calculator:voice=slt,aresample=48000,adelay=1000,apad=pad_dur=1",
                  "-f", "s16le", "-ac", "1", "pipe:1"]
    else:
        items = hardware()
        check(device in items and (key is None or resolve(items, key) == device),
              "The selected microphone is unavailable. Reopen Skydive Voice to choose a microphone.")
        source = microphone_command(device)
    sink = ["/usr/bin/pacat", "--playback", "--raw", "--format=s16le", "--rate=48000", "--channels=1",
            "--latency-msec=50", "--server="+server, "--device=speech"]
    check(bind_guest() == target, "Voice guest changed")
    require_choice(key)
    procs = []
    try:
        reader = sp.Popen(source, stdout=sp.PIPE, stdin=sp.DEVNULL, env=env if device is None else None,
                          preexec_fn=child_scope)
        procs.append(reader)
        writer = sp.Popen(sink, stdin=reader.stdout, stdout=sp.DEVNULL, env=env, preexec_fn=child_scope)
        procs.append(writer)
        reader.stdout.close()
        print("Generated microphone active" if device is None else "Selected microphone active", flush=True)
        if device is None:
            check(reader.wait(timeout=10) == 0 and writer.wait(timeout=10) == 0, "Generated source failed")
        else:
            watch(target, "hold", state, key=key)
    finally:
        for p in procs:
            if p.poll() is None:
                p.terminate()
        for p in procs:
            try:p.wait(timeout=2)
            except sp.TimeoutExpired:
                p.kill()
                p.wait()
        print("Input closed", flush=True)


def listen(target, serial, key):
    # Each new stream needs a fresh guest gesture. A saved choice only
    # replaces the host dialog. No capture process exists while idle.
    while True:
        armed = watch(target, "arm", key=key)
        print("Waiting for Start microphone in the signed-in guest", flush=True)
        state = watch(target, "listen" if key else "wait", armed, key=key)
        if state is None:
            continue
        if key:
            serial = resolve(hardware(), key)
            check(serial, "Saved microphone missing or ambiguous. Reopen Skydive Voice to choose a microphone.")
        transmit(target, state, serial, key=key)
        if not key:
            return


ISSUES = r"""
from pathlib import Path
import json, os, stat, re
root = Path("/home/trial/.skydive-codex/state")
assert root.resolve()==root and root.stat().st_uid == os.getuid()==1000
def records():
    for name in ("skydive-desktop.jsonl.previous", "skydive-desktop.jsonl"):
        file=root/name
        if not file.exists():continue
        with os.fdopen(os.open(file,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),"rb") as stream:
            n = os.fstat(stream.fileno())
            assert stat.S_ISREG(n.st_mode) and n.st_uid==1000 and n.st_nlink==1 and not n.st_mode&0o077
            assert n.st_size<9*1024**2
            for row in stream:
                try:data=json.loads(row)
                except ValueError:continue
                if isinstance(data,dict):yield data
"""


def issue_report(records):
    groups, successes = {}, {}
    for item in records:
        stage, name, when = (item.get(k) for k in ("stage","type","time"))
        if (not all(isinstance(s,str) for s in (stage,name,when)) or
                not re.fullmatch(r"[A-Za-z][A-Za-z0-9_.-]{0,79}", name) or
                not re.fullmatch(r"[0-9T:.Z-]{20,26}", when)):
            continue
        if stage in ("submitted","label-shown","annotation-shown","label-cleared"):
            successes[name]=when
        if stage not in ("unsupported","unsupported-event","rejected","label-failed",
                          "input-failed","invalid-event","unmatched-picture"):
            continue
        group = groups.setdefault((name,stage),
            dict(type=name,reason=stage,count=0,first=when,last=when,variants=[]))
        group["count"]+=1
        group["last"]=when
        fields = item.get("fields")
        if isinstance(fields,list) and len(group["variants"])<8:
            shape=sorted(k for k in fields if isinstance(k,str) and
                         re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,47}=(number|string|boolean|array|object|null)",k))[:32]
            if shape and shape not in group["variants"]:group["variants"].append(shape)
    for entry in groups.values():
        latest = successes.get(entry["type"])
        if latest and latest > entry["last"]:entry["laterAccepted"]=latest
    return sorted(groups.values(),key=lambda row:row["last"],reverse=True)


def show_issues(target):
    import inspect
    program = ISSUES + inspect.getsource(issue_report) + "\nprint(json.dumps(issue_report(records())[:200]))"
    result = GUEST["execute"](["/usr/bin/python3","-IB","-c",program],seconds=20,expected_revision=target[2])
    check(result["qemu"] == target[1] and result["exit"] == 0, "Guest diagnostics unavailable")
    print(json.dumps(json.loads(result["stdout"]),indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    flag = parser.add_mutually_exclusive_group(required=True)
    flag.add_argument("--generated", action="store_true")
    flag.add_argument("--microphone", action="store_true")
    flag.add_argument("--settings", action="store_true", help="Change or forget the saved host microphone")
    flag.add_argument("--forget", action="store_true", help="Forget the saved host microphone")
    flag.add_argument("--check", action="store_true")
    flag.add_argument("--issues", action="store_true", help="Read the guest's recent unsupported and rejected operations")
    args = parser.parse_args()
    if args.forget:
        remember(None)
        return
    if args.settings:
        select_physical(settings=True)
        return
    target = open_guest() if args.microphone else bind_guest()
    if args.issues:
        show_issues(target)
        return
    if args.check:
        check(not RELEASE or RELEASE == target[2], "The guest must match the installed voice input")
        watch(target, "arm")
        print("Guest microphone is off. " + ("Host choice saved." if remembered() else "No saved host choice."))
        return
    lock = os.open(target[0].parent / "input.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock, "r+b") as owner:
        run_input(args, target, owner)


def run_input(args, target, owner):
    try:
        fcntl.flock(owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        if args.microphone and remembered():
            # The existing helper is already listening for Start microphone.
            # The normal launcher just restored the viewer. Settings has its
            # own explicit desktop action.
            return
        raise RuntimeError("Skydive Voice is already running. Finish the current selection or call first.")
    if args.microphone:
        chosen = select_physical()
        if chosen:
            listen(target, *chosen)
    else:
        listen(target, None, None)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    try:
        main()
    except PreferenceChanged:
        print("Saved microphone changed. Input closed.")
    except Exception as e:
        message = str(e) if isinstance(e, RuntimeError) else "Check that the voice VM and guest Codex are running."
        print("Skydive input closed.", message, file=sys.stderr)
        if sys.argv[1:] in (["--microphone"], ["--settings"]):
            sp.run(["/usr/bin/zenity", "--warning", "--title=Skydive Voice", "--text="+message])
        sys.exit(1)
