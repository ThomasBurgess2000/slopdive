#!/usr/bin/python3 -IB
"""Read-only source and virtual model checks. No compiled launcher is executed."""
import ast
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parent
builder = runpy.run_path(str(ROOT / "guest-voice-console.py"))
reference = None


def qemu_options(*args):
    # The arguments are fixed help queries. Never supply media, a machine,
    # backend parameters, a display or a startup command to this process.
    if args not in (("-audiodev", "help"), ("-display", "help"),
                    ("-device", "help"), ("-device", "hda-micro,help")):
        raise ValueError("Static options only")
    command = ["/usr/bin/qemu-system-x86_64", "-no-user-config", "-nodefaults"]
    if args[0] != "-display":
        command += ["-display", "none"]
    return subprocess.check_output([*command, *args], stdin=subprocess.DEVNULL,
        env={"HOME": "/nonexistent", "PATH": "/usr/bin:/bin", "LANG": "C"}, text=True,
        timeout=5, stderr=subprocess.STDOUT)


def expression(tree, key):
    values = [n.value for n in ast.walk(tree) if isinstance(n, ast.Assign)
              and any(isinstance(v, ast.Name) and v.id == key for v in n.targets)]
    if len(values) != 1:
        raise ValueError(key)
    return values[0]


def guest_graph():
    return [
        {"type": "PipeWire:Interface:Device", "id": 10,
         "info": {"props": {"device.api": "alsa", "api.alsa.card": "0"}}},
        {"type": "PipeWire:Interface:Node", "id": 22, "info": {"props": {
            "media.class": "Audio/Source", "device.id": 10, "node.name": "alsa_input.fixture",
            "api.alsa.pcm.stream": "capture", "factory.name": "api.alsa.pcm.source"}}},
    ]


class StaticTests(unittest.TestCase):
    def test_help_only(self):
        self.assertIn("spice", qemu_options("-audiodev", "help").split())
        self.assertIn("spice-app", qemu_options("-display", "help").split())
        cards = qemu_options("-device", "help")
        self.assertIn('name "ich9-intel-hda", bus PCI', cards)
        self.assertIn('name "hda-micro", bus HDA', cards)
        self.assertIn("speaker, microphone", cards)
        self.assertIn("audiodev=<str>", qemu_options("-device", "hda-micro,help"))
        with self.assertRaises(ValueError):
            qemu_options("-device", "hda-micro")

    def test_no_opt_in_means_no_source_access(self):
        for flag in [False, 1, "yes", None]:
            with self.assertRaisesRegex(ValueError, "explicit choice"):
                builder["build"](None, opt_in=flag)
        with self.assertRaisesRegex(ValueError, "mismatch"):
            builder["read_pinned"](ROOT / "open-voice", "0"*64)

    def test_reject_monitor_missing_card_and_ambiguous_input(self):
        accepts = builder["capture_source"]
        self.assertTrue(accepts(guest_graph()))
        for prop, value in [("node.name", "alsa_input.test.monitor"), ("node.name", "monitor"),
                            ("media.class", "Audio/Source/Virtual"), ("media.class", "Audio/Sink"),
                            ("node.virtual", "true"), ("stream.capture.sink", True),
                            ("device.id", 11), ("api.alsa.pcm.stream", "playback"),
                            ("factory.name", "support.null-audio-sink")]:
            bad = guest_graph()
            bad[1]["info"]["props"][prop] = value
            self.assertFalse(accepts(bad))
        graph = guest_graph()
        extra = deepcopy(graph[-1])
        extra["info"]["props"]["media.class"] = "Stream/Input/Audio"
        for bad in [None, [], {}, graph[1:], graph+[graph[1]], graph+[extra], graph+[None]]:
            self.assertFalse(accepts(bad))

    def test_changing_the_baseline_cannot_select_a_substitute(self):
        with self.assertRaises(ValueError):
            builder["once"]("first first", "first", "new")
        with self.assertRaises(ValueError):
            builder["section"]("first", "first", "end", "new")


class PinnedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not reference:
            raise unittest.SkipTest("Supply the retained source directory for full verification")
        cls.plan = builder["build"](reference, opt_in=True)
        cls.sources = cls.plan["sources"]
        cls.launch = cls.sources[builder["LAUNCHER"]]
        cls.tree = ast.parse(cls.launch)

    def test_pinned_sources_compile_and_are_reproducible(self):
        self.assertFalse(self.plan["hostAudio"])
        self.assertFalse(self.plan["launch"])
        self.assertEqual(self.plan, builder["build"](reference, opt_in=True))
        for name, source in self.sources.items():
            self.assertEqual(hashlib.sha256(source.encode()).hexdigest(), self.plan["sha256"][name])
            if source.startswith("#!/bin/sh"):
                subprocess.run(["/bin/sh", "-n"], input=source, env={}, text=True, check=True)
            else:
                compile(source, name, "exec")
        for name in ("init", "trial", "online-net"):
            self.assertEqual(self.plan["sha256"][name], builder["PINS"][name])
        self.assertLess(sum(len(s.encode()) for s in self.sources.values()), 128*1024)

    def test_qemu_arguments_only_change_virtual_audio(self):
        original = (reference / "Start-Codex-Online").read_text()
        original_tree = ast.parse(original)
        # Compare the full expression, including dynamic references and
        # both sealed drives, without evaluating any host-side paths.
        expected = original.replace("'none,id=silent'", "'spice,id=guestvoice',"
            "'-device','ich9-intel-hda,id=guesthda','-device','hda-micro,bus=guesthda.0,audiodev=guestvoice'")
        self.assertEqual(ast.dump(expression(self.tree, "cmd")),
                         ast.dump(expression(ast.parse(expected), "cmd")))
        self.assertEqual([ast.dump(n) for n in ast.walk(self.tree) if isinstance(n,ast.For)
                          and "enumerate" in ast.dump(n)],
                         [ast.dump(n) for n in ast.walk(original_tree) if isinstance(n,ast.For)
                          and "enumerate" in ast.dump(n)])
        self.assertEqual(ast.literal_eval(expression(self.tree, "streams")), ["null", "null"])
        for text in ("'-smp','2'", "'-m','6144M'", "q35,usb=off", "disable-agent-file-xfer=on",
                     "--spice-disable-audio --spice-disable-usbredir", "'-monitor','none'", "spice-app,gl=off",
                     "readonly=on", "SKYDIVE_PERSISTENT", "SPICE_DISABLE_GL_SCANOUT"):
            self.assertIn(text, self.launch)
        for text in ("hostfwd", "guestfwd", "virtfs", "virtiofs", "fsdev", "usb-host", "PULSE_SERVER",
                     "PIPEWIRE_REMOTE", "/dev/snd", "audiodev pa", "audiodev pipewire", "usb-redir",
                     "spice://", "webrtc", "trial-input", "--no-sandbox"):
            self.assertNotIn(text, self.launch)

    def test_exact_guest_boot_predicate(self):
        base = expression(self.tree, "boot")
        self.assertIsInstance(base, ast.BinOp)
        self.assertEqual(ast.unparse(base.right), "m['revision']")
        command = ast.literal_eval(base.left) + self.plan["revision"]
        append = [n for n in ast.walk(self.tree) if isinstance(n, ast.AugAssign) and
                  isinstance(n.target, ast.Name) and n.target.id == "boot"]
        self.assertEqual(len(append), 1)
        command += ast.literal_eval(append[0].value)
        # Call only the project's pure command-line recognizer, never any
        # method that observes the current machine, account or devices.
        js = """
const check = require('./disposable.cjs').voiceBoot;
const {command, revision} = JSON.parse(process.argv[1]);
const values = [command, command + ' skydive_voice', command.replace('skydive_voice',''),
                command + ' skydive_voice=1', command.replace(revision, '0'.repeat(40)),
                command.replace('skydive_persistent','')];
if (values.map(s => check(s,revision)).join() !== 'true,false,false,false,false,false') process.exit(1);
"""
        node = shutil.which("node")
        self.assertIsNotNone(node)
        subprocess.run([node, "-e", js, json.dumps(dict(command=command, revision=self.plan["revision"]))],
                       cwd=ROOT, env={"PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": "/nonexistent"},
                       check=True, stdin=subprocess.DEVNULL, timeout=5)

    def test_private_overlay_and_limits_precede_use(self):
        checks = ["--virtual-audio-only", "active.lock", "LOCK_EX|fcntl.LOCK_NB", "voice-release.json",
                  "sha(p)==digest", "free>=8600000", "remain=5888*1024**2+64000000",
                  "used+remain<16000000000", "TemporaryDirectory(prefix='voice-scratch-'",
                  "'create','-f','qcow2','-F','qcow2','-b',backing", "full-backing-filename",
                  "with viewer_runtime()", "sp.run(cmd", "os.fsync"]
        positions = [self.launch.index(s) for s in checks]
        self.assertEqual(positions, sorted(positions))
        for forbidden in ("desktop.qcow2", "trial.qcow2", "skydive_check", "--setup-admin",
                          "validation.json", "testing", "skydive_clipcheck"):
            self.assertNotIn(forbidden, self.launch)

    def test_seat_retains_normal_checks_and_requires_explicit_app_open(self):
        seat = self.sources["desktop.py"]
        self.assertIn("loginctl", seat)
        self.assertIn("ConditionKernelCommandLine", self.sources["init"])
        self.assertIn("sha256sum -c --quiet SHA256SUMS", self.sources["trial"])
        self.assertIn("sha256sum -c --quiet /opt/app.sha256", self.sources["trial"])
        self.assertIn("--sandbox-readiness", self.sources["trial"])
        self.assertIn("gnome-shell", seat)
        self.assertIn("org.gnome.Mutter.ScreenCast", seat)
        self.assertIn("org.gnome.Mutter.RemoteDesktop", seat)
        for name in ("pipewire.socket", "pipewire-pulse.service", "wireplumber.service",
                     "pipewire-pulse.socket", "pulse/native", "snd_hda_intel", "pw-dump"):
            self.assertIn(name, seat)
        self.assertNotIn("start(['/usr/local/bin/open-codex']", seat)
        self.assertIn("exec /bin/sh /opt/check/src/scripts/skydive-linux/open-voice",
                      self.sources["open-codex"])
        for name in ("parec", "arecord", "pw-record", "pw-loopback", "pactl", "set-mute",
                     "--no-sandbox", "auto-accept", "PULSE_SERVER"):
            self.assertNotIn(name, seat)


if __name__ == "__main__":
    if len(sys.argv) == 2 and not sys.argv[1].startswith("-"):
        reference = Path(sys.argv.pop())
    unittest.main(verbosity=2)
