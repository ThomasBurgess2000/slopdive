#!/usr/bin/python3 -IB
"""Run only the synthetic producer verifier in a private Linux namespace."""
from pathlib import Path
import subprocess
import runpy
import sys
import tempfile


if __name__ != "__main__" or not sys.flags.isolated or len(sys.argv) != 2:
    raise SystemExit("Usage  /usr/bin/python3 -IB check-producer.py SKYDIVE_MAC_BINARY")

base = Path(__file__).resolve().parent
if sys.argv[1] == "--calculator":
    sandbox = runpy.run_path(str(base.parent / "calculator-sandbox.py"))
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="calc-timing-") as root:
        args = sandbox["private_args"](root)
        for name in ("libblas.so.3", "liblapack.so.3", "libopenblas.so.0"):
            link = Path("/etc/alternatives", name + "-x86_64-linux-gnu")
            if link.is_symlink() and link.resolve().is_relative_to("/usr"):
                args.extend(["--symlink", link.resolve(), link])
        for name in ("challenge.py", "linux-rtc.py", "verify-trial.py"):
            args.extend(["--ro-bind", base / name, "/kit/skydive-linux/connection/" + name])
        run = subprocess.run(sandbox["command"](args, "connection/verify-trial.py"), env={},
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             text=True, timeout=35)
        for line in run.stdout.splitlines():
            if line.startswith("PASS  "):
                print(line)
        if run.returncode:
            for line in run.stderr.splitlines():
                if line.startswith(('  File "/kit/', 'RuntimeError:', 'AttributeError:', 'TypeError:')):
                    print(line[:140], file=sys.stderr)
            raise SystemExit("Private Calculator timing check failed")
    raise SystemExit(0)

binary = Path(sys.argv[1]).resolve(strict=True)
if not binary.is_file() or binary.name != "Skydive":
    raise SystemExit("Expected the matching local Skydive executable")
args = ["/usr/bin/bwrap", "--unshare-all", "--new-session", "--die-with-parent", "--clearenv",
        "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--symlink", "usr/bin", "/bin", "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache",
        "--ro-bind", "/etc/fonts", "/etc/fonts", "--proc", "/proc", "--dev", "/dev",
        "--tmpfs", "/tmp", "--tmpfs", "/home", "--chdir", "/tmp", "--setenv", "HOME", "/home",
        "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "LANG", "C.UTF-8",
        "--setenv", "GST_REGISTRY", "/dev/null", "--setenv", "GST_REGISTRY_FORK", "no",
        "--setenv", "GST_DEBUG", "0", "--setenv", "OPENBLAS_NUM_THREADS", "1", "--setenv", "OMP_NUM_THREADS", "1"]
for name in ("libblas.so.3", "liblapack.so.3", "libopenblas.so.0"):
    link = Path("/etc/alternatives", name + "-x86_64-linux-gnu")
    if link.is_symlink() and link.resolve().is_relative_to("/usr"):
        args.extend(["--symlink", link.resolve(), link])
for name in ("challenge.py", "linux-rtc.py", "verify-producer.py"):
    args.extend(["--ro-bind", base / name, "/source/connection/" + name])
args.extend(["--ro-bind", binary, "/reference/Skydive",
             "/usr/bin/python3", "-IB", "/source/connection/verify-producer.py"])
result = subprocess.run(args, env={}, stdin=subprocess.DEVNULL, timeout=25)
raise SystemExit(result.returncode)
