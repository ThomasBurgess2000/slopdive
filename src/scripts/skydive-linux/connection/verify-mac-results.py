#!/usr/bin/python3 -IB
"""Read the pinned Mac command-result builder and its input call sites locally."""
import hashlib
from pathlib import Path
import struct
import sys

data = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(data).hexdigest() != "c879ad275dd42ac5b51829d4ad0408dcc3ef4e06bcd6af3d55c6af9bab18f4aa":
    raise SystemExit("Expected the arm64 helper from 26.1217.1002610")


def word(p):
    return struct.unpack_from("<I", data, p)[0]


def signed(value, bits):
    sign = 1 << (bits-1)
    return (value ^ sign)-sign


def relative(p):
    return p + signed(word(p), 32)


def string(p):
    return data[p:data.index(0, p)].decode()


def fields(p):
    return [string(relative(p+24+i*12)) for i in range(word(p+12))]


def fragment(start, count):
    value = 0
    for i in range(count):
        op = word(start+4*i)
        assert op & 0x7f800000 == (0x72800000 if i else 0x52800000)
        value |= ((op >> 5) & 65535) << (16*((op >> 21) & 3))
    return value.to_bytes(8, "little").rstrip(b"\0").rstrip(bytes(range(0xe1, 0xf0))).rstrip(b"\0").decode()


def address(p):
    a, b = word(p), word(p+4)
    assert a & 0x9f000000 == 0x90000000 and b & 0xffc00000 == 0x91000000
    assert a & 31 == b >> 5 & 31
    return (p & ~4095) + (signed(((a >> 5 & 0x7ffff) << 2) | (a >> 29 & 3), 21) << 12) + (b >> 10 & 4095)


def target(p):
    op = word(p)
    assert op & 0x7c000000 == 0x14000000
    return p + 4*signed(op & 0x3ffffff, 26)


assert fragment(0x269948,4)+fragment(0x269968,2) == "command_id"
assert fragment(0x269988,3) == "status"
assert fragment(0x269aa8,4)+chr(ord(fragment(0x26997c,2))+12) == "timestamp" and word(0x269abc) == 0x910032e2
assert fragment(0x269b28,2) == "code" and fragment(0x269bf4,3) == "output"
assert fragment(0x269e9c,4) == "results"
assert fragment(0x269f88,4)+fragment(0x269f78,4) == "held_modifiers"
assert string(address(0x26a090)) == "computer.command.results"
assert target(0x26a0fc) == 0x26fb90
assert fragment(0x26fc24,2) == "type" and fragment(0x26fc64,4) == "event_id"
assert target(0x26fc30) == target(0x26fc80) == 0x23b184
# The ordinary branches pass output variant 2 (absent) to the common
# builder. Review and canvas commands take separate paths with output.
for site in [0x366054,0x366108,0x366198,0x3664c0,0x366950]:
    assert target(site) == 0x2697d8
    assert word(site-8 if site != 0x366950 else site-4) == 0x52800046
assert fragment(0x36692c,4)+fragment(0x36693c,2) == "succeeded"
assert fragment(0x36646c,3) == "failed" and string(address(0x366478)) == "execution_failed"
assert fragment(0x36615c,4) == "skipped" and fragment(0x36616c,4)+fragment(0x36617c,4) == "stale_context"
assert fragment(0x3660cc,4)+fragment(0x3660dc,3) == "interrupted"
assert fragment(0x3660e8,4)+fragment(0x3660f8,2) == "user_input"
assert fields(0xe3f7e4)==["id","startedAt","monotonicMicroseconds","usageKind"]
assert struct.unpack("<d", struct.pack("<Q",0x412e848000000000))[0] == 1_000_000
assert [word(site) for site in [0x269a44,0x269a50,0x269a60,0x269a64,0x269a6c,0x269ad4,0x269b5c]] == [
    0x36000480,0x54000420,0xd2d09008,0xf2e825c8,0x1e611800,0xb400039c,0x540013a0]
print("PASS result writer, ordinary branch shapes, statuses, optional output and completion time")
assert fields(0xe3f690)[10:15] == ["executor","textInput","relativeMouseMethod","ioHIDMouse","postedEvents"]
assert fields(0xe3f840)[-2:] == ["deliveringEvent","deliveryWaiters"]
assert fields(0xe3f9b8)[-4:] == ["beginAction","endAction","requireFreshPicture","isUninterrupted"]
actions = fields(0xe3f0b4)
for kind, pc in [("click",0xa7a3c8),("drag",0xa7a7c4),("text",0xa7a8a4)]:
    assert 0xa79d00 + signed(word(0xa7bd64+4*actions.index(kind)),32) == pc
assert target(0xa7a80c) == 0xa7ad6c
assert target(0xa7d0d4) == target(0xa99d28) == target(0xa95010) == 0xa8c0e0
assert string(address(0xa7c7fc)) == "withEventDelivery(_:)"
assert word(0xa8cf04) == 0xf829690a
print("PASS click/drag/text table, shared mouse and keyboard delivery helper, input guards and posted-event tracking")

# The three branches are the confirm, cancelConfirmation and canvasList
# cases of Command.Kind. Verify both review dictionaries and the list cap.
assert fields(0xe42f14)[26:29] == ["confirm", "cancelConfirmation", "canvasList"]
assert fields(0xe3eef4) == ["reviewing", "elapsed", "continued"]
assert fields(0xe3ef28) == ["point", "command", "deadline", "isCurrent", "requestPicture", "dismiss", "phase"]
assert [word(site) for site in (0x366708, 0x366710, 0x366718)] == [0x71006a9f, 0x71006e9f, 0x7100729f]
assert target(0x3668fc) == 0x26e16c and string(address(0x26e1b0)) == "review_cancelled"
for site, phase in ((0x269b6c, "continued"), (0x269b78, "elapsed")):
    payload = address(site) + 32
    assert string(payload) == "review" and string(payload+16) == phase
assert fragment(0x269bf4, 3) == "output"
assert fragment(0x269c44, 4) == "canvases"
assert fragment(0x366a54, 4) + fragment(0x366a68, 2) == "canvas_id"
assert fragment(0x366a74, 3) == "status"
assert fragment(0x366a88, 2) == "open" and fragment(0x366a90, 3) == "closed"
assert word(0x366744) == 0xf10086ff and string(address(0x3667a0)) == "too_many_canvases"
assert target(0x3667d4) == 0x2697d8
print("PASS review phases, cancellation, canvas ID and state, 32-entry limit and overflow code")
