"""Deterministic controller test. Only inherited standard I/O, no media or sockets."""
import sys


def reject_socket(event, args):
    if event.startswith("socket."):
        raise RuntimeError("Socket operations are not part of the lifecycle fixture")


sys.addaudithook(reject_socket)

import json
import os
import signal

signal.alarm(10)  # Fail closed if either side fails to advance the handshake.
pid = os.getpid()
events = []
started = False
muted = False
step = 0


def emit(event, **fields):
    events.append(event)
    print(json.dumps(dict(event=event, child_pid=pid, **fields)), flush=True)


# No clock-based race. The host must release startup. A mute received before
# start must remain in effect when the child subsequently announces readiness.
emit("waiting")
for line in sys.stdin:
    if line == "mute\n" and not muted:
        muted = True
        emit("muted", before_ready=not started)
    elif line == "start\n" and not started:
        started = True
        emit("ready", fixture=True, muted=muted)
    elif line == "sample\n" and started:
        step += 1
        # This is a control sentinel, never a measured media sample.
        emit("status", step=step, muted=muted, value=0 if muted else step)
    elif line == "stop\n" and started and muted:
        if "socket" in sys.modules:
            raise RuntimeError("Unexpected socket dependency")
        emit("stopped", lifecycle=True, stop_reason="stop", probe_group=os.getpgrp(),
             events=events)
        break
    else:
        raise SystemExit("Invalid lifecycle transition")
else:
    raise SystemExit("Missing explicit stop")
