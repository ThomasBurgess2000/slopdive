"""Host-side fail-closed checks. No VM, host commands, key input or network."""
import base64
import json
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

api = runpy.run_path(str(Path(__file__).with_name('guest-command.py')))
GuestError = api["GuestError"]


class Reply:
    def __init__(self, *responses):
        self.requests = []
        self.queued = list(responses)

    def sendall(self, data):
        self.requests.append(json.loads(data.lstrip(b"\xff")))

    def settimeout(self, seconds):
        pass

    def recv(self, maximum):
        return self.queued.pop(0) if self.queued else b""


def respond(value):
    return json.dumps({"return": value}).encode() + b"\n"


class TestGuestCommand(unittest.TestCase):
    def test_no_local_fallback(self):
        with patch.dict(api["execute"].__globals__, {"endpoint": lambda _: self.fail("Invalid command looked up a guest")}):
            for bad in [["echo"], ["id"], ["./id"], ["/bin/echo", "x" * 32769]]:
                with self.assertRaises(GuestError):
                    api["execute"](bad)
        with patch.dict(api["execute"].__globals__, {"endpoint": lambda _: self.fail("Invalid timeout looked up a guest")}):
            with self.assertRaises(GuestError):
                api["execute"](["/bin/echo"], seconds=0)

    def test_sync_skips_stale_or_fragmented_input(self):
        device = Reply(b'{"return":42}\nnoise\xff{"ret', b'urn":13}\n\xff{"return":42}\n')
        self.assertEqual(api["Channel"](device).send("guest-sync-delimited", {"id": 42}), 42)

    def test_rejects_other_rpcs(self):
        device = Reply()
        with self.assertRaises(GuestError):
            api["Channel"](device).send("guest-shutdown")
        self.assertEqual(device.requests, [])

    def test_literal_arguments_and_results(self):
        text = "$(hostname) ; this is data"
        device = Reply(respond({"pid": 7}), respond({"exited": True, "exitcode": 17,
                       "out-data": base64.b64encode(text.encode()).decode()}))
        r = api["Channel"](device).run(["/usr/bin/printf", "%s", text])
        self.assertEqual(r, {"exit": 17, "stdout": text, "stderr": ""})
        self.assertEqual(device.requests[0]["arguments"]["arg"], ["%s", text])

    def test_disconnect_and_invalid_results(self):
        for status in [b"", respond({"exited": True, "exitcode": "9"}),
                       respond({"exited": True, "out-truncated": True}), b'{"error":{}}\n']:
            with self.assertRaises(GuestError):
                api["Channel"](Reply(respond({"pid": 2}), status)).run(["/bin/false"])

    def test_bad_identity_refuses_before_user_command(self):
        for value in [b"0\n", b"1001\n"]:
            device = Reply(respond({"pid": 7}), respond({"exited": True, "exitcode": 0,
                           "out-data": base64.b64encode(value).decode()}))
            with self.assertRaises(GuestError):
                api["Channel"](device).verify("a" * 40)
            self.assertEqual(len(device.requests), 2)


if __name__ == "__main__":
    unittest.main()
