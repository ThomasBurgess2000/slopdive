"""Local image tests. No service, device, capture, desktop or supplied text."""
from pathlib import Path
import runpy
import unittest

from PIL import Image


Surface = runpy.run_path(str(Path(__file__).with_name("guest-surface.py")))["GuestSurface"]


def focused():
    s = Surface()
    assert s.activate(0) and s.click(0, 20, 20)
    return s


def picture(s, g=0):
    data = s.pixels(g)
    assert type(data) is bytes and len(data) == 640 * 64
    return Image.frombytes("L", (640, 64), data)


def caret(s, column):
    x = 35 + column * 18
    return picture(s).crop((x - 1, 16, x + 2, 48)).getextrema() == (235, 235)


class Editor(unittest.TestCase):
    def test_actual_pixels_and_hit_rectangles(self):
        s = Surface()
        self.assertIsNone(s.pixels(0))
        self.assertTrue(s.activate(0))
        idle = picture(s)
        self.assertEqual(idle.getpixel((16, 6)), 123)
        self.assertEqual(idle.getpixel((493, 57)), 123)
        self.assertEqual(idle.getpixel((508, 6)), 213)
        self.assertEqual(idle.getpixel((623, 57)), 213)
        self.assertEqual(idle.crop((520, 10, 610, 52)).getextrema(), (26, 213))
        self.assertFalse(s.insert(0, "x"))
        for point in ((16, 6), (493, 57), (16, 57), (493, 6)):
            self.assertTrue(s.click(0, *point))
            self.assertTrue(caret(s, 0))
            self.assertEqual(picture(s).getpixel(point), 235)
            self.assertTrue(s.key(0, "Escape"))
        for point in ((508, 6), (623, 57), (508, 57), (623, 6)):
            self.assertTrue(s.click(0, 45, 32))
            self.assertTrue(s.insert(0, "A"))
            self.assertTrue(caret(s, 1))
            self.assertEqual(picture(s).crop((38, 14, 52, 50)).getextrema(), (44, 235))
            self.assertTrue(s.click(0, *point))
            self.assertTrue(caret(s, 0))
            self.assertEqual(picture(s).crop((38, 14, 52, 50)).getextrema(), (44, 44))

    def test_valid_misses_blur_without_erasing(self):
        s = focused()
        self.assertTrue(s.insert(0, "AB"))
        text = s.pixels(0)
        for point in ((15, 20), (494, 20), (30, 5), (30, 58), (507, 20), (624, 20),
                      (520, 5), (520, 58), (0, 0), (639, 359), (320, 290)):
            self.assertFalse(s.click(0, *point))
            self.assertFalse(caret(s, 2))
            self.assertFalse(s.insert(0, "Z"))
            self.assertFalse(s.key(0, "Backspace"))
            self.assertTrue(s.click(0, 490, 30))
            self.assertTrue(text == s.pixels(0))

    def test_invalid_coordinates_and_edits_never_change_pixels_or_focus(self):
        s = focused()
        before = s.pixels(0)
        for point in ((640, 35), (40, 360), (20, -1), (-1, 7), (True, 8), (25, 6.0),
                      (None, None), ("25", 9), (26, False), (10**10, 2)):
            self.assertFalse(s.click(0, *point))
        for value in (None, False, 7, b"A", "", "\t", "\n", "\0", "a\x7f", "é", "😀", "a" * 25):
            self.assertFalse(s.insert(0, value))
        for name in (None, ["Delete"], "Enter", "Tab", "Backspace", "Delete",
                     "Home", "End", "ArrowLeft", "ArrowRight", "Ctrl+V", "F5"):
            self.assertFalse(s.key(0, name))
        self.assertIs(s.pixels(0), before)
        self.assertTrue(s.insert(0, "W" * 24))
        self.assertTrue(caret(s, 24))
        self.assertTrue(s.key(0, "Backspace"))
        full = s.pixels(0)
        self.assertFalse(s.insert(0, "xy"))
        self.assertIs(s.pixels(0), full)
        self.assertTrue(s.insert(0, "!"))

    def test_midpoint_hit_and_edit_sequence(self):
        s = focused()
        self.assertTrue(s.insert(0, "ABCD"))
        self.assertTrue(s.click(0, 61, 42))
        self.assertTrue(caret(s, 1))
        self.assertTrue(s.click(0, 62, 42))
        self.assertTrue(caret(s, 2))
        self.assertTrue(s.insert(0, "xy"))
        for name, column in (("ArrowLeft", 3), ("Delete", 3), ("ArrowRight", 4),
                             ("Backspace", 3), ("Home", 0), ("End", 4)):
            self.assertTrue(s.key(0, name))
            self.assertTrue(caret(s, column))
        expected = focused()
        self.assertTrue(expected.insert(0, "ABxD"))
        self.assertTrue(s.pixels(0) == expected.pixels(0))
        self.assertTrue(s.key(0, "Escape"))
        self.assertFalse(s.insert(0, "Z"))

    def test_interrupt_generation_and_owner_isolation(self):
        s, other = focused(), focused()
        empty = other.pixels(0)
        self.assertTrue(s.insert(0, "local"))
        self.assertFalse(s.activate(0))
        self.assertFalse(s.activate(1))
        self.assertFalse(s.interrupt(1))
        self.assertTrue(s.pixels(0) != empty)
        self.assertIs(other.pixels(0), empty)
        self.assertTrue(s.interrupt(0))
        for old in (-1, 0, True, "1", 1.0, 2**53):
            self.assertFalse(s.activate(old))
        self.assertIsNone(s.pixels(0))
        self.assertTrue(s.activate(1))
        self.assertFalse(s.insert(1, "no focus"))
        self.assertTrue(s.click(1, 100, 20))
        self.assertTrue(s.pixels(1) == empty)
        for old in (0, 2, True, 1.0, None):
            self.assertFalse(s.click(old, 0, 0))
            self.assertFalse(s.insert(old, "old"))
            self.assertFalse(s.key(old, "Escape"))
            self.assertFalse(s.interrupt(old))
            self.assertIsNone(s.pixels(old))
        self.assertTrue(s.insert(1, "fresh"))
        self.assertTrue(s.stop())
        self.assertFalse(s.stop())
        self.assertIsNone(s.pixels(1))
        self.assertFalse(s.activate(2))
        self.assertFalse(s.insert(1, "late"))
        self.assertTrue(other.insert(0, "independent"))
        unused = Surface()
        self.assertTrue(unused.stop())
        self.assertFalse(unused.activate(0))


if __name__ == "__main__":
    unittest.main()
