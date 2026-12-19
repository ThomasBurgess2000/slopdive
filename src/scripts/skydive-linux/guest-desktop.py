"""GNOME RemoteDesktop actions and capture on the user-approved VM monitor.

Loaded only by the trusted guest portal owner. All actions use its existing
D-Bus connection and exact session. There is no network or device listener.
"""
import base64
import ctypes
import json
import math
import os
import re
import select
import time

REMOTE = "org.freedesktop.portal.RemoteDesktop"
SCREEN = "org.freedesktop.portal.ScreenCast"
ROOT = "/org/freedesktop/portal/desktop"
WIDTH, HEIGHT = 640, 360


def require(value):
    if not value:
        raise ValueError("Invalid desktop operation")


def remote_request(base):
    class Request(base["ScreenCastRequest"]):
        selected = False
        stream = None
        saved = None
        restore_token = None
        replacement = None

        def call(self, path, interface, method, args=None):
            if interface == SCREEN and method in ("CreateSession", "SelectDevices", "Start"):
                interface = REMOTE
            return super().call(path, interface, method, args)

        def selection_options(self):
            variant = self.GLib.Variant
            # Combined sessions persist through RemoteDesktop.SelectDevices,
            # never through ScreenCast.SelectSources or a screen-only token.
            options = {"types": variant("u", 3)}
            if self.saved:
                options["persist_mode"] = variant("u", 2)
                if self.restore_token:
                    options["restore_token"] = variant("s", self.restore_token)
                    self.restoring = True
            self.request("SelectDevices", "(oa{sv})", (self.session,), options)
            return {"types": variant("u", 1), "multiple": variant("b", False),
                    "cursor_mode": variant("u", 2)}

        def start_result(self, result):
            props = result.unpack()
            streams = props.get("streams", [])
            if (not (self.presented or self.restoring) or self.session_closed or props.get("devices") != 3 or
                    len(streams) != 1 or streams[0][1].get("source_type") != 1):
                return
            self.stream = streams[0]
            self.selected = 0 < self.stream[0] < 0xffffffff
            if self.selected and isinstance(props.get("restore_token"), str):
                self.replacement = props["restore_token"]

    return Request


