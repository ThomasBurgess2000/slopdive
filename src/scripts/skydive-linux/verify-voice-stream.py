"""Generated source only. Feed the private host byte pump, then decode its PCM through the real local media tap."""
import os
from pathlib import Path
import runpy
import sys
import time
import stat

if not sys.flags.isolated or Path(__file__).parent != Path("/check") or sys.argv[1:]:
    raise SystemExit("Sealed check required")
if any(Path(p).exists() for p in ("/home","/run/user","/dev/snd","/dev/input","/sys","/dev/dri")):
    raise SystemExit("Unexpected shared surface")
if [s.split(":")[0].strip() for s in Path("/proc/net/dev").read_text().splitlines()[2:]] != ["lo"]:
    raise SystemExit("Unexpected network")
assert all(stat.S_ISSOCK(os.fstat(fd).st_mode) for fd in (3,4,5))
import numpy as np

native = runpy.run_path("/check/connection/linux-rtc.py")
gst = native["Gst"]
gst.init(None)
pipe = native["source_pipeline"](96,97,local_only=True)
assert pipe.get_by_name("peer") is None
source = native["ChallengeSource"](pipe,gst,None)
reader = native["PCMReader"]()
tone = gst.parse_launch("audiotestsrc wave=sine freq=750 samplesperbuffer=480 num-buffers=120 ! "
                        "audio/x-raw,format=S16LE,rate=48000,channels=1 ! appsink name=tone sync=false max-buffers=4")
generator = tone.get_by_name("tone")
audio,video = [pipe.get_by_name(n) for n in ("voice_check","screen_check")]
samples = bytearray()
try:
    assert source.start_stream()
    for p in (tone,pipe):
        assert p.set_state(gst.State.PLAYING)!=gst.StateChangeReturn.FAILURE
    sent=0
    deadline=time.monotonic()+7
    stopped=False
    while source.tick < 235:
        assert time.monotonic()<deadline
        assert not pipe.get_bus().pop_filtered(gst.MessageType.ERROR)
        if source.tick >= 30 and sent < 120:
            while sent < 120 and sent+30 < source.tick+3:
                sample=generator.emit("try-pull-sample",gst.SECOND)
                assert sample is not None
                buf=sample.get_buffer()
                assert buf.get_size()==960 and os.write(3,buf.extract_dup(0,960))==960
                while (accepted:=reader.read(4,source)) is None:
                    pass
                assert accepted and reader.used==0 and not any(reader.record)
                assert os.write(5,b"1")==1
                sent+=1
        if source.tick>=162 and not stopped:
            source.stop_stream()
            stopped=True
            assert pipe.get_by_name("voice_gate").get_property("drop")
            assert not source.start_stream() and not any(source._stream.next_block())
        source.pump()
        for tap in (audio,video):
            while (sample:=tap.emit("try-pull-sample",0)) is not None:
                if tap==audio:
                    buf=sample.get_buffer()
                    samples.extend(buf.extract_dup(0,buf.get_size()))
        time.sleep(.002)
    pcm=np.frombuffer(samples,dtype="<i2").astype(np.float64)
    assert sent==120 and len(pcm)>96000
    assert np.abs(pcm[:7200]).max()<=32 and np.abs(pcm[-16800:]).max()<=32
    for part in np.array_split(pcm[24000:62400],8):
        peak=np.abs(np.fft.rfft(part)).argmax()*48000/len(part)
        assert abs(peak-750)<5 and np.abs(part).mean()>500
    print("PASS 120 generated blocks returned through PCMReader and Opus, eight frequency matches, silent boundaries and terminal Stop")
finally:
    source.stop()
    for p in (tone,pipe):
        p.set_state(gst.State.NULL)
