#!/usr/bin/env python3
"""Check the receive-only projection against a local arm64 Skydive reference.

Read file bytes only. Never load a library, launch the binary, inspect user
state, send a packet, or derive a service address. Offsets are image relative.
"""
from hashlib import sha256
from pathlib import Path
import struct
import sys

DIGEST = "1d88c39b3933e46e785f795099e91bcd0ac0dd39a18489d3a60d681844266493"


def require(ok, site):
    if not ok:
        raise SystemExit(f"Mismatch at {site}")


def signed(n, bits):
    sign = 1 << (bits - 1)
    return (n ^ sign) - sign


def inspect(path):
    data = path.read_bytes()
    require(sha256(data).hexdigest() == DIGEST, "Skydive SHA-256")
    source = Path(__file__).with_name("decoder.mts").read_text()

    def word(a):
        return struct.unpack_from("<I", data, a)[0]

    def relative(a):
        return a + signed(word(a), 32)

    def cstring(a):
        return data[a:data.index(0, a)].decode()

    # Resolve indirect calls through the Mach-O stub section and symbol
    # tables. The Foundation URLSession call distinguishes the first-party
    # native request from the launcher's local IPC.
    commands = {}
    pos = 32
    for _ in range(word(16)):
        commands[word(pos)] = pos
        pos += word(pos + 4)
    sym, dyn = commands[2], commands[11]
    symbols, strings, indirect = word(sym + 8), word(sym + 16), word(dyn + 56)
    require(cstring(0x100) == "__stubs", "stub section")
    base, first, step = word(0x120), word(0x144), word(0x148)

    def imported(offset, part):
        index, remainder = divmod(offset - base, step)
        require(not remainder and index >= 0, hex(offset))
        sym_index = word(indirect + (first + index) * 4)
        require(part in cstring(strings + word(symbols + 16 * sym_index)), hex(offset))

    def fields(t):
        table = relative(t + 16)
        stride = word(table + 8) >> 16
        return [cstring(relative(table + 24 + i * stride)) for i in range(word(table + 12))]

    def branch(a, t):
        op = word(a)
        require(op & 0x7c000000 == 0x14000000 and a + 4 * signed(op & 0x3ffffff, 26) == t, hex(a))

    def selector(site):
        branch_word = word(site)
        require(branch_word & 0xfc000000 == 0x94000000, hex(site))
        stub = site + 4 * signed(branch_word & 0x3ffffff, 26)
        return cstring(word(pair(stub + 4)))

    def pair(site):
        a, b = word(site - 4), word(site)
        require(a & 0x9f000000 == 0x90000000 and a & 31 == (b >> 5) & 31, hex(site))
        pages = signed(((a >> 5 & 0x7ffff) << 2) | (a >> 29 & 3), 21)
        kind = b & 0xffc00000
        require(kind in (0x91000000, 0xf9400000, 0xf9000000), hex(site))
        return ((site - 4) & ~4095) + 4096 * pages + (b >> 10 & 4095) * (1 if kind == 0x91000000 else 8)

    def fragment(a, end):
        # Reassemble Swift small-string words from MOVZ/MOVK instructions.
        value = 0
        for pc in range(a, end, 4):
            op = word(pc)
            require(op & 0x7f800000 == (0x52800000 if pc == a else 0x72800000), hex(pc))
            require(op & 31 == word(a) & 31, hex(pc))
            value |= ((op >> 5) & 65535) << (16 * ((op >> 21) & 3))
        raw = value.to_bytes(8, "little")
        return (raw[:7] if raw[7] >= 0xe0 else raw).rstrip(b"\0").decode()

    def key(table, base, n):
        # Each case starts at the corresponding byte-sized switch displacement.
        pc = base + 4 * data[table + n]
        result = ["", ""]
        for a in range(pc, pc + 48, 4):
            op = word(a)
            if op == 0xd65f03c0:
                return "".join(result)
            if op & 0x7f800000 == 0x52800000 and op & 31 < 2:
                end = a + 4
                while word(end) & 0x7f800000 == 0x72800000:
                    end += 4
                result[op & 31] = fragment(a, end)
        raise SystemExit(f"Unresolved key at {pc:x}")

    def got_name(site):
        offset = pair(site)
        require(cstring(0x9b8) == "__got" and word(0x9d8) <= offset < word(0x9d8) + word(0x9e0),
                "reference outside import table")
        position = word(0x9fc) + (offset - word(0x9d8)) // 8
        return cstring(strings + word(symbols + 16 * word(indirect + 4 * position)))

    require(word(commands[0x32] + 12) == 26 << 16, "Skydive deployment target")
    require(got_name(0xae4a60) == "_OBJC_CLASS_$_NSGlassEffectView" and
            selector(0xae4a78) == "initWithFrame:" and selector(0xae4a84) == "setCornerRadius:" and
            selector(0xae4b48) == "setContentView:", "native AppKit glass surface")
    require(got_name(0xbe01c4) == "_OBJC_CLASS_$_LKRTCPeerConnectionFactory" and
            selector(0xbe02f4) == "initWithEncoderFactory:decoderFactory:audioDevice:" and
            selector(0xbe0390) == "peerConnectionWithConfiguration:constraints:delegate:",
            "native LiveKit peer factory")
    require(selector(0x9ed5c) == "setCapturesAudio:" and word(0x9ed58) == 0x52800002 and
            selector(0x9ed68) == "setCaptureMicrophone:" and word(0x9ed64) == 0x52800022 and
            selector(0x9ed84) == "setMicrophoneCaptureDeviceID:" and word(0x9edd8) == 0x52800043 and
            selector(0x9eddc) == "addStreamOutput:type:sampleHandlerQueue:error:",
            "ScreenCaptureKit microphone branch")
    print("PASS  macOS 26 deployment, AppKit glass, native LiveKit peer and microphone capture branch")
    require(fields(0xdd27f8)[:11] == ["_notice", "shown", "record", "_awaitingManualStart",
            "dismissed", "dismissedCredits", "admitted", "client", "task", "_confirmation", "latest"],
            "SkydiveUsageMonitor")
    require(fields(0xdd28b0) == ["limitReached", "primaryWindow", "secondaryWindow",
            "exhaustedResetAt", "hasCredits", "creditWarnings", "recovery"] and
            fields(0xdd28cc) == ["period", "usedPercent", "threshold", "creditWarning", "denial"] and
            fields(0xdd2920) == ["usedPercent", "limitWindowSeconds", "resetAt"] and
            fields(0xdd3a24) == ["notice", "canContinue", "performAction", "dismiss"], "usage notices")
    require(word(0x16240) == 0x1e649000 and word(0x19fd4) == 0xd2e809c8 and
            word(0x1b5ac) == 0xd2e809c8, "usage timeout, refresh and period tolerance")
    require(all(word(site) == expected for site, expected in [
            (0x1b430, 0xf100c9bf), (0x1b680, 0x52800648), (0x1edb8, 0xf100c93f),
            (0x1c04c, 0xf100291f), (0x1c060, 0xf101911f), (0x1c088, 0xf101691f),
            (0xd5de8, 0xf101931f)]), "50 confirmation, 10 steps, 100 usage, 90 cap, limit presentation")
    require(word(0xe1358) == 0xf100c91f and
            [word(i) for i in (0xe1a38, 0xe1a3c, 0xe1a40, 0xe1a4c)] ==
            [0xd2a27a08, 0xf2c8c128, 0xf2e2b1c8, 0x52800021], "50 exception and 20 second notice")
    branch(0xe1c30, 0x18d14)
    print("PASS  Skydive usage monitor, windows, notice states, timing and thresholds")
    require(fields(0xdd2894) == ["allowed", "confirmed", "confirmedWithVoice", "stayDisconnected"],
            "usage admission outcomes")
    for site in (0xbbbcc, 0xc718c, 0x2081c0, 0x34cfd8):
        branch(site, 0x1e91d4)
    require(selector(0xbbbb8) == "currentEvent" and selector(0x1e9820) == "CGEvent" and
            all(word(i) == 0x52800021 for i in (0xbbbc8, 0x2081b8, 0x34cfd0)) and
            word(0xc7188) == word(0xe17c8) == 0x52800001, "event intent inputs")
    branch(0x1e9890, 0x193cc)
    branch(0xe17d0, 0x193cc)
    require(all(word(site) == expected for site, expected in [
        (0x1e91fc, 0xb9004661), (0x1e9814, 0xb9404676), (0x1e9888, 0x120002c1),
        (0x193f8, 0xb9001661), (0x19704, 0x1e692100), (0x19708, 0x54000de5),
        (0x197dc, 0x52800034), (0x19844, 0xb9401668), (0x1984c, 0x1a940688)]),
        "expiry guard and confirmed plus voice intent")
    require("openTextInput" in fields(0xdd53c8) and "toggleVoice" in fields(0xdd53c8)
            and "submit" in fields(0xdd5358) and "text" in fields(0xdd5400)
            and cstring(pair(0x5e294c)) == "Type to Skydive while it controls your apps",
            "typed composer controls")
    print("PASS  Composer text input, distinct voice action, confirmation flag and expiry guard")
    require(word(0x100ba48 + 24) == 0xb97a88 and word(0x100ba48 + 32) == 0xb97ba8, "witness")
    require(relative(0xdc33a4) == 0xde7f98 and relative(0xdc33b8) == 0xba220c, "event conformance")
    for a, t in [(0xbd12b8, 0xbd22f4), (0xbd2414, 0xbd07b4), (0xb97aa8, 0xba2d64),
                 (0xba2224, 0xba35fc), (0xb97c0c, 0xb9cae8), (0xb9cdf4, 0xb85f2c)]:
        branch(a, t)
    require(word(0xba2ddc) == 0xf140411f and "65_536" in source, "byte limit")
    require(fields(0xde8da8) == ["oversized", "invalidJSON", "invalidEvent", "unsupportedEvent"], "rejections")
    print("PASS  26.1214.1002552 SHA, native receive callback, decoder and startup witnesses")

    # Resolve actual coding-key raw strings, rather than assuming camelCase
    # field names or inferring them from another platform's traffic.
    require(pair(0xba36cc) == 0x100d0b0 and word(0x100d0b8) == 0xde8184, "event key type")
    require(relative(0xdc3f70 + 4) == 0xde8184 and relative(0xdc3f70 + 40) == 0xb9daf8, "key witness")
    branch(0xb9dafc, 0xb9d488)
    table = pair(0xb9d4a8)
    require(table == 0xdc2ed0, "event key table")
    for site, member, call, target in [
        (0xba3708, "type", 0xba371c, 0xd53f94), (0xba3780, "session", 0xba37b0, 0xd53f04),
        (0xba37fc, "id", 0xba3810, 0xd53f94), (0xba38bc, "state_revision", 0xba38d0, 0xd53f40),
        (0xba3b00, "window_index", 0xba3b14, 0xd53f40), (0xba3e04, "delivery", 0xba3e1c, 0xd53f94),
        (0xba3fec, "client_event_id", 0xba4004, 0xd53f94), (0xba4018, "submission_id", 0xba4030, 0xd53f1c),
        (0xba3f10, "batch_seq", 0xba3f28, 0xd53fe8), (0xba3f58, "updates", 0xba3f9c, 0xd53fc4),
        (0xba40f0, "label_id", 0xba4108, 0xd53f94), (0xba4154, "title", 0xba416c, 0xd53f1c),
        (0xba45e8, "reason", 0xba4618, 0xd53fc4), (0xba46d8, "error", 0xba4700, 0xd53f04),
        (0xba4738, "code", 0xba4750, 0xd53f94), (0xba4764, "message", 0xba477c, 0xd53f94),
    ]:
        insn = word(site)
        require(insn & 0xffe0001f == 0x52800008, hex(site))
        index = insn >> 5 & 65535
        require(key(table, 0xb9d4bc, index) == member and f".{member}" in source, hex(site))
        branch(call, target)
    require(fields(0xde8184)[0] == "history" and word(0xba38e4) & 31 == 31, "history")
    branch(0xba3910, 0xd53f58)
    prefix = fragment(0xba3744, 0xba3754)
    names = [prefix + fragment(0xba3734, 0xba3744), prefix + fragment(0xba45a4, 0xba45b4),
             fragment(0xba3dc8, 0xba3dd8) + fragment(0xba3db8, 0xba3dc8),
             fragment(0xba4694, 0xba46a0)]
    names += [cstring(pair(site)) for site in (0xba3e30, 0xba3ed0, 0xba40ac)]
    require(all('"' + name + '"' in source for name in names), "receiver literals")
    print("PASS  Key switches, nested session, receipt, operations, status, error and close")

    require(fields(0xde805c) == ["begin", "delta", "ready", "cancelled"], "operations")
    require(fields(0xde820c) == ["op", "command", "preview", "append", "field", "commandType",
                                 "id", "inputVideoCaptureNTPMilliseconds"], "update fields")
    require(fragment(0xb9f02c, 0xb9f03c) + fragment(0xb9f024, 0xb9f02c) == "command_id", "operation id")
    branch(0xb9f1fc, 0xba4d00)
    branch(0xba21c0, 0xba6220)
    branch(0xba63e8, 0xba6180)
    cases = pair(0xba6198)
    jump = pair(0xba6764)
    require(word(cases + 16) == 33, "command count")
    require(len(fields(0xde80cc)) == 33, "native command kind count")
    for n in range(33):
        name = cstring(word(cases + 32 + n * 24))
        require('"computer.' + name + '"' in source, f"local command classification {n}")
    for n, pc in [(0, 0xba6c2c), (1, 0xba6878), (2, 0xba6878), (3, 0xba6ccc),
                  (4, 0xba6828), (5, 0xba6828), (6, 0xba7004), (7, 0xba6c74)]:
        require(0xba6768 + signed(word(jump + n * 4), 32) == pc, f"typed command case {n}")
    for n, pc in [(22, 0xba7100), (32, 0xba67f0)]:
        name = cstring(word(cases + 32 + n * 24))
        require('"computer.' + name + '"' in source and 0xba6768 + signed(word(jump + n * 4), 32) == pc, hex(pc))
    for a, name in [(0xba7120, "at"), (0xba789c, "text"), (0xba67fc, "task_id")]:
        require(key(pair(0xba1aa0), 0xba1ab4, word(a) >> 5 & 65535) == name, hex(a))
    for a, t in [(0xba54b4, 0xd54984), (0xba54e0, 0xd541a4), (0xba5510, 0xd541a4),
                 (0xba553c, 0xd541bc), (0xba78b4, 0xd53f94), (0xba6818, 0xd53fb8),
                 (0x392bb8, 0x37bcb8), (0x37bed4, 0xd526f8), (0x40e9ac, 0xa823c8)]:
        branch(a, t)
    print("PASS  Operation tags, visual text and task marker branches, point decoder and display route")
    # A click cannot provide a fresh target position by itself. Check
    # actual coordinate and button consumers, including the throwing
    # paths, without producing any input events or exposing coordinates.
    require(fields(0xde8270)[1:6] == ["x", "y", "absolute", "relative", "button"] and
            key(pair(0xba1aa0), 0xba1ab4, 5) == "button" and
            fields(0xde8040)[2] == "inputVideoCaptureNTPMilliseconds", "pointer roles")
    for pc, dest in [(0xba75c0, 0xba1ff0), (0xba207c, 0xd53f04), (0xba2098, 0xd53f4c),
                     (0xba20f8, 0xd53fb8), (0xba68b8, 0xd53f94), (0xba743c, 0xba561c),
                     (0xba7a40, 0xba7f60), (0xba4e84, 0xd53fd0), (0xa6d0a4, 0xa70028)]:
        branch(pc, dest)
    imported(0xd53f04, "nested")
    imported(0xd53f4c, "decodeIfPresent")
    imported(0xd53fd0, "Int64")
    require(fragment(0xa6d024, 0xa6d030) == "click" and fragment(0xa6d094, 0xa6d09c) == "left",
            "local button parser")
    for pc, op in [(0xba6c4c, 0x52800020), (0xba75b4, 0x52800040), (0xba2084, 0x52800068),
                   (0xba20e4, 0x52800088), (0xba689c, 0x528000a8), (0xba7444, 0xb4002eb5),
                   (0xa6d084, 0xb50000c8), (0xa6d0b8, 0xb5004595), (0xa6d0d0, 0x52800062),
                   (0xba4e6c, 0x528000e8), (0xba4ea8, 0xf100041f), (0xba4eac, 0x1a9fa7e9),
                   (0xba4eb0, 0x8aa0fc08), (0xba4eb8, 0xf9018e68), (0xba4ebc, 0x390c8269)]:
        require(word(pc) == op, hex(pc))
    print("PASS  Separate movement and button parsing, optional capture timestamp and missing-value guard")

    # A capture timestamp takes two paths. The picture history gets
    # milliseconds while the encoded image carries the packed value.
    # Follow the successful arms, including the second async argument
    # (submission generation) and third argument (picture timestamp).
    require(fields(0xdd6928)[23:27] == ["frameSubmissionFence", "recentPictures",
                                        "retiredPictureNTP", "captureAfter"] and
            fields(0xdd6970) == ["ntp", "observation", "inspection"], "picture identities")
    for ivar, member, readers in [
        (0x102c500, "frameSubmissionFence", (0x29bd7c, 0x29c470)),
        (0x102c520, "recentPictures", (0x29c4dc, 0x29c7ec, 0x29cddc)),
        (0x102c540, "retiredPictureNTP", (0x29c574, 0x29c7cc, 0x29ce38)),
        (0x1030418, "displayFence", (0x39ee68,)),
        (0x103f9f0, "sei", (0xbeb440, 0xbcad04)),
        (0x103fd68, "sei", (0xbcad38, 0xbc9c9c)),
        (0x103fda8, "onEncoded", (0xbcad5c, 0xbca004)),
    ]:
        require(cstring(word(ivar + 8)) == member and all(pair(pc) == word(ivar) for pc in readers), member)
    for pc, dest in [(0x388d80, 0xb41638), (0x38969c, 0xb41638), (0x389d74, 0xb41638),
                     (0x388e8c, 0x46ed40), (0x389738, 0x46ed40), (0x389da0, 0x46ed40),
                     (0x388f68, 0x38bbd8), (0x389808, 0x38bbd8), (0x389e74, 0x38bbd8),
                     (0x38bfb0, 0x29bca0), (0x38c384, 0x29c34c), (0x29c554, 0xa13b0),
                     (0x39ee7c, 0x468ff4), (0x469038, 0x46905c), (0x39eee4, 0x29c6c8),
                     (0x39f4b8, 0x29c6c8), (0x39274c, 0x29c6c8), (0x399858, 0x29c6c8),
                     (0x399f10, 0x29c6c8), (0x39a86c, 0x29c6c8), (0x388964, 0x29cd98),
                     (0x3a8f88, 0x38b0f0), (0x38b628, 0xbeb254), (0xbeb3d4, 0xbcb684),
                     (0xbcb6e0, 0xb980f8), (0xbcb71c, 0xbcb3c4), (0xbeb418, 0xbc8e84),
                     (0xbcad24, 0xbca4c8)]:
        branch(pc, dest)
    require(relative(pair(0x388f30)) == 0x3a8ea8 and pair(0x38bcbc) == 0x38bcd4 and
            pair(0x38c134) == 0x38c14c and pair(0xbeb298) == 0xbeb2ac, "capture continuations")
    imported(0xd4ea98, "timeIntervalSince1970")
    for pc, op in [(0xb418d0, 0xd2cfd008), (0xb418d4, 0xf2f07548), (0xb418d8, 0x8b148108),
                   (0xb418dc, 0xaa130100), (0x388d84, 0xaa0003f7), (0x388d9c, 0x54000761),
                   (0x46edb0, 0xd2ba0008), (0x46edb4, 0xf2cea9e8), (0x46edb8, 0xf2e83c08),
                   (0x46edc0, 0x1e602900), (0x46edfc, 0x9e780008), (0x46ee00, 0xcb088269),
                   (0x46ee04, 0xab898109), (0x46ee0c, 0x52807d0a), (0x46ee10, 0x9b0a7d28),
                   (0x46ee20, 0x52807d09), (0x46ee24, 0x9ba97e69), (0x46ee28, 0xab498100),
                   (0x388e90, 0xa90403ff), (0x388f3c, 0xa9440be3), (0x38bbf4, 0xa90a12c2),
                   (0x38bfb8, 0xf900aec0), (0x38c368, 0xf940aec1), (0x38c374, 0xa94a12c2),
                   (0x29c3b8, 0xaa0103fb), (0x29c3c0, 0xf90013e2), (0x29c494, 0xeb17031f),
                   (0x29c498, 0x54000e41), (0x29c4fc, 0xf110011f), (0x29c500, 0x540004e1),
                   (0x29c588, 0x9a8ac10a), (0x29c590, 0x9a8a0108), (0x29c594, 0xf9000128),
                   (0x29c5ec, 0xf94013e8), (0x29c614, 0x52800e09), (0x29c618, 0x9b0956c9),
                   (0x29c61c, 0xf9001128), (0x29ce4c, 0x9a8ac12a)]:
        require(word(pc) == op, hex(pc))
    print("PASS  Capture clock, NTP era expansion, fractional truncation, generation and 1024-picture retirement")
    for pc, op in [(0x39ee5c, 0xf9400d38), (0x39ee60, 0x39408139), (0x39ee80, 0x36001ee0),
                   (0x39eedc, 0xaa1803e0), (0x39eee0, 0xaa1903e1), (0x4690b4, 0xb100c96b),
                   (0x4690c4, 0xf100c94a), (0x4690e8, 0xb100c929), (0x29c760, 0xaa0003fb),
                   (0x29c7bc, 0x54fffaa0), (0x29c7c0, 0xf100077f), (0x29c7c4, 0x54fffa6b),
                   (0x29c7e0, 0xfa5b1168), (0x29c7e4, 0x54fff96a), (0x29c850, 0xeb0a017f),
                   (0x29c854, 0x540001e0), (0x29c858, 0x9101c129), (0x29c994, 0xeb08017f)]:
        require(word(pc) == op, hex(pc))
    print("PASS  Display range check and separate exact picture lookup, missing and retired references")
    for pc, op in [(0x388edc, 0xa9032017), (0x3a8ee0, 0xa943729b), (0x3a8f5c, 0xaa1b03e6),
                   (0x38b138, 0xa9091ac5), (0x38b5a8, 0x3cc982c0), (0x38b5e0, 0x3c8183a0),
                   (0x38b604, 0x52800027), (0xbeb254, 0xad4007e0), (0xbeb27c, 0x3d8016c0),
                   (0xbeb3d0, 0xa94586c0), (0xbcb6c8, 0xdac00c08), (0xbcb5fc, 0x52801008),
                   (0xbeb3d8, 0xa90183e1), (0xbeb454, 0xa941afea), (0xbeb458, 0xa900290b),
                   (0xbcad0c, 0xa9406919), (0xbcad40, 0xa9006919), (0xbc9cd8, 0xa94052bc)]:
        require(word(pc) == op, hex(pc))
    header, label = pair(0xbcb3fc), pair(0xbcb6c0)
    local_media = Path(__file__).with_name("linux-rtc.py").read_text()
    identifier = data[label + 32:label + 50]
    require(word(header + 16) == 5 and data[header + 32:header + 37] == bytes([0, 0, 0, 1, 6]) and
            word(label + 16) == 18 and sha256(identifier).hexdigest() in local_media and
            '_TIMING_FORMAT = bytes.fromhex("' + identifier.hex() + '")' in local_media,
            "shared timing producer and encoded-frame fingerprint")
    require(selector(0xbc9cb4) == selector(0xbc9f48) == "buffer" and selector(0xbc9f38) == "setBuffer:",
            "encoded-buffer replacement")
    print("PASS  Packed capture reference, frame metadata, encoded-buffer read and replacement")

    # Source provenance for the no-display, generated-frame experiment.
    # Resolve the frame clock, host baseline and missing display-time path
    # independently from the timestamp reader.
    require(fields(0xddf4c0) == ["sample", "pixelView", "time", "forceKeyFrame", "cursor", "displaySnapshot"] and
            fields(0xddf1f8) == ["view", "cursor", "x", "y"] and
            fields(0xde7054) == ["nanoseconds", "microseconds", "instant", "date"], "capture time types")
    for pc, target in [(0x388d2c, 0x78c76c), (0x388d40, 0xa62efc), (0x388d50, 0xa62f58),
                       (0xa62f10, 0xd5568c), (0xa62f24, 0xd55698), (0xa62f5c, 0xd55f80),
                       (0xb416c8, 0xd531c0), (0xb416f4, 0xd53190),
                       (0xb40a24, 0xd5568c), (0xb40a7c, 0xd55698), (0xb41758, 0xd55698),
                       (0xb41774, 0xd531c0), (0xb4179c, 0xd556c8), (0x78c7a4, 0xd556a4),
                       (0xb41880, 0xd531c0), (0xb418a8, 0xd556c8)]:
        branch(pc, target)
    for pc, name in [(0xd5568c, "CMClockGetHostTimeClock"), (0xd55698, "CMClockGetTime"),
                     (0xd55f80, "clock_gettime_nsec_np"), (0xd531c0, "CMTimea9CoreMediaE1soi"),
                     (0xd53190, "convertScale"), (0xd556c8, "CMTimeConvertScale"),
                     (0xd556a4, "CMClockMakeHostTimeFromSystemUnits")]:
        imported(pc, name)
    got = 0x9b8
    entry = word(got + 68) + (pair(0x78c788) - word(got + 32)) // 8
    require(cstring(strings + word(symbols + 16 * word(indirect + entry * 4))) ==
            "_SCStreamFrameInfoDisplayTime", "optional display-time attachment")
    require(pair(0xb40a98) == pair(0xb4172c) and pair(0xb40a34) == pair(0xb41750) and
            pair(0xb41918) == 0xb40a40 and pair(0xb41930) == 0xb40a1c, "shared host baseline")
    for pc, op in [(0x3882c8, 0xf9400928), (0x3882cc, 0xf90232c8), (0x3882d0, 0xb9401928),
                   (0x3882d4, 0xb901dec8), (0x3882d8, 0xb9401d28), (0x3882dc, 0xb9024ec8),
                   (0x3882e0, 0xf9401128), (0x3882e4, 0xf90236c8), (0x388bac, 0xf94236ca),
                   (0x388bb4, 0xa903abec), (0x388bb8, 0xf94232cb), (0x388bbc, 0xf90027eb),
                   (0x388c14, 0xf90017e8), (0x388d54, 0xa9438be8), (0x388d5c, 0xaa098101),
                   (0x388d60, 0xa90083f9), (0x388d68, 0xf94027e0), (0x388d7c, 0xaa1803e7),
                   (0x78c794, 0xb4000160), (0x78c7cc, 0x52800023), (0xb416dc, 0x52994000),
                   (0xb416e0, 0x72a77340), (0xb416e4, 0x52800021), (0xb4170c, 0xab1a0113),
                   (0xb41790, 0x52994001), (0xb41794, 0x72a77341), (0xb41798, 0x52800042),
                   (0xb417bc, 0x9bc97d08), (0xb417cc, 0x1b08ce88), (0xb417d0, 0xd3607d08),
                   (0xb417e4, 0x9bc97d08), (0xb417e8, 0xd35afd13), (0xb4182c, 0xf107cd3f),
                   (0xb41830, 0x9a889508), (0xb41834, 0xaa0803f8), (0xb4184c, 0x540003c0),
                   (0xb418c4, 0xd2f00002), (0xb418c8, 0xaa1803e1)]:
        require(word(pc) == op, hex(pc))
    print("PASS  Source time, monotonic baseline, microsecond rounding and absent display-time branch")
    # No cursor or display snapshot is available for a generated pattern.
    # Follow the optional value into the check *after* the first SEI.
    for pc, op in [(0x38b2ec, 0x9100c2c9), (0x38b2f8, 0xa938aba9), (0x38b314, 0x3941a698),
                   (0x38b350, 0x7100071f), (0x38b354, 0x54000441), (0x38b374, 0x52800028),
                   (0x38b444, 0x390186c8), (0x38b5d0, 0xa9788baa), (0x38b5d4, 0xf9001faa),
                   (0xbeb25c, 0x3cc283e2), (0xbeb274, 0xad030ac1), (0xbeb3cc, 0xa9468ec2),
                   (0xbcb6a0, 0xaa0303f6), (0xbcb6e4, 0xdac00ea8), (0xbcb6fc, 0xdac00e68),
                   (0xbcb72c, 0x3940c6c8), (0xbcb734, 0x54000ac0), (0xbcb438, 0x52800079),
                   (0xbcb458, 0xf1000b7f), (0xbcb460, 0x71000f5f), (0xbcb4bc, 0x390043f9),
                   (0xbc9cdc, 0xa905d3fc), (0xbc9d98, 0x910163f4), (0xbc9f10, 0xa945ebf4)]:
        require(word(pc) == op, hex(pc))
    for pc, target in [(0xbcb6f8, 0xb980f8), (0xbcb710, 0xb980f8), (0xbc9da0, 0xd4e630),
                       (0xbc9ec4, 0xd4e630), (0xbc9ef8, 0xd4e630)]:
        branch(pc, target)
    imported(0xd4e630, "append10contentsOf")
    print("PASS  Timing fields, optional display snapshot, escaping and encoded-picture ordering")
    # Observe decoder and completion edges only. There is deliberately
    # no keyboard or pointer driver or command-result sender in Linux.
    for pc, target in [(0xba6850, 0xd53f1c), (0xba73f4, 0xba561c),
                       (0xba6ca4, 0xd53f94), (0xba702c, 0xd53f94), (0xba6c58, 0xba1ff0),
                       (0x39a4fc, 0x39e718), (0x3a0830, 0x40ebdc),
                       (0x3a81ec, 0x3a63d8), (0x3a6494, 0xac6294), (0x3a656c, 0x3a5b0c),
                       (0x39a070, 0x2992a4), (0x39a5d0, 0x2992a4),
                       (0x3a2f08, 0x2992a4), (0x29de80, 0x2992a4), (0x29e028, 0x2992a4),
                       (0x299bc8, 0x29f8bc)]:
        branch(pc, target)
    for pc, continuation in [(0x39e954, 0x39e970), (0x3a07c8, 0x3a8164),
                             (0x3a0790, 0x3a27bc), (0x3a2934, 0x3a295c),
                             (0x3a2a78, 0x3a2c88), (0x3a2cd4, 0x3a2ce8),
                             (0x3a2d78, 0x3a2d94), (0x3a2de0, 0x3a2df4),
                             (0x3a2e10, 0x3a2e1c), (0x3a2e68, 0x3a2e7c)]:
        require(pair(pc) == continuation, hex(pc))
    require(fragment(0x39a02c, 0x39a038) == "failed" and
            fragment(0x39a584, 0x39a594) == "skipped" and
            fragment(0x29de48, 0x29de58) + fragment(0x29de58, 0x29de64) == "interrupted" and
            fragment(0x3a2ee0, 0x3a2ef0) + fragment(0x3a2ef0, 0x3a2ef8) == "succeeded",
            "distinct resolver outcomes")
    require("command" in cstring(pair(0x299b60)) and "result" in cstring(pair(0x299b60)),
            "outbound result category")
    require(fields(0xde5e7c) == ["id", "startedAt", "monotonicMicroseconds", "usageKind"],
            "completed command fields")
    print("PASS  All 33 native command classes, conditional completion and result writer")

    # Resolve the actual ivars, their byte accesses across Swift resumption,
    # and the outcome attached to each branch. No transport material needed.
    for entry, slot, name in [(0x103bda0, 0x10ff478, "refused"),
                              (0x103bdc0, 0x10ff480, "committedDisplaySwitch"),
                              (0x102cc50, 0x10601c0, "commandState")]:
        require(word(entry) == slot and cstring(word(entry + 8)) == name, name)
    require(pair(0x41a2ec) == 0x41a304 and pair(0x41a324) == pair(0x3a2d64) == 0x10ff478 and
            pair(0x3a2dfc) == 0x10ff480 and pair(0x2c0ff4) == 0x10601c0, "outcome storage")
    # The byte at 331d is read via 2b02 + 81b. 331e belongs to a
    # committed display change and cannot attest to rendering a label.
    for pc, op in [(0x41a32c, 0x52800035), (0x41a344, 0x38336a95), (0x3a2d6c, 0xf91976c9),
                   (0x3a2dac, 0xf95976d4), (0x3a2dc8, 0x38746a68), (0x3a2dcc, 0x528663a9),
                   (0x3a2dd0, 0x38296ac8), (0x3a2e54, 0x528663c9), (0x3a2ea0, 0x52856048),
                   (0x3a2ea4, 0x8b0802da), (0x3a2eac, 0x528663c8), (0x3a2eb8, 0x54000441),
                   (0x3a2f4c, 0x36000520), (0x3a2f58, 0x540013a1), (0x3a31cc, 0x39606f48),
                   (0x3a31d4, 0x54001a61), (0x3a3214, 0xd63f0100), (0x3a3218, 0x36000720),
                   (0x3a3238, 0x36000620), (0x2c1068, 0xeb16011f), (0x2c106c, 0x54fffd81),
                   (0x3a3308, 0xa9408500), (0x3a3314, 0xaa1803e2), (0x3a3540, 0x54000fa1)]:
        require(word(pc) == op, hex(pc))
    for pc, target in [(0x3a2f48, 0x3a6378), (0x3a2fbc, 0x2992a4), (0x3a304c, 0x2992a4),
                       (0x3a3234, 0x2c0fd8), (0x3a332c, 0x2992a4), (0x3a3774, 0x2992a4),
                       (0x39ce10, 0x40de38), (0x39cf40, 0xd52728)]:
        branch(pc, target)
    require(fragment(0x3a3010, 0x3a3020) == "skipped" and
            fragment(0x3a3020, 0x3a3030) + fragment(0x3a3030, 0x3a3040) == "stale_context" and
            fragment(0x3a2f80, 0x3a2f90) + fragment(0x3a2f90, 0x3a2f9c) == "interrupted" and
            fragment(0x3a31ec, 0x3a31fc) + fragment(0x3a31d8, 0x3a31e4) == "interrupted" and
            fragment(0x3a32dc, 0x3a32e8) == "failed" and cstring(pair(0x3a32ec)) == "execution_failed" and
            fragment(0x3a3750, 0x3a3760) + fragment(0x3a3760, 0x3a3768) == "succeeded",
            "conditional outcomes")
    print("PASS  Refusal flag, freshness, interruption, execution failure and separate preview route")

    # Follow the ordinary dispatch *into* refusal. Capture ownership,
    # display generation and the local steering state precede an action.
    for entry, name, caller in [
        (0x102f978, "_connection", 0x419098), (0x1030418, "displayFence", 0x4190b0),
        (0x10302d8, "capture", 0x419134), (0x103bda0, "refused", 0x40ee70),
        (0x103be60, "displayGeneration", 0xa94d48), (0x103be00, "steeringRevision", 0x40f050),
        (0x10302b8, "steering", 0x40f084), (0x102cc50, "commandState", 0x40f098),
    ]:
        require(word(entry) == pair(caller) and cstring(word(entry + 8)) == name, name)
    require(fields(0xdd6e48)[:3] == ["revision", "composing", "menuOpen"] and
            fields(0xde5efc)[-4:] == ["steeringRevision", "isCurrentSubmission", "inputGuard",
                                      "displayGeneration"], "local command lifetime")
    for pc, target in [(0x40ed7c, 0x40ed98), (0x40ef8c, 0x40efb8), (0x40efec, 0x40f008),
                       (0x40df90, 0x40e0a4), (0x40e0d4, 0x40e0e8)]:
        require(pair(pc) == target, hex(pc))
    for pc, target in [(0x40efdc, 0x419024), (0x40f03c, 0xa94d44), (0x40df74, 0x419024),
                       (0x40e0c0, 0xa94d44), (0x40e04c, 0x7a91c), (0x40e1f0, 0x7a91c),
                       (0x41e0d0, 0x41a2c8)]:
        branch(pc, target)
    require(relative(pair(0x40e038)) == relative(pair(0x40e1dc)) == 0x41e068,
            "preview refusal continuation")
    for pc, op in [(0x4190a4, 0xfa481260), (0x4190a8, 0x54000561), (0x4190d4, 0x37000416),
                   (0x419114, 0x54000201), (0x419124, 0xf9400a95), (0x419140, 0xf9404900),
                   (0x419154, 0xd2800000), (0x419158, 0xd2800001), (0x40ee78, 0xf901fad3),
                   (0x40ee94, 0x360005e8), (0x40efe0, 0xf90206c0), (0x40efe4, 0xf9020ac1),
                   (0x40f030, 0xb4000633), (0x40f040, 0x36000560), (0xa94d58, 0x540000a1),
                   (0xa94d5c, 0xf9000100), (0xa94d60, 0x3900211f), (0xa94d70, 0xeb00011f),
                   (0xa94d74, 0x1a9f17e0), (0x40f0ac, 0x394066a8), (0x40f0b0, 0x37000068),
                   (0x40f0b4, 0x39406aa8), (0x40f0b8, 0x36000828), (0x40f0bc, 0xf941fad7),
                   (0x40f0e0, 0x52800028), (0x40f0e4, 0x38376b08), (0x40f0f4, 0xf941fad4),
                   (0x40f104, 0x52800028), (0x40f108, 0x38346a68), (0x40f1cc, 0x54fff781),
                   (0x40f1dc, 0xfa571100), (0x40f1e0, 0x54fff6e1), (0x40e10c, 0x54000201)]:
        require(word(pc) == op, hex(pc))
    print("PASS  Ordinary capture ownership, display generation, steering revision and refusal producers")

    require(pair(0x381b40) == pair(0x29cef4) == 0x105ee70, "batch field")
    for a, op in [(0x381958, 0x52800039), (0x381b44, 0xf8286a79), (0x29cefc, 0xeb08001f),
                  (0x29cf04, 0xb1000668), (0xb9cbac, 0xeb00011f), (0xb9cca0, 0xeb08037f),
                  (0xb9cfbc, 0x7100073f), (0xb9cfc4, 0xb6fff95a),
                  (0x29d16c, 0xeb0802ff), (0x29d174, 0xeb1a037f), (0xbe909c, 0x39000008)]:
        require(word(a) == op, hex(a))
    for a, t in [(0x38ff6c, 0x29d03c), (0x3905f8, 0x29ced0), (0x3925b0, 0xd52770),
                 (0x393ad8, 0x3c284c), (0x43df90, 0xbe3858), (0xbd7304, 0xd58220)]:
        branch(a, t)
    print("PASS  Startup comparisons, pending receipt, batch initialization and increment, cancellation, close")
    branch(0x393270, 0xbba924)
    branch(0xbba92c, 0xbbae5c)
    branch(0x393334, 0x392fb8)
    branch(0x38e790, 0xd56ce8)
    for literal in [cstring(pair(0xbbae80)),
                    fragment(0xbbaecc, 0xbbaedc) + fragment(0xbbaebc, 0xbbaecc),
                    fragment(0xbbaf08, 0xbbaf18) + fragment(0xbbaf00, 0xbbaf08)]:
        require('"' + literal + '"' in source, "deferred error check")
    print("PASS  Deferred application error guard, next event and retained failure")
    require(fields(0xdd86b0)[51] == "reservation", "desktop reservation field")
    require(pair(0x3dde80) == pair(0x3ec3f0) == pair(0x59d124), "reservation slot")
    require(word(0x3ec3fc) == 0xf8286934 and word(0x59d134) == 0xf8296a7f and
            word(0x59d4e8) == 0xb4000274, "reservation store, clear and branch")
    require(pair(0x59ed58) == pair(0x43d5e8) and word(0x59ed64) == 0xf8286a60,
            "active peer ownership")
    for a, t in [(0x3ec344, 0xbd7f38), (0x59d530, 0xbdd8c4),
                 (0x59d6fc, 0xbe1b88), (0x59d9c8, 0xbe1b88),
                 (0xbd98e8, 0xbc2554), (0xbe60f8, 0xbc2554), (0xbe6b40, 0xbc2554),
                 (0xbc2668, 0xd56b5c), (0xbc2924, 0xd52d1c)]:
        branch(a, t)
    require(pair(0xbc2650) == 0xbc266c, "network task continuation")
    for a, name in [(0xbe0390, "peerConnectionWithConfiguration:constraints:delegate:"),
                    (0xbe048c, "addTransceiverWithTrack:init:"),
                    (0xbe0514, "addTransceiverWithTrack:init:"),
                    (0xbe0d20, "setIsNegotiated:"), (0xbe0d2c, "setChannelId:"),
                    (0xbe0d4c, "dataChannelForLabel:configuration:"),
                    (0xbdbce0, "offerForConstraints:completionHandler:"),
                    (0xbdbf68, "setLocalDescription:completionHandler:"),
                    (0xbdc0a8, "setLocalDescription:completionHandler:"),
                    (0xbdc2d4, "iceGatheringState"),
                    (0xbe7524, "setRemoteDescription:completionHandler:")]:
        require(selector(a) == name, hex(a))
    print("PASS  Reservation claim, peer ownership, negotiated channel, offer, ICE and signalling split")
    # Ordinary response handling. Verify the status split, the successful body
    # size guard, the nested Swift decoding witnesses and the transport value.
    admission = Path(__file__).with_name("admission.mts").read_text()
    # Follow the networking object only. No destinations, login material,
    # request bodies, headers, or admission-policy reconstruction.
    for site, name in [(0xb7afac, "ephemeralSessionConfiguration"),
                       (0xb7b08c, "sessionWithConfiguration:delegate:delegateQueue:"),
                       (0x58eec4, "finishTasksAndInvalidate"),
                       (0x58f46c, "finishTasksAndInvalidate")]:
        require(selector(site) == name, hex(site))
    # One branch uses the shared object made by the same factory. The other
    # uses a new instance. Both pass x3 to the cancellation wrapper.
    branch(0x2a03d4, 0xb7af8c)
    require(pair(0x2a03dc) == pair(0x58e1c0) == 0x10fce00, "shared URLSession")
    branch(0x58e490, 0xb7af8c)
    branch(0x58e520, 0xbe4f6c)
    branch(0x58ec84, 0xbe4f6c)
    require(relative(pair(0xbe504c)) == 0xbee928, "cancellation wrapper")
    branch(0xbee9b8, 0xbe5190)
    branch(0xbe5280, 0xbe5420)
    for a, op in [(0x2a03dc, 0xf9070100), (0x58e1c0, 0xf9470120), (0x58e1c4, 0xf900bac0),
                  (0x58ec1c, 0xa95756d7), (0x58ec60, 0xaa1703e3),
                  (0x58e494, 0xaa0003f3), (0x58e4fc, 0xaa1303e3),
                  (0xbe4f88, 0xa9088ec2), (0xbe4ffc, 0xa948aacb), (0xbe5008, 0xa9032acc),
                  (0xbe5058, 0x910042c2), (0xbee950, 0xa9426698), (0xbee990, 0xaa1903e4),
                  (0xbe5194, 0xa90816c4), (0xbe5260, 0xa94812c3), (0xbe5444, 0xf9029ac3),
                  (0xbe60c0, 0xf9429ac7), (0xbe6b08, 0xf9429ac7), (0xbc2584, 0xf9010ac7),
                  (0xbc28f4, 0xf9410ad4), (0xbc28c8, 0xaa0003f3), (0xbc2900, 0xaa1303e1)]:
        require(word(a) == op, hex(a))
    branch(0xbc2698, 0xd527a0)
    imported(0xd527a0, "checkCancellation")
    branch(0xbc28bc, 0xbc3764)
    cls = word(pair(0xbc3770))
    require(cstring(word((word(cls + 32) & ~7) + 24)).endswith("SignalingRedirectRejector"),
            "task delegate")
    require(cstring(word(relative(0xd62698))) ==
            "URLSession:task:willPerformHTTPRedirection:newRequest:completionHandler:" and
            relative(0xd626a0) == 0xbc33b4, "redirection callback")
    require(word(0xbc27fc) == 0x1e669000 and "requestMs: 20_000" in admission, "20.0 seconds")
    branch(0xbc2800, 0xd4d994)
    imported(0xd4d994, "URLRequestV15timeoutInterval")
    print("PASS  Native ephemeral session factory, both owner paths, task delegate and request timeout")

    # Both tracks receive the same transceiver init. Validate the argument
    # path and the codec comparisons, not just embedded strings.
    for site, name in [(0xbe0418, "setDirection:"), (0xbe0460, "audioTrackWithTrackId:"),
                       (0xbe04e4, "videoTrackWithSource:trackId:"),
                       (0xbe0c80, "setCodecPreferences:error:"), (0xbe0ccc, "setCodecPreferences:error:")]:
        require(selector(site) == name, hex(site))
    for a, op in [(0xbe0414, 0xd2800002), (0xbe0474, 0xaa1603f7), (0xbe0488, 0xaa1703e3),
                  (0xbe04f8, 0xa9445bf7), (0xbe0510, 0xaa1703e3)]:
        require(word(a) == op, hex(a))
    require(fragment(0xbe088c, 0xbe0894) == "opus" and fragment(0xbe0a04, 0xbe0a0c) == "H264",
            "Opus and H264")
    stream_ids = pair(0xbe0420)
    require(word(stream_ids + 16) == 1 and data[stream_ids+32:stream_ids+39] == b"skydive" and
            data[stream_ids+47] == 0xe7 and selector(0xbe043c) == "setStreamIds:" and
            fragment(0xbe03ac, 0xbe03b8) == "audio" and fragment(0xbe04c0, 0xbe04cc) == "screen",
            "shared stream ID and desktop track IDs")
    require(selector(0xbe048c) == selector(0xbe0514) == "addTransceiverWithTrack:init:" and
            word(0xbe04a4) == 0xf90037f9 and word(0xbe0534) == 0xf94037e0 and
            selector(0xbe0538) == "sender" and selector(0xbe05e4) == "setIsActive:" and
            word(0xbe05e0) == 0x52800002 and selector(0xbe072c) == "setParameters:",
            "audio transceiver starts with the sender disabled")
    branch(0x59f74c, 0xbebb2c)
    branch(0xbebb98, 0xbebbc4)
    branch(0xbebcfc, 0xbeb7b8)
    branch(0xbeb788, 0xbeb7b8)
    require(selector(0xbebca8) == "frameLength" and word(0xbebcf8) == 0x52800020 and
            word(0xbeb784) == 0x52800000 and selector(0xbeb890) == "setIsActive:" and
            selector(0xbeb8a4) == "setParameters:", "audio send activation and deactivation")
    print("PASS  Shared stream, audio/screen tracks and deferred sender activation")
    require(selector(0xbe0348) == "setSdpSemantics:" and word(0xbe0344) == 0x52800022,
            "desktop configuration selects Unified Plan")
    # H264 and rtx both enter the array append block, not just a list of
    # nearby strings. This does not establish a remote codec agreement.
    require(fragment(0xbe0abc, 0xbe0ac4) == fragment(0xbe0ae0, 0xbe0ae8) == "rtx" and
            word(0xbe0a54) == 0x36000216 and word(0xbe0ad4) == 0x54fffa60 and
            word(0xbe0b00) == 0x3707fad6, "retain H264 and available RTX")
    branch(0xbe0a28, 0xbe0a58)
    branch(0xbe0a78, 0xd53a30)
    imported(0xd53a30, "_appendElementAssumeUniqueAndCapacity")
    print("PASS  Native video codec filter retains RTX alongside H264")

    # A clear operation is registered alongside the audio state callback.
    # It is conditional on a pending clear, not a mandatory first message.
    branch(0x3872ec, 0x7db0c)
    branch(0x7ef24, 0x7dd30)
    branch(0x3a8ce8, 0xbeb8d4)
    require(pair(0x3872dc) == 0x3a8cd8 and word(0x7ddfc) == 0x54000120 and
            word(0x7de10) == 0xd63f0300 and cstring(pair(0xbeb928)) == '{"type":"audio_clear"}' and
            selector(0xbeb9c0) == "sendData:", "conditional clear callback")
    print("PASS  Conditional audio clear callback distinct from a voice start")
    # Distinguish the meter, latency measurements, sender state callback
    # and the one conditional audio control message in this build.
    require(cstring(relative(0xdd3f88 + 8)) == "BlossomMetalView" and
            fields(0xdd3f88)[4] == "speaking" and fields(0xdd40c0)[5] == "speakingThreshold" and
            fields(0xdd959c)[3] == "speechStart" and "firstSpeechAt" in fields(0xdd340c) and
            fields(0xdd3120)[11:14] == ["audioSendingChanged", "audioCleared", "pendingAudioClear"],
            "desktop voice UI and measurement fields")
    require(pair(0x3872d4) == 0x3a8cb8 and pair(0x7dd60) == 0x1054c98 and
            pair(0x7ddc0) == 0x1054ca0 and pair(0x7ddec) == 0x1054ca8 and
            word(0x7ddf4) == 0x7100053f and word(0x7ddf8) == 0xfa400b04 and
            word(0x7de40) == 0xd63f0260, "distinct audio-state and pending-clear callbacks")
    for pc, target in [(0x3a8cc8, 0xbe4144), (0xbe4180, 0xbeb6f4), (0xbeb758, 0xbc10a0),
                       (0xbebd6c, 0xbc11b8), (0xbc1b34, 0xbc20e4)]:
        branch(pc, target)
    require(selector(0xbe25f0) == "sampleRate" and selector(0xbe260c) == "channelCount" and
            selector(0xbc2160) == "channelCount" and selector(0xbc21c4) == "floatChannelData" and
            word(0xbe2610) == 0x7100081f and word(0xbc2170) == 0x71000aff and
            word(0xbc2230) == 0xf9400008 and word(0xbc2294) == 0xf9400401 and
            word(0xbc0c9c) == 0x52800040 and word(0xbe25f4) == 0xd2ce0008 and
            word(0xbe25f8) == 0xf2e81ce8, "48 kHz two-channel device input, independent of RTP negotiation")
    require(cstring(pair(0xb9ef44)) == "input_video_capture_ntp_ms" and
            fields(0xde8008)[2] == fields(0xde8040)[2] == "inputVideoCaptureNTPMilliseconds",
            "command update and telemetry capture references")
    print("PASS  Local speech indicator, sender state, two-channel device and incoming capture references")
    # In both engine constructors the PCM format is the same. The mixer
    # adds matching left and right planes and clamps both before delivery.
    branch(0x59d540, 0x787d88)
    branch(0x59d7f4, 0x787d88)
    branch(0x7892b8, 0x78c030)
    require(selector(0x787dac) == "initStandardFormatWithSampleRate:channels:" and
            word(0x787da8) == 0x52800042 and word(0x787d9c) == word(0xbe25f4) and
            word(0x787da0) == word(0xbe25f8), "both audio constructors use 48 kHz stereo")
    require(word(0x7891a0) == 0xf940001a and word(0x7891b0) == 0xf9400008 and
            word(0x789240) == 0xf940041a and word(0x789250) == 0xf9400408 and
            word(0x789224) == word(0x7892a0) == 0x1e212800, "independent L+L and R+R mixing")
    print("PASS  Common 48 kHz stereo mixer with corresponding plane additions")

    # Ordinary and prearranged-answer continuations differ at frame +0xc0.
    # The task closure carries its flag through to the ready-state check.
    require(relative(pair(0xbe76e4)) == relative(pair(0xbe72c8)) == 0xbf4fd0 and
            relative(pair(0xbe9edc)) == 0xbf5468, "channel task")
    for a, t in [(0xbf505c, 0xbe9c60), (0xbf54e0, 0xbea918), (0xbea990, 0xbe9104),
                 (0xbe9200, 0xd53ad8), (0xbe9214, 0xd53b08), (0xbed850, 0xd53b50),
                 (0xbed8bc, 0xd547ec)]:
        branch(a, t)
    for a, op in [(0xbe76ac, 0x390302df), (0xbe76e8, 0x910242c6), (0xbe728c, 0x52800028),
                  (0xbe7290, 0x390302c8), (0xbe72cc, 0x910242c6), (0xbf5000, 0x3940c294),
                  (0xbf5040, 0xaa1403e6), (0xbe9c74, 0x3902e6c6), (0xbe9d68, 0x3942e6c8),
                  (0xbe9d6c, 0xb90037e8), (0xbe9ec8, 0xb94037e8), (0xbe9ecc, 0x3900a008),
                  (0xbf5490, 0x3940a294), (0xbf54c8, 0xaa1403e4), (0xbea92c, 0xaa0403f4),
                  (0xbea97c, 0xaa1403e0), (0xbe911c, 0x390086c0), (0xbe91d8, 0x394086c8),
                  (0xbe91dc, 0x7100011f), (0xbe91f8, 0x9a881137), (0xbe9208, 0xaa1703e0),
                  (0xbe920c, 0xd2800001), (0xbe9270, 0xf100041f), (0xbeaa58, 0xaa0803e0),
                  (0xbeaa5c, 0x52800021), (0xbeaa7c, 0xd61f00a0)]:
        require(word(a) == op, hex(a))
    def duration(pc, high):
        for k, op in enumerate([0xd2800000, 0xf2800000, 0xf2800000]):
            require(word(pc + k * 4) & 0xff80001f == op | (word(pc) & 31), hex(pc))
        return (high << 64) + sum((word(a) >> 5 & 65535) << (16 * (word(a) >> 21 & 3))
                                  for a in range(pc, pc + 12, 4))
    require(duration(0xbe91e0, 0) == 8 * 10**18 and duration(0xbe91ec, 0) == 5 * 10**18 and
            duration(0xbeaa48, 1) == 20 * 10**18, "Swift duration values in attoseconds")
    imported(0xd53ad8, "ContinuousClockV3now")
    imported(0xd53b08, "InstantV8advanced")
    imported(0xd53b50, "InstantProtocolP8advanced")
    imported(0xd547ec, "ClockP5sleep")
    require(selector(0xbe926c) == "readyState" and relative(pair(0xbeaa1c)) == 0xbed71c and
            cstring(pair(0xbeab08)).endswith("session.created.") and
            "channelMs: 8_000" in admission and "createdMs: 20_000" in admission, "startup waits")
    print("PASS  Shared media init, Opus / H264 preferences, channel and session-created clocks")
    imported(0xd52d1c, "NSURLSessionC10FoundationE4data3for")
    imported(0xd4da78, "Foundation11JSONDecoderC6decode")
    imported(0xd4dacc, "Foundation11JSONEncoderC6encode")
    imported(0xd52794, "isCancelled")
    imported(0xd54024, "KeyedEncodingContainerV15encodeIfPresent")
    imported(0xd549c0, "EncoderP9container")
    branch(0xbc2a00, 0xd52794)
    branch(0xbe3e54, 0xd4dacc)
    require(pair(0xbe6098) == 0xbe734c and pair(0xbe6ae0) == 0xbe734c and
            pair(0xbe73b4) == 0xbe73d0, "ordinary answer continuations")
    require(selector(0xbc29e4) == "statusCode", "HTTP status selector")
    for a, op in [(0xbc29e8, 0xf103241f), (0xbc29ec, 0x54001d40), (0xbc29f4, 0xf106441f),
                  (0xbc2dd8, 0xf1064e7f), (0xbc2e04, 0x320083e9), (0xbc2e08, 0x9143c129),
                  (0xbc2e10, 0x54000dea), (0xb99e88, 0xb4000448), (0xb99eec, 0xb4000128),
                  (0xbe6274, 0x52800042), (0xbe6cbc, 0x52800042), (0xbe7494, 0x52800042)]:
        require(word(a) == op, hex(a))
    require("status !== 201" in admission and "1_048_576" in admission, "typed response bounds")
    for site, desc, witness in [(0xdc2b10, 0xde7ed8, 0xb973bc),
                                (0xdc2c0c, 0xde7f18, 0xb96fe0),
                                (0xdc2c34, 0xde7f34, 0xb96d58)]:
        require(relative(site + 4) == desc and relative(site + 24) == witness, hex(site))
    for site, desc, names in [(0xb99e24, 0xde7ed8, ["session", "transport"]),
                              (0xb9a028, 0xde7efc, ["session", "transport"]),
                              (0xb9a05c, 0xde7f34, ["id"]), (0xb9a0d8, 0xde7f18, ["type", "sdp"]),
                              (0xb99cc4, 0xde7f58, ["type", "sdp"])]:
        require(word(pair(site) + 8) == desc and fields(desc) == names, hex(site))
    for a, t in [(0xbc2e48, 0xb99dc8), (0xb99e40, 0xd4da78), (0xb973d4, 0xb99f9c),
                 (0xb96ff0, 0xb99c40), (0xb9a078, 0xd53fc4), (0xb9a0f4, 0xd53fc4),
                 (0xb99cfc, 0xd53f94), (0xb99d74, 0xd53f94), (0xb96e10, 0xd53f94),
                 (0xb99ecc, 0xd54414), (0xb97cb0, 0xb97514), (0xb975b8, 0xd549c0),
                 (0xb975d4, 0xd54024), (0xb97c0c, 0xb9cae8), (0xbe3fd0, 0xbd72b0)]:
        branch(a, t)
    require(fragment(0xb99e94, 0xb99ea0) == "webrtc" and
            'transport.type !== "webrtc"' in admission, "media transport discriminator")
    require(relative(0xdc291c) == 0xde7e98 and relative(0xdc2930) == 0xb97ca8,
            "bootstrap encoding witness")
    for a in [0xbe627c, 0xbe6cc4, 0xbe749c]:
        require(selector(a) == "initWithType:sdp:", hex(a))
    for a in [0xbe6304, 0xbe6d4c, 0xbe7524]:
        require(selector(a) == "setRemoteDescription:completionHandler:", hex(a))
    for create, send in [(0xbd74e0, 0xbd7504), (0xbeae80, 0xbeae98),
                         (0xbeb1b4, 0xbeb1cc), (0xbeb99c, 0xbeb9c0)]:
        require(selector(create) == "initWithData:isBinary:" and selector(send) == "sendData:", hex(create))
    print("PASS  Admission status, answer bounds, typed decoding, bootstrap encoding, application send and close")
    # Explicit negotiated mode, zero-valued channel ID and Swift empty string
    # bridged to NSString. Generic Linux code used to reject this valid label.
    for a, op in [(0xbe0d1c, 0x52800022), (0xbe0d28, 0x52800002),
                  (0xbe0d30, 0xd2800000), (0xbe0d34, 0xd2fc0001), (0xbe0d44, 0xaa1603e2)]:
        require(word(a) == op, hex(a))
    branch(0xbe0d38, 0xd51fb4)
    imported(0xd51fb4, "bridgeToObjectiveCSo8NSString")
    require('id: 0, label: ""' in admission, "channel values")
    print("PASS  Negotiated channel ID and empty label")
    outgoing = Path(__file__).with_name("outgoing.mts").read_text()
    # The producer carries the generated screen text from the desktop
    # through the initializer. Only check the local projection. No pointer
    # into the app's private request configuration needs to be read.
    for a, t in [(0x3805f0, 0x20d444), (0x20d7c8, 0x20e178),
                 (0x20e20c, 0xd5415c), (0x20e248, 0xd5415c), (0x20e27c, 0xd521a0),
                 (0x3808f8, 0xb93878), (0x380b04, 0x58dfa4)]:
        branch(a, t)
    imported(0xd5415c, "CustomStringConvertibleP11description")
    imported(0xd521a0, "SS6append")
    for a, op in [(0x38054c, 0xf94182c0), (0x380550, 0xf94186c1),
                  (0x3805d4, 0xb94093e8), (0x3805d8, 0x390023e8), (0x3805e4, 0xf85583a2),
                  (0x20d47c, 0xaa0203f9), (0x20d568, 0xb40011d9), (0x20d7a0, 0x394063a8),
                  (0x20d7a8, 0x7100051f), (0x20d7ac, 0x54001421), (0x20d7b0, 0xaa1c03e0),
                  (0x20d7b4, 0xaa1b03e1), (0x20d7b8, 0xd2800002), (0x20e178, 0xb40000e2),
                  (0x20d9b4, 0xf140211f), (0x20d9b8, 0x540000ac),
                  (0x3805f4, 0xa93883a1), (0x3805fc, 0xb400021c), (0x380634, 0xf81803a0),
                  (0x380644, 0xf81803a8), (0x3808cc, 0x910062c8), (0x3808e8, 0xa97813a2),
                  (0x3808ec, 0xf85903a3), (0xb938e0, 0xa9010d02), (0xb938e4, 0xa9021504),
                  (0xb9395c, 0x3904491f), (0x380a64, 0xf904b2c8),
                  (0xbc2704, 0xa95162db), (0xbc2718, 0xf9400b09), (0xbc2738, 0xd63f0120),
                  (0xbc2750, 0xb40003f5)]:
        require(word(a) == op, hex(a))
    require(pair(0x380a60) == 0x100ba48 and word(0x100ba48 + 16) == 0xb979f8,
            "desktop bootstrap method")
    text = [fragment(0x20e1d0, 0x20e1e0), fragment(0x20e228, 0x20e230), cstring(pair(0x20e264))]
    require(all('"' + part + '"' in outgoing for part in text) and
            "maximumContextBytes = 32 * 1024" in outgoing and "reserving: false" in outgoing,
            "single synthetic image context")
    challenge = Path(__file__).with_name("challenge.py").read_text()
    require("WIDTH, HEIGHT, RATE, FPS = 640, 360," in challenge and
            "width: 640, height: 360" in source and "const { width, height } = syntheticFrame" in outgoing,
            "generated source dimensions")
    # Reasoning selection is read from the desktop. Verify the enum and
    # short string arms separately. The 3x arm sets the low bit of '2'.
    choices = fields(0xde7a30)
    require(choices == ["none", "xlow", "low", "medium", "high", "xhigh", "twoXHigh", "threeXHigh", "max"],
            "desktop reasoning choices")
    for pc, op in [(0x3800d0, 0xa978a3a9), (0x3800d4, 0x38686928), (0x3800d8, 0x71000d1f),
                   (0x380108, 0xb2400109), (0x380110, 0xa90d23e9), (0x3801dc, 0xf9006be8),
                   (0x3808b0, 0xa94c97e8), (0x3808f0, 0xf9406fe6), (0xb938e8, 0xf9001906)]:
        require(word(pc) == op, hex(pc))
    arms = [(0x38012c, 0x380134), (0x380190, 0x380198), (0x380148, 0x380150),
            (0x3801a4, 0x3801b0), (0x380164, 0x38016c), (0x3801d0, 0x3801dc),
            (0x380178, 0x380184), (0x3800fc, 0x380108), (0x3801bc, 0x3801c4)]
    for index, (name, bounds) in enumerate(zip(choices, arms)):
        value = fragment(*bounds)
        if index == 7:
            value = chr(ord(value[0]) | 1) + value[1:]
        require(f'{name}: "{value}"' in outgoing, hex(bounds[0]))
    require(fields(0xde7e98)[:4] == ["model", "messages", "context", "reasoningEffort"] and
            fields(0xde7e98)[-1] == "reserving", "ordinary bootstrap field order")
    print("PASS  Screen context producer, ordinary initializer, protocol witness and typed preparation")
    # Desktop preferences and the connection snapshot. Do not inspect any
    # stored value. Verify the fallback argument, optional override and
    # the load from the engine connection on the normal launch path.
    require(fields(0xdd86b0)[89] == "_reasoning" and fields(0xdd8848)[48] == "reasoning",
            "desktop and engine reasoning slots")
    require(pair(0x3deb64) == pair(0x436010) and pair(0x4360dc) == pair(0x37fbc8),
            "preference and connection storage")
    require(selector(0x402ca0) == "stringForKey:", "saved preference lookup")
    branch(0x3deba8, 0x402c08)
    branch(0x402cdc, 0xd39e8)
    for pc, op in [(0x3deb9c, 0x528000a0), (0x402cb8, 0xb40001b8), (0x402ce4, 0x7100251f),
                   (0x402ce8, 0x1a8002b5), (0x402cec, 0x39004275), (0x435ff0, 0x54000661),
                   (0x436018, 0xf8686937), (0x4360ac, 0x394042f4), (0x4360c0, 0x38686b34),
                   (0x4360e0, 0x38286ad4), (0x37fbec, 0x38686a98), (0x37fc80, 0x38286938)]:
        require(word(pc) == op, hex(pc))
    require(f'initialDesktopReasoning: DesktopReasoning = "{choices[5]}"' in outgoing,
            "fresh session preference")

    # The publication, selected option, connection copy and request use
    # distinct types. Check the field type references including optionality.
    def field_type(desc, index):
        table = relative(desc + 16)
        return relative(table + 20 + index * (word(table + 8) >> 16))

    def indirect_optional(desc, index, expected):
        ref = field_type(desc, index)
        return data[ref] == 2 and word(relative(ref + 1)) == expected and data[ref+5:ref+8] == b"Sg\0"

    # Follow typed press/hold decoding and the optional name fallback.
    # A string reaching the parser is not necessarily an available key.
    require(key(pair(0xba1aa0), 0xba1ab4, 8) == "key" and
            key(pair(0xba1aa0), 0xba1ab4, 10) == "name" and word(0xba6834) == 0x52800108 and
            word(0xba79e0) == 0x52800128 and word(0xba7014) == 0x52800148, "distinct name and key")
    # The short-string suffix for the alternate character is ADD-derived.
    require(0xba1ab4 + data[pair(0xba1aa0) + 9] * 4 == 0xba1b2c and
            fragment(0xba1b38, 0xba1b48) == "characte" and word(0xba1b34) == 0x91003901 and
            fragment(0xba1b2c, 0xba1b34) == "d" and ord("d") + (word(0xba1b34) >> 10 & 4095) == ord("r"),
            "alternate character name")
    imported(0xd53f1c, "decodeIfPresent")
    imported(0xd53f94, "decode_6forKey")
    imported(0xd51d8c, "isWhitespace")
    imported(0xd52068, "lowercased")
    imported(0xd53508, "precomposedStringWithCanonicalMapping")
    imported(0xd56ce8, "swift_willThrow")
    for pc, target in [(0xba79f4, 0xd53f94), (0xba8030, 0xba73d0), (0xba5674, 0xd51d8c),
                       (0x41bffc, 0x41a360), (0x41ac78, 0xa9a6c4), (0xac6560, 0xa9abc8),
                       (0xa9add0, 0xa9b514), (0xa9bb34, 0xa6c844)]:
        branch(pc, target)
    for pc, target in [(0x40fa88, 0x41be30), (0x41013c, 0x41be30), (0x41aba4, 0xa9a6c4),
                       (0xa9aa68, 0xac6424)]:
        require(relative(pair(pc)) == target, hex(pc))
    for pc, target in [(0x41a460, 0x41a480), (0x41a604, 0x41a624), (0x41a664, 0x41a684),
                       (0x41a6e0, 0x41a784), (0x41a7f8, 0x41a81c), (0xa9a758, 0xa9a788),
                       (0xa9ac98, 0xa9acd4), (0xa9b5b8, 0xa9b5e8), (0xa6c954, 0xa6c970)]:
        require(pair(pc) == target, hex(pc))
    require(word(0xba73c8) == 0xb40030c1 and word(0xba5644) == 0xb4000268 and word(0xba5684) == 0x3607ff18,
            "missing, empty and whitespace branches")
    print("PASS  Distinct key, alternate character and symbolic shortcut inputs, desktop parser path")

    # Check membership by symbolic name only. No native key codes are
    # read, exposed, emitted or translated into platform input.
    names = pair(0xacc868)
    require(pair(0xacc7d8) == names + 16 and word(names - 16) == 89 and
            pair(0xacc878) == pair(0xa6dd1c) == pair(0xa6df58) == pair(0xadbbb0),
            "shared named-key lookup")
    def short_names(start, count, stride):
        result = set()
        for entry in range(start, start + count * stride, stride):
            length = data[entry + 15]
            require(length >> 4 == 14, "inline name")
            result.add(data[entry:entry + (length & 15)].decode())
        return result

    fixed = short_names(names, 89, 24)
    aliases = pair(0xadbb24)
    require(word(aliases + 16) == 11, "layout alias count")
    layout_names = short_names(aliases + 32, 11, 32)
    function_keys = {f"f{i}" for i in range(1, 21)}
    require(len(fixed) == 89 and fixed & function_keys == {f"f{i}" for i in range(1, 13)} and
            "help" not in fixed and not (layout_names & (function_keys | {"help"})) and
            {"home", "end", "left", "right", "delete", "backspace", "esc", "escape"} <= fixed,
            "bounded named-key subset")
    for pc, target in [(0xacc7f8, 0xb1ff88), (0xa6dd28, 0xd52068), (0xa6dd4c, 0xb1ff88),
                       (0xa6dd70, 0xd52068), (0xa6df0c, 0xadbae8), (0xa6df74, 0xb1ff88),
                       (0xadbbd4, 0xb1ff88), (0xadbc90, 0xd53508), (0xadbcb8, 0xadcb40),
                       (0xadcb80, 0xb1ff88), (0xadcbcc, 0xadc428), (0xa6e0d8, 0xd56ce8),
                       (0xadbd74, 0xd56ce8)]:
        branch(pc, target)
    for pc, op in [(0xacc7bc, 0x52800b36), (0xacc7e4, 0x7841871a), (0xacc828, 0x7820791a),
                   (0xacc840, 0x54fffd01), (0xa6dd00, 0xf100081f), (0xa6dd64, 0x36000bf5),
                   (0xa6dee4, 0xb400031a), (0xa6df78, 0x36000561), (0xadbbd8, 0x36000181),
                   (0xadbcd4, 0xb40000ba), (0xadcb84, 0x36000321), (0xadcbd0, 0x36000100),
                   (0xadcc04, 0xd2800001), (0xa6e00c, 0x528000e2), (0xa6e014, 0x528000c2)]:
        require(word(pc) == op, hex(pc))
    require("keyboard layout" in cstring(pair(0xa6e058)) and "keyboard layout" in cstring(pair(0xadbd2c)),
            "layout resolution errors")
    print("PASS  89 named keys, 11 layout aliases, F1 through F12 and two throwing lookup paths")

    # The optional keyboard sender is async throws -> Void. Its type
    # cannot prove a target consumed a key or changed any pixels.
    sender = field_type(0xde5a68, 5)
    require(fields(0xde5a68)[5] == "sendKeyboard" and data[sender:sender + 2] == b"y\x02" and
            word(relative(sender + 2)) == 0xde5658 and
            data[sender + 6:sender + 18] == b"_SbSgtYaYbK\x02" and
            data[sender + 22:sender + 27] == b"YccSg", "throwing keyboard sender")
    require(fields(0xde5adc)[6:10] == ["press", "hold", "symbolicHotKey", "text"] and
            field_type(0xde5adc, 6) == field_type(0xde5adc, 7) and
            word(relative(field_type(0xde5adc, 6) + 1)) == 0xde6160 and
            fields(0xde6160) == ["code", "modifiers", "text"], "typed desktop key")
    # The ordinary caller actually supplies this optional closure. Check
    # the stored slot and the two continuations, without running it.
    require(cstring(word(0x103abf0)) == "sendKeyboard" and word(word(0x103abe8)) == 0x50 and
            relative(pair(0x3e0134)) == 0x4098a8 and word(0xa6b3a0) == 0xaa0603f5 and
            word(0xa6b3ec) == 0xa9052015, "keyboard sender installed")
    for pc, dest in [(0x3e00f0, 0xa6bd28), (0x3e0158, 0xa6b37c), (0x409904, 0x3e1b90),
                     (0x3e1c7c, 0x4ad7d4)]:
        branch(pc, dest)
    require(pair(0x3e1bc4) == 0x3e1be0 and pair(0x3e1c2c) == 0x3e1c48 and
            word(0x3e1c80) == 0xf9001ad5 and word(0x3e1c88) == 0xb4000095 and
            pair(0x3e1c90) == 0x3e1cec and pair(0x3e1c9c) == 0x3e1cb8 and
            word(0x3e1ce8) == word(0x3e1d1c) == 0xd61f0000, "return and error continuation")
    print("PASS  Local keyboard callback installation and return versus throw consumption")
    for pc, target in [(0xa9bad4, 0xa9e270), (0xa9e2a8, 0xaacd60), (0x41abb8, 0x41ac90),
                       (0x41ad00, 0x41b1e0), (0x41b2a8, 0x41b0bc), (0x41b144, 0x41b16c),
                       (0x3a2878, 0x3a4450), (0x39a4a0, 0x39cf44), (0x39cf80, 0x39d820)]:
        require(pair(pc) == target, hex(pc))
    branch(0x41b134, 0x44d118)
    branch(0x41b198, 0xd56ce8)
    require(fragment(0x41b0fc, 0x41b10c) + fragment(0x41b10c, 0x41b11c) == "command_error" and
            word(0x41acf8) == word(0x39cf78) == 0xb4000094 and word(0x3a27fc) == 0xb4000434,
            "distinct command error continuations")
    print("PASS  Separate press, hold and text, throwing sender and command error propagation")

    require(fields(0xdd3000)[1] == "modelSpeeds" and indirect_optional(0xdd3000, 1, 0xddaaf8) and
            fields(0xddaaf8) == ["options", "defaultOption"] and
            fields(0xddab14)[3] == "model" and fields(0xdd8848)[2] == "modelOption" and
            indirect_optional(0xdd8848, 2, 0xddab14) and cstring(field_type(0xde7e98, 0)) == "SSSg",
            "optional publication, selected option and model")
    for pc, target in [(0x619c24, 0x5f8ac8), (0x4227fc, 0x4350e4), (0x435750, 0x5f70d8),
                       (0xb94c8c, 0xd534d8), (0xb94ce4, 0xb962d0)]:
        branch(pc, target)
    require(selector(0x5f8c90) == "stringForKey:" and selector(0x5f8f00) == "removeObjectForKey:" and
            pair(0x619be4) == pair(0x435708) and pair(0x4357a8) == pair(0x3800a4),
            "selection and optional model propagation")
    imported(0xd534d8, "trimmingCharacters")
    for pc, op in [(0x5f8d88, 0x910102b5), (0x5f8e10, 0xb40008dc), (0x5f8f30, 0x910563e8),
                   (0x5f8f34, 0xa95953f5), (0x5f765c, 0x6f00e400), (0x5f7660, 0xad0283e0),
                   (0x5f7664, 0xad0183e0), (0x4357b0, 0xad000500), (0x4357b4, 0xad010d02),
                   (0x3800b4, 0xb4000089), (0x3800b8, 0xa9430113), (0x3800c4, 0xd2800013),
                   (0x3800c8, 0xd2800000), (0x3808e4, 0xa97307a0), (0xb94c50, 0xb4001976),
                   (0xb94cc0, 0xb40015a8)]:
        require(word(pc) == op, hex(pc))
    print("PASS  Published model options, selection and omission, desktop reasoning fallback and override")

    server_type = field_type(0xdd8848, 9)
    require(fields(0xdd3000)[7] == "engines" and
            fields(0xdd66c0)[8] == "_defaultEngine" and indirect_optional(0xdd66c0, 8, 0xdd6754) and
            fields(0xdd8848)[9] == "server" and data[server_type] == 1 and
            relative(server_type + 1) == 0xdd677c and data[server_type + 5] == 0,
            "optional assignment and nonoptional engine configuration")
    for pc, target in [(0x6195c4, 0x4232f4), (0x4233b0, 0x288150),
                       (0x288434, 0x28e188), (0x288598, 0x28ac24),
                       (0x4357d0, 0x443558), (0x446358, 0xb7f328)]:
        branch(pc, target)
    require(pair(0x4357bc) == pair(0x445c28) and word(0x288450) == 0x34002320 and
            word(0x2885a8) == 0xb4001788, "engine resolution and connection storage")
    print("PASS  Optional engine assignment, selection branches and required connection configuration")

    # Read the Swift launcher's initializer for a fresh engine store.
    # Automatic is initially true, rotation is off and both optionals are
    # nil. Reading the current assignment and preparing the startup target
    # are separate operations, with distinct return types.
    require(fields(0xdd66c0)[4:9] == ["_selection", "_automatic", "_roundRobin",
                                     "_roundRobinEngine", "_defaultEngine"], "engine store layout")
    require(pair(0x654d4) == relative(0xdd66c0 + 12) and pair(0x654dc) == 0x28d4e0,
            "store initializer")
    automatic = pair(0x28d64c)
    assigned = pair(0x28d5a0)
    require(automatic == pair(0x2883b8) == pair(0x28d1a0) == pair(0x290f9c) == pair(0x425fdc),
            "automatic selection reads")
    require(assigned == pair(0x2883fc) == pair(0x426038) == pair(0x28bca0),
            "current assignment reads and mutation")
    require(assigned - automatic == 24 and pair(0x28d658) - automatic == 8,
            "selection mode slots")
    for site, op in [(0x28d52c, 0x52800037), (0x28d5bc, 0x52800021), (0x28d5c0, 0x52800022),
                     (0x28d650, 0x38286a97), (0x28d65c, 0x38286a9f),
                     (0x2883c4, 0x540005e1), (0x2888ac, 0x52800021), (0x288980, 0x52800001),
                     (0x28d1a8, 0x37000228), (0x28d1ec, 0x52800008),
                     (0x290448, 0x36000760), (0x290fa4, 0x37000088), (0x290fb0, 0x36001540),
                     (0x2911b0, 0x387c6ad4), (0x2911c4, 0x54000121),
                     (0x29136c, 0x52800021), (0x291370, 0x52800022), (0x291378, 0xf900029a)]:
        require(word(site) == op, hex(site))
    require(fields(0xdd68bc) == ["engines", "selection"] and relative(0xdd68bc + 12) == 0x297508,
            "prefetch target shape")
    for pc, target in [(0x290444, 0x28d024), (0x290fac, 0x28d024),
                       (0x3eaa0c, 0x290e7c), (0x3eaa7c, 0x291fac), (0x29715c, 0x290e7c),
                       (0x2971b8, 0x291fac), (0x2911b8, 0x297508),
                       (0x291050, 0xb7ec7c), (0x2910e0, 0xb7ec7c),
                       (0x291070, 0xd4eb28), (0x291144, 0xd4eb28), (0x291260, 0x288150)]:
        branch(pc, target)
    print("PASS  Fresh automatic branch, empty current slot and independent startup target")

    # On the ordinary connection path inspect only the control flow and
    # the identity of the static factory. No destination data is read.
    for pc, target in [(0x42c0b0, 0x423480), (0x4260bc, 0x42664c), (0x426aa0, 0x71fbc),
                       (0x720f0, 0x28e174), (0x72160, 0xb7ec7c), (0x721c4, 0xd4eb28),
                       (0x72218, 0xb7ead8), (0x72288, 0x72700), (0x72498, 0x4f8ca8),
                       (0x724c0, 0x72680), (0x725f0, 0xd56ce8), (0x72628, 0x72700),
                       (0x426b50, 0x443558), (0x426b80, 0x443558), (0x426bf8, 0xd4ee1c),
                       (0x4455f0, 0x444250), (0x44425c, 0x28bc94), (0x28bcb4, 0x28ba14),
                       (0x28ba68, 0x2901e8), (0x427130, 0x288150), (0x42d7a8, 0x420b14)]:
        branch(pc, target)
    imported(0xd4eb28, "Foundation4UUIDVACycfC")
    imported(0xd4ee1c, "RegistrarV12withMutation")
    require(pair(0x426bd4) == 0x4455e8 and pair(0x426b70) == relative(0xdd6754 + 12),
            "store assignment closure")
    for pc, op in [(0x425fec, 0x540006a1), (0x4260a8, 0x54000e41),
                   (0x42666c, 0x52800021), (0x4266e0, 0xb40008b4), (0x426810, 0x52800021),
                   (0x4268e8, 0x540003a1), (0x426938, 0x54000541), (0x426954, 0x52800034),
                   (0x426a9c, 0x12000282), (0x71fe0, 0xaa0203fa), (0x721f8, 0x3700019a),
                   (0x72224, 0x54000381), (0x72300, 0x54000141), (0x7248c, 0x54000201),
                   (0x72494, 0xb4000320), (0x7255c, 0x54000561), (0x426aa8, 0xb4000295),
                   (0x426b8c, 0x52800001), (0x426b90, 0x52800022)]:
        require(word(pc) == op, hex(pc))
    print("PASS  Connection selection, local UUID, empty-list error and active assignment write")

    # Check which controls are local constants, conditional or absent on
    # this path. Do not infer that the Linux peer implements Mac features.
    for pc, op in [(0x3808f4, 0x52800007), (0x3808c8, 0x5280202b), (0x3808e0, 0x790003eb),
                   (0x380728, 0xb81683a0), (0x3808c4, 0x1200010a), (0x3808dc, 0x39000bea),
                   (0x3808a0, 0x52800029), (0x3808d8, 0x39000fe9), (0x3808a4, 0x390103e9),
                   (0x380834, 0x52800008), (0x380854, 0x52800028), (0x38089c, 0x390107e8),
                   (0xb938d8, 0x0a090273), (0xb93954, 0x39044109), (0xb93958, 0x39044513),
                   (0xb9395c, 0x3904491f), (0xb94afc, 0x360001e8), (0xb94c00, 0x36000248),
                   (0xb95cac, 0x36000248)]:
        require(word(pc) == op, hex(pc))
    require(all(cstring(field_type(0xde7e98, i)) == "Sb" for i in (4, 5, 6, 7, 8, 13, 14, 15)),
            "capability field types")
    for pc in (0xb976a0, 0xb976c8, 0xb976f0, 0xb97718, 0xb97740, 0xb97970, 0xb97998, 0xb979c0):
        branch(pc, 0xd5409c)
    imported(0xd5409c, "encode_6forKeyySb")
    print("PASS  Ordinary capability arguments, conditional inspection and fresh reservation mode")
    # In the desktop caller the argument at sp+0x40 is always true.
    # After the initializer's 0x90 stack adjustment this is sp+0xd0.
    # The separately computed inspect flag lives in the next byte.
    require(fields(0xde7e98)[13:16] == ["frameTelemetry", "inspect", "reserving"] and
            word(0x3808a0) == 0x52800029 and word(0x3808a4) == 0x390103e9 and
            word(0xb93878) == 0xd10243ff and word(0xb93884) == 0x394343e9 and
            word(0xb93954) == 0x39044109 and word(0xb94bf4) == 0x39444128 and
            word(0xb94c00) == 0x36000248 and word(0xb94c10) == 0x52800028 and
            word(0xb94c14) == 0x39060268 and word(0xb94c3c) == 0x91054274,
            "desktop frame telemetry flag reaches the session dictionary")
    branch(0xb94c40, 0xb962d0)
    branch(0xba4550, 0xba3334)
    require(fragment(0xb94c18, 0xb94c28) + fragment(0xb94c28, 0xb94c38) == "frame_telemetry" and
            "frame_telemetry: true" in admission and
            fragment(0xba44f8, 0xba4508) + fragment(0xba44e8, 0xba44f8) == "telemetry.frame" and
            'case "telemetry.frame"' in source, "frame telemetry request and receive path")
    print("PASS  Native desktop requests frame telemetry and decodes its matching event")
    # A separate UserDefaults switch governs the peer's own timing observations.
    # nil (2) defaults to on, explicit false (0) stays off. The value travels
    # through the same async frame and w5 in both desktop constructors.
    require(cstring(pair(0x3dcf60)) == "skydive.transceiverTelemetry" and
            selector(0x402208) == "objectForKey:" and pair(0x3dcfa0) == pair(0x59d244) and
            pair(0xbe33d8) == pair(0xbe4708), "transceiver reporter configuration")
    for pc, op in [
        (0x3dcf8c, 0x12001c08), (0x3dcf90, 0x7100091f), (0x3dcf94, 0x1a9f17e8),
        (0x3dcf98, 0x2a000108), (0x3dcfa4, 0x12000108), (0x402284, 0x52800049),
        (0x40228c, 0x1a891100), (0x59d2e0, 0x394042a8), (0x59d2e4, 0x390522c8),
        (0x59d570, 0x394522c8), (0x59d574, 0xb90067e8), (0x59d6f0, 0xb94067e5),
        (0x59d838, 0x394522c8), (0x59d83c, 0xb9006fe8), (0x59d9c0, 0xb9406fe5),
        (0xbe1bbc, 0xd10513a8), (0xbe1bc0, 0xb8100105), (0xbe2dc8, 0xd10513a8),
        (0xbe2dcc, 0xb8500108), (0xbe2dd0, 0x36003028), (0xbe2e98, 0x52800028),
        (0xbe2ed4, 0x52800048), (0xbe30a0, 0x52800208), (0xbe33dc, 0xf8286adc),
        (0xbe4788, 0x390003ff), (0xbe478c, 0xa900dff4), (0xbe4798, 0xf9000ff5),
        (0xbe479c, 0xa90283e8), (0xbd74dc, 0x52800003), (0xbc0760, 0x52807d00),
        (0xbc0764, 0x52800021),
    ]:
        require(word(pc) == op, hex(pc))
    for pc, target in [(0x3dcf88, 0x4021dc), (0x59d6fc, 0xbe1b88), (0x59d9c8, 0xbe1b88),
                       (0xbea6ac, 0xbe4694), (0xbe46f8, 0xbe47f0), (0xbe4920, 0xbc0504),
                       (0xbe4728, 0xd4ea98), (0xbc0774, 0xd53190), (0xbe47bc, 0xbce7b0),
                       (0xbcf228, 0xbceb4c), (0xbced44, 0xbcf2cc), (0xbce5c8, 0xbcf2cc),
                       (0xbcf488, 0xd4eb28), (0xbee770, 0xbe3708), (0xbee6ec, 0xbd7318)]:
        branch(pc, target)
    imported(0xd53190, "convertScale")
    require(fields(0xde87e0) == ["type", "observed_at_ntp_ms", "data"] and
            fields(0xde8804) == ["type", "event_id", "records"] and
            fields(0xde87bc)[0] == fragment(0xbbe990, 0xbbe9a0) == "startup" and
            word(pair(0xbe4794)+8) == 0xde8754 and
            fields(0xde8754) == ["offerToChannelOpen", "channelOpenToSessionCreated"] and
            cstring(pair(0xbbf1f8)) == "offer_to_data_channel_open_ms" and
            cstring(pair(0xbbf1ec)) == "data_channel_open_to_session_created_ms" and
            cstring(pair(0xbcf494)) == "telemetry.report" and pair(0xbe3104) == 0xbee758 and
            pair(0xbe2e7c) == 0xbee6c4 and pair(0xbe30f8) == pair(0xbcf52c) and
            selector(0xbd7504) == "sendData:", "startup timing record and text-frame writer")
    print("PASS  Default-on startup timing report, distinct from inbound frame telemetry")

    # Provenance of the normalized origin category only. No destination
    # strings, signing data or requests are reconstructed by this check.
    for pc, target in [(0xbe5714, 0xbc23a4), (0xbc2494, 0xb7fc0c), (0xb7ff6c, 0xb7f328),
                       (0xb7f470, 0xd4dce8), (0xb7f49c, 0xd4dc7c), (0xb7ffe0, 0xd4e4d4)]:
        branch(pc, target)
    imported(0xd4dce8, "URLComponentsV6scheme")
    imported(0xd4dc7c, "URLComponentsV4host")
    imported(0xd4e4d4, "Foundation3URLV2eeoiy")
    require(word(0xbc24ac) == 0x36000157 and word(0xbe5718) == 0xb4000915,
            "normal operation checks origin before offer")
    for a, t in [(0xb7fd80, 0xd4dbf8), (0xb7fe18, 0xd4dbc8), (0xb7fe30, 0xb9c980),
                 (0xb7fe74, 0xd4dc04), (0xb7fe78, 0xd4dcdc), (0xb7f54c, 0xd4dbc8)]:
        branch(a, t)
    imported(0xd4dbf8, "URLComponentsV10queryItems")
    imported(0xd4dbc8, "URLQueryItemV4name5value")
    imported(0xd4dc04, "URLComponentsV10queryItemsSayAA12URLQueryItemVGSgvs")
    imported(0xd4dcdc, "URLComponentsV6schemeSSSgvg")
    require(fragment(0xb7fe08, 0xb7fe10) == fragment(0xb7f53c, 0xb7f544) == "dcid" and
            fragment(0xb7fe88, 0xb7fe94) == "https" and word(0xb7fe6c) == 0xd2800000,
            "query item check and reconstruction distinct from the final POST")
    print("PASS  Native origin and query validation on ordinary offer path")
    # The validation input and the final URL differ. URLComponents.query
    # takes Optional<String>. Both words are zero for nil. Track the
    # reconstructed URL to URLRequest.url and check the JSON member separately.
    for site, target, symbol in [
        (0xb95440, 0xd4d9e8, "URLRequestV3urlAA3URLVSgvg"),
        (0xb954a0, 0xd4dc58, "URLComponentsV3url23resolvingAgainstBaseURL"),
        (0xb95554, 0xd4dcd0, "URLComponentsV5querySSSgvs"),
        (0xb95574, 0xd4dc64, "URLComponentsV3urlAA3URLVSgvg"),
        (0xb95580, 0xd4d9f4, "URLRequestV3urlAA3URLVSgvs"),
    ]:
        branch(site, target)
        imported(target, symbol)
    require([word(pc) for pc in (0xb9554c, 0xb95550, 0xb95570, 0xb95578, 0xb9557c)] ==
            [0xd2800000, 0xd2800001, 0xaa1703e8, 0xaa1703e0, 0xaa1b03f4] and
            fragment(0xb95c24, 0xb95c2c) == "dcid" and word(0xb95c38) == 0xa905fc08,
            "query reset before assignment, independent channel zero in transport")
    print("PASS  Ordinary request clears the query and keeps the channel ID in JSON")
    # Classify the body without decoding any product field name, route
    # or authentication data. The two UTF-8 prefixes open an object and
    # separate its members. Both values are already serialized JSON.
    require(selector(0xb95650) == selector(0xb95d34) == "dataWithJSONObject:options:error:",
            "JSON serialization")
    for site, prefix in [(0xb95d70, b'{"'), (0xb95da4, b',"')]:
        require(word(site) & 0xffe0001f == 0xd2800000 and
                (word(site) >> 5 & 65535).to_bytes(2, "little") == prefix, hex(site))
    for a, t in [(0xb95d8c, 0xb966d4), (0xb95da0, 0xd4e6c0), (0xb95dc8, 0xb93390),
                 (0xb95ddc, 0xd4e6c0), (0xb95ef4, 0xd4e600), (0xb95f70, 0xd4da24)]:
        branch(a, t)
    require(word(0xb95ec4) == 0x52800fa8, "object terminator")
    imported(0xd4e6c0, "DataV6append")
    imported(0xd4e600, "replaceSubrange")
    imported(0xd4da24, "URLRequestV8httpBody")
    print("PASS  Native JSON object construction and HTTP body assignment")

    # Test reachability within the ordinary request builder. Calls have a
    # fall-through edge. There is no indirect jump table in this function.
    # This proves what the local producer traverses, not server necessity.
    def reaches_body(excluding=None):
        todo, seen = [0xb93a08], set()
        while todo:
            pc = todo.pop()
            if pc == excluding or pc in seen:
                continue
            if pc == 0xb95f70:
                return True
            require(0xb93a08 <= pc < 0xb96164, "ordinary builder bounds")
            seen.add(pc)
            op = word(pc)
            if op & 0xfc000000 == 0x14000000:
                todo.append(pc + 4 * signed(op & 0x3ffffff, 26))
                continue
            if op & 0xff000010 == 0x54000000 or op & 0x7e000000 == 0x34000000:
                todo.append(pc + 4 * signed((op >> 5) & 0x7ffff, 19))
            if op & 0x7e000000 == 0x36000000:
                todo.append(pc + 4 * signed((op >> 5) & 0x3fff, 14))
            if op & 0xfffffc1f == 0xd65f0000 or op & 0xffe0001f == 0xd4200000:
                continue
            require(op & 0xfffffc1f != 0xd61f0000, "unresolved indirect edge")
            todo.append(pc + 4)
        return False

    require(fragment(0xb947b8, 0xb947c8) == "keyboard" and
            fragment(0xb94b84, 0xb94b94) == "computer" and
            word(0xb94bec) == 0xf900aa77 and word(0xb95608) == 0xf940aa7c, "desktop declarations")
    require(reaches_body() and all(not reaches_body(site) for site in
            (0xb947b8, 0xb948c4, 0xb94944, 0xb94ac4, 0xb94b84, 0xb94bbc,
             0xb94bec, 0xb95608, 0xb95650, 0xb95d34)), "required desktop producer sites")
    require(all(reaches_body(site) for site in (0xb94b30, 0xb94c40, 0xb94ce4, 0xb9542c)),
            "conditional inspection, telemetry, model and inline input")
    print("PASS  Mandatory desktop declarations and alternate optional branches in the Mac producer")

    # Resolve the OS literal and its enclosing dictionary, not a nearby
    # user-agent string. It is fixed in the computer data, separate from the HTTP user agent.
    require(fragment(0xb945b8, 0xb945c8) == "platform" and fragment(0xb945e0, 0xb945ec) == "macos" and
            word(0xb945a8) == 0xaa0003f9 and word(0xb945cc) == 0xf8020d28 and
            word(0xb945ec) == 0xa902a018 and word(0xb945f4) == 0xf9001c08 and
            word(0xb94ac0) == 0xaa1c03e0 and word(0xb94ba8) == 0xa905e017,
            "native desktop identity assignment")
    require(all(not reaches_body(pc) for pc in (0xb945a8, 0xb945b8, 0xb945cc, 0xb945e0, 0xb945ec,
                                                0xb945f4, 0xb94654, 0xb94720, 0xb94744, 0xb947d0,
                                                0xb949b0, 0xb94ac0, 0xb94ac8, 0xb94ba8, 0xb94bc0)),
            "platform and control declarations precede body on every ordinary path")
    require("platform" not in fields(0xde7e98) and cstring(pair(0xb94620)) == "command_extensions" and
            cstring(pair(0xb94700)) == "client_monotonic" and cstring(pair(0xb94728)) == "client_action_freshness",
            "fixed platform with no bootstrap selector and separate client responsibilities")
    print("PASS  Fixed macOS identity and action declarations dominate ordinary serialization")

    # The other local consumer of the field name is a log schema. Follow
    # the actual name array and the Swift dictionary type, not just a
    # nearby symbol. No receipt, template or service data is read.
    schema = 0xdd6318
    require(cstring(relative(schema + 8)) == "SkydiveV1LogSchema" and
            fields(schema) == ["object", "array", "oneOf", "scalar"] and
            word(schema + 20) == 3 and word(schema + 24) == 1, "log schema cases")
    names = pair(0x22dd30)
    require(word(names + 16) == 2 and data[names + 32:names + 40] == b"platform" and
            data[names + 47] == 0xe8 and cstring(word(names + 56) + 32) == "reasoning_effort",
            "paired scalar names")
    branch(0x22dd3c, 0x2304f4)
    for pc, op in [(0x22dd34, 0xaa1303e0), (0x22dd38, 0xaa1403e1), (0x22dd40, 0xaa0003f5),
                   (0x22dd58, 0x52800041), (0x230518, 0xf9400816), (0x230550, 0x5280031a),
                   (0x230554, 0xd2f8001b), (0x230558, 0xa97fe33c), (0x230584, 0xa902611c),
                   (0x230588, 0xf900191b), (0x23058c, 0xf10006d6), (0x230590, 0x54fffe41)]:
        require(word(pc) == op, hex(pc))
    dictionary = relative(pair(0x2305dc))
    require(data[dictionary + 5:dictionary + 9] == b"ySS\x02" and
            word(relative(dictionary + 9)) == schema and pair(0x2305dc) == pair(0x22de74),
            "dictionary of string to log schema")
    require(pair(0x22dd64) == pair(0x22de60) and pair(0x22e004) == 0x22d7c8 and
            pair(0x22dfc0) == pair(0x22f360) == pair(0x230934) and
            pair(0x22fab8) == pair(0x230cb4) == 0x22ddc0, "local schema consumers")
    print("PASS  Platform and reasoning are scalar fields of the local log schema")

    require(cstring(pair(0xb945fc)) == "reasoning_effort" and
            fragment(0xb949b8, 0xb949c8) == "drawing" and fragment(0xb949f4, 0xb94a04) +
            fragment(0xb94a0c, 0xb94a14) == "supported" and fragment(0xb94a88, 0xb94a98) == "previews" and
            fragment(0xb94ccc, 0xb94cd8) == "model" and fragment(0xb9520c, 0xb9521c) == "context" and
            fragment(0xb95414, 0xb95420) == "input", "ordinary application projection")
    require(word(0xb95288) == 0xb5000d77 and word(0xb9529c) == 0xb4000ad6 and
            pair(0xb95298) == pair(0xb9482c) and word(0xb95410) == 0xf9006a98 and
            word(0xb9564c) == word(0xb95d30) == 0x52800103, "empty inline input versus deferral")
    print("PASS  Empty voice input, optional model, context, preview and drawing serialization")

    # Voice has a permission continuation and a separate startup scheduler.
    # These are conditional edges, never evidence of a grant or live turn.
    require("toggleVoice" in fields(0xdd53c8) and "cancelVoiceStartup" in fields(0xdd53c8) and
            "voiceInput" in fields(0xdd5400) and "hasStarted" in fields(0xdd5428) and
            selector(0x563f6c) == "requestAccessForMediaType:completionHandler:", "voice permission")
    for slot, pc, name in [(0x102ec98, 0x55d218, "pendingMicrophoneAccessPrompt"),
                           (0x102ed38, 0x55cb10, "_startingNativeMic"),
                           (0x102ec18, 0x55ca58, "_nativeMic"),
                           (0x102ed78, 0x4e5b74, "_microphoneMuted"),
                           (0x102ecf8, 0x59fd9c, "_didSendMicrophoneAudio"),
                           (0x102f8f8, 0x55a670, "_voiceResumeServerID")]:
        require(word(slot) == pair(pc) and cstring(word(slot + 8)) == name, name)
    for pc, target in [(0x55b9a4, 0x564ef0), (0x55d268, 0x565108), (0x55e218, 0x565108),
                       (0x43765c, 0x5a4e60)]:
        require(relative(pair(pc)) == target, hex(pc))
    for pc, target in [(0x564f9c, 0x55c634), (0x565168, 0x563bd4), (0x55d40c, 0x55a0c8),
                       (0x55e3e0, 0x55a0c8), (0x55b23c, 0x4f3648), (0x564d4c, 0x41f388),
                       (0x4e5b98, 0x4db138), (0x4dc0b8, 0x4df1b8), (0x4e0784, 0x41f388),
                       (0x420218, 0x4203dc), (0x42280c, 0x422984), (0x5a5f80, 0x599524),
                       (0x5997f8, 0x59c7e8), (0x59cbcc, 0x59e1f8), (0x59f024, 0x37e914)]:
        branch(pc, target)
    for pc, target in [(0x55c7d8, 0x55c7f4), (0x563c34, 0x563c4c), (0x563c94, 0x563cac),
                       (0x563d68, 0x563e10), (0x563e58, 0x563e70), (0x563ea4, 0x563ec0),
                       (0x55b230, 0x564d30), (0x5a4f78, 0x5a4f90), (0x5a5014, 0x5a5030),
                       (0x5a50b8, 0x5a5108), (0x5a5158, 0x5a5170), (0x5a51a8, 0x5a51bc),
                       (0x5a56b8, 0x5a5b10), (0x5a5b5c, 0x5a5b70), (0x5a5d78, 0x5a5ef8),
                       (0x5995ec, 0x599604), (0x59c8cc, 0x59c8e4), (0x59ca88, 0x59caa8),
                       (0x59e318, 0x59e330), (0x59e5e0, 0x59e628), (0x59e674, 0x59e688),
                       (0x59e8b0, 0x59e8ec), (0x59e94c, 0x59e960), (0x37ecf0, 0x37ed08),
                       (0x37f098, 0x37f0d8), (0x37f1e0, 0x37f1f4), (0x37f52c, 0x37f55c),
                       (0x37f5ac, 0x37f5c0)]:
        require(pair(pc) == target, hex(pc))
    require(word(0x55d400) == 0x540000a1 and word(0x4e5b7c) == 0x370000c8 and
            word(0x564d3c) == 0x390083ff and word(0x564d40) == 0x6f00e400 and
            word(0x564d44) == 0xad0003e0 and word(0x564d48) == 0x910003e1, "conditional empty start")
    print("PASS  Microphone permission, empty voice start callback and shared desktop connection path")
    require(fragment(0xb94804, 0xb9480c) == "keys" and fragment(0xb94b38, 0xb94b40) == "type",
            "keyboard vocabulary and computer type")
    for pc, op in [(0xb9471c, 0x5280003a), (0xb9485c, 0x52800cc8), (0xb9486c, 0xf9008a9a),
                   (0xb948c0, 0x9100075a), (0xb948c4, 0xf100575f), (0xb948c8, 0x54fffca1),
                   (0xb94944, 0x9a981128), (0xb94948, 0xf90026c8)]:
        require(word(pc) == op, hex(pc))
    branch(0xb94880, 0xd5415c)
    branch(0xb9488c, 0xd521a0)
    require("hotkey" in cstring(pair(0xb94910)) and
            fields(0xdda2a4) == ["automatic", "on", "off"] and
            pair(0x3deb14) == pair(0x1f4f34) and selector(0x1f5020) == "isVisible",
            "separate symbolic shortcuts and virtual keyboard preference")
    branch(0x1f4ff0, 0x5a8cf0)
    for pc in (0x3808f8, 0x593924, 0x59554c, 0x596eb8, 0x598938):
        branch(pc, 0xb93878)
    for pc in (0x3808c8, 0x5938f8, 0x595524, 0x596e8c, 0x598910):
        require(word(pc) >> 5 & 65535 == 0x101, "five desktop caller settings")
    print("PASS  Function key vocabulary, optional symbolic shortcuts and local keyboard preference")

    # Distinguish construction scratch storage from an actual disabled
    # branch. Cross-check the empty array through the import table.
    got = 0x9b8
    empty = pair(0xb94940)
    require(cstring(got) == "__got" and empty == pair(0xb9482c) and
            word(got + 32) <= empty < word(got + 32) + word(got + 40), "initial array")
    slot = word(got + 68) + (empty - word(got + 32)) // 8
    require(cstring(strings + word(symbols + 16 * word(indirect + slot * 4))) == "__swiftEmptyArrayStorage",
            "optional empty collection")

    def first_label(site, count, label):
        array = pair(site)
        packed = data[array + 32:array + 48]
        require(word(array + 16) == count and packed[15] == 0xe0 + len(label) and
                packed[:len(label)] == label, hex(site))

    first_label(0xb94904, 1, b"help")
    first_label(0xb94aa4, 1, b"label_text")
    first_label(0xb94a20, 2, b"canvas")
    first_label(0xb94a30, 2, b"ink")
    require(fields(0xde7e98)[5:9] == ["symbolicHotKeys", "previews", "canvases", "ink"],
            "independent controls")
    require(cstring(relative(relative(0xde5f44 + 4) + 8)) == "DesktopInput" and
            fields(0xde5f44)[-1] == "passive" and "passive" not in fields(0xde7e98),
            "passive is a local input scope")
    for pc, op in [(0xb947cc, 0xa90da320), (0xb947d0, 0xf9008e79), (0xb94810, 0xf8020d28),
                   (0xb948fc, 0xf8030e9b), (0xb97cdc, 0xab1502f8), (0xb97d1c, 0x8b091268),
                   (0xb97d28, 0x91008100), (0xb97d2c, 0x910082c1), (0xb97d30, 0xaa1503e2),
                   (0xb97d48, 0xab150108), (0xb97d50, 0xf9000a68), (0xb97d8c, 0xf9000293),
                   (0xb9492c, 0x3940e728), (0xb94954, 0xaa0003f4), (0xb949b0, 0xf9408e7c),
                   (0xb949b4, 0xf9007b94), (0xb94a18, 0x3940ef28), (0xb94a28, 0x9a981128),
                   (0xb94a34, 0x3940f32a), (0xb94a3c, 0x9a981120), (0xb94aa8, 0x3940eb29),
                   (0xb94ab0, 0x9a981108), (0xb94abc, 0xa914a397), (0xb94ac8, 0xaa0003f8),
                   (0xb94af4, 0xf900ae78), (0xb94b28, 0x91056274), (0xb94b34, 0xf940ae78),
                   (0xb94ba8, 0xa905e017), (0xb94bc0, 0xaa0003f7)]:
        require(word(pc) == op, hex(pc))
    for pc, dest in [(0xb94908, 0xb97cbc), (0xb94a48, 0xb97cbc), (0xb97d34, 0xd56664),
                     (0xb94950, 0xb990a8), (0xb94ac4, 0xb98f7c), (0xb94bbc, 0xb98f7c)]:
        branch(pc, dest)
    require(all(not reaches_body(pc) for pc in (0xb948bc, 0xb948fc, 0xb94908, 0xb94950, 0xb949b4,
                                                0xb94a28, 0xb94a3c, 0xb94ab0, 0xb94ba8)),
            "key initialization cannot reach serialization without vocabulary")
    # Check later updates for replacement without reconstructing their
    # unrelated names. Compare only the first four literal bytes.
    def different_prefix(site, avoid):
        lo, hi = word(site), word(site + 4)
        require(lo & 0xffe0001f == 0xd2800001 and hi & 0xffe0001f in (0xf2a00001, 0xf2e00001), hex(site))
        prefix = (lo >> 5 & 65535) | ((hi >> 5 & 65535) << (16 * (hi >> 21 & 3)))
        require(prefix & 0xffffffff != int.from_bytes(avoid, "little"), hex(site))

    different_prefix(0xb94b14, b"keyb")
    updates = [(0xb94c18, 0xb94c3c, 0xb94c40), (0xb94ccc, 0xb94cdc, 0xb94ce4),
               (0xb95090, 0xb950a4, 0xb950ac), (0xb951cc, 0xb951c8, 0xb951d4),
               (0xb9520c, 0xb95220, 0xb95228), (0xb9525c, 0xb9526c, 0xb95274),
               (0xb95414, 0xb95424, 0xb9542c)]
    for literal, container, call in updates:
        require(word(container) == 0x91054274, hex(container))
        different_prefix(literal, b"comp")
        branch(call, 0xb962d0)
    require([pc for pc in range(0xb94bec, 0xb95650, 4) if word(pc) >> 26 == 0x25 and
             pc + 4 * signed(word(pc) & 0x3ffffff, 26) == 0xb962d0] == [call for _, _, call in updates],
            "ordinary dictionary updates")
    print("PASS  Fixed keyboard vocabulary, optional empty collections and no observed ordinary replacement")
    # Array count first, then sum of Swift UTF-8 byte lengths. Oversize
    # returns the entire original array; otherwise the result is empty.
    for a, t in [(0xb939cc, 0xd521dc), (0xb9527c, 0xb93970), (0x380bc8, 0xb93970),
                 (0x382078, 0xb93970), (0x38208c, 0xb93970),
                 (0x3820f0, 0x29d614), (0x382140, 0x29d434)]:
        branch(a, t)
    imported(0xd521dc, "UTF8ViewV13_foreignCount")
    for a, op in [(0xb93980, 0xf9400a93), (0xb93984, 0xf9400a68), (0xb93988, 0xf100211f),
                  (0xb9398c, 0x54000288), (0xb939c0, 0xab000294), (0xb939d4, 0xf120069f),
                  (0xb939d8, 0x5400008b), (0xb939dc, 0xaa1303e0), (0xb95280, 0xf9400817),
                  (0xb95288, 0xb5000d77), (0xb95328, 0x54fffce1), (0x38207c, 0xf9400814),
                  (0x382084, 0xb40004f4), (0x382100, 0x9100079c), (0x382110, 0x54fffd01)]:
        require(word(a) == op, hex(a))
    require(pair(0xb939ec) == pair(0x380640) and
            "messages.length > 8" in outgoing and "remaining = 2048" in outgoing,
            "inline count and total byte limits")
    print("PASS  Whole-batch deferral, ordered writes after readiness and inline receipt path")
    # Separate outgoing startup messages from post-readiness typed writes.
    branch(0xb97a64, 0xb93a08)
    branch(0xb952e8, 0xb963ac)
    require(word(0xb93d00) == 0xf140201f and word(0xb93d04) == 0x5400dc4c and
            word(0xb95884) == 0xf140201f, "application context size check")
    require(word(0xb95bc0) == 0xf160011f and word(0xb95bcc) == 0x540026cc and
            "maximumStartupBytes = 8 * 1024 * 1024" in outgoing, "full bootstrap budget")
    for a, op in [(0xb9449c, 0xb4000128), (0xb944a8, 0xf100051f),
                  (0xb94514, 0xb40002c8), (0xb94520, 0xb4000268)]:
        require(word(a) == op, hex(a))
    require("one message" in cstring(pair(0xb944cc)) and "submission ID" in cstring(pair(0xb94530)),
            "initial task guards")
    for start, end, name in [(0xb96424, 0xb96434, "message"), (0xb96440, 0xb96448, "role"),
                             (0xb9644c, 0xb96454, "user"), (0xb9645c, 0xb9646c, "content"),
                             (0x29d840, 0x29d848, "text"), (0x29d858, 0x29d864, "source"),
                             (0x29d86c, 0x29d878, "typed"), (0x29f950, 0x29f958, "type"),
                             (0x29f990, 0x29f9a0, "event_id")]:
        require(fragment(start, end) == name and name in outgoing, hex(start))
    require(fragment(0xb964d8, 0xb964e8) + fragment(0xb964ec, 0xb964f4) == "input_text",
            "startup content type")
    require(fragment(0x29d8f0, 0x29d900) + fragment(0x29d900, 0x29d910) == "submission_id",
            "associated submission")
    require(cstring(pair(0x29d9b4)) == "input.text.append" and "input.text.append" in outgoing,
            "plain text discriminator")
    # Text amount, optional identity fork, event ID source and pending insertion.
    for a, op in [(0x29d758, 0xb40032bc), (0x29d7dc, 0x36000133),
                  (0x29d804, 0xf1400b9f), (0x29d808, 0x54002acc),
                  (0x29d8c8, 0xb4000379), (0x29d928, 0xaa1603f4),
                  (0x29d92c, 0xaa1903fb), (0x29d9d4, 0xaa1403e3), (0x29d9d8, 0xaa1b03e4),
                  (0x29d9dc, 0x52800005), (0x29fa3c, 0xd2800003),
                  (0x29fa88, 0xd63f0340), (0x29fa9c, 0xb50004da),
                  (0xbeac6c, 0x71000b7f), (0xbeac70, 0x540005e1),
                  (0xbcb988, 0xd63f02e0), (0xbeb1b0, 0x52800003)]:
        require(word(a) == op, hex(a))
    require("8192-byte" in cstring(pair(0x29dd64)) and "maximumDraftBytes = 8192" in outgoing, "draft cap")
    imported(0xd4eb28, "UUIDVACycfC")
    imported(0xd4eaf8, "UUIDV10uuidString")
    for a, target in [(0x3820f0, 0x29d614), (0x385564, 0x29d614), (0x382140, 0x29d434),
                      (0x29d930, 0x29d9ac), (0x29d980, 0xd4eb28), (0x29d988, 0xd4eaf8),
                      (0x29d9e8, 0x29f8bc), (0x29f95c, 0x2349e8), (0x29f9ac, 0x2349e8),
                      (0x29faf8, 0x23661c), (0x29d5e0, 0x23661c),
                      (0x3a6fe0, 0xbeabac), (0xbeac9c, 0xbcb924),
                      (0xbf5d14, 0xbee834), (0xbee83c, 0xbeaf10), (0xbeafb8, 0xbeb0b0)]:
        branch(a, target)
    require(pair(0x381dd8) == pair(0x29f9e8) == 0x10fcde0 and pair(0x381de8) == 0x3a6fd0,
            "writer closure")
    require(pair(0x29fab4) == pair(0x29d5a0) == pair(0x29d1d0) == 0x105ee80, "pending input")
    require(pair(0xbeac8c) == 0xbf5d14 and selector(0x29fa40) == "dataWithJSONObject:options:error:",
            "serialized application send")
    print("PASS  Startup message, optional submission identity, UTF-8 cap, write and pending receipt order")
    require(fragment(0xbe3d4c, 0xbe3d5c) + fragment(0xbe3d60, 0xbe3d70) == "session.close" and
            fragment(0xbe3d70, 0xbe3d80) == "event_id", "outgoing close")
    require(pair(0xbe3f14) == 0xbee834 and relative(pair(0xbe40b4)) == 0xbee848, "close continuations")
    require(relative(pair(0xbe421c)) == 0xbed71c and pair(0xbed794) == 0xbed7b8, "clock task")
    imported(0xd547f8, "continuous")
    imported(0xd547ec, "ClockP5sleep")
    for a, target in [(0xbe3d98, 0xd4eb28), (0xbe3da0, 0xd4eaf8), (0xbe3f28, 0xbcb924),
                      (0xbee8b0, 0xbe419c), (0xbe4214, 0xd547f8), (0xbed8bc, 0xd547ec),
                      (0xbe430c, 0xbd72b0), (0xbe4358, 0xbd72b0)]:
        branch(a, target)
    duration = sum(((word(a) >> 5) & 65535) << (16 * (word(a) >> 21 & 3))
                   for a in [0xbe4248, 0xbe424c, 0xbe4250])
    require(duration == 10**18 and "closeWaitMs = 1000" in outgoing, "one second in attoseconds")
    print("PASS  Caller close encoding, application writer, one-second sleep and guarded finalizers")
    print("Static anchors only. No live session or reply is established.")


