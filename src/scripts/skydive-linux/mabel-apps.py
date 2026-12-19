"""Mabel's local equivalent of Spotlight. Only installed application IDs
returned by the desktop catalogue can be launched, without arguments."""
import json
import os
from pathlib import Path
import pwd
import re
import subprocess
import sys
import unicodedata


def desktop_env():
    # The portal owns a private Codex home. An ordinary application needs
    # the same home, app catalogue and bus as a desktop-menu launch.
    user = pwd.getpwuid(os.getuid())
    env = {k: os.environ[k] for k in ("DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "DISPLAY",
           "WAYLAND_DISPLAY", "XAUTHORITY", "LANG", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP",
           "XDG_DATA_DIRS", "PULSE_SERVER") if os.environ.get(k)}
    env.update(HOME=user.pw_dir, USER=user.pw_name, LOGNAME=user.pw_name,
               PATH="/usr/local/bin:/usr/bin:/bin:/snap/bin")
    env.setdefault("XDG_CURRENT_DESKTOP", "GNOME")
    env.setdefault("XDG_DATA_DIRS", ":".join([user.pw_dir + "/.local/share/flatpak/exports/share",
                   "/usr/local/share", "/usr/share", "/var/lib/snapd/desktop", "/var/lib/flatpak/exports/share"]))
    return env


def valid_id(key):
    return bool(isinstance(key, str) and re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9._+-]{0,245}\.desktop", key))


def installed():
    from gi.repository import Gio
    result = []
    for app in Gio.AppInfo.get_all():
        key = app.get_id()
        if not app.should_show() or not valid_id(key):
            continue
        icon = app.get_icon()
        names = icon.get_names() if isinstance(icon, Gio.ThemedIcon) else []
        source = icon.get_file().get_path() if isinstance(icon, Gio.FileIcon) else None
        result.append([app.get_display_name(), key, source or (names[0] if names else "application-x-executable"),
                       app.get_name(), app.get_generic_name() or "", app.get_executable() or "",
                       " ".join(app.get_keywords() or [])])
    return sorted(result)


def normal(value):
    return " ".join(re.findall(r"\w+", unicodedata.normalize("NFKC", value).casefold()))


def matches(catalogue, needle):
    query = normal(needle)
    if needle and not query:
        return []
    def score(row):
        name, key, _, native, generic, exe, keywords = row
        labels = [normal(v) for v in (name, native, generic, os.path.basename(exe)) if v]
        if query in labels:
            return 0
        if any(v.startswith(query) for v in labels):
            return 1
        if any(query in v for v in labels):
            return 2
        combined = " ".join(labels + [normal(key[:-8]), normal(keywords)])
        return 3 if all(part in combined for part in query.split()) else 4
    results = [(score(row), row) for row in catalogue]
    return [row for rank,row in sorted(results) if rank < 4][:6]


def launch(key, env):
    if not valid_id(key):
        raise ValueError("Invalid desktop application")
    return subprocess.Popen(["/usr/bin/gtk-launch", "--", key], cwd=env["HOME"], env=env,
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            start_new_session=True, close_fds=True)


def shortcut(cmd):
    if cmd.get("type") == "computer.hotkey":
        name = str(cmd.get("name", "")).casefold().replace(" ", "")
        return name in ("spotlight", "search", "super", "cmd+space", "command+space", "meta+space", "super+space")
    mods = cmd.get("modifiers")
    return (cmd.get("type") == "computer.press" and str(cmd.get("key", "")).lower() == "space"
            and isinstance(mods, list) and len(mods) == 1 and str(mods[0]).lower() in ("cmd","command","meta","super"))


