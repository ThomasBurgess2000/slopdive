"""Inspect the exact synthetic peer prerequisites. No signalling or desktop access."""
import hashlib
import os
from pathlib import Path
import runpy
import sys

HERE = Path(__file__).resolve().parent
LIB = Path("/usr/lib/x86_64-linux-gnu")
ICE = LIB / "gstreamer-1.0/libgstnice.so"
PINS = {
    ICE: "c120b996b04dfad48a58d24c61abde5b0a657228f9fa57bc8bc5f437f0d465ba",
    LIB / "libnice.so.10.14.0": "2890b06a77f3607088c0a13e256dfc826b234ae19f27906afb9c066d0bd0fb0f",
}
ELEMENTS = """webrtcbin nicesrc nicesink rtpbin dtlssrtpenc dtlssrtpdec sctpenc sctpdec
appsrc appsink tee queue identity valve x264enc rtph264pay rtph264depay h264parse
avdec_h264 opusenc opusdec rtpopuspay rtpopusdepay audioconvert level rtphdrextclientaudiolevel""".split()


def check():
    # Pin the Debian plugin actually loaded, including its transitive ICE library.
    for path, wanted in PINS.items():
        if path.resolve() != path or hashlib.sha256(path.read_bytes()).hexdigest() != wanted:
            raise ValueError("ice")
    if (LIB / "libnice.so.10").resolve() != LIB / "libnice.so.10.14.0":
        raise ValueError("ice")
    import gi
    for api in ("Gst", "GstAudio", "GstRtp", "GstSdp", "GstVideo", "GstWebRTC"):
        gi.require_version(api, "1.0")
    from gi.repository import Gst
    Gst.init(None)
    for name in ELEMENTS:
        factory = Gst.ElementFactory.find(name)
        if not factory or not factory.load():
            raise ValueError("plugin " + name)
        if name in ("nicesrc", "nicesink") and Path(factory.get_plugin().get_filename()).resolve() != ICE:
            raise ValueError("ice")
    # Exercise the same borrowed-structure API as the packaged native
    # preparer. On Debian GI 1.26 a loaded plugin alone does not prove
    # that reading the negotiated size will work. No peer is constructed.
    rtc = runpy.run_path(str(HERE / "connection/linux-rtc.py"))
    caps = Gst.Caps.from_string("video/x-raw,format=I420,width=640,height=360,framerate=10/1")
    if rtc["screen_size"](caps) != (640, 360):
        raise ValueError("screen dimensions")
    # The ordinary implementation imports NumPy and Pillow, opens the
    # actual font and synthesizes the fixed vocabulary with FFmpeg/Flite.
    # No user media and no reservation, pipeline, offer or channel here.
    challenge = runpy.run_path(str(HERE / "connection/challenge.py"))
    challenge["bank"]()


if __name__ == "__main__":
    try:
        if len(sys.argv) != 1 or not sys.flags.isolated or os.geteuid() == 0:
            raise RuntimeError("scope")
        if [s.split(":")[0].strip() for s in Path("/proc/net/dev").read_text().splitlines()[2:]] != ["lo"]:
            raise RuntimeError("not isolated")
        check()
    except Exception:
        print("unavailable")
        sys.exit(78)
    print("dependencies-ready")
