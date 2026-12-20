"""Check denial cases without a bus connection, monitor, choice or grant."""
from pathlib import Path
import json
import runpy
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import gi
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, GLib

provider = runpy.run_path(str(Path(__file__).with_name("portal-consent.py")))
selects_monitor = provider["monitor_selected"]
native = runpy.run_path(str(Path(__file__).with_name("native-portal.py")))


class PlasmaLayout(unittest.TestCase):
    def setUp(self):
        self.outputs = [
            dict(name=name, enabled=True, connected=True, pos=dict(x=x, y=0),
                 size=dict(width=1920, height=1080), scale=1)
            for name, x in [("DP-1", 0), ("DP-2", 1920)]]
        self.monitors = [self.monitor("DP-1", 0, 0), self.monitor("DP-2", 1920, 0)]

    @staticmethod
    def monitor(name, x, y, w=1920, h=1080):
        area = Gdk.Rectangle()
        area.x, area.y, area.width, area.height = x, y, w, h
        return SimpleNamespace(get_geometry=lambda: area, get_model=lambda: name)

    def layout(self, **stream):
        display = SimpleNamespace(get_n_monitors=lambda: len(self.monitors),
                                  get_monitor=self.monitors.__getitem__,
                                  get_primary_monitor=lambda: self.monitors[0])
        with patch("subprocess.check_output", return_value=json.dumps(dict(outputs=self.outputs))):
            return native["kde_layout"](display, stream)

    def test_correct_combined_and_single(self):
        primary, geometry, group = self.layout(size=(3840, 1080))
        self.assertEqual((primary, geometry.width, len(group)), (self.monitors[0], 3840, 2))
        selected, _, group = self.layout(position=(1920, 0), size=(1920, 1080))
        self.assertEqual(group, [self.monitors[1]])
        self.assertIs(selected, self.monitors[1])

    def test_origin_does_not_establish_scope(self):
        for size in [(3840, 1080), (900, 900), (1920, -1), (1920, 1080.0), None]:
            with self.subTest(size=size), self.assertRaises(native["AmbiguousMonitor"]):
                self.layout(position=(0, 0), size=size)
        self.monitors.pop()
        self.outputs.pop()
        self.assertEqual(len(self.layout(size=(1920, 1080))[2]), 1)
        for size in [(900, 900), None]:
            with self.assertRaises(native["AmbiguousMonitor"]):
                self.layout(size=size)

    def test_mismatched_monitors_or_layout(self):
        for other in [self.monitor("DP-2", 0, 1080), self.monitor("DP-2", 1900, 0),
                      self.monitor("DP-1", 1920, 0)]:
            self.monitors[1] = other
            with self.assertRaises(native["AmbiguousMonitor"]):
                self.layout(size=(3840, 1080))
        self.outputs.pop()
        with self.assertRaises(native["AmbiguousMonitor"]):
            self.layout(size=(1920, 1080))

    def test_fractional_scale_rotation_gap_and_xwayland_translation(self):
        self.outputs[1].update(size=dict(width=1620, height=2880), scale=1.5,
                               pos=dict(x=2000, y=-420))
        self.monitors = [self.monitor("XWAYLAND0", 0, 525, 2400, 1350),
                         self.monitor("XWAYLAND1", 2500, 0, 1350, 2400)]
        _, geometry, group = self.layout(logical_size=(3080, 1920))
        self.assertEqual((geometry.width, geometry.height, len(group)), (3850, 2400, 2))


class PlasmaConsent(unittest.TestCase):
    def setUp(self):
        self.handlers = {}
        connect = lambda event, handler: self.handlers.update({event: handler})
        self.monitor = SimpleNamespace(connect=connect)
        self.display = SimpleNamespace(get_monitor=lambda _: self.monitor, get_n_monitors=lambda: 2,
                                       connect=connect)
        self.request = SimpleNamespace(session_closed=False, stream=(1, {}), restoring=True,
                                       bus=SimpleNamespace(is_closed=lambda: False))

    def approve(self, count, answer, current=lambda: True):
        approve = native["approve_layout"]
        group = (self.monitor, None, [self.monitor] * count)
        with patch.dict(approve.__globals__, kde_layout=lambda *_: group, confirm_workspace=answer):
            return approve(self.display, None, self.request, lambda *_: True, lambda: False, current)

    def test_single_monitor_has_no_additional_prompt(self):
        self.assertIsNotNone(self.approve(1, self.fail))

    def test_combined_scope_needs_its_own_decision_even_on_restore(self):
        for restoring in (True, False):
            self.request.restoring = restoring
            counts = []
            self.assertIsNone(self.approve(2, lambda _, n, *_args: counts.append(n)))
            self.assertEqual(counts, [2])
            self.assertIsNotNone(self.approve(2, lambda *_: True))

    def test_layout_change_during_confirmation_prevents_sharing(self):
        for event in ("monitor-added", "monitor-removed", "notify::geometry", "notify::scale-factor"):
            self.request.session_closed = False

            def change(*_):
                self.handlers[event]()
                return True

            self.assertIsNone(self.approve(2, change))
            self.assertTrue(self.request.session_closed)

    def test_retired_grant_never_opens(self):
        self.assertIsNone(self.approve(2, self.fail, lambda: False))
        self.assertIsNone(self.approve(2, lambda *_: True, iter([True, False]).__next__))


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
