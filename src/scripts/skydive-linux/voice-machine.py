#!/usr/bin/python3 -IB
"""Prepare the persistent VM's opt-in voice entry. No host capture at boot."""
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
import argparse
import json
import os
import runpy
import stat
import subprocess as sp
import tempfile
import time

HERE = Path(__file__).resolve().parent
configured = os.environ.get("SKYDIVE_VM_ROOT", "")
if not configured or not Path(configured).is_absolute():
    raise SystemExit("Set SKYDIVE_VM_ROOT to the managed VM directory")
ROOT = Path(configured)
if ROOT.resolve(strict=True) != ROOT or ROOT.stat().st_uid != os.getuid() or ROOT.stat().st_mode & 0o077:
    raise SystemExit("Expected a private VM directory")
DATA = ROOT / "persistent"
BASE = "71176e4eda62-9068a2-35eb24"
BASE_MANIFEST = "f1146d8baa4cd9ffca0a042069b8b0b3ef90b6787fcc03c77d3e6f68047aaf20"
BASE_LAUNCHER = "41feee2ba8cae30059264335c3dab279db36bc3a0a6a2518eadd62653a3d042a"
BASE_FILES = "5ca257888965e5b5d405fb68663bd4b9cc328483362dcb8baa25a1785b1c82d4"


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def pinned(path, expected):
    require(path.resolve() == path and path.is_file() and path.stat().st_uid == os.getuid() and
            path.stat().st_mode & 0o222 == 0, "Expected sealed guest media")
    raw = path.read_bytes()
    require(sha256(raw).hexdigest() == expected, "Wrong guest resource")
    return raw


def once(text, before, after):
    require(text.count(before) == 1, "Reference structure changed")
    return text.replace(before, after)


def extra_initrd(manifest, rev, files):
    # Add three small records after the sealed seat, using its own
    # bootstrap with the new kit pins. Never expand the Debian media tree.
    import gzip
    seat = pinned(ROOT / manifest["seat"][0], manifest["seat"][3])
    def read(name):
        return sp.check_output(["/usr/bin/cpio", "-i", "--to-stdout", "--quiet", name],
                               input=archive, timeout=15).decode()
    archive = gzip.decompress(seat)
    old = manifest["revision"]
    init = once(read("init"), old, rev)
    desktop = once(read("desktop.py"), BASE_FILES, files)
    require(desktop.count(old) == 2, "Unexpected channel pins")
    desktop = desktop.replace(old, rev)
    # The user session already provides PipeWire and WirePlumber. Use
    # only its Pulse socket and never expose an ALSA device to Codex.
    desktop = once(desktop, "    wait_for(runtime/'pipewire-0')\n",
                   """    wait_for(runtime/'pipewire-0')
    if 'skydive_voice' in boot:
        wait_for(runtime/'pulse/native')
""")
    opener = once(read("open-codex"), "--guest-persistent", "--guest-voice")
    compile(desktop, "desktop.py", "exec")
    for body in (init, opener):
        sp.run(["/bin/sh", "-n"], input=body.encode(), check=True)
    changes = {"init": init, "desktop.py": desktop, "open-codex": opener}
    with tempfile.TemporaryDirectory() as tmp:
        for name, source in changes.items():
            target = Path(tmp) / name
            target.write_text(source)
            target.chmod(0o755)
        archive = sp.check_output(["/usr/bin/cpio", "--quiet", "-o", "-H", "newc", "--owner=0:0"],
                                  cwd=tmp, input=("\n".join(changes)+"\n").encode())
    require(all(read(name) == value for name, value in changes.items()), "Seat verification failed")
    return archive


