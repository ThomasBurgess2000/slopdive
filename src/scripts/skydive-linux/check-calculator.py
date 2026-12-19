"""One sealed offline test, with a throwaway home, Xvfb and accessibility bus."""
import runpy
from pathlib import Path
import subprocess
import sys
import tempfile

labels = sys.argv[1:] == ["--labels"]
if __name__ != "__main__" or not sys.flags.isolated or (sys.argv[1:] and not labels):
    raise SystemExit("Usage: /usr/bin/python3 -IB check-calculator.py [--labels]")

base = Path(__file__).resolve().parent
sandbox = runpy.run_path(str(base / "calculator-sandbox.py"))
with tempfile.TemporaryDirectory(dir="/tmp", prefix="calc-identity-") as d:
    args = sandbox["private_args"](d)
    args.extend(["--ro-bind", base.parent / "linux-computer-use/linux_cua.py", "/kit/linux-computer-use/linux_cua.py"])
    for name in ("libblas.so.3", "liblapack.so.3", "libopenblas.so.0"):
        link = Path("/etc/alternatives", name + "-x86_64-linux-gnu")
        if link.is_symlink() and link.resolve().is_relative_to("/usr"):
            args.extend(["--symlink", link.resolve(), link])
    for name in ("challenge.py", "linux-rtc.py"):
        args.extend(["--ro-bind", base / "connection" / name, "/kit/skydive-linux/connection/" + name])
    for name in ["verify-calculator.py"]:
        args.extend(["--ro-bind", base / name, "/kit/skydive-linux/" + name])
    if labels:
        # This check runs only generated labels, in an off-the-record page.
        observer = Path(d, "observe.js")
        observer.write_bytes(subprocess.check_output(
            ["node", "-e", "process.stdout.write(require('./visible-label.cjs').observeLabel.toString())"],
            cwd=base))
        args.extend(["--ro-bind", observer, "/kit/skydive-linux/observe.js",
                     "--ro-bind", base / "verify-visible-label.py", "/kit/skydive-linux/verify-visible-label.py",
                     "--setenv", "QT_QPA_PLATFORM", "xcb",
                     "--setenv", "__EGL_VENDOR_LIBRARY_FILENAMES", "/usr/share/glvnd/egl_vendor.d/50_mesa.json"])
    entry = "verify-visible-label.py" if labels else "verify-calculator.py"
    result = subprocess.run(sandbox["command"](args, entry, gl=labels), env={}, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, timeout=35, text=True)
    for line in result.stdout.splitlines():
        if line.startswith("PASS "):
            print(line)
    if result.returncode:
        print("Private process exit", result.returncode, file=sys.stderr)
        for line in (result.stdout + result.stderr).splitlines():
            if line.startswith(("  File \"/kit/", "RuntimeError: ", "AssertionError:", "ImportError:", "TypeError:", "AttributeError:", "bwrap: ", "xvfb-run:", "ValueError:", "ModuleNotFoundError:", "X Error", "Xlib.", "gi.repository.")):
                print(line[:140], file=sys.stderr)
        raise SystemExit("Private desktop test failed")
