"""Test the real GTK chooser and desktop ID launch in an isolated virtual session."""
import os
from pathlib import Path
import runpy
import subprocess
import sys
import time

assert os.environ["XAUTHORITY"].startswith(os.environ["HOME"]+"/xvfb-run.")
import gi
gi.require_version("Gtk","3.0")
gi.require_version("Gdk","3.0")
from gi.repository import Gtk, Gdk, GLib
from types import SimpleNamespace

here=Path(sys.argv[1]) if sys.argv[1:] else Path(__file__).parent
module=runpy.run_path(str(here/"mabel-apps.py"))
home=Path.home()
desktop=home/"apps/applications"
desktop.mkdir(parents=True)
env=dict(os.environ,XDG_DATA_HOME=str(home/"apps"),XDG_DATA_DIRS=str(home/"apps"))
module["Apps"].__init__.__globals__["desktop_env"]=lambda:env
switching = os.environ.get("TEST_SWITCH_WINDOWS") == "1"
entries = {"calculator":"Test Calculator", "calendar":"Test Calendar"}
if switching:
    entries.update({"google-chrome":"Google Chrome", "chatgpt":"ChatGPT",
                    "other":"Codex (Other)", "slopdive-preview":"Preview · Slopdive"})
for key,n in entries.items():
    (desktop/(key+".desktop")).write_text(
        "[Desktop Entry]\nType=Application\nName="+n+"\nIcon=accessories-calculator\nExec=/usr/bin/touch "+str(home/key)+"\n")

def wait(until):
    deadline=time.monotonic()+5
    while time.monotonic()<deadline:
        for _ in range(12):
            if not GLib.MainContext.default().iteration(False):
                break
        if until():return
        time.sleep(.01)
    raise AssertionError("Timed out")

events=[]
owner=SimpleNamespace(gtk=Gtk,gdk=Gdk,glib=GLib,screen=Gdk.Display.get_default().get_monitor(0).get_geometry(),
                      emit=lambda stage,**kw:events.append((stage,kw["state"])))
valid=True
apps=module["Apps"](owner,lambda:valid)
def action(k,**kwargs):
    return apps.handle(dict(type="computer."+k,**kwargs))
try:
    wait(lambda:apps.catalogue is not None)
    assert len(apps.catalogue)==len(entries)
    assert action("hotkey",name="copy") is None
    assert action("hotkey",name="spotlight")=="submitted"
    assert not apps.list.get_visible() and not apps.help.get_visible()
    # A temporary focus change during mapping must leave search in charge.
    wait(lambda:apps.window is not None and apps.window.get_mapped())
    assert action("text",text="cal")=="submitted"
    assert apps.entry.get_text()=="cal" and len(apps.results)==2
    assert apps.list.get_orientation()==Gtk.Orientation.HORIZONTAL
    assert action("press",key="Right")=="submitted" and apps.position==1
    assert action("press",key="Up")=="submitted" and apps.position==0
    assert action("press",key="Escape")=="submitted" and apps.window is None
    assert action("hotkey",name="search")=="submitted"
    action("text",text="test; touch /tmp/never")
    assert action("press",key="Enter")=="rejected"
    assert not events[-1][1]=="submitted"
    action("press",key="Escape")
    assert action("hotkey",name="cmd+space")=="submitted"
    action("text",text="calculator")
    assert len(apps.results)==1 and apps.results[0][1]=="calculator.desktop"
    valid=False
    assert action("press",key="Enter")=="rejected"
    valid=True
    assert action("press",key="Enter")=="submitted"
    wait(lambda:(home/"calculator").exists())
    assert not apps.window and not (home/"calendar").exists()
    assert action("text",text="outside") is None
    apps.show()
    apps.entry.set_text("calendar")
    apps.list.get_children()[0].clicked()
    wait(lambda:(home/"calendar").exists())
    apps.show()
    apps.entry.set_text("calendar")
    assert action("press",key="Enter")=="rejected"
    assert apps.help.get_text()=="Already opening…"
    apps.hide()
    print("PASS Apps search, keyboard, installed IDs only, cancellation, lost grant, Enter and click via gtk-launch")
    if switching:
        assert apps.windows is not None
        screen=apps.windows.screen
        child=subprocess.Popen([sys.executable,"-IB","-c", """
import gi
gi.require_version("Gtk","3.0")
from gi.repository import Gtk
windows=[]
for label,group,instance in [
    ("Browser","Google-chrome","google-chrome"),
    ("Regular","Chatgpt","chatgpt (regular)"),
    ("Preview","Chatgpt","chatgpt (.slopdive-preview/profile/electron)")]:
    w=Gtk.Window(title=label)
    w.set_wmclass(instance,group)
    w.set_default_size(360,200)
    w.show_all()
    windows.append(w)
Gtk.main()
"""])
        try:
            def windows():
                return {w.get_name():w for w in screen.get_windows() if w.get_pid()==child.pid}
            wait(lambda:len(windows())==3)
            targets=windows()
            wait(lambda:screen.get_workspace_count()>=2)
            browser=targets["Browser"]
            second=screen.get_workspace(1)
            browser.move_to_workspace(second)
            wait(lambda:browser.get_workspace()==second)
            def lookup(query,key,window):
                assert action("hotkey",name="spotlight")=="submitted"
                wait(lambda:apps.window.get_mapped())
                assert action("text",text=query)=="submitted"
                assert apps.results[0][1]==key+".desktop",apps.results[0][1]
                assert apps.results[0][-1].identity==(window.get_xid(),child.pid)
                assert apps.help.get_visible()
            lookup("chrome","google-chrome",browser)
            valid=False
            assert action("press",key="Return")=="rejected"
            valid=True
            original_area=apps.windows.area
            apps.windows.area=SimpleNamespace(x=3000,y=0,width=1200,height=960)
            assert action("press",key="Return")=="rejected"
            assert not (home/"google-chrome").exists()
            apps.windows.area=original_area
            assert action("press",key="Return")=="submitted"
            wait(lambda:browser.is_active() and screen.get_active_workspace()==second)
            assert events[-1][1]=="switched"
            lookup("codex","chatgpt",targets["Regular"])
            apps.list.get_children()[0].clicked()
            wait(lambda:targets["Regular"].is_active())
            targets["Preview"].minimize()
            wait(lambda:targets["Preview"].is_minimized())
            lookup("slopdive","slopdive-preview",targets["Preview"])
            assert action("press",key="Enter")=="submitted"
            wait(lambda:targets["Preview"].is_active())
            assert not any((home/key).exists() for key in ["chatgpt","slopdive-preview","google-chrome","other"])
            lookup("chrome","google-chrome",browser)
            assert action("press",key="Enter",modifiers=["shift"])=="submitted"
            wait(lambda:(home/"google-chrome").exists())
            lookup("codex","chatgpt",targets["Regular"])
            del browser, targets, second
            child.terminate()
            child.wait(timeout=3)
            wait(lambda:not windows())
            assert action("press",key="Enter")=="rejected"
            assert not (home/"chatgpt").exists()
            print("PASS real X11 focus, cross-workspace Chrome, regular Codex vs Preview, minimized restore, explicit launch and stale rejection")
        finally:
            if child.poll() is None:
                child.terminate()
                child.wait(timeout=3)
finally:apps.close()
