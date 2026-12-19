"""The preview and developer build share this exact desktop input.

The size and SHA-256 come from OpenAI's signed stable amd64 index (2026-12-18).
Never consult the host package manager or accept an alternative desktop source.
"""
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
from tempfile import TemporaryDirectory

PIN = json.loads(Path(__file__).with_name('upstream.json').read_text())
PACKAGE = PIN['package']
URL = PIN['repository'] + '{name}_{version}_{architecture}.deb'.format(**PACKAGE)
ICE_URL = ('https://archive.ubuntu.com/ubuntu/pool/universe/libn/libnice/'
           'gstreamer1.0-nice_0.1.21-2build3_amd64.deb')
ICE_SHA = 'bb0db77e4e70372d3b0a9e1dd8c2bb7095ac765e5b3af3569fd7f73ec4f31065'
ICE_PLUGIN = '46714fa16066feca125028908b481c5234ba64897eb649f553d24503247dc400'


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def verify_file(path, expected, size=None):
    require(path.is_file() and path.resolve() == path and path.stat().st_nlink == 1,
            'Missing or linked file ' + path.name)
    if size is not None:
        require(path.stat().st_size == size, 'Incomplete download of ' + path.name)
    with path.open('rb') as data:
        digest = hashlib.file_digest(data, 'sha256').hexdigest()
    require(digest == expected, 'SHA-256 mismatch for ' + path.name)


def download(url, target, size, sha):
    subprocess.run(['/usr/bin/curl', '-q', '--fail', '--show-error', '--silent', '--location',
                    '--proto', '=https', '--proto-redir', '=https', '--retry', '2',
                    '--connect-timeout', '20', '--max-time', '480', '--max-filesize', str(size),
                    '--output', target, url], check=True, timeout=600)
    verify_file(target, sha, size)


def prerequisites():
    require(platform.system() == 'Linux' and platform.machine() == 'x86_64', 'Expected Linux x86-64')
    require(sys.version_info >= (3, 11), 'Use Python 3.11 or later')
    for tool in ('curl', 'dpkg-deb'):
        require(os.access('/usr/bin/' + tool, os.X_OK), 'Missing ' + tool + '. See README.md.')


def verify_identity(deb):
    for field, key in [('Package', 'name'), ('Version', 'version'), ('Architecture', 'architecture')]:
        actual = subprocess.check_output(['/usr/bin/dpkg-deb', '-f', deb, field], text=True, timeout=15)
        require(actual.strip() == PACKAGE[key], 'Unexpected desktop package ' + field)


def verify_extracted(app):
    for name, sha in PIN['files'].items():
        verify_file(app / name, sha)
    for name in ('ChatGPT', 'resources/node'):
        require(os.access(app / name, os.X_OK), 'Expected an executable ' + name)
    require((app / 'resources/app.asar.unpacked').is_dir(), 'Missing unpacked resources')
    metadata = json.loads((app / 'resources/linux-package-metadata.json').read_text())
    require(metadata.get('version') == PACKAGE['version'], 'Unexpected extracted desktop version')


def extract(stage):
    prerequisites()
    stage = stage.resolve(strict=True)
    runtime = stage / 'runtime'
    require(not os.path.lexists(runtime), 'Refusing to replace an existing runtime')
    with TemporaryDirectory(dir=stage, prefix='.upstream-') as folder:
        deb, extracted = Path(folder) / 'desktop.deb', Path(folder) / 'data'
        print(f"Downloading Codex {PACKAGE['version']} from OpenAI ({PIN['size']/1e6:.0f} MB)…", flush=True)
        download(URL, deb, PIN['size'], PIN['sha256'])
        verify_identity(deb)
        print('Verified the package. Extracting into private storage…', flush=True)
        # Data only. No maintainer scripts, root access or package registration.
        subprocess.run(['/usr/bin/dpkg-deb', '-x', deb, extracted], check=True, timeout=300)
        app = extracted / 'usr/lib/chatgpt'
        verify_extracted(app)
        app.rename(runtime)
    return runtime


def supports_private_ice():
    try:
        release = platform.freedesktop_os_release()
    except OSError:
        return False
    return (release.get('ID'), release.get('VERSION_ID'), platform.machine()) == (
        'ubuntu', '24.04', 'x86_64')


def private_ice(stage):
    require(supports_private_ice(), 'Install the native GStreamer ICE plugin for this distribution.')
    with TemporaryDirectory(dir=stage, prefix='.ice-') as folder:
        deb, extracted = Path(folder) / 'nice.deb', Path(folder) / 'data'
        print('Fetching the pinned Ubuntu 24.04 GStreamer ICE plugin for this app only…', flush=True)
        download(ICE_URL, deb, 19466, ICE_SHA)
        subprocess.run(['/usr/bin/dpkg-deb', '-x', deb, extracted], check=True, timeout=30)
        plugin = extracted / 'usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstnice.so'
        verify_file(plugin, ICE_PLUGIN)
        with (stage / 'libgstnice.so').open('xb') as out:
            out.write(plugin.read_bytes())


if __name__ == '__main__':
    try:
        require(os.getuid() != 0, 'Run as an ordinary user.')
        action, folder = sys.argv[1:]
        {'desktop': extract, 'ice': private_ice}[action](Path(folder).resolve(strict=True))
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        sys.exit('Slopdive: ' + str(exc))
