"""Private guest viewer routing tests. No real windows, devices or calls."""
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
import os
import runpy
import socket
import subprocess
import tempfile
import unittest

api = runpy.run_path(str(Path(__file__).with_name("voice-input.py")))
scope = api["open_guest"].__globals__


class ViewerTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.screen = root / "qemu/Codex-Linux/spice.sock"
        self.screen.parent.mkdir(parents=True)
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.addCleanup(sock.close)
        sock.bind(str(self.screen))
        self.target = (root / "guest.sock", 1, "a"*40, "unix:" + str(root / "audio.sock"))
        self.connected = Mock(return_value=self.target)
        self.find = Mock()
        for context in (patch.dict(scope, bind_guest=self.connected, viewer_processes=self.find),
                        patch.dict(os.environ, DISPLAY=":101", DBUS_SESSION_BUS_ADDRESS="unavailable"),
                        patch.object(subprocess, "Popen", return_value=SimpleNamespace(pid=77)),
                        patch.object(subprocess, "check_output",
                            return_value="0x11 0 53 host Codex-Linux (1)\n0x22 2 77 host Codex-Linux (1)\n"),
                        patch.object(subprocess, "run")):
            context.start()
            self.addCleanup(context.stop)

    def test_closed_viewer_uses_only_the_existing_private_display(self):
        self.find.side_effect = [[], ["77"]]
        self.assertEqual(api["open_guest"](), self.target)
        subprocess.Popen.assert_called_once()
        args, kwargs = subprocess.Popen.call_args
        self.assertEqual(args[0], ["/usr/bin/remote-viewer", "--title=Codex-Linux",
                                  "--spice-disable-audio", "--spice-disable-usbredir",
                                  "spice+unix://" + str(self.screen)])
        self.assertEqual(kwargs["env"]["PULSE_SERVER"], self.target[3])
        self.assertEqual(kwargs["env"]["HOME"], str(self.target[0].parent))
        self.assertTrue(kwargs["start_new_session"])
        subprocess.run.assert_called_once_with(["/usr/bin/wmctrl", "-ia", "0x22"], check=True, timeout=3)

    def test_existing_window_uses_its_pid_and_keeps_the_active_input_helper(self):
        self.find.return_value = ["77"]
        with patch.dict(scope, remembered=lambda: "saved", select_physical=Mock(side_effect=AssertionError),
                        listen=Mock(side_effect=AssertionError)):
            target = api["open_guest"]()
            with patch.object(api["fcntl"], "flock", side_effect=BlockingIOError):
                api["run_input"](SimpleNamespace(microphone=True), target, object())
        subprocess.Popen.assert_not_called()
        subprocess.run.assert_called_once_with(["/usr/bin/wmctrl", "-ia", "0x22"], check=True, timeout=3)

    def test_wrong_guest_or_ambiguous_viewers_do_not_change_focus(self):
        self.find.return_value = ["77", "99"]
        with self.assertRaises(RuntimeError):
            api["open_guest"]()
        self.connected.side_effect = [self.target, None]
        with self.assertRaises(RuntimeError):
            api["open_guest"]()
        subprocess.run.assert_not_called()
        subprocess.Popen.assert_not_called()

    def test_missing_socket_cannot_start_an_unrelated_viewer(self):
        self.screen.unlink()
        with self.assertRaises(RuntimeError):
            api["open_guest"]()
        subprocess.run.assert_not_called()
        subprocess.Popen.assert_not_called()


if __name__ == "__main__":
    unittest.main()
