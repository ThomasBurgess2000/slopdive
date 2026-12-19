#!/usr/bin/python3 -IB
"""Offline, source-only builder. Never creates media, boots a VM or opens audio."""
import argparse
import ast
import hashlib
import json
from pathlib import Path
from textwrap import indent


# Original source provenance. The target kit has the separate voice boot
# validator and open-voice entry. A different kit needs its own review.
REVISION = "91c594bf0f74f323fbb141c5c579c42a267f4199"
PINS = {
    "Start-Codex-Online": "7339c2cd59beff41182a0fa28be64dd905b20d77e0714d885dd84f3013cc7747",
    "init": "1a288105081b29d14231574a9f648f9bfd99d33824013a993c3dcacb7d826ba5",
    "trial": "035335960a5ec647c8fc10652041b6e9f24802114012ec4adaa5ab7a4d33894a",
    "desktop.py": "576eab4812eef6a7428be1ef211e86ab889939f24608112220b9e77577090bbf",
    "open-codex": "eccc2be92a2a3000edf28a348f57fe44fc21a0c7eb563f217c3f1fed1790fd4b",
    "online-net": "e15552cbd544e71adaa1dd5ec6fda07ce33bb5a2e3e5e26672fec7446a6be746",
}
ENTRY = "7f27eda8f963bea4c694cab43e2e32ddddb62afd50f1ae82c842b40160a9d873"
LAUNCHER = "Start-Codex-Voice-Check"
CHOICE = "--virtual-audio-only"
LIMIT = 128 * 1024


def require(value, reason):
    if not value:
        raise ValueError(reason)


def read_pinned(path, digest):
    require(not path.is_symlink() and path.is_file() and path.stat().st_size <= LIMIT,
            "Missing or unsafe source " + path.name)
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == digest, "Source mismatch " + path.name)
    return raw.decode("utf-8")


def once(text, old, new):
    require(text.count(old) == 1, "Unexpected reference structure")
    return text.replace(old, new, 1)


def section(text, beginning, end, replacement):
    require(text.count(beginning) == text.count(end) == 1, "Ambiguous source boundary")
    a = text.index(beginning)
    return text[:a] + replacement + text[text.index(end, a):]


# This pure predicate is also included in the generated seat. The user
# manager can expose monitor ports on outputs. They never count as a mic.
def capture_source(graph):
    if not isinstance(graph, list):
        return False
    sources, cards = [], []
    for obj in graph:
        if not isinstance(obj, dict) or not isinstance(obj.get("info", {}), dict):
            return False
        props = obj.get("info", {}).get("props", {})
        if not isinstance(props, dict):
            return False
        klass = props.get("media.class")
        if (not isinstance(klass, (str, type(None))) or
                isinstance(klass, str) and klass.startswith(("Stream/Input/Audio", "Audio/Source/"))):
            return False
        if obj.get("type") == "PipeWire:Interface:Device" and props.get("device.api") == "alsa":
            if str(props.get("api.alsa.card")) != "0" or type(obj.get("id")) is not int:
                return False
            cards.append(str(obj["id"]))
        if obj.get("type") == "PipeWire:Interface:Node" and klass == "Audio/Source":
            sources.append(props)
    if len(sources) != 1 or len(cards) != 1:
        return False
    source = sources[0]
    name = source.get("node.name")
    return (isinstance(name, str) and name.startswith("alsa_input.") and ".monitor" not in name
            and not any(source.get(k) in (True, "true", "1") for k in ("node.virtual", "stream.capture.sink"))
            and str(source.get("device.id")) in cards
            and source.get("api.alsa.pcm.stream") == "capture"
            and source.get("factory.name") == "api.alsa.pcm.source")


