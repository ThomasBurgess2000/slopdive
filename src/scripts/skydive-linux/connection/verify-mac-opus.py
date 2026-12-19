"""Offline ARM64 Opus interoperability test with the pinned Mac WebRTC image.
The ARM guest has no OS services or network. The local driver provides
memory and math primitives, generated PCM and an independent Opus decoder.
"""
from pathlib import Path
import hashlib
import math
import struct
import sys
import ctypes as ct
import runpy
import secrets
import json

from unicorn import Uc, UC_ARCH_ARM64, UC_MODE_ARM, UC_PROT_READ, UC_PROT_WRITE, UC_PROT_EXEC
from unicorn import UC_HOOK_CODE, UC_HOOK_MEM_INVALID
from unicorn import arm64_const as arm

DIGEST = "3e8fa445b99e471aee1fba93605010a960dd4dc63a07ca0ea54e499d725dd17b"
STOP = 0x9a3300
STACK = 0x1300000
INPUT = 0x1102000
OUTPUT = 0x1108000
MEM = 0x1100000


def require(ok, why):
    if not ok:
        raise RuntimeError(why)


LIBM = {
    0x9a2e54: (math.acos, "d", 1),
    0x9a2bd8: (math.log, "d", 1), 0x9a2d28: (math.log, "f", 1),
    0x9a2c44: (math.log2, "d", 1), 0x9a2c2c: (math.log2, "f", 1),
    0x9a2bf0: (math.log10, "f", 1), 0x9a2d34: (math.log10, "d", 1),
    0x9a2b90: (math.exp, "f", 1), 0x9a26c8: (math.exp, "d", 1),
    0x9a2bfc: (math.exp2, "f", 1), 0x9a27a0: (math.exp2, "d", 1),
    0x9a2b84: (math.cos, "d", 1), 0x9a2b6c: (math.cos, "f", 1),
    0x9a2b78: (math.sin, "d", 1), 0x9a26d4: (math.pow, "f", 2),
    0x9a2bcc: (math.pow, "d", 2), 0x9a2c20: (math.tanh, "f", 1),
}