def inspect_framework(path):
    data = path.read_bytes()
    require(sha256(data).hexdigest() ==
            "3e8fa445b99e471aee1fba93605010a960dd4dc63a07ca0ea54e499d725dd17b",
            "LiveKitWebRTC SHA-256")

    def word(a):
        return struct.unpack_from("<I", data, a)[0]

    def rel(a):
        return a + signed(word(a), 32)

    for method, name, imp in [(0xac69fc, "nativeSdpSemanticsForSdpSemantics:", 0x162898),
                              (0xac6c74, "setSdpSemantics:", 0x162a3c),
                              (0xac84d8, "setDirection:", 0x15c524), (0xac84c0, "nativeInit", 0x17d11c),
                              (0xac8528, "nativeRtpTransceiverDirectionFromDirection:", 0x17c0a0),
                              (0xac6fe4, "isOrdered", 0x153d08),
                              (0xac7068, "setIsNegotiated:", 0x1642a4),
                              (0xac7098, "setChannelId:", 0x1642cc),
                              (0xac70bc, ".cxx_construct", 0x164350)]:
        start = word(rel(method))
        require(data[start:data.index(0, start)].decode() == name and rel(method + 8) == imp, name)
    # Zero is the first enum case (sendrecv). The native converter maps
    # zero to zero, as the unsigned subtract underflows into the hs arm.
    for a, op in [(0x15c524, 0xf9000402), (0x17d178, 0xf9400682), (0x17d17c, 0x90004e08),
                  (0x17d180, 0xf940f901), (0x17d188, 0xb9000260), (0x17c0a0, 0xd1000448),
                  (0x17c0a4, 0xf100111f), (0x17c0a8, 0x1a8827e0), (0x17c0ac, 0xd65f03c0)]:
        require(word(a) == op, hex(a))
    require(word(0xb3d1f0) == word(rel(0xac8528)) and
            'direction: "sendrecv"' in Path(__file__).with_name("admission.mts").read_text(),
            "native direction converter")
    # Little-endian halfword 0x0100 at +8 initializes byte +9 to true.
    for a, op in [(0x164350, 0x52802008), (0x164354, 0x79001008),
                  (0x153d08, 0x39402400), (0x1642a4, 0x3900e002), (0x1642cc, 0xb9003c02)]:
        require(word(a) == op, hex(a))
    require('label: "", ordered: true' in Path(__file__).with_name("admission.mts").read_text(),
            "ordered channel")
    print("PASS  Bundled channel configuration and default ordered delivery")

    # CreateOffer initializes the MSID bitmask at +0x48 to 6, incrementing
    # it for Unified Plan. The serializer tests the media and SSRC bits
    # separately. One semantic declaration groups both in the same stream.
    for site, op in [
        (0x162a3c, 0xf9004002), (0x162898, 0xf100005f), (0x16289c, 0x1a9f07e0),
        (0x894e5c, 0x39400908), (0x894e60, 0x7100011f), (0x894e64, 0x528000c8),
        (0x894e68, 0x1a880508), (0x894e6c, 0xb9004a88), (0x79b414, 0xb9404b48),
        (0x79b418, 0x340010c8), (0x79b478, 0x91332421), (0x79b4c4, 0x91335c21),
        (0x79b7e8, 0xb9404b44), (0x79fdc0, 0xb9002fe2), (0x7a0248, 0xb9402fe8),
        (0x7a024c, 0x360014e8), (0x7a0318, 0x9136eef7), (0x7a1584, 0x360ff4c8),
        (0x7a1598, 0x360ff428), (0x7a16e4, 0x91385c21),
    ]:
        require(word(site) == op, hex(site))
    require(data[0xa3fcc9:0xa3fcdb] == b"msid-semantic\0WMS\0" and
            data[0xa3fdbb:0xa3fdc0] == data[0xa3fe17:0xa3fe1c] == b"msid\0",
            "session, media and source identifiers")
    print("PASS  Native Unified Plan offer enables all three stream declarations")

    # The chained bind for the first voice-extension URI matches the
    # framework's kAudioLevelUri GOT slot, also used during enable/disable.
    uri = b"urn:ietf:params:rtp-hdrext:ssrc-audio-level"
    require(data[0x9adc9a:0x9adc9a+len(uri)] == uri and
            word(0xb009e8) == word(0xae4c80) == word(0xafa848) == 0x169 and
            word(0xafa840) == 2 and word(0xafa850) == len(uri),
            "framework extension and audio capability tables")
    for site, op in [
        (0x3c7a20, 0x52800028), (0x3c7a24, 0x2901a3ff), (0x3c7a2c, 0xb00039d7),
        (0x3c7a30, 0x9127a2f7), (0x3c7a64, 0x97ffdc1d), (0x3becc8, 0x97f90331),
        (0x3beb30, 0x97f90397), (0x1ffa38, 0xb9001a95), (0x1ffa48, 0xb9002693),
        (0x4295f4, 0x340000c1), (0x429600, 0xf9464021), (0x429604, 0x52800562),
        (0x429608, 0x17fc7e98), (0x429610, 0xf9464021), (0x429618, 0x17fc7ea4),
        # Encoded speech type supplies the high bit. The other seven bits
        # are the measured level, or 127 when the measurement is absent.
        (0x34c208, 0x7100051f), (0x34c20c, 0x1a9f17e1), (0x34c218, 0x52800fea),
        (0x34c220, 0x1a8a1122), (0x34c228, 0x97fafe08), (0x34c230, 0x52800041),
        (0x34c234, 0x52800022), (0x34c238, 0x97fed247), (0x34c23c, 0xb4000061),
        (0x34c244, 0x97fec7be), (0x2fe15c, 0x2a091d08), (0x2fe160, 0x39000008),
        # Encoder queries OPUS_GET_IN_DTX (4049) for the speech state.
        (0x964d40, 0x97fe83fc), (0x964eb0, 0x97fe8474), (0x964eb4, 0x7100001f),
        (0x964eb8, 0x1a9f17e8), (0x964ebc, 0x39004688), (0x9060ac, 0x5281fa21),
        (0x9060b0, 0x9401283e), (0x9060cc, 0x5281fa21), (0x905d74, 0x7100081f),
        (0x905d78, 0x540001a8),
        # SdpToConfig: the exact value "1" selects two, otherwise one.
        (0x967354, 0x17ffecbe), (0x9626fc, 0x91233021), (0x962730, 0x7100c51f),
        (0x962738, 0x9a881515), (0x962740, 0x52800035), (0x962758, 0x7100c51f),
        (0x962760, 0x9a881515), (0x962768, 0x52800035), (0x962770, 0xf9002ff5),
    ]:
        require(word(site) == op, hex(site))
    for at, value in [(0xa868cc, b"stereo"), (0xaba1dd, b"minptime"), (0xa64204, b"10"),
                      (0xaba1e6, b"useinbandfec"), (0xa54c22, b"1")]:
        require(data[at:at+len(value)+1] == value + b"\0", hex(at))
    print("PASS  Framework audio-level capability, negotiated writer, DTX state and Opus channel selection")


