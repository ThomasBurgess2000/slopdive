"""One button advances a blue canvas to green, then red on a second click."""
import sys

from guard import require_fixture

require_fixture()

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk

win = Gtk.Window(title=sys.argv[1])
win.set_decorated(False)
win.move(0, 0)
win.set_default_size(640, 360)
box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
win.add(box)
canvas = Gtk.DrawingArea()
box.pack_start(canvas, True, True, 0)
button = Gtk.Button(label="Advance test colour")
box.pack_start(button, False, False, 0)
count = 0


def draw(widget, ctx):
    colours = ((0, 0, 1), (0, 1, 0), (1, 0, 0))
    ctx.set_source_rgb(*colours[min(count, 2)])
    ctx.paint()


def advance(*_):
    global count
    count += 1
    print(count, flush=True)
    canvas.queue_draw()


canvas.connect("draw", draw)
button.connect("clicked", advance)
win.connect("destroy", Gtk.main_quit)
win.show_all()
Gtk.main()
