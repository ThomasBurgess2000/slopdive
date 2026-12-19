"""Check the opt-in voice entry with generated data only, no real desktop."""
from pathlib import Path
import runpy
import subprocess as sp
import sys
import tempfile
import threading
import time

module = runpy.run_path(str(Path(__file__).with_name("voice-input.py")))
eligible = module["eligible"]


def source(name, serial, **attributes):
    return {"type": "PipeWire:Interface:Node", "info": {"props": {
        "node.name": name, "object.serial": serial, "media.class": "Audio/Source", **attributes}}}


assert eligible([source("alsa_input.usb-1", 12), source("alsa_input.usb-1.monitor", 13),
                 source("other", 45), source("alsa_input.usb-1", 82, **{"node.virtual": True}),
                 source("bluez_input.1", "42"), source("alsa_input.usb-2", 0)]) == {
                     "12": "alsa_input.usb-1", "42": "bluez_input.1"}
print("PASS hardware selector excludes virtual, monitor, automatic and invalid targets")
for invalid in ("", "0", "23\n", "default", "--help", "@DEFAULT_SOURCE@"):
    try:
        module["microphone_command"](invalid)
    except RuntimeError:
        continue
    raise AssertionError("Invalid source accepted")
cmd = module["microphone_command"]("42")
assert "--target=42" in cmd and all("node.dont-" + key + "=true" in " ".join(cmd)
    for key in ("reconnect", "fallback", "move"))
print("PASS fixed input serial and no fallback, no recording started")

# Use a temporary fixture for the inotify transitions and this Python
# process's pidfd. Do not construct a guest or a working input device.
with tempfile.TemporaryDirectory() as tmp:
    folder = Path(tmp)
    script = module["WATCH"]
    script = script.replace("Path('/run/user/1000')", "Path(" + repr(tmp) + ")")
    script = script[:script.index("def active(f):")] + "def active(f):return True\n" + script[script.index("files=["):]
    script = script.replace("pid=int(f.name.split('-')[-1])", "pid=os.getpid()")
    script = script.replace("token=str(pid)", "token='1234'")
    file = folder / "skydive-start-1234"
    file.write_text("available\n")

    def run(phase, token, ok=True):
        p = sp.run([sys.executable, "-IB", "-c", script, phase, token], capture_output=True, text=True, timeout=4)
        assert (p.returncode == 0) == ok
        return p.stdout.strip()

    def add(state):
        with file.open("a") as out:
            out.write(state + "\n")

    armed = run("arm", "none")
    for stage in ("mic-ready", "mic-request", "mic-active", "mic-first"):
        add(stage)
    fire = threading.Timer(.25, add, ("mic-live",))
    fire.start()
    start = time.monotonic()
    live = run("wait", armed)
    fire.join()
    assert time.monotonic() - start >= .2
    run("arm", "none", False)
    release = threading.Timer(.15, add, ("mic-closed",))
    release.start()
    assert run("hold", live) == "released"
    release.join()
    run("wait", armed, False)
    armed = run("arm", "none")
    add("mic-permission")
    run("wait", armed, False)
print("PASS fresh activation only, pending click, denial, Stop and stale session refusal")

# All permission tests use temporary host preferences and fabricated device
# metadata. No physical device name or audio is inspected.
from unittest.mock import patch
import os
import stat

choose = module["select_physical"]
bindings = choose.__globals__
identify, match = module["identities"], module["resolve"]
original = source("alsa_input.usb-test", 16)
replacement = source("alsa_input.usb-test", 27)
other = source("alsa_input.usb-other", 16)
v1 = identify([original])
v2 = identify([replacement, other])
key = v1["16"][1]
assert match(v2, key) == "27"
assert match(identify([other]), key) is None
assert match(identify([original, replacement]), key) is None
assert match(identify([source("alsa_input.usb-test", 16, **{"device.serial": "other"})]), key) is None
with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, XDG_CONFIG_HOME=tmp):
    path = module["preference_path"]()
    for action, expected in ((-6, None), (1, ("16", None)), (2, ("16", key))):
        with patch.dict(bindings, hardware=lambda:v1, choose=lambda *a, **kw:(action, "16")):
            assert choose() == expected
        assert path.exists() == (action == 2)
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
    assert "usb-test" not in path.read_text()
    other_process = runpy.run_path(str(Path(__file__).with_name("voice-input.py")))
    assert other_process["remembered"]() == key
    def forbidden(*args, **kwargs):
        raise AssertionError("unwanted prompt")
    with patch.dict(bindings, hardware=lambda:v2, choose=forbidden):
        assert choose() == ("27", key)
    with patch.dict(bindings, hardware=lambda:identify([other]), choose=lambda *a, **kw:(-6,None)):
        assert choose() is None and module["remembered"]() == key
    path.chmod(0o644)
    assert not module["remembered"]()
    path.chmod(0o600)
    with patch.dict(bindings, hardware=lambda:v2, choose=lambda *a, **kw:(3,None)):
        assert choose(settings=True) is None and not path.exists()
    try:
        module["require_choice"](key)
    except module["PreferenceChanged"]:
        pass
    else:
        raise AssertionError("forgotten microphone still allowed")
print("PASS Allow once, Allow always, fresh process, changed serial, missing or ambiguous device, private settings and revocation")

# Repeated idle waits never cause capture. Each call needs a new activation
# from the guest. The second call resolves the same device at its new serial.
calls = []
events = iter([None, "call-one", "call-two"])
def next_event(target, phase, identity=None, *, key):
    if phase == "arm":
        if len(calls) == 2:
            raise module["PreferenceChanged"]
        return "armed"
    assert identity == "armed" and phase in ("listen","wait")
    return next(events)

def sent(target, state, serial, *, key):
    calls.append((state, serial))

with patch.dict(bindings, hardware=lambda:v1 if not calls else v2, watch=next_event, transmit=sent):
    try:
        module["listen"](None, "16", key)
    except module["PreferenceChanged"]:
        pass
    assert calls == [("call-one", "16"), ("call-two", "27")]
    events = iter(["single"])
    calls.clear()
    module["listen"](None, "16", None)
    assert calls == [("single", "16")]
print("PASS saved choice survives idle expiry and Stop, only a fresh Start opens the next input")

# Only field types enter the report, and a later success remains distinct
# from a historical unsupported request.
rows = [
    dict(type="computer.rect", time="2026-12-17T14:04:56.798Z", stage="unsupported"),
    dict(type="computer.rect", time="2026-12-17T14:05:56.798Z", stage="unsupported",
         fields=["from=array","to=array","private data"], text="unused"),
    dict(type="computer.rect", time="2026-12-17T14:06:56.798Z", stage="annotation-shown"),
    dict(type="computer.press", time="2026-12-17T14:07:56.798Z", stage="unmatched-picture"),
    dict(type="computer.text", time="2026-12-17T14:08:56.798Z", stage="submitted"),
]
report = module["issue_report"](rows)
assert len(report) == 2 and report[0]["reason"] == "unmatched-picture"
assert report[1]["count"] == 2 and report[1]["laterAccepted"] == rows[2]["time"]
assert report[1]["variants"] == [["from=array","to=array"]]
assert "private data" not in str(report) and "unused" not in str(report)
print("PASS issue summary separates unsupported requests, unbound pictures and later success")
