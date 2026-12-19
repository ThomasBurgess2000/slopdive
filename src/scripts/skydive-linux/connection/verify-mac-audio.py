"""Execute fixed, hash-checked Apple ARM64 functions on local synthetic inputs.
Only the indicated instructions are mapped. No Mach-O loader, I/O calls, SDK
callbacks or networking. This is not a full Mac session or a service response.
"""
from hashlib import sha256
from pathlib import Path
from struct import pack
import sys
from unicorn import Uc, UC_ARCH_ARM64, UC_MODE_ARM, UC_PROT_READ, UC_PROT_WRITE, UC_PROT_EXEC
from unicorn import arm64_const as arm


class Slice:
    def __init__(self, name, digest, regions):
        data = Path(name).read_bytes()
        if sha256(data).hexdigest() != digest:
            raise ValueError("Unexpected Mac reference")
        self.cpu = Uc(UC_ARCH_ARM64, UC_MODE_ARM)
        self.cpu.mem_map(0x1100000, 0x10000, UC_PROT_READ | UC_PROT_WRITE)
        for begin, end in regions:
            start = begin & ~4095
            self.cpu.mem_map(start, ((end - start + 4095) // 4096) * 4096, UC_PROT_EXEC | UC_PROT_READ)
            self.cpu.mem_write(begin, data[begin:end])
        self.cpu.reg_write(arm.UC_ARM64_REG_SP, 0x1108000)

    def run(self, start, stop):
        self.cpu.emu_start(start, stop, timeout=50000, count=128)
        assert self.cpu.reg_read(arm.UC_ARM64_REG_PC) == stop

    def get(self, reg):
        return self.cpu.reg_read(getattr(arm, "UC_ARM64_REG_X" + str(reg)))

    def set(self, reg, value):
        self.cpu.reg_write(getattr(arm, "UC_ARM64_REG_X" + str(reg)), value)


def main(app, framework):
    native = Slice(app, "1d88c39b3933e46e785f795099e91bcd0ac0dd39a18489d3a60d681844266493",
                   [(0x3808a0, 0x3808a8), (0xb93878, 0xb93970), (0xb94bf4, 0xb94c40),
                    (0x3dcf8c, 0x3dcfac), (0xbe472c, 0xbe4778)])
    native.run(0x3808a0, 0x3808a8)
    native.cpu.mem_write(0x1108008, pack("<Q", 0x1109000))
    native.cpu.mem_write(0x1108020, pack("<Q", 0x1109100))
    native.set(8, 0x110a000)
    native.set(30, 0xb93970)
    native.run(0xb93878, 0xb93970)
    assert native.cpu.mem_read(0x110a110, 1) == b"\x01"
    native.set(9, 0x110a000)
    native.set(19, 0x110b000)
    native.cpu.mem_map(0xfa4000, 4096, UC_PROT_READ)
    native.run(0xb94bf4, 0xb94c40)
    assert pack("<QQ", native.get(1), native.get(2))[:15] == b"frame_telemetry"
    assert native.cpu.mem_read(native.get(0), 1) == b"\x01"
    print("PASS actual desktop argument, initializer and frame_telemetry=true at dictionary insertion")

    native.cpu.mem_map(0x1065000, 4096, UC_PROT_READ)
    for optional, enabled in ((0, 0), (1, 1), (2, 1)):
        native.set(0, optional)
        native.set(20, 0x110d000)
        native.run(0x3dcf8c, 0x3dcfac)
        assert native.cpu.mem_read(0x110d010, 1) == bytes([enabled])
    native.cpu.reg_write(arm.UC_ARM64_REG_D0, int.from_bytes(pack("<d", 1700000000.1234), "little"))
    native.run(0xbe472c, 0xbe4778)
    assert native.get(20) == 3908988800123
    print("PASS actual startup timing preference, missing-value default and NTP milliseconds")

    codec = Slice(framework, "3e8fa445b99e471aee1fba93605010a960dd4dc63a07ca0ea54e499d725dd17b",
                  [(0x2fe13c, 0x2fe174), (0x34c204, 0x34c228), (0x20ba48, 0x20ba74),
                   (0x962710, 0x962774), (0x964eb4, 0x964ec0), (0x162898, 0x1628a4),
                   (0x894e5c, 0x894e70)])
    for mode, flags in ((0, 6), (1, 7)):
        codec.set(2, mode)
        codec.set(30, 0x1628a4)
        codec.run(0x162898, 0x1628a4)
        codec.cpu.mem_write(0x1109002, bytes([codec.get(0)]))
        codec.set(8, 0x1109000)
        codec.set(20, 0x110a000)
        codec.run(0x894e5c, 0x894e70)
        assert codec.cpu.mem_read(0x110a048, 4) == pack("<I", flags)
    print("PASS actual offer stream ID flags: legacy=6, Unified Plan=7")
    for option, channels in [(None, 1), ("0", 1), ("1", 2)]:
        codec.set(29, 0x110a000)
        codec.cpu.mem_write(0x110a000-0x60, (option or "0").encode() + bytes(22) +
                            bytes([1, int(option is not None)]))
        codec.run(0x962710, 0x962774)
        assert codec.cpu.mem_read(0x1108058, 8) == pack("<Q", channels)
    print("PASS actual Opus channel choice: absent=mono, stereo=0 mono, stereo=1 stereo")

    codec.set(20, 0x1109000)
    for dtx in (0, 1):
        codec.set(0, dtx)
        codec.run(0x964eb4, 0x964ec0)
        assert codec.cpu.mem_read(0x1109011, 1) == bytes([1-dtx])
    for frame_type, active in [(1, True), (2, False)]:
        for level in [*range(128), None]:
            codec.cpu.mem_write(0x1109000, pack("<I", frame_type))
            codec.cpu.mem_write(0x1109030, pack("<IB", level or 0, level is not None))
            codec.run(0x34c204, 0x34c228)
            buf = codec.get(0)
            codec.set(30, 0x20ba74)
            codec.run(0x20ba48, 0x20ba74)
            codec.set(0, 0x110b000)
            codec.set(1, 1)
            codec.set(2, buf)
            codec.set(30, 0x2fe174)
            codec.run(0x2fe13c, 0x2fe174)
            expected = (128 if active else 0) | (127 if level is None else level)
            assert codec.cpu.mem_read(0x110b000, 1) == bytes([expected])
    print("PASS actual DTX classification and 258 ARM64 RTP writer cases, including absent level")


if __name__ == "__main__":
    main(*sys.argv[1:])
