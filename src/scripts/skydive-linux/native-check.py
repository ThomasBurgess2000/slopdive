"""Check the packaged media stack without opening a display, device or peer."""
import ast
import hashlib
from pathlib import Path
import runpy
import sys
import gi

base = Path(__file__).resolve().parent
for source in base.rglob("*.py"):
    ast.parse(source.read_text(), filename=str(source))
for package, version in (("Gst", "1.0"), ("Gtk", "3.0"), ("Gdk", "3.0")):
    gi.require_version(package, version)
from gi.repository import Gst
Gst.init(None)
# Only the compatibility probe may defer the private ICE download.
# The release doctor always loads and checks both factories.
probe = sys.argv[1:] == ["--preflight"]
if probe:
    import ctypes, numpy, PIL
    for api in ("GstWebRTC", "GstSdp", "GstAudio", "GstVideo", "GstRtp"):
        gi.require_version(api, "1.0")
    from gi.repository import Gtk, Gio, Gdk, GdkPixbuf
    ctypes.CDLL("libxkbcommon.so.0")
needs_ice = not Gst.ElementFactory.find("nicesrc")
if needs_ice and probe:
    print("needs-ice")
elif needs_ice:
    plugin = base / "connection/libgstnice.so"
    if hashlib.sha256(plugin.read_bytes()).hexdigest() != "46714fa16066feca125028908b481c5234ba64897eb649f553d24503247dc400":
        raise RuntimeError("Bad ICE plugin")
    Gst.Plugin.load_file(str(plugin))
for name in """webrtcbin nicesrc nicesink rtpbin dtlssrtpenc dtlssrtpdec sctpenc sctpdec
appsrc appsink queue x264enc rtph264pay rtph264depay h264parse avdec_h264 opusenc opusdec
rtpopuspay rtpopusdepay audioconvert level rtphdrextclientaudiolevel pipewiresrc videoconvert videoscale""".split():
    if probe and needs_ice and name in ("nicesrc", "nicesink"):
        continue
    factory = Gst.ElementFactory.find(name)
    if not factory or not factory.load():
        raise RuntimeError("Missing GStreamer component " + name)
rtc = runpy.run_path(str(base / "connection/linux-rtc.py"))
if rtc["screen_size"](Gst.Caps.from_string("video/x-raw,width=640,height=360")) != (640, 360):
    raise RuntimeError("GStreamer frame format")

# Construction is enough to verify the effective native policy. Do not
# gather candidates or create any external connections in the doctor.
if (base / "connection/ice").is_dir():
    rtc_bin = Gst.ElementFactory.make("webrtcbin")
    engine = rtc_bin.get_property("ice-agent")
    # The 1.24 introspection wrapper returns a borrowed reference here.
    if engine.__grefcount__ == 1:
        engine._ref()
    nice = engine.get_property("agent")
    if not all(nice.get_property(flag) for flag in ("consent-freshness", "keepalive-conncheck")):
        raise RuntimeError("Expected periodic connectivity checks")
