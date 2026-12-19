#!/usr/bin/python3 -IB
"""Private QEMU guest command client. No host command execution, SSH or network."""
import argparse
import base64
import fcntl
import json
import os
from pathlib import Path
import secrets
import socket
import stat
import struct
import sys
import time

RUNTIME = Path("/dev/shm")
PORT = "org.qemu.guest_agent.0"
EXECUTABLE = Path("/usr/bin/qemu-system-x86_64")
RPC = {"guest-sync-delimited", "guest-ping", "guest-info", "guest-exec", "guest-exec-status"}
LIMIT = 1024 * 1024


class GuestError(Exception):
    pass


def require(value, message):
    if not value:
        raise GuestError(message)


def exactly(args, key):
    require(args.count(key) == 1, "Unexpected VM options")
    return args[args.index(key) + 1]


def private(path, kind):
    st = path.lstat()
    require(kind(st.st_mode) and st.st_uid == os.getuid() and not st.st_mode & 0o077,
            "Non-private guest endpoint")
    return st


def endpoint(test=False):
    suffix = "trial.sock" if test else "guest.sock"
    found = []
    for d in RUNTIME.glob("guest-boot-*"):
        try:
            if not d.name.startswith("guest-boot-") or d.lstat().st_uid != os.getuid():
                continue
            private(d, stat.S_ISDIR)
            p = d / suffix
            private(p, stat.S_ISSOCK)
            found.append(p)
        except (FileNotFoundError, PermissionError):
            continue
    require(len(found) == 1, "No unique private Codex-Linux endpoint. Nothing executed.")
    return found[0]


