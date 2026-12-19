"""One non-focusing notice. No portal, audio, network or desktop input access."""
import json
import sys

import gi
gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, GLib, Gtk, Pango


def show(note, finish):
    win = Gtk.Window(type=Gtk.WindowType.POPUP)
    win.set_title("Skydive" if note.get("commands") else "Skydive usage")
    win.set_accept_focus(False)
    win.set_focus_on_map(False)
    win.set_keep_above(True)
    win.set_decorated(False)
    win.set_resizable(False)
    win.set_skip_taskbar_hint(True)
    visual = win.get_screen().get_rgba_visual()
    if visual:
        win.set_visual(visual)
    style = Gtk.CssProvider()
    style.load_from_data(b"""
        window {background:transparent;}
        #notice {background:#24252a;border:1px solid #56575d;border-radius:18px;padding:12px 14px;}
        label {color:#f7f7fa;font: bold 15px Cantarell,sans-serif;}
        #detail {color:#c8c9cf;font-weight:normal;font-size:13px;}
        button {border:0;box-shadow:none;background:#3e4046;border-radius:18px;padding:4px 12px;min-height:24px;}
        button label {font-size:14px;}
        button:hover {background:#595b61;}
        #dismiss {padding:4px;background:transparent;}
        #dismiss:hover {background:#494b52;}
        #continue {background:#f2f2f4;}
        #continue label {color:#212126;}
        #continue:hover {background:#d2d6dc;}
        trough, progress {min-height:4px;border:0;border-radius:3px;background:#51535a;}
        progress {background:#f5be66;}
    """)
    Gtk.StyleContext.add_provider_for_screen(win.get_screen(), style, 800)
    row = Gtk.Box(spacing=12)
    row.set_name("notice")
    win.add(row)
    text = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
    row.pack_start(text, True, True, 0)
    for key in ("title", "detail"):
        if note.get(key):
            label = Gtk.Label(label=note[key], xalign=0)
            label.set_name(key)
            label.set_line_wrap(True)
            label.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR)
            label.set_max_width_chars(42)
            label.set_lines(4)
            label.set_ellipsize(Pango.EllipsizeMode.END)
            text.pack_start(label, False, False, 0)
    if note.get("percent") is not None:
        progress = Gtk.ProgressBar()
        progress.set_fraction(note["percent"] / 100)
        text.pack_start(progress, False, False, 3)
    for key, caption in (("continue", "Continue" if note.get("confirm") else None),
                         ("action", note.get("action")), ("dismiss", "×")):
        if caption:
            button = Gtk.Button(label=caption)
            button.set_name(key)
            button.set_valign(Gtk.Align.CENTER)
            button.set_can_focus(False)
            button.get_accessible().set_name("Dismiss notice" if key == "dismiss" else caption)
            button.connect("clicked", lambda _, value=key: finish(value))
            row.pack_start(button, False, False, 0)
    display = win.get_display()
    _, x, y = display.get_default_seat().get_pointer().get_position()
    area = display.get_monitor_at_point(x, y).get_workarea()
    row.show_all()
    size = win.get_preferred_size()[1]
    win.move(area.x + max(0, (area.width - size.width) // 2),
             area.y + max(0, min(76, area.height - size.height)))
    win.show_all()
    return win


if __name__ == "__main__":
    def reply(value):
        print(value, flush=True)
        Gtk.main_quit()
        return False

    message = json.loads(sys.stdin.readline())
    window = show(message, reply)
    GLib.idle_add(lambda: print("visible", flush=True) if window.get_mapped() else None)
    GLib.io_add_watch(sys.stdin, GLib.PRIORITY_DEFAULT, GLib.IO_HUP | GLib.IO_ERR,
                      lambda *_: Gtk.main_quit())
    if message.get("transient"):
        GLib.timeout_add(20000, reply, "dismiss")
    Gtk.main()
