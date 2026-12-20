"""Check translation and revocation without a desktop or any input device."""
import runpy
from pathlib import Path
import unittest
from gi.repository import GLib
code = runpy.run_path(str(Path(__file__).with_name("guest-desktop.py")))


class Events:
    stream = (64, {})
    session = "/session"
    GLib = GLib
    def __init__(self):
        self.actions = []

    def call(self, path, interface, name, arguments):
        self.actions.append((name, *arguments.unpack()[2:]))


class DesktopTests(unittest.TestCase):
    def setUp(self):
        self.r = Events()
        self.active = True
        self.controls = code["Controls"](self.r, lambda: self.active)

    def apply(self, op, **fields):
        return self.controls.apply(dict(type="computer." + op, **fields), (1200, 900))

    def test_combined_grant_uses_device_restore_only(self):
        class Parent:
            GLib = GLib
            session = "/org/freedesktop/portal/desktop/session/owner"
            presented = False
            session_closed = False
            def request(self, method, signature, prefix, options):
                self.options = options
        request = code["remote_request"]({"ScreenCastRequest":Parent})()
        request.saved = True
        request.restore_token = "local-format-test"
        sources = request.selection_options()
        self.assertEqual(request.options["types"].unpack(), 3)
        self.assertEqual(request.options["persist_mode"].unpack(), 2)
        self.assertEqual(request.options["restore_token"].unpack(), "local-format-test")
        self.assertTrue(request.restoring)
        self.assertFalse({"persist_mode","restore_token"}.intersection(sources))
        self.assertFalse(sources["multiple"].unpack())
        request.start_result(GLib.Variant("a{sv}",{"devices":GLib.Variant("u",1)}))
        self.assertFalse(request.selected)

    def test_accurate_motion(self):
        self.apply("move", x={"absolute": 319}, y={"absolute": 210})
        self.assertEqual(self.r.actions, [("NotifyPointerMotionAbsolute",64,319.5*1200/640,210.5*900/360)])
        with self.assertRaises(ValueError):
            self.apply("move", x={"absolute": -1}, y={"absolute": 40})
        self.apply("click",button="right")
        self.assertEqual(self.r.actions[-2:], [("NotifyPointerButton",273,1),("NotifyPointerButton",273,0)])

    def test_text_press_hold_and_release(self):
        self.apply("text",text="Hi+7")
        self.apply("press",key="enter")
        self.assertEqual([s for _,s,p in self.r.actions if p],[72,105,43,55,65293])
        self.apply("hold",key="shift")
        self.controls.release()
        self.assertFalse(self.controls.down)
        self.active=False
        with self.assertRaises(ValueError):
            self.apply("click",button="left")

    def test_mac_switcher_keeps_ctrl_tab_for_browser_tabs(self):
        for operation, args in [("hotkey", {"name":"cmd+tab"}),
                                ("hotkey", {"name":"app_switcher"}),
                                ("press", {"key":"Tab","modifiers":["command"]})]:
            self.r.actions.clear()
            self.apply(operation, **args)
            self.assertEqual([s for _,s,p in self.r.actions if p], [0xffe9,0xff09])
        self.r.actions.clear()
        self.apply("press",key="Tab",modifiers=["ctrl"])
        self.assertEqual([s for _,s,p in self.r.actions if p], [0xffe3,0xff09])


if __name__ == "__main__":
    unittest.main()