@contextmanager
def private_audio(directory):
    # A separate daemon with no hardware modules and no desktop discovery.
    # VM speaker output and input are routed to different null sinks.
    path = Path(directory)
    server = "unix:" + str(path / "audio.sock")
    env = dict(HOME=directory, XDG_RUNTIME_DIR=directory, PATH="/usr/bin:/bin", LANG="C.UTF-8",
               PULSE_SERVER=server, PULSE_RUNTIME_PATH=directory)
    args = ["/usr/bin/pulseaudio", "-n", "--daemonize=no", "--use-pid-file=no", "--exit-idle-time=-1",
            "--disable-shm=yes", "--log-level=error", "--disallow-exit", "--disallow-module-loading",
            "-L", "module-null-sink sink_name=speech rate=48000 channels=1",
            "-L", "module-null-sink sink_name=discard rate=48000 channels=2",
            "-L", "module-native-protocol-unix socket=" + str(path / "audio.sock")]
    daemon = sp.Popen(args, env=env, stdin=sp.DEVNULL, stdout=sp.DEVNULL)
    try:
        until = time.monotonic() + 4
        while not (path / "audio.sock").is_socket() and daemon.poll() is None and time.monotonic() < until:
            time.sleep(.05)
        require(daemon.poll() is None and (path / "audio.sock").is_socket(), "Private audio failed")
        listing = sp.check_output(["/usr/bin/pactl", "-s", server, "list", "short", "sources"], env=env, timeout=3)
        require({line.split()[1] for line in listing.splitlines()} ==
                {b"speech.monitor", b"discard.monitor"}, "Unexpected audio graph")
        yield server
    finally:
        if daemon.poll() is None:
            daemon.terminate()
        daemon.wait(timeout=5)


def store(path, payload, mode):
    if not path.exists():
        with path.open("xb") as out:
            out.write(payload)
            out.flush()
            os.fsync(out)
        path.chmod(mode)
    require(stat.S_IMODE(path.stat().st_mode) == mode and
            pinned(path, sha256(payload).hexdigest()) == payload, "Conflicting guest artifact")


def input_files(rev):
    tag = rev[:12]
    arm = DATA / ("Skydive-Voice-" + tag)
    bridge = once((HERE / "voice-input.py").read_text(), "RELEASE = None  # Pinned by the voice installer.",
                  "RELEASE = " + repr(rev))
    command = (HERE / "guest-command.py").read_bytes()
    helper = "guest-command-" + tag + "-" + sha256(command).hexdigest()[:12] + ".py"
    bridge = once(bridge, 'GUEST = runpy.run_path(str(HERE / "guest-command.py"))',
                  'from hashlib import sha256\nagent = HERE / "' + helper + '"\n'
                  'if agent.resolve() != agent or sha256(agent.read_bytes()).hexdigest() != "' +
                  sha256(command).hexdigest() + '": raise SystemExit("Unexpected guest helper")\n'
                  'GUEST = runpy.run_path(str(agent))')
    compile(bridge, str(arm), "exec")
    return helper, command, bridge.encode()


def update_host(rev, expected):
    """Replace only the verified host input launcher. No new guest image."""
    require(len(rev) == 40 and all(c in "0123456789abcdef" for c in rev), "Invalid release")
    require(DATA.resolve() == DATA and DATA.stat().st_uid == os.getuid() and
            DATA.stat().st_mode & 0o077 == 0, "Missing private VM directory")
    tag = rev[:12]
    manifest = DATA / ("voice-release-" + tag + ".json")
    require(json.loads(manifest.read_bytes())["revision"] == rev, "Different boot kit")
    arm = DATA / ("Skydive-Voice-" + tag)
    original = pinned(arm, expected)
    helper, command, bridge = input_files(rev)
    store(DATA / helper, command, 0o400)
    if original != bridge:
        store(DATA / (arm.name + ".previous-" + expected[:12]), original, 0o500)
        with tempfile.TemporaryDirectory(dir=DATA) as tmp:
            candidate = Path(tmp) / arm.name
            store(candidate, bridge, 0o500)
            pinned(arm, expected)
            os.replace(candidate, arm)
    print("Updated host input", arm, sha256(bridge).hexdigest())


