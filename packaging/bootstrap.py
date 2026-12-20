"""Prepare and launch the user-owned preview without a system Codex or Node."""
import fcntl
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

TOOLS = Path(__file__).resolve().parent
BUNDLE = TOOLS.parent
ROOT = Path.home().resolve() / '.slopdive-preview'
APPS = ROOT / 'app'
MARKER = 'slopdive-preview/v1\n'


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def check_kit():
    # The shell checked every digest. Reject extra files and links as well.
    listed = {line[66:] for line in (BUNDLE / 'SHA256SUMS').read_text().splitlines()}
    for file in BUNDLE.rglob('*'):
        require(not file.is_symlink(), 'Unexpected link in the preview kit')
        if file.is_dir() or file == BUNDLE / 'SHA256SUMS':
            continue
        name = file.relative_to(BUNDLE).as_posix()
        require(file.is_file() and name in listed, 'Unexpected file in the preview kit')
        listed.remove(name)
    require(not listed, 'Incomplete preview kit')


def private(path):
    info = path.lstat()
    require(path.is_dir() and path.resolve() == path and info.st_uid == os.getuid()
            and not info.st_mode & 0o077, 'Expected a private, user-owned preview directory')


def own_root(create):
    owner = ROOT / 'owner'
    if not os.path.lexists(ROOT):
        if not create:
            return False
        ROOT.mkdir(mode=0o700)
        with owner.open('x') as out:
            out.write(MARKER)
    private(ROOT)
    require(owner.is_file() and not owner.is_symlink() and owner.read_text() == MARKER,
            'Unrelated directory at the preview location')
    if os.path.lexists(ROOT / 'profile'):
        private(ROOT / 'profile')
    return True


def media(upstream):
    with TemporaryDirectory(prefix='slopdive-check-') as temp:
        env = dict(HOME=temp, PATH='/usr/bin:/bin', LANG='C.UTF-8', GST_REGISTRY='/dev/null',
                   GST_REGISTRY_FORK='no', OPENBLAS_NUM_THREADS='1')
        probe = subprocess.run(['/usr/bin/python3', '-IB', 'native-check.py', '--preflight'],
                               cwd=BUNDLE / 'helpers', env=env, timeout=30, capture_output=True, text=True)
        if probe.returncode:
            reason = (probe.stderr.strip() or 'Media check failed').splitlines()[-1]
            raise RuntimeError(reason + '. See the dependency list in README.md.')
        filters = subprocess.check_output(['/usr/bin/ffmpeg', '-hide_banner', '-filters'],
                                          env=env, timeout=20, text=True)
        require(re.search(r'\bflite\b', filters), 'Missing FFmpeg flite filter')
        needs_ice = 'needs-ice' in probe.stdout.splitlines()
        if needs_ice:
            require(upstream['supports_private_ice'](), 'Install your distribution’s GStreamer ICE plugin.')
            print('Prepare will fetch the verified Ubuntu 24.04 ICE plugin privately.')
        return needs_ice


def prepare(upstream, needs_ice):
    require(not os.path.lexists(APPS), 'Preview already installed. Use doctor, run or remove.')
    require(shutil.disk_usage(ROOT).free >= 3 * 1024**3, 'Allow 3 GiB free for preparation.')
    with TemporaryDirectory(dir=ROOT, prefix='.stage-') as folder:
        stage = Path(folder)
        candidate = stage / 'candidate'
        candidate.mkdir(mode=0o700)
        if needs_ice:
            upstream['private_ice'](stage)
        runtime = upstream['extract'](candidate)
        # extract verified the bundled Node executable. Patch and verify before
        # publishing a single directory. Failed runs leave no partial app.
        subprocess.run([runtime / 'resources/node', TOOLS / 'preview.mjs', 'prepare', stage], check=True)
        require(not os.path.lexists(APPS), 'Preview location changed during preparation')
        (stage / 'verified').rename(APPS)
    print('Ready. Use ./slopdive run for a normal online launch.')


def main(command):
    require(os.getuid() != 0, 'Run as your desktop user.')
    require(command in ('check', 'prepare', 'doctor', 'run', 'smoke', 'remove', 'setup-voice'), 'Use ./slopdive help')
    check_kit()
    upstream = runpy.run_path(str(TOOLS / 'upstream.py'))
    if command in ('check', 'prepare'):
        upstream['prerequisites']()
        print('Pinned Codex', upstream['PACKAGE']['version'], '· Linux amd64')
        needs_ice = media(upstream)
        if command == 'check':
            own_root(False)
            print('Media preflight passed. No downloads or sign-in.')
            if os.getenv('XDG_SESSION_TYPE') == 'wayland':
                if os.getenv('XDG_CURRENT_DESKTOP') == 'KDE' and os.getenv('DISPLAY'):
                    print('Experimental KDE Wayland mode requires XWayland and KScreen.')
                else:
                    print('Use X11 or KDE Wayland with XWayland.')
            elif not os.getenv('DISPLAY'):
                print('Use a graphical desktop session.')
            if shutil.disk_usage(ROOT.parent).free < 3 * 1024**3:
                print('Preparation needs 3 GiB free in your home directory.')
            return
    if not own_root(command in ('prepare','setup-voice')) or (command not in ('prepare','setup-voice') and not os.path.lexists(APPS)):
        if command == 'remove':
            print('No installed preview app.')
            return
        raise RuntimeError('Run ./slopdive prepare first.')
    lock = os.open(ROOT, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('A preview operation is already running. Quit the preview first.')
        if command == 'setup-voice':
            setup = runpy.run_path(str(TOOLS / 'setup-voice.py'))
            return setup['install'](ROOT, BUNDLE, upstream)
        if command == 'prepare':
            return prepare(upstream, needs_ice)
        private(APPS)
        entries = list(APPS.iterdir())
        require(len(entries) == 1 and re.fullmatch('[0-9a-f]{64}', entries[0].name),
                'Unexpected preview folder')
        private(entries[0])
        node = entries[0] / 'runtime/resources/node'
        upstream['verify_file'](node, upstream['PIN']['files']['resources/node'])
        # Preserve the operation lock for the lifetime of the launched app.
        os.set_inheritable(lock, True)
        os.execv(node, [str(node), str(TOOLS / 'preview.mjs'), command])
    finally:
        os.close(lock)


if __name__ == '__main__':
    try:
        main(sys.argv[1])
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        sys.exit('Slopdive: ' + str(exc))
