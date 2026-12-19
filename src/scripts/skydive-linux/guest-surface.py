"""One in-memory editor for one generated 640x360 image, owned by its media child.

The owner serializes calls on the source loop. It alone checks consent,
readiness and explicit use. This object cannot request any of them. Paste
pixels(g) at the beginning of a fresh luma plane only when it is non-None.
Never reuse a previously returned plane after interruption or Stop.
"""
from PIL import Image, ImageDraw, ImageFont


WIDTH, HEIGHT, BAND_HEIGHT = 640, 360, 64
FIELD = (16, 6, 494, 58)
CLEAR = (508, 6, 624, 58)
START, CELL, LIMIT = 35, 18, 24
FONT = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", 24)


def _inside(rect, x, y):
    left, top, right, bottom = rect
    return left <= x < right and top <= y < bottom


def _box(draw, rect, **styles):
    # Pillow paints both endpoints. Keep the exact same half-open boxes
    # for painting and hit testing, including the last row and column.
    left, top, right, bottom = rect
    draw.rectangle((left, top, right - 1, bottom - 1), **styles)


class GuestSurface:
    """Only local image operations. No key sequences, events, or external targets."""

    def __init__(self):
        self._generation = -1
        self._stopped = False
        self._reset()

    def _reset(self):
        self._active = False
        self._text = ""
        self._caret = None
        self._cache = None

    def _live(self, g):
        return self._active and type(g) is int and g == self._generation

    def activate(self, g):
        if (self._stopped or self._active or type(g) is not int
                or not self._generation < g < 2**53):
            return False
        self._generation = g
        self._active = True
        return True

    def interrupt(self, g):
        if not self._live(g):
            return False
        self._reset()
        return True

    def stop(self):
        if self._stopped:
            return False
        self._stopped = True
        self._reset()
        return True

    def click(self, g, x, y):
        """Image coordinates only. An in-image miss blurs but is not a hit."""
        if (not self._live(g) or type(x) is not int or type(y) is not int
                or not (0 <= x < WIDTH and 0 <= y < HEIGHT)):
            return False
        self._cache = None
        if _inside(FIELD, x, y):
            # Choose the nearest insertion point, with ties going right.
            column = (x - START + CELL // 2) // CELL
            self._caret = max(0, min(column, len(self._text)))
        elif _inside(CLEAR, x, y):
            self._text = ""
            self._caret = 0
        else:
            self._caret = None
            return False
        return True

    def insert(self, g, text):
        """Single-line fixed cells. Unsupported or oversized edits are atomic refusals."""
        if (not self._live(g) or self._caret is None or type(text) is not str
                or not 0 < len(text) <= LIMIT - len(self._text)
                or not text.isascii() or not text.isprintable()):
            return False
        i = self._caret
        self._text = self._text[:i] + text + self._text[i:]
        self._caret += len(text)
        self._cache = None
        return True

    def key(self, g, name):
        """Local editor actions only. Reject unsupported names and no-op edits."""
        if not self._live(g) or self._caret is None or type(name) is not str:
            return False
        i = self._caret
        end = len(self._text)
        if name == "ArrowLeft" and i:
            self._caret = i - 1
        elif name == "ArrowRight" and i < end:
            self._caret = i + 1
        elif name == "Home" and i:
            self._caret = 0
        elif name == "End" and i < end:
            self._caret = end
        elif name == "Backspace" and i:
            self._text = self._text[:i - 1] + self._text[i:]
            self._caret = i - 1
        elif name == "Delete" and i < end:
            self._text = self._text[:i] + self._text[i + 1:]
        elif name == "Escape":
            self._caret = None
        else:
            return False
        self._cache = None
        return True

    def pixels(self, g):
        """Immutable row-major 640x64 I420 Y values, no other frame or audio data."""
        if not self._live(g):
            return None
        if self._cache is not None:
            return self._cache
        band = Image.new("L", (WIDTH, BAND_HEIGHT), 26)
        draw = ImageDraw.Draw(band)
        focused = self._caret is not None
        _box(draw, FIELD, fill=44, outline=235 if focused else 123, width=3)
        _box(draw, CLEAR, fill=213)
        draw.text((566, 31), "Clear", font=FONT, fill=26, anchor="mm")
        if not self._text and not focused:
            draw.text((START, 31), "Click to type", font=FONT, fill=163, anchor="lm")
        for index, char in enumerate(self._text):
            draw.text((START + CELL * index + CELL // 2, 31), char,
                      font=FONT, fill=235, anchor="mm")
        if focused:
            x = START + self._caret * CELL
            draw.rectangle((x - 1, 16, x + 1, 47), fill=235)
        self._cache = band.tobytes()
        return self._cache
