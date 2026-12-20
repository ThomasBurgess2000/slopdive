"""Own a disposable Skydive test workspace for one command or test suite."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent


def windows(work):
    """Real window manager on a private display, with disposable settings."""
    run = work / "run"
    run.mkdir(mode=0o700)
    env = dict(PATH="/usr/bin:/bin", LANG="C.UTF-8", HOME=str(work), TMPDIR=str(work),
               XDG_RUNTIME_DIR=str(run), XDG_SESSION_TYPE="x11", XDG_CURRENT_DESKTOP="GNOME",
               NO_AT_BRIDGE="1", GSETTINGS_BACKEND="keyfile", LIBGL_ALWAYS_SOFTWARE="1",
               __EGL_VENDOR_LIBRARY_FILENAMES="/usr/share/glvnd/egl_vendor.d/50_mesa.json")
    return subprocess.run(["/usr/bin/xvfb-run", "-a", "-s", "-screen 0 1600x960x24 -nolisten tcp",
        "/usr/bin/dbus-run-session", "--", "/bin/bash", "-eu", "-c", """
        [[ $XAUTHORITY = "$HOME"/xvfb-run.*/Xauthority && $DISPLAY =~ ^:[0-9]+$ ]] || exit 99
        gsettings set org.gnome.mutter dynamic-workspaces false
        gsettings set org.gnome.desktop.wm.preferences num-workspaces 4
        mutter --x11 --sm-disable &
        wm=$!
        trap 'kill "$wm" 2>/dev/null || true' EXIT
        for i in {1..100}; do
            if wmctrl -m 2>/dev/null | grep -qi mutter; then break; fi
            sleep .05
        done
        wmctrl -m | grep -qi mutter
        TEST_SWITCH_WINDOWS=1 python3 -IB "$1"
        """, "mabel-windows", HERE / "test-mabel-apps.py"], env=env, timeout=45).returncode


def composer(work, scene=False):
    electron = Path(os.environ.get("SKYDIVE_TEST_ELECTRON") or HERE.parents[2] / "node_modules/electron/dist/electron")
    if not electron.is_absolute() or not electron.is_file():
        raise SystemExit("Set SKYDIVE_TEST_ELECTRON to the absolute path of a trusted Electron executable.")
    run = work / "run"
    run.mkdir(mode=0o700)
    env = dict(PATH="/usr/bin:/bin", LANG="C.UTF-8", HOME=str(work),
               TMPDIR=str(work), XDG_RUNTIME_DIR=str(run))
    helper = Path("/opt/google/chrome/chrome-sandbox")
    if helper.is_file() and helper.stat().st_uid == 0 and helper.stat().st_mode & 0o4000:
        env["CHROME_DEVEL_SANDBOX"] = str(helper)
    node = shutil.which("node")
    if not node:
        raise SystemExit("The app restart test needs Node.js.")
    env["SKYDIVE_TEST_DIR"] = str(work)
    if os.environ.get("COMPOSER_PREVIEW"):
        env["COMPOSER_PREVIEW"] = os.environ["COMPOSER_PREVIEW"]
    commands = [[electron, HERE / "verify-composer.cjs"],
                [node, HERE / "verify-app-restart.mjs", electron]]
    if scene:
        root = Path(os.environ.get("SKYDIVE_DEV_ROOT", HERE.parents[2] / "assets"))
        artwork = (root / "mabel/scene").resolve(strict=True)
        (work / "mabel").mkdir()
        (work / "mabel/scene").symlink_to(artwork)
        home = work / "home"
        home.mkdir(mode=0o700)
        env.update(HOME=str(home), TMPDIR=str(home))
        commands = [[electron, HERE / "verify-mabel-home.cjs"]]
    for command in commands:
        result = subprocess.run(["/usr/bin/xvfb-run", "-a", "-s", "-screen 0 1600x1000x24 -nolisten tcp",
                                 "/usr/bin/dbus-run-session", "--", *command], env=env, timeout=45)
        if result.returncode:
            return result.returncode
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ram", action="store_true", help="use /dev/shm for short-lived media builds")
    parser.add_argument("action", choices=("composer", "mabel", "windows", "video", "run"))
    parser.add_argument("args", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if bool(args.args) != (args.action == "run"):
        parser.error("Only run takes a command")
    # The caller never supplies a directory to clean. Only an exclusively
    # created child is disposable, including when an inner command fails.
    parent = "/dev/shm" if args.ram else None
    with tempfile.TemporaryDirectory(prefix="skydive-test-", dir=parent) as folder:
        work = Path(folder).resolve()
        if args.action == "windows":
            return windows(work)
        if args.action in ("composer", "mabel"):
            return composer(work, scene=args.action == "mabel")
        if args.action == "video":
            for action in ("fetch", "build", "test", "transport", "av", "playback", "session"):
                result = subprocess.run([HERE / "run-native-video", action, work])
                if result.returncode:
                    return result.returncode
            return 0
        env = dict(os.environ, TMPDIR=str(work), SKYDIVE_TEST_DIR=str(work))
        return subprocess.run(args.args, env=env).returncode


if __name__ == "__main__":
    raise SystemExit(main())
