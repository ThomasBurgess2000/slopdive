"""Negative-only guest checks. No D-Bus, credentials, devices or consent."""
from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock

from gi.repository import Gio

HERE = Path(__file__).resolve().parent
portal = runpy.run_path(str(HERE / "guest-portal.py"))
portal_api = runpy.run_path(str(HERE / "guest-portal-start.py"))["portal_api"]


class Isolation(unittest.TestCase):
    def test_owner_must_export_all_screencast_methods(self):
        back = "org.freedesktop.impl.portal.ScreenCast"
        front = "org.freedesktop.portal.ScreenCast"
        def inspect(expected, exported, methods=()):
            bus = Mock()
            xml = '<node><interface name="' + exported + '">' + ''.join(
                '<method name="' + m + '"/>' for m in methods) + '</interface></node>'
            bus.call_sync.return_value.unpack.return_value = (xml,)
            result = portal_api(bus, ":1.123", expected, Gio)
            self.assertEqual(bus.call_sync.call_args.args[0], ":1.123")
            self.assertEqual(bus.call_sync.call_args.args[6], Gio.DBusCallFlags.NO_AUTO_START)
            return result
        methods = ("CreateSession", "SelectSources", "Start")
        self.assertEqual(inspect(back, "org.freedesktop.impl.portal.Settings"), "settings-only")
        self.assertEqual(inspect(front, back, methods), "missing")
        for interface in (front, back):
            for omit in methods:
                self.assertEqual(inspect(interface, interface, set(methods) - {omit}), "missing")
            self.assertEqual(inspect(interface, interface, methods), "ready")

    def test_non_guest_cannot_inspect_or_request(self):
        with self.assertRaisesRegex(RuntimeError, "guest only"):
            portal["address"]()
        with self.assertRaisesRegex(RuntimeError, "guest only"):
            portal["serve"](self.fail)

    def test_missing_or_conflicting_guest_identifiers(self):
        revision = "f" * 40
        boot = ["skydive_online", "skydive_visible", "skydive_persistent", "kit_revision=" + revision]
        mounts = ["1 0 0:1 / " + path + " ro - iso9660 test ro" for path in ("/opt/check", "/usr/lib/chatgpt")]
        for change in [boot[:-1], boot + [boot[0]], boot + ["skydive_persistent=1"],
                       boot + ["skydive_check"], boot + ["skydive_clipcheck"], boot[1:]]:
            self.assertFalse(portal["sealed"](change, revision, mounts, "SKYDIVE_PERSISTENT", 1000))
        for serial in ["SKYDIVE_ONLINE", "SKYDIVE_SCRATCH", ""]:
            self.assertFalse(portal["sealed"](boot, revision, mounts, serial, 1000))
        for bad in [[], mounts[1:], mounts * 2, [r.replace(" ro ", " rw ") for r in mounts]]:
            self.assertFalse(portal["sealed"](boot, revision, bad, "SKYDIVE_PERSISTENT", 1000))


if __name__ == "__main__":
    unittest.main()
