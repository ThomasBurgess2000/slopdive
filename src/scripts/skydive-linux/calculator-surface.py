"""Private Calculator pixels and single-use button hits. No input devices or IPC.

Run inside the sealed test desktop only. The owner cancels via the supplied
event. This module does not grant consent, interpret speech or accept a
transcript, application name, executable, key, text or arbitrary action.
"""
from dataclasses import dataclass
import os
from pathlib import Path
import re
import subprocess
import time
from types import MappingProxyType

from guard import require_fixture

require_fixture(calculator=True)
import pyatspi


@dataclass(frozen=True, eq=False)
class Frame:
    pixels: bytes
    open: bool
    buttons: MappingProxyType
    captured_ns: int


def _children(node):
    if not 0 <= node.childCount <= 256:
        raise RuntimeError("Unexpected Calculator widget count")
    for i in range(node.childCount):
        yield node.getChildAtIndex(i)


def _walk(node, depth=0):
    yield node
    if depth < 14:
        for child in _children(node):
            if child:
                yield from _walk(child, depth + 1)


class CalculatorSurface:
    """The caller owns the desktop lifetime. Frames are consumed by identity."""

    def __init__(self, cancelled):
        require_fixture(calculator=True)
        import gi
        gi.require_version("Gtk", "3.0")
        from gi.repository import Gtk
        from Xlib import display
        from PIL import Image
        self._image = Image
        self._gtk = Gtk
        self._cancelled = cancelled
        self._closed = False
        self._latest = self._process = None
        self._pressed = ""
        self._controls = {}
        self._output = None
        self.product = None
        self._corrected = False
        self._live()
        self._x = display.Display()
        if self._x.has_extension("XTEST"):
            raise RuntimeError("Unexpected injection extension")
        self._bus = pyatspi.Registry.getDesktop(0)
        self._window = Gtk.Window(title="Private workspace")
        self._window.set_decorated(False)
        self._window.set_default_size(640, 360)
        page = Gtk.Fixed()
        self._button = Gtk.Button(label="Calculator")
        self._opening = False
        self._button.connect("clicked", self._launch)
        self._button.set_size_request(220, 72)
        page.put(self._button, 210, 144)
        self._window.add(page)
        self._window.show_all()
        self._spend(.15)

    def _launch(self, _button):
        if not self._opening or self._closed or self._process is not None or self._cancelled.is_set():
            return
        self._window.hide()
        self._process = subprocess.Popen(["/usr/bin/gnome-calculator"], stdin=subprocess.DEVNULL,
                                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def _live(self):
        if self._closed or self._cancelled.is_set():
            raise RuntimeError("Retired Calculator owner")

    def _spend(self, seconds):
        until = time.monotonic() + seconds
        while time.monotonic() < until:
            self._live()
            while self._gtk.events_pending():
                self._gtk.main_iteration_do(False)
            time.sleep(.01)

    def _window_for(self, pid):
        # Reject overlays, new windows and unrelated applications. Only the
        # one generated window's own image is read, never the root desktop.
        from Xlib import X
        visible = [w for w in self._x.screen().root.query_tree().children
                   if w.get_attributes().map_state == X.IsViewable
                   and w.get_attributes().win_class == X.InputOutput]
        if len(visible) != 1:
            return
        window = visible[0]
        prop = window.get_full_property(self._x.intern_atom("_NET_WM_PID"), X.AnyPropertyType)
        if prop and len(prop.value) == 1 and prop.value[0] == pid:
            return window

    def _layout(self):
        process = self._process
        if process is None:
            window = self._window_for(os.getpid())
            if not window or window.id != self._window.get_window().get_xid():
                return
            box = self._button.get_allocation()
            return window, {"launch": (self._button, (box.x, box.y, box.width, box.height))}, None
        if process.poll() is not None:
            raise RuntimeError("Calculator closed")
        window = self._window_for(process.pid)
        if not window or Path("/proc", str(process.pid), "exe").resolve() != Path("/usr/bin/gnome-calculator"):
            return
        apps = [a for a in _children(self._bus) if a and a.get_process_id() == process.pid]
        if len(apps) != 1:
            return
        buttons, outputs = {}, []
        for node in _walk(apps[0]):
            role = node.getRoleName()
            # Debian 13's AT-SPI 2.56 reports the GTK 4 push-button
            # role as "button". Keep the exact controls and click checks.
            if role not in ("push button", "button", "text"):
                continue
            box = tuple(node.queryComponent().getExtents(pyatspi.WINDOW_COORDS))
            if role == "text":
                outputs.append((node, box))
                continue
            name = {"×": "*", "Multiply": "*", "Equals": "=", "Calculate Result": "="}.get(node.name, node.name or "")
            if len(name) != 1 or name not in "0123456789*=":
                continue
            action = node.queryAction()
            if name in buttons or action.nActions != 1 or action.getName(0) != "click":
                return
            buttons[name] = (node, box)
        if len(buttons) != 12 or not outputs:
            return
        return window, buttons, max(outputs, key=lambda v: v[1][3])

    def frame(self):
        from Xlib import X
        self._live()
        self._latest = None
        until = time.monotonic() + 4
        while True:
            self._spend(.03)
            layout = self._layout()
            if layout:
                break
            if time.monotonic() >= until:
                raise RuntimeError("No unique Calculator layout")
        window, buttons, output = layout
        rect = window.get_geometry()
        width, height = rect.width, rect.height
        if rect.depth not in (24, 32) or width > 1280 or height > 720 or width < 250 or height < 300:
            raise RuntimeError("Unexpected private window geometry")
        self._live()
        raw = window.get_image(0, 0, width, height, X.ZPixmap, 0xffffff)
        # Acquisition completion on the media child's Linux clock. Record
        # before scaling or transmitting. It is never supplied by a command.
        captured_ns = time.monotonic_ns()
        if len(raw.data) != width * height * 4:
            raise RuntimeError("Unsupported window pixel format")
        image = self._image.frombytes("RGB", (width, height), raw.data, "raw", "BGRX").convert("L")
        # Preserve aspect ratio. The returned image and the hit transform
        # use exactly the same destination width, height and origin.
        scale = min(640 / width, 360 / height)
        w, h = round(width * scale), round(height * scale)
        left, top = (640 - w) // 2, (360 - h) // 2
        target = self._image.new("L", (640, 360), 26)
        target.paste(image.resize((w, h)), (left, top))
        def project(box):
            x, y, dx, dy = box
            if not (dx > 0 and dy > 0 and x >= 0 and y >= 0 and x + dx <= width and y + dy <= height):
                raise RuntimeError("Button outside Calculator")
            return (left + (x*w+width-1)//width, top + (y*h+height-1)//height,
                    left + (x+dx)*w//width, top + (y+dy)*h//height)
        self._controls = {key: project(box) for key, (_, box) in buttons.items()}
        # A running process and accessible nodes alone do not prove the
        # launcher/keypad made it into this exact outgoing image.
        for bounds in self._controls.values():
            low, high = target.crop(bounds).getextrema()
            if high - low < 60:
                raise RuntimeError("Unpainted Calculator control")
        self._geometry = (window.id, width, height, {key: box for key, (_, box) in buttons.items()})
        self._output = None
        if output:
            # The read-only GTK text area can overhang the left edge by
            # its scroll margin. Inspect only its visible intersection.
            # All actionable button rectangles still have to fit in full.
            x, y, dx, dy = output[1]
            l, t = max(0, x), max(0, y)
            box = (l, t, min(width, x + dx) - l, min(height, y + dy) - t)
            self._output = (output[0], project(box))
        self._live()
        self._latest = Frame(target.tobytes(), self._process is not None,
                             MappingProxyType(self._controls.copy()), captured_ns)
        return self._latest

    def correct(self, frame, digit):
        """A new number after Equals starts a fresh entry in GNOME Calculator."""
        self._live()
        if (self._corrected or self.product is None or frame is not self._latest or
                not self._pressed.endswith("=") or type(digit) is not str or not re.fullmatch("[0-9]", digit)):
            return False
        self._corrected = True
        self.product = None
        self._pressed = ""
        return self.press(frame, digit)

    def press(self, frame, button):
        """Resolve one locally verified button on exactly the last observation."""
        self._live()
        if frame is not self._latest or frame is None or type(button) is not str or button not in frame.buttons:
            return False
        left, top, right, bottom = frame.buttons[button]
        if not self.hit(frame, (left + right) // 2, (top + bottom) // 2):
            return False
        # Acceptance of an accessibility action is not a visible outcome.
        # Check only the display area, excluding the pressed button and
        # the surrounding chrome. Never feed the expected result into GTK.
        from PIL import ImageChops
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            observed = self.frame()
            if not observed.open or observed.pixels == frame.pixels:
                continue
            if button == "launch":
                return True
            node, box = self._output
            def crop(item):
                return self._image.frombytes("L", (640, 360), item.pixels).crop(box)
            change = ImageChops.difference(crop(frame), crop(observed))
            if sum(change.histogram()[35:]) < 10:
                continue
            if button == "=":
                a, b = self._pressed[:-1].split("*")
                observed = "".join(node.queryText().getText(0, -1).split())
                value = int(a) * int(b)
                if observed not in (str(value), format(value, ",")):
                    continue
                self.product = int(observed.replace(",", ""))
            self._live()
            return True
        return False

    def hit(self, frame, x, y):
        self._live()
        if (not self._latest or frame is not self._latest or type(x) is not int or type(y) is not int
                or not 0 <= x < 640 or not 0 <= y < 360):
            return False
        self._latest = None
        hits = [key for key, (a, b, c, d) in self._controls.items() if a <= x < c and b <= y < d]
        if len(hits) != 1:
            return False
        key = hits[0]
        layout = self._layout()
        if not layout:
            return False
        window, buttons, _ = layout
        rect = window.get_geometry()
        if (window.id, rect.width, rect.height, {k: b for k, (_, b) in buttons.items()}) != self._geometry:
            return False
        self._live()
        if key == "launch" and self._process is None:
            self._opening = True
            try:
                self._button.clicked()
                return self._process is not None
            finally:
                self._opening = False
        # One bounded multiplication. No expression parser, arbitrary text,
        # menu, history, URL, clipboard, key sequence or coordinate fallback.
        expression = self._pressed + key
        if not re.fullmatch(r"[0-9]{1,4}(?:\*(?:[0-9]{1,4}=?)?)?", expression):
            return False
        node = buttons[key][0]
        action = node.queryAction()
        if action.nActions != 1 or action.getName(0) != "click":
            return False
        self._live()
        if not action.doAction(0):
            return False
        self._pressed = expression
        self._spend(.18)
        return True

    def close(self):
        if self._closed:
            return
        self._closed = True
        self.product = None
        self._latest = self._output = None
        self._controls.clear()
        self._pressed = ""
        self._window.destroy()
        self._x.close()
        if self._process is not None and self._process.poll() is None:
            self._process.terminate()
            self._process.wait(timeout=3)