def identify(sock, path, test=False):
    pid, uid, _ = struct.unpack("3i", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    proc = Path("/proc") / str(pid)
    require(uid == os.getuid() and pid > 1 and (proc / "exe").resolve(strict=True) == EXECUTABLE,
            "Peer is not the local user's QEMU")
    argv = (proc / "cmdline").read_bytes().decode().strip("\0").split("\0")
    require(exactly(argv, "-name") == ("Codex-Linux-Test" if test else "Codex-Linux"),
            "Different VM")
    require(Path(exactly(argv, "-initrd")) == path.parent / "boot.img" and
            f"socket,id=guestdebug,path={path},server=on,wait=off" in argv and
            f"virtserialport,chardev=guestdebug,name={PORT}" in argv,
            "Guest port does not match the pinned VM")
    boot = exactly(argv, "-append").split()
    require(boot.count("skydive_guest_debug") == 1 and boot.count("skydive_persistent") == 1,
            "Guest management not enabled")
    revs = [item.split("=", 1)[1] for item in boot if item.startswith("kit_revision=")]
    require(len(revs) == 1 and len(revs[0]) == 40 and all(c in "0123456789abcdef" for c in revs[0]),
            "Unknown guest build")
    if not test:
        configured = os.environ.get("SKYDIVE_VM_ROOT", "")
        require(bool(configured) and Path(configured).is_absolute(), "Set SKYDIVE_VM_ROOT for your managed VM")
        root = Path(configured) / "persistent"
        require(root.resolve(strict=True) == root and root.stat().st_uid == os.getuid() and
                not root.stat().st_mode & 0o077, "Expected a private, owned guest directory")
        require((proc / "cwd").resolve(strict=True) == root and
                "if=none,format=qcow2,file=desktop.qcow2,id=root,cache=writeback" in argv and
                "virtio-blk-pci,drive=root,serial=SKYDIVE_PERSISTENT" in argv, "Unexpected guest disk")
    else:
        require(exactly(argv, "-display") == "none" and "desktop.qcow2" not in str(argv),
                "Not a disposable test")
    return pid, revs[0]


class Channel:
    def __init__(self, sock):
        self.sock = sock
        self.pending = b""
        self.deadline = time.monotonic() + 10

    def send(self, op, params=None):
        require(op in RPC, "Unsupported agent operation")
        request = {"execute": op}
        if params is not None:
            request["arguments"] = params
        syncing = op == "guest-sync-delimited"
        body = json.dumps(request, separators=(",", ":"), allow_nan=False).encode()
        self.sock.sendall((b"\xff" if syncing else b"") + body + b"\n")
        while True:
            while b"\n" not in self.pending:
                remaining = self.deadline - time.monotonic()
                require(remaining > 0, "Guest timed out. No automatic retries.")
                self.sock.settimeout(remaining)
                chunk = self.sock.recv(65536)
                require(chunk, "Guest disconnected")
                self.pending += chunk
                require(len(self.pending) <= 48 * LIMIT, "Guest reply exceeds protocol budget")
            line, self.pending = self.pending.split(b"\n", 1)
            if syncing:
                if b"\xff" not in line:
                    continue
                line = line.rsplit(b"\xff", 1)[-1]
            msg = json.loads(line)
            require(type(msg) is dict and "return" in msg and "error" not in msg, "Guest agent rejected the operation")
            if not syncing or msg["return"] == params["id"]:
                return msg["return"]

    def sync(self):
        self.send("guest-sync-delimited", {"id": secrets.randbits(50)})
        self.send("guest-ping")
        info = self.send("guest-info")
        enabled = {cap["name"] for cap in info["supported_commands"] if cap["enabled"]}
        require(enabled == RPC, "Unexpected guest agent permissions")

    def run(self, args, *, stdin=None, pause=time.sleep):
        request = {"path": args[0], "arg": args[1:], "capture-output": True}
        if stdin is not None:
            require(isinstance(stdin, bytes) and len(stdin) <= LIMIT, "Invalid guest stdin")
            request["input-data"] = base64.b64encode(stdin).decode("ascii")
        result = self.send("guest-exec", request)
        pid = result["pid"]
        require(type(pid) is int and pid > 0, "Missing guest process ID")
        delay = .025
        while True:
            status = self.send("guest-exec-status", {"pid": pid})
            if status["exited"]:
                break
            pause(delay)
            delay = min(.4, delay * 1.5)
        def read(stream):
            data = base64.b64decode(status.get(stream + "-data", ""), validate=True)
            require(len(data) <= LIMIT and not status.get(stream + "-truncated"), "Guest output too large")
            return data.decode("utf-8", "replace")
        code = status.get("exitcode", 128 + status.get("signal", 0))
        require(type(code) is int and 0 <= code <= 255, "Invalid command status")
        return {"exit": code,
                "stdout": read("out"), "stderr": read("err")}

    def verify(self, revision):
        def expect(argv, target):
            r = self.run(argv)
            require(r["exit"] == 0 and not r["stderr"] and r["stdout"].strip() == target,
                    "Unexpected guest identity or desktop")
        expect(["/usr/bin/id", "-u"], "1000")
        expect(["/usr/bin/id", "-un"], "trial")
        expect(["/usr/bin/cat", "/sys/block/vda/serial"], "SKYDIVE_PERSISTENT")
        expect(["/usr/bin/cat", "/opt/check/REVISION"], revision)
        expect(["/usr/bin/printenv", "XDG_RUNTIME_DIR", "WAYLAND_DISPLAY"], "/run/user/1000\nwayland-0")
        status = self.run(["/usr/bin/cat", "/proc/self/status"])
        fields = dict(l.split(":", 1) for l in status["stdout"].splitlines() if ":" in l)
        require(status["exit"] == 0 and fields["NoNewPrivs"].strip() == "1" and
                int(fields["CapEff"], 16) == 0 and fields["Uid"].split() == ["1000"] * 4,
                "Guest command privilege check failed")


def execute(command, seconds=20, *, test=False, readiness=10, stdin=None, expected_revision=None,
            waiting=None, share_idle=False):
    require(not command or (command[0].startswith("/") and len(command) <= 128 and
            sum(len(x.encode()) for x in command) < 32768), "Use an absolute guest executable and a short argument list")
    require(1 <= seconds <= 120, "Timeout must be 1 to 120 seconds")
    require(1 <= readiness <= 180, "Guest startup wait must be 1 to 180 seconds")
    path = endpoint(test)
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        fd = os.open(path.parent, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            sock.settimeout(5)
            sock.connect(str(path))
            pid, revision = identify(sock, path, test)
            if expected_revision is not None:
                require(revision == expected_revision, "Different guest revision")
            if stdin is not None:
                require(expected_revision is not None, "Private input requires a pinned guest revision")
            channel = Channel(sock)
            channel.deadline = time.monotonic() + readiness
            channel.sync()
            channel.deadline = time.monotonic() + 10
            channel.verify(revision)
            result = {"guest": "Codex-Linux-Test" if test else "Codex-Linux",
                      "qemu": pid, "user": "trial", "revision": revision}
            if command:
                # A long inotify wait must not reserve the management
                # channel for the lifetime of a remembered microphone.
                # Yield only between complete guest-exec-status replies.
                def pause(delay):
                    if not share_idle or delay < .4:
                        time.sleep(delay)
                    else:
                        channel.sock.close()
                        fcntl.flock(fd, fcntl.LOCK_UN)
                        time.sleep(delay)
                        while True:
                            if waiting:
                                waiting()
                            require(time.monotonic() < channel.deadline, "Guest channel busy")
                            try:
                                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                                break
                            except BlockingIOError:
                                time.sleep(.1)
                        channel.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                        channel.sock.settimeout(5)
                        channel.sock.connect(str(path))
                        require(identify(channel.sock, path, test) == (pid, revision), "Guest changed")
                        channel.pending = b""
                        channel.sync()
                    if waiting:
                        waiting()

                channel.deadline = time.monotonic() + seconds + 6
                try:
                    result.update(channel.run(["/usr/bin/timeout", "--kill-after=2s", str(seconds)+"s", *command],
                                              stdin=stdin, pause=pause))
                finally:
                    if channel.sock is not sock:
                        channel.sock.close()
            return result
        finally:
            os.close(fd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wait", type=int, default=10, help="seconds for agent startup")
    parser.add_argument("--timeout", type=int, default=20)
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command
    if command[:1] == ["--"]:
        command = command[1:]
    try:
        result = execute(command, args.timeout, readiness=args.wait)
        print(json.dumps(result, ensure_ascii=True))
        return result.get("exit", 0)
    except (GuestError, OSError, KeyError, ValueError, TypeError, IndexError) as exc:
        reason = str(exc) if isinstance(exc, GuestError) else type(exc).__name__
        print("Guest command failed. " + reason, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