class Capture:
    def __init__(self, request):
        import gi
        gi.require_version("Gst", "1.0")
        from gi.repository import Gst
        Gst.init(None)
        self.gst = Gst
        stream, detail = request.stream
        result, fds = request.bus.call_with_unix_fd_list_sync(
            request.owner, ROOT, SCREEN, "OpenPipeWireRemote",
            request.GLib.Variant("(oa{sv})", (request.session, {})), request.GLib.VariantType.new("(h)"),
            request.Gio.DBusCallFlags.NO_AUTO_START, 3000, None, None)
        self.pipe = Gst.parse_launch(
            "pipewiresrc name=source always-copy=true ! "
            "queue leaky=downstream max-size-buffers=1 ! videoconvert ! "
            "videoscale add-borders=false ! video/x-raw,format=I420,width=640,height=360,pixel-aspect-ratio=1/1 ! "
            "appsink name=output sync=false drop=true max-buffers=1 enable-last-sample=false")
        self.source = self.pipe.get_by_name("source")
        self.sink = self.pipe.get_by_name("output")
        self.source.set_property("fd", fds.get(result.unpack()[0]))
        if "pipewire-serial" in detail:
            self.source.set_property("target-object", str(detail["pipewire-serial"]))
        else:
            self.source.set_property("path", str(stream))
        if self.source.find_property("keepalive-time"):
            self.source.set_property("keepalive-time", 250)
        self.size = tuple(detail.get("logical_size") or detail.get("size") or ())
        self.last = None
        require(self.pipe.set_state(Gst.State.PLAYING) != Gst.StateChangeReturn.FAILURE)

    def read(self):
        gst = self.gst
        if self.pipe.get_bus().pop_filtered(gst.MessageType.ERROR | gst.MessageType.EOS):
            raise RuntimeError("Guest capture ended")
        sample = self.sink.emit("try-pull-sample", (1500 if not self.last else 65) * gst.MSECOND)
        if sample is None:
            return None
        buf = sample.get_buffer()
        captured = time.monotonic_ns()
        if not self.size:
            caps = self.source.get_static_pad("src").get_current_caps()
            from contextlib import nullcontext
            fmt = caps.get_structure(0)
            with (fmt if hasattr(fmt, "__enter__") else nullcontext(fmt)) as fmt:
                self.size = (fmt.get_value("width"), fmt.get_value("height"))
        require(len(self.size) == 2 and all(type(i) is int and i > 0 for i in self.size))
        require(buf.get_size() == WIDTH * HEIGHT * 3 // 2)
        image = buf.extract_dup(0, buf.get_size())
        if image == self.last:
            return None
        self.last = image
        return {"pixels": base64.b64encode(image).decode("ascii"), "ns": str(captured)}

    def close(self):
        self.pipe.set_state(self.gst.State.NULL)
        self.last = None


NAMES = {
    "enter": "Return", "return": "Return", "esc": "Escape", "escape": "Escape", "space": "space",
    "tab": "Tab", "backspace": "BackSpace", "delete": "Delete", "forwarddelete": "Delete",
    "arrowup": "Up", "arrowdown": "Down", "arrowleft": "Left", "arrowright": "Right",
    "pageup": "Page_Up", "pagedown": "Page_Down", "ctrl": "Control_L", "control": "Control_L",
    "cmd": "Control_L", "command": "Control_L", "meta": "Super_L", "super": "Super_L",
    "option": "Alt_L", "alt": "Alt_L", "shift": "Shift_L", "capslock": "Caps_Lock",
}
SHORTCUTS = {"spotlight": ["Super_L"], "search": ["Super_L"], "app_switcher": ["Alt_L", "Tab"],
             "mission_control": ["Super_L"], "show_desktop": ["Super_L", "d"],
             "copy": ["Control_L", "c"], "paste": ["Control_L", "v"], "cut": ["Control_L", "x"],
             "select_all": ["Control_L", "a"], "undo": ["Control_L", "z"], "redo": ["Control_L", "Shift_L", "z"]}


class Controls:
    def __init__(self, request, valid):
        self.r = request
        self.valid = valid
        self.down = []
        self.xkb = ctypes.CDLL("libxkbcommon.so.0")
        self.xkb.xkb_keysym_from_name.argtypes = [ctypes.c_char_p, ctypes.c_int]
        self.xkb.xkb_utf32_to_keysym.argtypes = [ctypes.c_uint32]

    def notify(self, method, signature, *args):
        self.r.call(ROOT, REMOTE, "Notify" + method,
                    self.r.GLib.Variant("(oa{sv}" + signature + ")", (self.r.session, {}, *args)))

    def key(self, name):
        require(isinstance(name, str) and name)
        if len(name) == 1:
            sym = {"\n": 0xff0d, "\r": 0xff0d, "\t": 0xff09}.get(name)
            if sym is None:
                require(name.isprintable())
                sym = self.xkb.xkb_utf32_to_keysym(ord(name))
        else:
            sym = self.xkb.xkb_keysym_from_name(NAMES.get(name.lower(), name).encode(), 1)
        require(sym > 0)
        return sym

    def switch(self, op, code, press):
        pair = op, code
        if press:
            require(self.valid())
        if press == (pair in self.down):
            return
        self.notify(op, "iu", code, int(press))
        if press:
            self.down.append(pair)
        else:
            self.down.remove(pair)

    def release(self):
        for op, code in reversed(self.down.copy()):
            try:
                self.switch(op, code, False)
            except Exception:
                pass

    def chord(self, keys):
        symbols = [self.key(k) for k in keys]
        require(bool(symbols))
        held = self.down.copy()
        try:
            for sym in symbols:
                self.switch("KeyboardKeysym", sym, True)
        finally:
            for op, code in reversed(self.down.copy()):
                if (op, code) not in held:
                    self.switch(op, code, False)

    def move(self, cmd, size):
        x, y = cmd["x"], cmd["y"]
        require(isinstance(x, dict) and isinstance(y, dict) and x.keys() == y.keys())
        kind = next(iter(x))
        require(len(x) == 1 and kind in ("absolute", "relative"))
        a, b = x[kind], y[kind]
        require(all(type(i) in (int, float) and math.isfinite(i) for i in (a,b)))
        if kind == "absolute":
            require(0 <= a < WIDTH and 0 <= b < HEIGHT)
            self.notify("PointerMotionAbsolute", "udd", self.r.stream[0], (a+.5)*size[0]/WIDTH,
                        (b+.5)*size[1]/HEIGHT)
        else:
            self.notify("PointerMotion", "dd", a*size[0]/WIDTH,b*size[1]/HEIGHT)

    def apply(self, cmd, size):
        require(self.valid() and bool(size))
        kind = cmd.get("type")
        if kind == "computer.move":
            self.move(cmd, size)
        elif kind in ("computer.click", "computer.drag"):
            code = {"left":272, "right":273, "middle":274}[cmd.get("button","left")]
            count = cmd.get("count",1)
            require(type(count) is int and 1 <= count <= 3)
            for _ in range(count):
                self.switch("PointerButton", code, True)
                try:
                    if kind == "computer.drag":
                        self.move(cmd, size)
                finally:
                    self.switch("PointerButton", code, False)
        elif kind == "computer.scroll":
            x,y = cmd.get("dx",cmd.get("x",0)),cmd.get("dy",cmd.get("y",0))
            require(all(type(i) in (int,float) and math.isfinite(i) for i in (x,y)) and (x or y))
            self.notify("PointerAxis", "dd", float(x),float(y))
        elif kind == "computer.text":
            text = cmd["text"]
            require(isinstance(text,str))
            for char in text:
                self.chord([char])
        elif kind == "computer.press":
            key = cmd.get("key",cmd.get("character"))
            keys = cmd.get("modifiers",[])
            require(isinstance(keys,list))
            self.chord([*keys,key])
        elif kind in ("computer.hold", "computer.release"):
            if "button" in cmd:
                self.switch("PointerButton", {"left":272,"middle":274,"right":273}[cmd["button"]],
                            kind=="computer.hold")
            elif "key" in cmd:
                self.switch("KeyboardKeysym", self.key(cmd["key"]),kind=="computer.hold")
            elif kind=="computer.release":
                self.release()
            else:
                raise ValueError("No hold target")
        elif kind == "computer.hotkey":
            name = cmd["name"].lower().replace(" ", "_").replace("-", "_")
            self.chord(SHORTCUTS[name] if name in SHORTCUTS else name.split("+"))
        else:
            return "unsupported"
        return "submitted"


def desktop_loop(request, same, emit, overlay_factory=None):
    """Private control pipe, one request in flight and no saved image."""
    from gi.repository import GLib
    context = GLib.MainContext.default()
    pending = bytearray()
    capture = None
    overlay = None
    last = 0
    def alive():
        for _ in range(10):
            if not context.iteration(False):break
        if request.session_closed or request.bus.is_closed():
            return False
        if select.select([0], [], [], 0)[0]:
            return False
        return True
    controls = Controls(request, alive)
    try:
        while True:
            for _ in range(10):
                if not context.iteration(False):break
            if request.session_closed or request.bus.is_closed():
                break
            if time.monotonic()-last >= .55:
                if not same(): break
                emit("CURRENT")
                last=time.monotonic()
            if b"\n" not in pending:
                if not select.select([0], [], [], .025)[0]:continue
                part=os.read(0,65536)
                if not part:break
                pending.extend(part)
                require(len(pending)<131072)
                if b"\n" not in pending:continue
            line,_,pending=pending.partition(b"\n")
            item=json.loads(line)
            if not alive():break
            if item["op"]=="frame":
                if capture is None:
                    overlay = (overlay_factory or Overlay)(emit)
                    capture = Capture(request)
                if item.get("typed") is True:
                    overlay.text_mode()
                else:
                    overlay.level(item.get("level",0))
                answer=capture.read()
            elif item["op"]=="action" and capture and capture.last:
                try:
                    command = item["command"]
                    if command["type"] in ("computer.label","computer.clear","computer.annotations.clear",
                                          "computer.rect","computer.box","computer.fill","computer.line",
                                          "computer.circle","computer.polyline"):
                        result = overlay.draw(command)
                    else:
                        result=controls.apply(command,capture.size)
                except (KeyError,TypeError,ValueError,AttributeError,OverflowError,GLib.Error) as exc:
                    if overlay_factory is not None:
                        emit("DESKTOP_ERROR", reason=type(exc).__name__, component="portal-input")
                    controls.release()
                    result="rejected"
                answer={"result":result}
            elif item["op"]=="stop":
                break
            else:raise ValueError("Unknown desktop request")
            emit("DESKTOP", answer=answer)
    finally:
        controls.release()
        if capture:capture.close()
        if overlay:overlay.close()


class Overlay:
    """Non-focusing control bar and positioned response labels."""
    def __init__(self, emit):
        from pathlib import Path
        auth = list(Path("/run/user/1000").glob(".mutter-Xwaylandauth.*"))
        screens = [int(p.name[1:]) for p in Path("/tmp/.X11-unix").glob("X[0-9]*") if p.is_socket()]
        require(len(auth)==1 and auth[0].stat().st_uid == os.getuid() and auth[0].resolve()==auth[0] and screens)
        os.environ.update(GDK_BACKEND="x11", DISPLAY=":"+str(min(screens)), XAUTHORITY=str(auth[0]),
                          GSETTINGS_BACKEND="memory",NO_AT_BRIDGE="1")
        import gi
        gi.require_version("Gtk", "3.0")
        gi.require_version("Gdk", "3.0")
        from gi.repository import Gtk, Gdk
        self.build(Gtk, Gdk, emit)

    def build(self, Gtk, Gdk, emit):
        from gi.repository import GdkPixbuf, GLib
        self.pixbuf = GdkPixbuf
        self.glib = GLib
        self.target_level = self.energy = 0.
        self.last_tick = self.last_level = time.monotonic()
        self.motion = Gtk.Settings.get_default().get_property("gtk-enable-animations")
        self.gtk = Gtk
        self.gdk = Gdk
        self.emit = emit
        self.labels = {}
        self.edge = "center"
        self.collapsed = False
        self.screen = getattr(self, "geometry", None) or Gdk.Display.get_default().get_monitor(0).get_geometry()
        style = Gtk.CssProvider()
        style.load_from_data(b"""
        window {background:transparent;}
        #skydiveBar, #skydiveLabel {background-image:linear-gradient(to bottom,rgba(44,45,51,.98),rgba(20,21,25,.96));color:white;
          border:1px solid rgba(255,255,255,.25);border-radius:24px;padding:5px;box-shadow:inset 0 1px rgba(255,255,255,.10);}
        #skydiveLabel {border-radius:15px;padding:9px 12px;}
        label {color:#f7f7fa;font: 15px Cantarell, sans-serif;}
        #text {padding:0 5px;}
        #wave {padding:1px 5px;}
        button {min-width:24px;min-height:26px;padding:2px 6px;border:0;border-radius:17px;
          background-image:none;background-color:transparent;box-shadow:none;}
        button label {color:white;font-weight:bold;font-size:14px;}
        button:hover {background-color:rgba(255,255,255,.17);}
        #stop {background-color:#cd4542;padding:2px 12px;}
        #stop:hover {background-color:#e85754;}
        """)
        Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(),style,800)
        self.bar,self.box=self.popup("skydiveBar")
        self.fold = self.button(self.box,"×","Minimize Skydive",self.toggle)
        self.wave=Gtk.Image()
        self.wave.set_name("wave")
        self.paint_wave()
        self.animation = GLib.timeout_add(33,self.paint_wave)
        grip=Gtk.EventBox()
        grip.add(self.wave)
        grip.set_tooltip_text("Drag to either top corner")
        grip.add_events(Gdk.EventMask.BUTTON_RELEASE_MASK)
        grip.connect("button-release-event",self.move_bar)
        self.box.pack_start(grip,False,False,0)
        self.stop=self.button(self.box,"■  Stop","Stop Skydive",self.finish)
        self.stop.set_name("stop")
        self.bar.show_all()
        self.reposition()

    def text_mode(self):
        if getattr(self, "typing", False):
            return
        self.typing = True
        grip = self.wave.get_parent()
        grip.remove(self.wave)
        caption = self.gtk.Label(label="Skydive · Mic off")
        caption.set_margin_start(5)
        caption.set_margin_end(5)
        grip.add(caption)
        caption.show()
        self.reposition()

    def level(self, value):
        require(type(value) is int and 0 <= value <= 255)
        self.target_level = value / 255
        self.last_level = time.monotonic()

    def paint_wave(self):
        if getattr(self, "typing", False):
            self.animation = None
            return False
        now=time.monotonic()
        target=self.target_level if now-self.last_level < .3 else 0.
        dt=now-self.last_tick
        self.last_tick=now
        # Fast rise, softer fall. Silence settles to a row of small dots.
        self.energy += (target-self.energy)*(1-math.exp(-dt/(.038 if target>self.energy else .18)))
        if self.energy < .003 and not target and self.wave.get_pixbuf():
            if self.energy == 0:return True
            self.energy=0.
        phase = now if self.motion else 0.
        scale,w,h=2,88,30
        data=bytearray(w*h*scale*scale*4)
        for index in range(21):
            x=index/20
            envelope=math.sin(math.pi*x)**.65
            beat=(.55+.27*math.cos(index*.91-phase*13)+.18*math.cos(index*1.67+phase*17))
            radius=1.3 + self.energy*envelope*(3+10*beat)
            color=(round(130+120*x),round(216-47*x+32*self.energy),255,round(152+99*min(1,self.energy+envelope)))
            cx,cy=8+8*index,30
            for py in range(max(0,cy-round(2*radius)-1),min(60,cy+round(2*radius)+1)):
                dy=max(0,abs(py+.5-cy)-max(0,2*radius-2.6))
                for px in range(cx-3,cx+3):
                    alpha=min(1,max(0,3.1-math.hypot(px+.5-cx,dy)))
                    if alpha:
                        at=(py*w*scale+px)*4
                        data[at:at+4]=bytes((*color[:3],round(alpha*color[3])))
        picture=self.pixbuf.Pixbuf.new_from_bytes(self.glib.Bytes.new(bytes(data)),
            self.pixbuf.Colorspace.RGB,True,8,w*scale,h*scale,w*scale*4)
        self.wave.set_from_pixbuf(picture.scale_simple(w,h,self.pixbuf.InterpType.BILINEAR))
        return True

    def popup(self,name):
        gtk=self.gtk
        w=gtk.Window(type=gtk.WindowType.POPUP)
        w.set_accept_focus(False)
        w.set_focus_on_map(False)
        w.set_keep_above(True)
        w.set_decorated(False)
        w.set_resizable(False)
        w.set_skip_taskbar_hint(True)
        w.set_title("Skydive")
        visual=w.get_screen().get_rgba_visual()
        if visual:w.set_visual(visual)
        box=gtk.Box(orientation=gtk.Orientation.HORIZONTAL,spacing=4)
        box.set_name(name)
        w.add(box)
        return w,box

    def button(self,box,text,help_text,handler):
        b=self.gtk.Button(label=text)
        b.set_tooltip_text(help_text)
        b.set_can_focus(False)
        b.connect("clicked",handler)
        box.pack_start(b,False,False,0)
        return b

    def finish(self,*_):
        if not self.stop.get_sensitive():
            return
        self.stop.set_sensitive(False)
        self.emit("DESKTOP_STOP")

    def workarea_changed(self, monitor, *_):
        self.workarea = monitor.get_workarea()
        self.reposition()

    def reposition(self):
        # GNOME's panel may intercept clicks even when this popup is
        # visible. Only the controls use the monitor's reserved-area insets.
        # The capture, input and annotation coordinate space stays unchanged.
        area = getattr(self, "workarea", self.screen)
        size = self.bar.get_preferred_size()[1]
        dx = max(0, area.width - size.width)
        inset = min(16, dx // 2)
        x = {"left": inset, "center": dx // 2, "right": dx - inset}[self.edge]
        y = area.y + min(12, max(0, area.height - size.height))
        self.bar.move(area.x + x, y)
        self.label_top = y + size.height + 9

    def move_bar(self,widget,event):
        point=(event.x_root-self.screen.x)/self.screen.width
        self.edge="left" if point<.33 else "right" if point>.67 else "center"
        self.reposition()

    def toggle(self,*_):
        self.collapsed=not self.collapsed
        self.fold.set_label("+" if self.collapsed else "×")
        self.fold.set_tooltip_text("Expand Skydive" if self.collapsed else "Minimize Skydive")
        self.stop.set_visible(not self.collapsed)
        self.reposition()

    def remove(self, key):
        if key in self.labels:self.labels.pop(key)[0].destroy()

    def shape(self, key, cmd):
        # Render geometry only. No raw SVG, external images or service-supplied
        # markup reaches GTK. The overlay cannot intercept pointer input.
        def point(value):
            require(isinstance(value, list) and len(value) == 2)
            x,y=value
            require(all(type(n) in (int,float) and math.isfinite(n) for n in value))
            require(0<=x<=WIDTH and 0<=y<=HEIGHT)
            return x,y
        kind=cmd["type"]
        if kind == "computer.circle":
            x,y=point(cmd["center"])
            r=cmd["radius"]
            require(type(r) in (int,float) and 0 < r <= max(WIDTH,HEIGHT))
            content=f'<circle cx="{x}" cy="{y}" r="{r}"/>'
        elif kind == "computer.polyline":
            coords=" ".join(f"{x},{y}" for x,y in map(point,cmd["points"]))
            content=f'<polyline points="{coords}"/>'
        else:
            x,y=point(cmd["from"])
            a,b=point(cmd["to"])
            if kind=="computer.line":
                content=f'<line x1="{x}" y1="{y}" x2="{a}" y2="{b}"/>'
            else:
                content=(f'<rect x="{min(a,x)}" y="{min(b,y)}" width="{abs(a-x)}" '
                         f'height="{abs(b-y)}" rx="3"/>')
        style=cmd.get("style") or {}
        color=style.get("color") or style.get("stroke")
        if not isinstance(color,str) or not re.fullmatch(r"#[a-fA-F0-9]{6}",color):
            color="#56a3ff"
        fill=color if kind=="computer.fill" else "none"
        svg=(f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.screen.width}" height="{self.screen.height}" '
             f'viewBox="0 0 {WIDTH} {HEIGHT}" preserveAspectRatio="none"><g stroke="{color}" stroke-width="2" '
             f'fill="{fill}" fill-opacity=".22" stroke-linecap="round">{content}</g></svg>')
        loader=self.pixbuf.PixbufLoader.new_with_type("svg")
        loader.write(svg.encode("ascii"))
        loader.close()
        self.remove(key)
        w,box=self.popup("skydiveGeometry")
        box.add(self.gtk.Image.new_from_pixbuf(loader.get_pixbuf()))
        w.move(self.screen.x,self.screen.y)
        w.realize()
        w.get_window().set_pass_through(True)
        w.show_all()
        self.labels[key]=w,None
        self.bar.get_window().raise_()
        return "displayed"

    def draw(self, cmd):
        key=str(cmd.get("drawing_id") or "answer")
        if cmd["type"] in ("computer.clear","computer.annotations.clear"):
            if cmd.get("drawing_id") is None:
                for name in list(self.labels):self.remove(name)
            else:self.remove(key)
            return "cleared"
        if cmd["type"] != "computer.label":
            return self.shape(key,cmd)
        if key in self.labels and self.labels[key][1] is None:self.remove(key)
        x,y=cmd["at"]
        require(type(x) is int and 0<=x<WIDTH and type(y) is int and 0<=y<HEIGHT)
        text=cmd["text"]
        require(isinstance(text,str) and "\x00" not in text)
        if key not in self.labels:
            w,box=self.popup("skydiveLabel")
            self.button(box,"×","Dismiss reply",lambda *_:self.remove(key))
            content=self.gtk.Label(xalign=0,yalign=.5)
            content.set_name("text")
            content.set_line_wrap(True)
            content.set_line_wrap_mode(2)
            content.set_max_width_chars(42)
            box.pack_start(content,True,True,0)
            self.labels[key]=w,content
        w,content=self.labels[key]
        content.set_text(text)
        w.show_all()
        size=w.get_preferred_size()[1]
        sw,sh=self.screen.width,self.screen.height
        x,y=round(x*sw/WIDTH),round(y*sh/HEIGHT)
        w.move(self.screen.x+max(6,min(x,sw-size.width-6)),
               max(self.label_top,self.screen.y+min(y,sh-size.height-6)))
        self.bar.get_window().raise_()
        self.gdk.Display.get_default().flush()
        return "displayed"

    def close(self):
        if self.animation:
            self.glib.source_remove(self.animation)
        for key in list(self.labels):self.remove(key)
        self.bar.destroy()
        self.gdk.Display.get_default().sync()