class Apps:
    def __init__(self, owner, valid):
        self.owner, self.valid = owner, valid
        self.env = desktop_env()
        self.window = None
        self.catalogue = None
        self.child = None
        self.index = subprocess.Popen(["/usr/bin/python3", "-IB", str(Path(__file__).resolve()), "--catalogue"],
            cwd=self.env["HOME"], env=self.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        os.set_blocking(self.index.stdout.fileno(), False)
        self.data = bytearray()
        self.timer = owner.glib.timeout_add(80, self.load)

    def load(self):
        data = self.index.stdout.read()
        if data is not None:
            self.data.extend(data)
        if len(self.data) > 2**21:
            self.index.terminate()
            self.data.clear()
        if data != b"":
            return True
        try:
            self.catalogue = json.loads(self.data) if self.data else []
        except ValueError:
            self.catalogue = []
        self.index.stdout.close()
        self.index.wait()
        self.timer = None
        self.data.clear()
        if self.window:
            self.refresh()
        return False

    def show(self):
        if self.window:
            self.entry.select_region(0, -1)
            self.window.present()
            return
        gtk, gdk = self.owner.gtk, self.owner.gdk
        w = self.window = gtk.Window(type=gtk.WindowType.TOPLEVEL)
        w.set_name("MabelApps")
        w.set_title("Mabel Apps")
        w.set_decorated(False)
        w.set_skip_taskbar_hint(True)
        w.set_skip_pager_hint(True)
        w.set_type_hint(gdk.WindowTypeHint.DIALOG)
        w.set_keep_above(True)
        w.set_resizable(False)
        visual=w.get_screen().get_rgba_visual()
        if visual:
            w.set_visual(visual)
        style = gtk.CssProvider()
        style.load_from_data(b"""
          #MabelApps {background:transparent;}
          #MabelApps #glass {
            background-image:linear-gradient(155deg,rgba(28,44,65,.99),rgba(12,23,39,.99));
            border-radius:26px;box-shadow:0 8px 17px rgba(0,4,12,.31),inset 0 1px rgba(255,255,255,.07);}
          #MabelApps label {color:#eef3fa;font:500 15px Cantarell,sans-serif;}
          #MabelApps #help {color:#b4c5d9;font-size:14px;padding:0 15px 18px;}
          #MabelApps entry, #MabelApps entry:focus {
            background:transparent;color:#f9fbff;caret-color:#ffd884;border:0;
            border-radius:25px;font:21px Cantarell,sans-serif;padding:12px 22px;min-height:38px;
            box-shadow:none;outline:none;}
          #MabelApps entry image {color:#b5c9de;-gtk-icon-shadow:none;}
          #MabelApps entry image.left {margin-right:12px;}
          #MabelApps entry image.right {margin-left:10px;opacity:.7;}
          #MabelApps entry selection {background:#486381;color:white;}
          #MabelApps #tiles {padding:2px 14px 14px;}
          #MabelApps button {background:transparent;border:0;box-shadow:none;
            border-radius:18px;padding:14px 5px 11px;transition:background-color .12s ease;}
          #MabelApps button image {-gtk-icon-shadow:0 4px 5px rgba(0,0,0,.38);}
          #MabelApps button:hover {background:rgba(153,190,241,.12);}
          #MabelApps #selected {background:rgba(177,204,245,.15);}
          #MabelApps #selected label {color:#ffda93;}
        """)
        self.style=style
        gtk.StyleContext.add_provider_for_screen(w.get_screen(),style,820)
        outer=gtk.Box()
        outer.set_border_width(20)
        w.add(outer)
        box=gtk.Box(orientation=gtk.Orientation.VERTICAL,spacing=0)
        box.set_name("glass")
        outer.pack_start(box,True,True,0)
        area = self.owner.workarea if hasattr(self.owner, "workarea") else self.owner.screen
        self.limit = max(1,min(4,(area.width-82)//146))
        width = min(max(460,144*self.limit+22),area.width-58)
        box.set_size_request(width,-1)
        self.entry=gtk.Entry()
        self.entry.set_halign(gtk.Align.FILL)
        self.entry.set_placeholder_text("Search apps")
        self.entry.get_accessible().set_name("Search apps")
        self.entry.set_max_length(120)
        self.entry.set_icon_from_icon_name(gtk.EntryIconPosition.PRIMARY,"system-search-symbolic")
        self.entry.set_icon_from_icon_name(gtk.EntryIconPosition.SECONDARY,"window-close-symbolic")
        self.entry.set_icon_tooltip_text(gtk.EntryIconPosition.SECONDARY,"Close")
        self.entry.connect("icon-release",lambda _,pos,event:self.hide() if pos==gtk.EntryIconPosition.SECONDARY else None)
        self.entry.connect("changed",lambda *_:self.refresh())
        self.entry.connect("activate",lambda *_:self.choose())
        box.pack_start(self.entry,False,False,0)
        self.list=gtk.Box(orientation=gtk.Orientation.HORIZONTAL,spacing=6,homogeneous=True)
        self.list.set_name("tiles")
        self.list.set_halign(gtk.Align.CENTER)
        box.pack_start(self.list,False,False,0)
        self.help=gtk.Label()
        self.help.set_halign(gtk.Align.CENTER)
        self.help.set_name("help")
        self.help.set_no_show_all(True)
        self.list.set_no_show_all(True)
        box.pack_start(self.help,False,False,4)
        self.refresh()
        w.connect("key-press-event",lambda _,e:self.navigate((gdk.keyval_name(e.keyval) or "").lower()))
        w.connect("delete-event",lambda *_:self.hide())
        # Focus can briefly leave during map. Keep the query owned until
        # explicit dismissal or launch so it cannot spill into another app.
        w.move(area.x+(area.width-width-40)//2,area.y+max(60,min(118,round(area.height*.093))))
        w.show_all()
        self.entry.grab_focus()
        w.present()

    def refresh(self):
        gtk=self.owner.gtk
        text=self.entry.get_text()
        for b in self.list.get_children():
            b.destroy()
        self.results=matches(self.catalogue or [],text)[:self.limit] if text.strip() else []
        self.position=0
        for i,(name,key,icon,*_) in enumerate(self.results):
            b=gtk.Button()
            b.set_can_focus(False)
            b.set_tooltip_text(name)
            b.set_size_request(138,-1)
            box=gtk.Box(orientation=gtk.Orientation.VERTICAL,spacing=9)
            img=None
            if os.path.isabs(icon):
                try:
                    picture=self.owner.pixbuf.Pixbuf.new_from_file_at_scale(icon,72,72,True)
                    img=gtk.Image.new_from_pixbuf(picture)
                except (OSError,self.owner.glib.Error):
                    icon="application-x-executable"
            if img is None:
                img=gtk.Image.new_from_icon_name(icon,gtk.IconSize.LARGE_TOOLBAR)
                img.set_pixel_size(72)
            box.pack_start(img,False,False,0)
            label=gtk.Label(label=name,xalign=.5)
            label.set_max_width_chars(15)
            label.set_ellipsize(3)
            box.pack_start(label,True,True,0)
            b.add(box)
            b.connect("clicked",lambda _,index=i:self.choose(index))
            self.list.pack_start(b,False,False,0)
            b.show_all()
        self.list.set_visible(bool(self.results))
        self.highlight()
        self.help.set_visible(bool(text.strip()) and not self.results)
        self.help.set_text("Loading…" if self.catalogue is None else "No matching app")

    def highlight(self):
        for n,child in enumerate(self.list.get_children()):
            child.set_name("selected" if n==self.position else "result")

    def choose(self,index=None):
        i=self.position if index is None else index
        if not self.window or not self.results or not self.valid():
            return False
        try:
            self.child=launch(self.results[i][1],self.env)
        except (OSError, ValueError):
            self.help.set_text("Couldn’t open that app")
            self.help.show()
            return False
        self.owner.emit("MABEL_APPS", state="submitted")
        self.hide()
        return True

    def hide(self):
        if self.window:
            w,self.window=self.window,None
            self.owner.gtk.StyleContext.remove_provider_for_screen(w.get_screen(),self.style)
            w.destroy()
        return True

    def navigate(self,key):
        if key in ("escape","esc"):
            return self.hide()
        if key in ("up","down","arrowup","arrowdown","left","right","arrowleft","arrowright","tab") and self.results:
            self.position=(self.position+(-1 if key in ("up","arrowup","left","arrowleft") else 1))%max(1,len(self.results))
            self.highlight()
            return True
        return False

    def handle(self,cmd):
        if not self.valid():
            return "rejected"
        kind=cmd.get("type")
        if shortcut(cmd):
            self.show()
            self.owner.emit("MABEL_APPS",state="opened")
            return "submitted"
        if not self.window:
            return None
        if kind=="computer.text":
            value=cmd.get("text")
            if not isinstance(value,str) or not value.isprintable() or len(value)>120:
                return "rejected"
            self.entry.delete_selection()
            self.entry.set_position(self.entry.insert_text(value,self.entry.get_position()))
            return "submitted"
        if kind=="computer.press":
            key=str(cmd.get("key",cmd.get("character",""))).lower()
            if key in ("return","enter","kp_enter"):
                return "submitted" if self.choose() else "rejected"
            if self.navigate(key):
                return "submitted"
        return None

    def close(self):
        self.hide()
        if self.timer:
            self.owner.glib.source_remove(self.timer)
            self.index.terminate()
            self.index.stdout.close()
            self.index.wait(timeout=1)
        if self.child:
            self.child.poll()


if __name__=="__main__" and sys.argv[1:]==["--catalogue"]:
    print(json.dumps(installed(),ensure_ascii=False))