def prepare(folder, install=False):
    os.umask(0o077)
    require(DATA.resolve() == DATA and DATA.stat().st_uid == os.getuid() and
            DATA.stat().st_mode & 0o077 == 0, "Missing private VM directory")
    kit = folder / "disc"
    rev = (kit / "REVISION").read_text().strip()
    digest = sha256((kit / "SHA256SUMS").read_bytes()).hexdigest()
    runpy.run_path(str(HERE / "guest-channel-seat.py"))["pinned_kit"](kit, rev, digest)
    iso = (folder / "kit.iso").read_bytes()
    with tempfile.TemporaryDirectory() as tmp:
        for name in ("REVISION", "SHA256SUMS"):
            dest = Path(tmp) / name
            sp.run(["/usr/bin/xorriso", "-report_about", "FAILURE", "-osirrox", "on", "-indev",
                    str(folder / "kit.iso"), "-extract_single", "/"+name, dest], stderr=sp.DEVNULL, check=True)
            require(dest.read_bytes() == (kit / name).read_bytes(), "Unmatched ISO")
    previous = "release-" + BASE + ".json"
    manifest = json.loads(pinned(DATA / previous, BASE_MANIFEST))
    original = pinned(DATA / ("Start-Codex-" + BASE), BASE_LAUNCHER).decode()
    addon = extra_initrd(manifest, rev, digest)
    tag = rev[:12]
    kitfile = DATA / ("voice-kit-" + tag + ".iso")
    initfile = DATA / ("voice-seat-" + tag + ".cpio")
    release = DATA / ("voice-release-" + tag + ".json")
    script = DATA / ("Start-Skydive-" + tag)
    arm = DATA / ("Skydive-Voice-" + tag)
    # Only the immutable manifest and bootstrap are selected. The launcher
    # retains the disk lock, boot checks, guest identity and muted viewer.
    source = once(original, previous, release.name)
    # Only the two verified whole-disk ext4 layouts. Allow the expanded
    # user's sparse disk and its original rollback image to coexist.
    source = once(source, "info['virtual-size']==5888*1024**2",
                  "info['virtual-size'] in (5888*1024**2, 16*1024**3)")
    source = once(source, "used+remain<16000000000",
                  "used+remain < (32*1024**3 if info['virtual-size']==16*1024**3 else 16000000000)")
    source = once(source, "    with viewer_runtime() as d:",
                  "    with viewer_runtime() as d, private_audio(d) as private_server:")
    source = once(source, "            shutil.copyfileobj(extra,out)",
                  "            shutil.copyfileobj(extra,out)\n"
                  "            out.write(bytes((-out.tell())%4))\n"
                  "            out.write(pinned(Path(" + repr(str(initfile)) + "), " +
                  repr(sha256(addon).hexdigest()) + "))")
    source = once(source, "skydive_persistent skydive_guest_debug", "skydive_persistent skydive_guest_debug skydive_voice")
    source = once(source, "'-audiodev','none,id=silent'",
                  "'-audiodev','pa,id=voice,server='+private_server+',in.name=speech.monitor,out.name=discard',"
                  "'-device','ich9-intel-hda,id=voicecard','-device','hda-micro,bus=voicecard.0,audiodev=voice'")
    source = once(source, "        env['XDG_RUNTIME_DIR']=d",
                  "        env['XDG_RUNTIME_DIR']=d\n        env['PULSE_SERVER']=private_server")
    source = once(source, "if sys.argv[1:] not in ([],['--selected-clips']):raise SystemExit('Usage: Start-Codex-Online [--setup-admin]')",
                  "if sys.argv[1:]: raise SystemExit('Run without arguments')")
    import inspect
    source = once(source, "def launch(", "from hashlib import sha256\n"+inspect.getsource(pinned)+"\n"+
                  inspect.getsource(private_audio)+"\ndef launch(")
    compile(source, str(script), "exec")
    helper, command, bridge = input_files(rev)
    print("Voice build", rev, "extra bytes", len(addon), "kit", len(iso), "launcher", script)
    if install:
        store(kitfile, iso, 0o400)
        store(initfile, addon, 0o400)
        manifest["revision"] = rev
        manifest["kit"] = [str(kitfile.relative_to(ROOT)), len(iso), kitfile.stat().st_ctime_ns, sha256(iso).hexdigest()]
        store(release, json.dumps(manifest, indent=2).encode(), 0o400)
        store(script, source.encode(), 0o500)
        store(DATA / helper, command, 0o400)
        store(arm, bridge, 0o500)
        print("Voice entry", arm)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path)
    parser.add_argument("--install", action="store_true")
    args = parser.parse_args()
    prepare(args.build.resolve(), args.install)
