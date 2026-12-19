"""Shared fresh desktop for the sealed private Calculator and local checks."""
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile

base = Path(__file__).resolve().parent
home = "/tmp/condux-display-proof-calc"

LAYER = "939eefc1655baf2176fb270a8fcf2ff1e14416ccadad363c67e71f3357cc55fd"


def layer_digest(root):
    from hashlib import sha256
    checksum = sha256()
    for file in sorted(root.rglob("*")):
        if file.is_symlink():
            raise ValueError("Unexpected private fixture link")
        if file.is_dir():
            continue
        if not file.is_file() or file.stat().st_size > 5 * 1024**2:
            raise ValueError("Unexpected private fixture member")
        checksum.update(str(file.relative_to(root)).encode("ascii") + b"\0")
        checksum.update(bytes([bool(file.stat().st_mode & 0o111)]))
        checksum.update(sha256(file.read_bytes()).digest())
    return checksum.hexdigest()


def private_layer():
    root = Path("/fixture-calculator")
    if not root.exists():
        return []
    flags = os.statvfs(root).f_flag
    if root.is_symlink() or not flags & os.ST_RDONLY or flags & os.ST_NOEXEC or layer_digest(root) != LAYER:
        raise ValueError("Unverified private Calculator runtime")
    args = []
    for folder in ("usr/bin", "usr/lib/x86_64-linux-gnu", "usr/lib/python3/dist-packages",
                   "usr/libexec", "usr/share"):
        args.extend(["--overlay-src", "/" + folder, "--overlay-src", root / folder,
                     "--ro-overlay", "/" + folder])
    return args


def private_args(d):
    passwd = Path(d, "passwd")
    group = Path(d, "group")
    passwd.write_text("root:x:0:0:Root:/root:/bin/false\n" +
                      f"fixture:x:{os.getuid()}:{os.getgid()}:Fixture:{home}:/bin/sh\n")
    group.write_text(f"fixture:x:{os.getgid()}:\n")
    args = ["/usr/bin/bwrap", "--unshare-all", "--new-session", "--die-with-parent", "--clearenv",
            "--ro-bind", "/usr", "/usr", *private_layer(), "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
            "--symlink", "usr/bin", "/bin", "--symlink", "usr/sbin", "/sbin",
            "--ro-bind", "/etc/fonts", "/etc/fonts", "--ro-bind", passwd, "/etc/passwd",
            "--ro-bind", group, "/etc/group", "--symlink", Path("/usr/bin/awk").resolve(), "/etc/alternatives/awk",
            "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--perms", "1777", "--dir", "/tmp/.X11-unix",
            "--perms", "0700", "--dir", home, "--perms", "0700", "--dir", "/tmp/runtime",
            "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "HOME", home, "--setenv", "TMPDIR", home,
            "--setenv", "XDG_RUNTIME_DIR", "/tmp/runtime", "--setenv", "LANG", "C.UTF-8",
            "--setenv", "GSETTINGS_BACKEND", "memory", "--setenv", "GDK_BACKEND", "x11",
            "--setenv", "LIBGL_ALWAYS_SOFTWARE", "1", "--setenv", "GSK_RENDERER", "cairo",
            "--setenv", "GTK_A11Y", "atspi", "--setenv", "CONDUX_CUA_LOG_STDERR", "0",
            "--setenv", "GST_REGISTRY", "/dev/null", "--setenv", "GST_REGISTRY_FORK", "no",
            "--setenv", "OPENBLAS_NUM_THREADS", "1", "--setenv", "OMP_NUM_THREADS", "1"]
    for name in ("guard.py", "calculator-surface.py"):
        args.extend(["--ro-bind", base / name, "/kit/skydive-linux/" + name])
    return args


def command(args, entry, gl=False):
    screen = "-screen 0 1280x720x24 -nolisten tcp -extension XTEST" + ("" if gl else " -extension GLX")
    return [*args, "--chdir", home, "/usr/bin/xvfb-run", "-e", "/dev/stderr", "-a", "-s", screen,
            "/usr/bin/dbus-run-session", "--", "/usr/bin/python3", "-IB", "/kit/skydive-linux/" + entry]


if __name__ == "__main__" and sys.flags.isolated and sys.argv[1:] == ["--dependencies"]:
    # Probe the exact child namespace without a display, app, or agent.
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="calc-prerequisites-") as d:
        check = """
from pathlib import Path
import os, gi, subprocess
for api in ('Gtk', 'Atspi'):
    gi.require_version(api, '3.0' if api == 'Gtk' else '2.0')
import Xlib.display, PIL.Image, importlib.util
assert importlib.util.find_spec('pyatspi')
for binary in ('bin/Xvfb', 'bin/xvfb-run', 'bin/xauth', 'bin/xkbcomp', 'bin/awk',
               'bin/dbus-run-session', 'bin/gnome-calculator', 'libexec/at-spi-bus-launcher',
               'libexec/at-spi2-registryd'):
    assert os.access('/usr/'+binary, os.X_OK)
    if binary not in ('bin/xvfb-run', 'bin/awk'):
        subprocess.run(['/lib64/ld-linux-x86-64.so.2', '--list', '/usr/' + binary],
                       check=True, timeout=2, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
for config in ('dbus-1/session.conf', 'dbus-1/services/org.a11y.Bus.service',
               'dbus-1/accessibility-services/org.a11y.atspi.Registry.service',
               'defaults/at-spi2/accessibility.conf', 'glib-2.0/schemas/gschemas.compiled'):
    assert Path('/usr/share',config).is_file()
"""
        result = subprocess.run([*private_args(d), "--chdir", home, "/usr/bin/python3", "-IB", "-c", check],
                                stdin=subprocess.DEVNULL, env={}, timeout=5)
        raise SystemExit(result.returncode)


def private_socket():
    # xvfb-run repurposes fd 3 and closes it before dbus-run-session.
    # Electron can leave fd 4 occupied in this dedicated child. Replace
    # only this process's copy with the verified socket, atomically. Never
    # pass an existing descriptor at 4 or any other extra fd to bwrap.
    if not stat.S_ISSOCK(os.fstat(3).st_mode):
        raise SystemExit(70)
    fd = os.dup2(3, 4, inheritable=False)
    os.close(3)
    return fd


if __name__ == "__main__":
    if sys.argv[1:] or not sys.flags.isolated:
        raise SystemExit(70)
    fd = private_socket()
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="calc-identity-") as d:
        args = private_args(d)
        args.extend(["--ro-bind", base / "calculator-process.py", "/kit/skydive-linux/calculator-process.py"])
        result = subprocess.run(command(args, "calculator-process.py"), pass_fds=(fd,), env={},
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.PIPE, timeout=130)
        # Only a fixed stage may reach the owner. The nested display has
        # no access to any profile, service, audio source or host display.
        if result.returncode:
            for status, clue in enumerate((b"bwrap:", b"Xvfb failed", b"dbus-run-session:",
                    b"Private owner required", b"Private Calculator scope required", b"Not the disposable",
                    b"Unexpected X server", b"ModuleNotFoundError", b"ImportError", b"PermissionError",
                    b"FileNotFoundError", b"ConnectionRefusedError", b"cannot open display",
                    b"calculator-surface.py", b"calculator-process.py", b"xvfb-run:"), 72):
                if clue in result.stderr:
                    raise SystemExit(status)
        raise SystemExit(result.returncode)