# Text for the *guest only*. No audio service or subprocess is invoked by
# the builder. The normal PAM user bus is separate from the GNOME seat bus.
SEAT_AUDIO = r'''import stat, json

def expected_socket(path):
    s = path.lstat()
    if not stat.S_ISSOCK(s.st_mode) or s.st_uid != 1000 or path.resolve() != path:
        raise RuntimeError("Unexpected guest socket")

def ensure_voice_seat():
    if (os.getuid() != 1000 or runtime != Path("/run/user/1000") or os.uname().machine != "x86_64" or
            not {"ID=debian", 'VERSION_ID="13"'}.issubset(Path("/etc/os-release").read_text().splitlines()) or
            Path("/sys/block/vda/serial").read_text().strip() != "SKYDIVE_PERSISTENT"):
        raise RuntimeError("Unexpected guest")
    revision = Path("/opt/check/REVISION").read_text().strip()
    if revision != VOICE_REVISION or any(
        [val for val in boot if val.split("=", 1)[0] == k] != [v]
        for k, v in (("skydive_online", "skydive_online"), ("skydive_visible", "skydive_visible"),
                     ("skydive_persistent", "skydive_persistent"), ("skydive_voice", "skydive_voice"),
                     ("kit_revision", "kit_revision=" + revision))):
        raise RuntimeError("Unexpected guest boot")
    if any(flag.split("=", 1)[0] in ("skydive_check", "skydive_clipcheck", "skydive_setup_admin", "skydive_guest_debug") for flag in boot):
        raise RuntimeError("Dedicated voice check only")
    bus_path = runtime / "bus"
    wait_for(bus_path)
    expected_socket(bus_path)
    # Guest hardware is the single emulated HDA controller. Never
    # fall back to a default receiver or expose /dev/snd to Codex.
    card = Path("/sys/class/sound/card0")
    for _ in range(40):
        if (card / "device/driver/module").exists():
            break
        time.sleep(.1)
    if (len(list(card.parent.glob("card[0-9]*"))) != 1 or
            (card / "device/vendor").read_text().strip() != "0x8086" or
            (card / "device/device").read_text().strip() != "0x293e" or
            (card / "device/driver/module").resolve(strict=True).name != "snd_hda_intel"):
        raise RuntimeError("Expected guest HDA module")
    devices = list(Path("/dev/snd").glob("pcmC*D*c"))
    if len(devices) != 1 or not devices[0].name.startswith("pcmC0D"):
        raise RuntimeError("Expected one guest capture device")
    for path in (Path("/dev/snd/controlC0"), devices[0]):
        if not stat.S_ISCHR(path.lstat().st_mode) or not os.access(path, os.R_OK | os.W_OK):
            raise RuntimeError("No normal seat access to the guest card")
    env = dict(HOME="/home/trial", PATH="/usr/bin:/bin", XDG_RUNTIME_DIR=str(runtime),
               DBUS_SESSION_BUS_ADDRESS="unix:path=" + str(bus_path), LANG="C.UTF-8")
    command = ["/usr/bin/systemctl", "--user", "--no-ask-password", "--no-pager"]
    units = ["pipewire.socket", "pipewire.service", "wireplumber.service",
             "pipewire-pulse.socket", "pipewire-pulse.service"]
    def systemctl(*args):
        sp.run(command + list(args), env=env, stdin=sp.DEVNULL, stdout=sp.DEVNULL,
               stderr=sp.DEVNULL, check=True, timeout=15)
    systemctl("start", *units)
    for unit in units:
        systemctl("is-active", "--quiet", unit)
    for name in ("pipewire-0", "pulse/native"):
        wait_for(runtime / name)
        expected_socket(runtime / name)
    for _ in range(20):
        raw = sp.check_output(["/usr/bin/pw-dump"], env=env, stdin=sp.DEVNULL,
                              stderr=sp.DEVNULL, timeout=3)
        if capture_source(json.loads(raw)):
            return
        time.sleep(.25)
    raise RuntimeError("Guest capture source unavailable")

ensure_voice_seat()
'''


def desktop_source(original):
    import inspect
    source = once(original, "    if not (runtime/'pipewire-0').is_socket():start(['pipewire'])\n"
                  "    wait_for(runtime/'pipewire-0')\n",
                  indent("VOICE_REVISION = " + repr(REVISION) + "\n" +
                         inspect.getsource(capture_source) + "\n" + SEAT_AUDIO, "    "))
    # Only the existing guest menu entry can open the opt-in application.
    source = once(source, "    if 'skydive_clipcheck' not in boot:\n"
                  "        start(['/usr/local/bin/open-codex'],check)\n", "")
    return source


