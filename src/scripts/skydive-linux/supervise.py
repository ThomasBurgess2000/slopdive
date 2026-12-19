"""Audit one isolated Linux child tree without killing or signalling anything."""
import ctypes
import json
import os
from pathlib import Path
import subprocess
import sys
import time


def handlers_match(browser):
    import shutil
    from gi.repository import Gio

    executable = browser.resolve(strict=True)
    for scheme in ("http", "https"):
        app = Gio.AppInfo.get_default_for_uri_scheme(scheme)
        if not app or app.get_id() != browser.name + ".desktop" or not app.supports_uris():
            return False
        program = shutil.which(app.get_executable())
        if not program or Path(program).resolve(strict=True) != executable:
            return False
    return True


def resolver_configured(config):
    import ipaddress

    for line in config.splitlines():
        words = line.split()
        if len(words) >= 2 and words[0] == "nameserver":
            try:
                if not ipaddress.ip_address(words[1]).is_unspecified:
                    return True
            except ValueError:
                continue
    return False


def online_prerequisites():
    """Check the final guest filesystem and stock handlers without opening a URL."""
    import ssl

    browser = Path(os.environ.get("BROWSER", ""))
    if browser not in (Path("/usr/bin/firefox-esr"), Path("/usr/bin/firefox")):
        return False
    executable = browser.resolve(strict=True)
    if (not executable.is_relative_to("/usr") or not os.access(executable, os.X_OK) or
            not os.access("/usr/bin/xdg-open", os.X_OK) or not os.access("/usr/bin/gio", os.X_OK)
            or not handlers_match(browser)):
        return False

    # No fetch, DNS query or callback listener. The browser and the app
    # inherit the same guest loopback interface and standard trust store.
    if not ssl.create_default_context().cert_store_stats()["x509_ca"]:
        return False
    return resolver_configured(Path("/etc/resolv.conf").read_text())


def sandbox_facts(pid):
    # Only inspect the supervisor or its own disposable child, never the
    # host process list, environment, arguments or a user profile.
    root = Path("/proc") / str(pid)
    keys = {"NoNewPrivs", "Seccomp", "CapEff"}
    status = {k: v.strip() for k, v in (line.split(":", 1)
              for line in (root / "status").read_text().splitlines() if ":" in line) if k in keys}
    try:
        label = (root / "attr/current").read_text()
    except OSError:
        label = ""
    return dict(noNewPrivileges=status.get("NoNewPrivs") == "1",
                effectiveCaps=int(status.get("CapEff", "0"), 16) != 0,
                seccomp=status.get("Seccomp"), profileReadable=bool(label),
                appProfile="chatgpt" in label, privateProfile="unpriv_bwrap" in label)


def namespace_checks():
    # Check fresh nested namespace creation in short-lived children of this
    # same sandbox. No mappings, root roles, mounts or policy changes.
    def probe(*args):
        check = subprocess.run(["/usr/bin/unshare", "--user", *args, "--", "/usr/bin/true"],
                               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.PIPE, timeout=2, env={"LC_ALL": "C"})
        if check.returncode == 0:
            return "ok"
        return "denied" if b"Operation not permitted" in check.stderr else "failed"

    user = probe()
    report = dict(parent=sandbox_facts("self"), user=user,
                  userPid=probe("--pid", "--fork") if user == "ok" else "not-run",
                  userNetwork=probe("--net") if user == "ok" else "not-run",
                  nested=probe("--pid", "--net", "--fork") if user == "ok" else "not-run",
                  helper=Path("/usr/lib/chatgpt/chrome-sandbox").is_file())
    return report


def sandbox_launch(argv, kwargs):
    report = namespace_checks()
    with subprocess.Popen(argv, **kwargs) as child:
        try:
            report["app"] = sandbox_facts(child.pid)
        except OSError:
            report["app"] = None
        print("CONDUX_DESKTOP_SANDBOX_FACTS", json.dumps(report, separators=(",", ":")), flush=True)
        return subprocess.CompletedProcess(argv, child.wait())


