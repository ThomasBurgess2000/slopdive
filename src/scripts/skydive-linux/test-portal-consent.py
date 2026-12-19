"""Check denial cases without a bus connection, monitor, choice or grant."""
from pathlib import Path
import runpy
import tempfile
import unittest

from gi.repository import GLib

provider = runpy.run_path(str(Path(__file__).with_name("portal-consent.py")))
selects_monitor = provider["monitor_selected"]


class RejectSelection(unittest.TestCase):
    def test_private_restore_reference_rotates_once_and_rejects_links(self):
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory) / "choice"
            provider["store_token"](p, "offline-reference")
            self.assertEqual(p.stat().st_mode & 0o777, 0o600)
            self.assertEqual(provider["take_token"](p), "offline-reference")
            self.assertIsNone(provider["take_token"](p))
            other = p.with_name("unrelated")
            other.write_text("other")
            p.symlink_to(other)
            self.assertIsNone(provider["take_token"](p))
            self.assertTrue(other.exists())

    def test_missing_wrong_and_empty_results(self):
        for value in [GLib.Variant("s", ""), GLib.Variant("a{sv}", {}),
                      GLib.Variant("a{sv}", {"streams": GLib.Variant("s", "")}),
                      GLib.Variant("a{sv}", {"streams": GLib.Variant("a(ua{sv})", [])})]:
            self.assertFalse(selects_monitor(value, GLib))

    def test_bad_node_untyped_nonmonitor_and_ambiguous_source(self):
        other = {"source_type": GLib.Variant("u", 2)}
        for streams in [[(0, {})], [(1, {})], [(1, other)], [(1, other), (2, other)],
                        [(1, {"source_type": GLib.Variant("s", "monitor")})]]:
            value = GLib.Variant("a{sv}", {"streams": GLib.Variant("a(ua{sv})", streams)})
            self.assertFalse(selects_monitor(value, GLib))

    def test_unpresented_or_retired_response_is_ignored(self):
        request = object.__new__(provider["MonitorRequest"])
        request.presented = False
        request.start_result(None)
        self.assertFalse(request.selected)
        request.presented = True
        request.session_closed = True
        request.start_result(None)
        self.assertFalse(request.selected)


if __name__ == "__main__":
    unittest.main()
