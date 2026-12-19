"""Test the real GTK chooser and desktop ID launch in an isolated virtual session."""
import os
from pathlib import Path
import runpy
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
for n in ("Test Calculator","Test Calendar"):
    key=n.split()[-1].lower()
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
    assert len(apps.catalogue)==2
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
    print("PASS Apps search, keyboard, installed IDs only, cancellation, lost grant, Enter and click via gtk-launch")
finally:apps.close()
