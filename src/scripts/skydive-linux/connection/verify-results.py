"""Round-trip the Linux result frames across real local GStreamer data channels.

Use only in a fresh private network namespace with loopback up and the
release's private ICE plugin on the search path. No account, session
credentials, desktop input, screen, microphone or external signalling.
"""
import base64
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import time

if not sys.flags.isolated or [s.split(":")[0].strip() for s in
        Path("/proc/net/dev").read_text().splitlines()[2:]] != ["lo"]:
    raise SystemExit("Private loopback namespace required")
here = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).parent
ext = "mjs" if (here / "outgoing.mjs").exists() else "mts"
script = """
import {encodeDesktopResult} from "./outgoing.EXT";
import {GuestInput} from "./decoder.EXT";
const guest=new GuestInput(), signal=new AbortController().signal;
const finishes = Promise.withResolvers();
const sent=[];
guest.bind({kind:"guest",nativeDesktop:true,signal,trace:()=>{},
  apply:async cmd=>cmd.type==="computer.label"?"displayed":cmd.type==="computer.drag"?"rejected":"submitted"},
  ()=>true,async (id,status,current)=>{
    if(!current())throw Error();
    sent.push(encodeDesktopResult(id,status,process.hrtime.bigint()));
    if(sent.length===256)finishes.resolve();
  });
guest.captured(7);
for(let i=0;i<256;i++){
  const command={type:["computer.label","computer.press","computer.drag","computer.click"][i%4]};
  const update={kind:"ready",id:"local-"+i};
  guest.project([update],[{op:"ready",command,input_video_capture_ntp_ms:i%4===3?1:7}],i+1);
  guest.accept(update,true,false);
}
await finishes.promise;
console.log(JSON.stringify(sent));
""".replace(".EXT", "."+ext)
frames = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", script],
                                         cwd=here, timeout=10))
rtc = runpy.run_path(str(here / "linux-rtc.py"))
Gst, GLib, WebRTC = rtc["Gst"], rtc["GLib"], rtc["GstWebRTC"]
Gst.init(None)
peers = []
received = []
sent = []
local_agents = []


def make_peer():
    peer = rtc["Peer"]()
    peer.pipeline = Gst.Pipeline.new(None)
    peer.rtc = Gst.ElementFactory.make("webrtcbin")
    assert peer.rtc
    peer.pipeline.add(peer.rtc)
    peers.append(peer)
    ice = peer.rtc.get_property("ice-agent")
    # Some libnice/GI combinations expose the bin's sole reference to
    # Python. Keep one reference for the wrapper across bin teardown.
    if ice.__grefcount__ == 1:
        ice._ref()
    local_agents.append(ice)
    assert ice.emit("add-local-ip-address", "127.0.0.1")
    assert peer.pipeline.set_state(Gst.State.PLAYING) != Gst.StateChangeReturn.FAILURE
    opts = Gst.Structure.new_empty("application/data-channel")
    opts.set_value("negotiated", True)
    opts.set_value("ordered", True)
    opts.set_value("id", 0)
    peer.channel = peer.rtc.emit("create-data-channel", "", opts)
    assert peer.channel
    return peer


def wait(condition):
    end = time.monotonic()+10
    while not condition():
        if time.monotonic() >= end:
            raise TimeoutError("Local WebRTC deadline")
        GLib.MainContext.default().iteration(False)
        time.sleep(.002)


def exchange(issuer, recipient, kind):
    promise = Gst.Promise.new()
    issuer.rtc.emit("create-"+kind, None, promise)
    assert promise.wait() == Gst.PromiseResult.REPLIED
    reply = promise.get_reply()
    assert reply is not None and reply.has_field(kind)
    desc = reply.get_value(kind).copy()
    issuer.operation("set-local-description", desc)
    wait(lambda: issuer.rtc.get_property("ice-gathering-state") == WebRTC.WebRTCICEGatheringState.COMPLETE)
    local = issuer.rtc.get_property("local-description")
    recipient.operation("set-remote-description", local)


try:
    a, b = make_peer(), make_peer()
    b.channel.connect("on-message-string", lambda _, text: received.append(text))
    exchange(a, b, "offer")
    exchange(b, a, "answer")
    wait(lambda: all(p.channel.get_property("ready-state") == WebRTC.WebRTCDataChannelState.OPEN for p in peers))
    a.applied = True
    # Replace the local pipe receipt sink only. Peer.request uses the
    # real channel send method and the other peer is the receipt oracle.
    a.request.__func__.__globals__["emit"] = sent.append
    for frame in frames:
        a.request({"op":"send","binary":False,"data":base64.b64encode(frame.encode()).decode()})
    wait(lambda: len(received) == len(frames))
    assert received == frames and sent == ["sent"] * 256
    packets = [json.loads(frame) for frame in received]
    assert len({p["event_id"] for p in packets}) == 256
    for i, packet in enumerate(packets):
        assert packet["type"] == "computer.command.results"
        result, = packet["results"]
        assert result["command_id"] == "local-"+str(i)
        assert result["status"] == ("succeeded","succeeded","failed","skipped")[i%4]
    print("PASS 256 ordered result frames received on the second WebRTC peer, with distinct event and command IDs")
finally:
    for peer in peers:
        peer.pipeline.set_state(Gst.State.NULL)
        assert peer.pipeline.get_state(Gst.SECOND)[1] == Gst.State.NULL
        peer.channel = peer.rtc = peer.pipeline = None
    local_agents.clear()
