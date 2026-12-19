"""Single private child. No listener, file input, audio, credentials or system input."""
import os
from pathlib import Path
import runpy
import select
import socket
import struct
import sys

here = Path("/kit/skydive-linux")
if not sys.flags.isolated or sys.argv[1:] or Path(__file__).parent != here:
    raise SystemExit("Private desktop required")
channel = socket.socket(fileno=4)
os.set_inheritable(4, False)
if channel.family != socket.AF_UNIX or channel.type != socket.SOCK_STREAM:
    raise SystemExit("Private owner required")
sys.path.insert(0, str(here))
from guard import require_fixture
require_fixture(calculator=True)
Target = runpy.run_path(str(here / "calculator-surface.py"))["CalculatorSurface"]
buttons = ("launch", *"0123456789*=")


class Closed:
    def is_set(self):
        if not select.select([channel], [], [], 0)[0]:
            return False
        return not channel.recv(1, socket.MSG_PEEK)


def serve():
    counter, latest = 0, None
    target = Target(Closed())
    try:
        while True:
            record = channel.recv(5, socket.MSG_WAITALL)
            if not record:
                break
            if len(record) != 5:
                raise RuntimeError("Truncated fixture operation")
            operation, generation = struct.unpack(">BI", record)
            if operation == 0 and generation == 0:
                counter += 1
                if counter > 128:
                    raise RuntimeError("Frame limit")
                latest = target.frame()
                keys = buttons[1:] if latest.open else buttons[:1]
                boxes = b"".join(struct.pack(">4H", *latest.buttons[key]) for key in keys)
                channel.sendall(struct.pack(">IBQ", counter, latest.open, latest.captured_ns) + boxes + latest.pixels)
            elif len(buttons) < operation <= len(buttons) + 10 and generation == counter and latest is not None:
                consumed, latest = latest, None
                channel.sendall(bytes([target.correct(consumed, str(operation - len(buttons) - 1))]))
            elif 1 <= operation <= len(buttons) and generation == counter and latest is not None:
                consumed, latest = latest, None
                ok = target.press(consumed, buttons[operation - 1])
                # Only Equals can return a number, after checking the
                # owned Calculator's own display and changed pixels.
                product = b""
                if buttons[operation - 1] == "=":
                    product = struct.pack(">I", target.product if ok else 0)
                channel.sendall(bytes([ok]) + product)
            else:
                raise RuntimeError("Invalid or retired observation")
    finally:
        target.close()
        channel.close()


try:
    serve()
except (BrokenPipeError, ConnectionResetError):
    # Parent retired while a frame was in flight.
    pass
except RuntimeError as error:
    if str(error) != "Retired Calculator owner":
        raise
finally:
    channel.close()