def launcher_source(original):
    # Preserve reference validation and command construction. Do not alias
    # the ordinary production manifest, desktop disk, testing or admin modes.
    source = once(original, "def launch(admin=False,check=None,clip=False):",
                  "def launch():\n    require(sys.argv[1:] == [" + repr(CHOICE) +
                  "], 'Explicit virtual audio check required. Host audio stays off.')")
    source = section(source, "    testing=check is not None", "    require(os.access('/dev/kvm'", "")
    source = once(source, "    m=json.loads(Path('validation.json' if testing else 'release.json').read_text())",
                  """    release = Path('voice-release.json')
    require(release.is_file() and not release.is_symlink() and release.stat().st_uid == os.getuid()
            and stat.S_IMODE(release.stat().st_mode) == 0o400, 'Separate sealed voice manifest required')
    m=json.loads(release.read_text())
    require(m['revision'] == """ + repr(REVISION) + """ and
            m['agent'][0] == 'persistent/agent.qcow2' and
            m['seat'][0] == 'persistent/voice-seat-' + m['seat'][3][:12] + '.cpio' and
            m['kit'][0] == 'persistent/voice-kit-' + m['revision'][:12] + '.iso',
            'Unexpected voice media')""")
    source = once(source, "if key in ['agent','kernel','kit','ram','seat']:",
                  "if key in ['agent','kernel','kit','ram','seat','app']:")
    source = once(source, "name,size,stamp,digest=m[key];p=ROOT/name",
                  """name,size,stamp,digest=m[key];p=ROOT/name
        require(name and all(c.isascii() and (c.isalnum() or c in '/._-') for c in name)
                and not Path(name).is_absolute() and '..' not in Path(name).parts, 'Invalid image name')""")
    source = section(source, "    disk=Path('trial.qcow2'", "    free=int(", "")
    source = once(source, "    remain=max(0,info['virtual-size']-disk.stat().st_blocks*512)+64000000",
                  "    remain=5888*1024**2+64000000")
    source = section(source, "    print('Opening the persistent guest.", "    with viewer_runtime() as d:",
                     """    print('Disposable virtual sound check. Host audio disabled. Guest text clipboard enabled.')
    with tempfile.TemporaryDirectory(prefix='voice-scratch-',dir=DATA) as scratch:
        disk=Path(scratch)/'voice.qcow2'
        sp.run(['/usr/bin/qemu-img','create','-f','qcow2','-F','qcow2','-b',backing,str(disk)],
               check=True,stdin=sp.DEVNULL)
        require(disk.is_file() and not disk.is_symlink() and disk.stat().st_uid == os.getuid()
                and disk.stat().st_mode & 0o077 == 0, 'Unexpected temporary disk')
        info=json.loads(sp.check_output(['/usr/bin/qemu-img','info','--output=json','-f','qcow2',disk]))
        require(info['virtual-size']==5888*1024**2 and info['format']=='qcow2' and
                Path(info['full-backing-filename']).resolve()==Path(backing),'Unexpected temporary backing image')
""")
    source = section(source, "        streams=['null','null']", "        boot='console=",
                     "        streams=['null','null']\n")
    source = section(source, "        boot+=(", "        cmd=['/usr/bin/qemu-system",
                     "        boot+=' skydive_voice'\n")
    source = once(source, "'-audiodev','none,id=silent'",
                  "'-audiodev','spice,id=guestvoice','-device','ich9-intel-hda,id=guesthda',"
                  "'-device','hda-micro,bus=guesthda.0,audiodev=guestvoice'")
    source = section(source, "        if testing: Path(", "        signal.signal(", "")
    pre, body = source.split("    with viewer_runtime() as d:", 1)
    body = body.split("    print('Guest stopped.", 1)[0]
    return (pre + indent("    with viewer_runtime() as d:" + body, "    ") +
            "if __name__=='__main__':\n    launch()\n")


def build(reference, *, opt_in=False):
    require(opt_in is True, "Virtual sound check requires an explicit choice")
    require(reference.is_dir() and not reference.is_symlink(), "Missing pinned source directory")
    originals = {name: read_pinned(reference / name, sha) for name, sha in PINS.items()}
    read_pinned(Path(__file__).with_name("open-voice"), ENTRY)
    sources = {
        LAUNCHER: launcher_source(originals["Start-Codex-Online"]),
        "desktop.py": desktop_source(originals["desktop.py"]),
        "open-codex": "#!/bin/sh\nset -eu\nexec /bin/sh /opt/check/src/scripts/skydive-linux/open-voice\n",
        **{name: originals[name] for name in ("init", "trial", "online-net")},
    }
    require(sum(len(s.encode()) for s in sources.values()) <= LIMIT, "Oversized generated source")
    for name in (LAUNCHER, "desktop.py"):
        ast.parse(sources[name], filename=name)
    return {"revision": REVISION, "hostAudio": False, "launch": False, "sources": sources,
            "sha256": {k: hashlib.sha256(v.encode()).hexdigest() for k, v in sources.items()}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path)
    parser.add_argument("--virtual-audio-only", action="store_true")
    parser.add_argument("--print-sources", action="store_true")
    args = parser.parse_args()
    if not args.virtual_audio_only:
        parser.exit(0, "Off by default. No host audio, VM or files opened.\n")
    if args.reference is None:
        parser.error("Supply the pinned persistent source directory")
    result = build(args.reference, opt_in=True)
    if not args.print_sources:
        del result["sources"]
    print(json.dumps(result, sort_keys=True, indent=2))


if __name__ == "__main__":
    main()