class MacOpus:
    def __init__(self, path):
        source = Path(path).read_bytes()
        require(hashlib.sha256(source).hexdigest() == DIGEST, "unexpected framework")
        cpu = self.cpu = Uc(UC_ARCH_ARM64, UC_MODE_ARM)
        self.heap = 0x1400000
        # Codec text and adjacent read-only codec tables only.
        cpu.mem_map(0x900000, 0xa4000, UC_PROT_EXEC | UC_PROT_READ)
        cpu.mem_write(0x900000, source[0x900000:0x9a3400])
        cpu.mem_map(0x9a4000, 0x1a0000, UC_PROT_READ)
        # Walk the pinned image's DYLD_CHAINED_PTR_64 rebases in its
        # constant segment. Only local table addresses are resolved.
        image = bytearray(source[:0xb44000])
        for page, offset in enumerate((0, 0, 0, 8, 8, 40, 0, 8, 0, 0, 8, 112, 0, 0, 8, 0, 8, 8)):
            start = 0xae4000 + page * 0x4000
            cursor = start + offset
            while True:
                require(cursor < start + 0x4000, "invalid fixup page")
                value, = struct.unpack_from("<Q", source, cursor)
                target = value & ((1 << 36) - 1)
                if not (value >> 63) and 0x900000 <= target < 0xb44000:
                    struct.pack_into("<Q", image, cursor, target)
                advance = (value >> 51) & 0xfff
                if not advance:
                    break
                cursor += 4 * advance
        cpu.mem_write(0x9a3400, bytes(image[0x9a3400:]))
        cpu.mem_map(MEM, 0x500000, UC_PROT_WRITE | UC_PROT_READ)
        # Darwin's stack canary is external. Supply a private emulated word
        # for the normal check. Failure and unknown symbols stop the test.
        cpu.mem_write(0xae4008, struct.pack("<Q", MEM + 0x300))
        cpu.mem_write(MEM + 0x300, b"TESTWORD")
        cpu.hook_add(UC_HOOK_CODE, self.external, begin=0x9a1e34, end=0x9a32eb)
        cpu.hook_add(UC_HOOK_MEM_INVALID, self.invalid)

    def invalid(self, cpu, op, addr, size, value, opaque):
        return False  # Never provision unexpected memory on demand.

    def external(self, cpu, pc, size, opaque):
        a, b, c, bound = [cpu.reg_read(arm.UC_ARM64_REG_X0+i) for i in range(4)]
        result = a
        if pc in (0x9a1f0c, 0x9a27d0):
            length = a if pc == 0x9a1f0c else a*b
            result = self.heap
            self.heap += (length + 15) & ~15
            require(0 < length and self.heap < 0x1600000, "allocation")
        elif pc == 0x9a1e40:
            require(b < 1 << 20, "zero")
            if b:
                cpu.mem_write(a, bytes(b))
        elif pc in (0x9a1e70, 0x9a1e4c, 0x9a1f18):
            require(c < 1 << 20 and (pc != 0x9a1f18 or c <= bound), "copy")
            if c:
                cpu.mem_write(a, bytes(cpu.mem_read(b, c)))
        elif pc in (0x9a1e94, 0x9a2d1c):
            require(c < 1 << 20 and (pc != 0x9a2d1c or c <= bound), "fill")
            if c:
                cpu.mem_write(a, bytes([b & 255])*c)
        elif pc == 0x9a2680:
            require(c < 1 << 20, "pattern fill")
            if c:
                cpu.mem_write(a, (bytes(cpu.mem_read(b,16))*((c+15)//16))[:c])
        elif pc in LIBM:
            fn, code, argc = LIBM[pc]
            reg = arm.UC_ARM64_REG_S0 if code == "f" else arm.UC_ARM64_REG_D0
            integer = "<I" if code == "f" else "<Q"
            args = [struct.unpack("<" + code, struct.pack(integer, cpu.reg_read(reg+i)))[0]
                    for i in range(argc)]
            answer = fn(*args)
            cpu.reg_write(reg, struct.unpack(integer, struct.pack("<" + code, answer))[0])
        elif pc == 0x9a1f00:
            pass  # All emulated allocations die at the end of this test.
        else:
            raise RuntimeError(f"unknown import {pc:x} at {cpu.reg_read(arm.UC_ARM64_REG_LR):x}")
        cpu.reg_write(arm.UC_ARM64_REG_X0, result)
        cpu.reg_write(arm.UC_ARM64_REG_PC, cpu.reg_read(arm.UC_ARM64_REG_LR))

    def call(self, entry, *args):
        cpu = self.cpu
        cpu.reg_write(arm.UC_ARM64_REG_SP, STACK)
        cpu.reg_write(arm.UC_ARM64_REG_LR, STOP)
        for i, value in enumerate(args):
            cpu.reg_write(arm.UC_ARM64_REG_X0+i, value)
        try:
            cpu.emu_start(entry, STOP, timeout=2500000, count=10000000)
        except Exception as exc:
            raise RuntimeError(f"{exc} PC={cpu.reg_read(arm.UC_ARM64_REG_PC):x} LR={cpu.reg_read(arm.UC_ARM64_REG_LR):x}") from None
        require(cpu.reg_read(arm.UC_ARM64_REG_PC) == STOP, "codec call exceeded budget")
        return cpu.reg_read(arm.UC_ARM64_REG_W0)

    def create(self, channels):
        require(channels in (1, 2), "invalid channel count")
        require(self.call(0x905b14, MEM, channels, 0, 48000) == 0, "Mac create")
        self.encoder, = struct.unpack("<Q", self.cpu.mem_read(MEM, 8))
        self.channels = channels

    def encode(self, pcm):
        require(len(pcm) == 1920*self.channels, "20 ms at 48 kHz")
        self.cpu.mem_write(INPUT, pcm)
        n = self.call(0x905d30, self.encoder, INPUT, 960, 1275, OUTPUT)
        require(0 < n <= 1275, "Mac encode")
        dtx = self.call(0x906080, self.encoder)
        require(dtx in (0,1), "Mac DTX")
        return bytes(self.cpu.mem_read(OUTPUT, n)), dtx


class Decoder:
    def __init__(self, channels):
        self.lib = lib = ct.CDLL("libopus.so.0")
        lib.opus_decoder_create.restype = ct.c_void_p
        lib.opus_decoder_create.argtypes = [ct.c_int, ct.c_int, ct.POINTER(ct.c_int)]
        lib.opus_decode.argtypes = [ct.c_void_p, ct.c_char_p, ct.c_int, ct.c_void_p, ct.c_int, ct.c_int]
        lib.opus_decoder_destroy.argtypes = [ct.c_void_p]
        lib.opus_decoder_destroy.restype = None
        error = ct.c_int()
        self.handle = lib.opus_decoder_create(48000, channels, ct.byref(error))
        require(self.handle and error.value == 0, "Linux Opus decoder unavailable")
        self.channels = channels

    def decode(self, packet):
        pcm = ct.create_string_buffer(1920 * self.channels)
        samples = self.lib.opus_decode(self.handle, packet, len(packet), pcm, 960, 0)
        require(samples == 960, "Unexpected Mac encoder frame duration")
        return pcm.raw

    def close(self):
        self.lib.opus_decoder_destroy(self.handle)


def main(framework, output=None):
    require([line.partition(':')[0].strip() for line in Path('/proc/net/dev').read_text().splitlines()[2:]]
            == ['lo'], "offline network namespace required")
    require(not any(Path(p).exists() for p in ('/dev/snd','/dev/input','/run/user')), "no devices")
    import numpy as np
    m = runpy.run_path(str(Path(__file__).with_name("challenge.py")))
    words = m["compact_words"](m["bank"]())
    task = m["spoken_task"]()
    lead = m["VOICE_LEAD"] * m["SILENT"] + task + m["VOICE_GAP"] * m["SILENT"]
    digits = tuple(secrets.randbelow(10) for _ in range(4))
    signal = lead + b''.join(words[d] for d in digits) + m["VOICE_TAIL"] * m["SILENT"]
    signal += bytes(-len(signal) % 1920)
    for channels in (1, 2):
        dev = MacOpus(framework)
        dev.create(channels)
        decoder = Decoder(channels)
        checks = [m["DecodedCheck"](words, len(signal)//960, len(lead)//960, task) for _ in range(channels)]
        trace = []
        packets = []
        try:
            for i in range(0, len(signal), 1920):
                raw = signal[i:i+1920]
                if channels == 2:
                    raw = np.repeat(np.frombuffer(raw, dtype="<i2"), channels).tobytes()
                packet, dtx = dev.encode(raw)
                decoded = np.frombuffer(decoder.decode(packet), dtype="<i2").reshape(-1,channels)
                for c, check in enumerate(checks):
                    check.add('audio', decoded[:,c].tobytes())
                trace.append((len(packet),dtx))
                if output is not None:
                    packets.append(packet)
        finally:
            decoder.close()
        result = dict(channels=channels, packets=len(trace), bytes=sum(n for n, _ in trace),
                      dtxPackets=sum(v for _, v in trace),
                      dtxSizeDifferences=sum((n <= 2) != bool(v) for n, v in trace),
                      instruction=[c.heard_task() for c in checks],
                      digits=[c.heard()==digits for c in checks])
        print(json.dumps(result),flush=True)
        require(all(result["digits"]) and all(result["instruction"]), "Incomplete decoded audio")
        require(result["dtxSizeDifferences"] == 0, "Opus DTX classification disagrees on this input")
        if output is not None:
            # Checked synthetic bytes only. Store framing separately from any
            # signaling, user data or real session. Never overwrite a run.
            path = Path(output) / f"synthetic-{channels}ch.packets"
            with path.open("xb") as stream:
                for packet in packets:
                    stream.write(struct.pack(">H", len(packet)))
                    stream.write(packet)


if __name__ == "__main__":
    require(len(sys.argv) in (2, 3), "Supply the framework and an optional empty output directory")
    main(*sys.argv[1:])