def inspect_linux(path):
    # Only the selected original 26.1212.32238 static desktop bootstrap.
    # No live host, authentication data, product destinations or calls.
    data = path.read_bytes()
    require(sha256(data).hexdigest() ==
            "d3ff51426f8aa4e410a840a2ce9b436bbc24827c92edaa0316ee59e471139f74",
            "Linux bootstrap SHA-256")
    for offset, member in [
        (662056, b"fetchAuthenticatedResponse(e,t)"), (662651, b"JSON.stringify(t.body)"),
        (662707, b"expectedPrincipal:t.expectedPrincipal"), (662778, b"onDispatch:t.onDispatch"),
        (662802, b"redirect:t.redirect"), (662860, b"signal:t.signal"),
        (669422, b"performDesktopFetch("), (670384, b"this.options.applicationNetwork.assertAllowed"),
        (671240, b"this.isDesktopAuthAllowedUrl"), (674388, b"getCachedAuthenticatedPrincipal"),
        (674585, b"n.accountId"), (674609, b"n.userId"), (675174, b"this.options.applicationNetwork.fetch"),
        (676027, b"v=AbortSignal.any"), (677383, b"response:W,signal:v"),
        (677403, b"workspaceIpAuthorizationError:"),
        (3843526, b"this.fetchWrapper.fetchAuthenticatedResponse"),
    ]:
        require(data.startswith(member, offset), f"desktop byte {offset}")
    print("PASS  Linux main-process JSON transport, principal, policy, response and cancellation anchors")


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3, 4, 5):
        raise SystemExit("Usage  python3 verify-mac.py SKYDIVE [WEBRTC [LINUX_BOOTSTRAP [LINUX_BRIDGE]]]")
    inspect(Path(sys.argv[1]))
    if len(sys.argv) >= 3:
        inspect_framework(Path(sys.argv[2]))
    if len(sys.argv) >= 4:
        inspect_linux(Path(sys.argv[3]))
    if len(sys.argv) == 5:
        bridge = Path(sys.argv[4]).read_bytes()
        require(sha256(bridge).hexdigest() ==
                "bbf626139f48c75861ba63602686a56f1fb517f843495d37062331d384d7c252" and
                bridge.startswith(b",31023(", 105972) and bridge.startswith(b"ng=", 146883) and
                bridge.startswith(b",20571(", 90110) and bridge.startswith(b"X:function(", 92592),
                "paired Linux policy module")
        print("PASS  Pinned first-party policy module and desktop import chain")
