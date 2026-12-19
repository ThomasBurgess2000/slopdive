"""Local input semantics with a recording portal. No live display or input."""
import runpy
from pathlib import Path
import unittest

api = runpy.run_path(str(Path(__file__).with_name("guest-desktop.py")))


class InputCompletion(unittest.TestCase):
    def setUp(self):
        self.events = []
        self.live = True
        self.controls = api["Controls"](None, lambda: self.live)
        self.controls.notify = lambda op, signature, *args: self.events.append((op, *args))

    def apply(self, kind, **options):
        return self.controls.apply({"type": "computer."+kind, **options}, (1280, 720))

    def test_drag_is_held_across_moves(self):
        self.assertEqual(self.apply("drag", button="left"), "submitted")
        for _ in range(6):
            self.apply("move", x={"relative": 1}, y={"relative": -1})
        self.assertEqual(self.controls.down, [("PointerButton", 272)])
        self.assertEqual(self.apply("release"), "submitted")
        self.assertEqual(self.events, [("PointerButton", 272, 1)] +
                         [("PointerMotion", 2, -2)] * 6 + [("PointerButton", 272, 0)])
        self.assertFalse(self.controls.down)

    def test_teardown_and_duplicate_drag(self):
        self.apply("drag", button="right")
        self.apply("drag", button="right")
        self.live = False
        self.controls.release()
        self.assertEqual(self.events, [("PointerButton", 273, 1), ("PointerButton", 273, 0)])

    def test_direct_drag(self):
        self.apply("drag", x={"relative": 2}, y={"relative": 1})
        self.assertEqual(self.events, [("PointerButton",272,1),("PointerMotion",4,2),("PointerButton",272,0)])

    def test_incomplete_coordinate_pair_has_no_effect(self):
        with self.assertRaises(ValueError):
            self.apply("drag",x={"relative":1})
        self.assertFalse(self.events)

    def test_click_and_typing_finish_with_release(self):
        self.apply("click")
        self.apply("text",text="abc")
        self.assertEqual([e[-1] for e in self.events],[1,0]*4)
        self.assertFalse(self.controls.down)

    def test_release_error_is_not_success(self):
        self.apply("drag")
        def rejected(*args):
            raise RuntimeError("portal failure")
        self.controls.notify = rejected
        with self.assertRaises(ValueError):
            self.apply("release")


if __name__ == "__main__":
    unittest.main()