def supervise(role, argv, *, grace=2, **kwargs):
    # Reparent orphaned grandchildren here, never to the sandbox's PID 1.
    # This single-purpose process has no other children. ECHILD after the
    # direct child exits also rules out live descendants of adopted children.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
        raise OSError(ctypes.get_errno(), "Cannot supervise descendants")
    isolated_launcher = (role == "host" and argv[0] == "/usr/lib/chatgpt/ChatGPT"
                         and "--condux-skydive-fixture" in argv and "--no-sandbox" not in argv)
    result = sandbox_launch(argv, kwargs) if isolated_launcher else subprocess.run(argv, **kwargs)
    start = time.monotonic()
    # A real sandbox starts additional Chromium processes. Observe a
    # bounded natural exit and retain evidence on a slow or failed drain.
    watch = isolated_launcher or (role == "sandbox" and "--condux-skydive-fixture" in argv
                                  and "--no-sandbox" not in argv)
    if watch:
        grace = 7
    reaped = []
    while True:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            break
        if pid:
            reaped.append(pid)
        elif watch and time.monotonic() - start >= 2:
            watch = False
            names = []
            children = Path("/proc/self/task", str(os.getpid()), "children")
            for ident in children.read_text().split():
                try:
                    name = Path("/proc", ident, "comm").read_text().strip()
                    names.append(name if name in {"ChatGPT", "codex", "codex-app-serve", "bwrap",
                        "chrome_crashpad", "browser_crashpa", "dbus-daemon", "python3",
                        "xdg-desktop-por", "xdg-document-po", "xdg-permission-", "sh", "node"} else "other")
                except FileNotFoundError:
                    pass
            print("CONDUX_DESKTOP_DRAINING " + json.dumps({"role": role, "remaining": names}), flush=True)
        elif time.monotonic() - start >= grace:
            if role in ("host", "sandbox"):
                print("CONDUX_DESKTOP_FAILED_DRAIN " + json.dumps({
                    "role": role, "treeEmpty": False, "exit": result.returncode,
                    "drain_ms": round((time.monotonic() - start) * 1000),
                }, separators=(",", ":")), flush=True)
            raise TimeoutError(f"{role} descendants still alive after {grace}s")
        else:
            time.sleep(.01)
    if result.returncode == 0:
        record = dict(event="tree_empty", role=role, reaped=reaped,
                      monotonic_ms=time.monotonic_ns() // 1_000_000,
                      drain_ms=round((time.monotonic() - start) * 1000))
        prefix = "" if role == "peer" else f"CONDUX_{role.upper()}_TREE "
        print(prefix + json.dumps(record), flush=True)
    elif isolated_launcher or (role == "sandbox" and "--condux-skydive-fixture" in argv
                               and "--no-sandbox" not in argv):
        print("CONDUX_DESKTOP_FAILED_DRAIN " + json.dumps({
            "role": role, "treeEmpty": True, "exit": result.returncode,
        }, separators=(",", ":")), flush=True)
    return result


def forward_chooser(role):
    """Preserve only the launcher's anonymous socket. This confers no grant."""
    import stat
    key = "CONDUX_GUEST_CHOOSER_FD"
    previous = os.environ.pop(key, None)
    try:
        info = os.fstat(9)
    except OSError:
        return {}
    marker = f"{info.st_dev}:{info.st_ino}"
    if not stat.S_ISSOCK(info.st_mode) or role not in ("host", "sandbox"):
        return {}
    if role == "host" and previous != marker:
        return {}
    return {"pass_fds": (9,), "env": dict(os.environ, **{key: marker})}


if __name__ == "__main__":
    if sys.argv[1:] == ["readiness"]:
        if (__file__ != "/fixture/skydive-linux/supervise.py" or
                Path("/proc/sys/kernel/hostname").read_text().strip() != "skydive-fixture"):
            raise SystemExit("Private scope required")
        print(json.dumps(namespace_checks(), separators=(",", ":")))
        raise SystemExit(0)
    if sys.argv[1] == "sandbox" and Path("/run/condux-guest-revision").is_file():
        try:
            if not online_prerequisites():
                raise SystemExit(78)
        except Exception:
            raise SystemExit(78) from None
    options = {}
    if sys.argv[2:3] == ["--guest-chooser"]:
        # Preserve the channel across both supervisors. The actual guest
        # and identity checks are independent at both ends of this pipe.
        options = forward_chooser(sys.argv[1])
        del sys.argv[2]
    raise SystemExit(supervise(sys.argv[1], sys.argv[2:], **options).returncode)
