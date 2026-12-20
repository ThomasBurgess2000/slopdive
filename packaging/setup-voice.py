"""Opt-in, user-local Mabel setup. No pip, system installs or account access."""
from pathlib import Path
import json
import os
import platform
import runpy
import shutil
import subprocess
import tempfile
import zipfile

WHEEL = (
    'https://files.pythonhosted.org/packages/5b/f1/aa0b74d2e2f284616e44c2649db8ee25ab6403171422ee464b470d83acf3/ptts-0.10.0-cp39-abi3-manylinux2014_x86_64.manylinux_2_17_x86_64.whl',
    9195336, '1466c6084034ab72069672575380a07423bbf97cac9766b1a00b3a8213d6fe2e')
MODEL = 'https://huggingface.co/gradium/phonon-31m-en/resolve/92741c5b07d085ff840e26fea8ce43110b87852f/'
FILES = {
    'config.json': (4634, 'b5d0f88353638370d94035b7d73d7d6577c0554d78f8d7ecfd40490aae39ae85'),
    'tokenizer.json': (277967, '691a00068fa7b989f2f3e5ae5daa2d1a5bb319f2d5360deafcfb19a8bb6e7936'),
    'default-voice.safetensors': (256136, 'dc537478eaadc1a5257fcda2e3501ab81e14c111a5d95a5838f350db2afd0f1a'),
    'model.q8.gguf': (64512352, 'a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae'),
}
MARKER = '.slopdive-voice-v1'


def check_files(folder, pack, verify):
    for name, (size, sha) in pack['FILES'].items():
        verify(folder / name, sha, size)
    for name, (size, sha) in FILES.items():
        verify(folder / 'phonon' / name, sha, size)
    config = json.loads((folder / 'voice.json').read_text())
    for name, sha in config['ptts'].items():
        verify(folder / 'lib/ptts' / name, sha)


def check_speech(bundle, folder, scratch):
    # Run the same worker as a live reply and check for a complete sequence
    # of non-silent PCM blocks. No audio device is opened.
    result = subprocess.run(
        ['/usr/bin/python3', '-IBu', bundle / 'helpers/mabel-speech.py', folder],
        env=dict(HOME=str(scratch), PATH='/usr/bin:/bin', LANG='C.UTF-8', OPENBLAS_NUM_THREADS='1'),
        input=b'"Ready to go."\n', capture_output=True, timeout=50)
    lines = result.stdout.splitlines()
    if (result.returncode or len(lines) < 3 or lines[0] != b'ready' or lines[-1] != b'end' or
            not all(line.startswith(b'+') for line in lines[1:-1])):
        raise RuntimeError('Phonon could not synthesize speech. Check the CPU and python3-numpy.')
    import base64
    pcm = b''.join(base64.b64decode(line[1:], validate=True) for line in lines[1:-1])
    if len(pcm) % 2 or not any(pcm):
        raise RuntimeError('Phonon returned invalid audio.')


def install(root, bundle, upstream):
    if platform.machine() != 'x86_64' or platform.system() != 'Linux':
        raise RuntimeError('The packaged Phonon runtime requires Linux x86-64.')
    if not os.access('/usr/bin/paplay', os.X_OK):
        raise RuntimeError('Missing paplay. Install pulseaudio-utils or your distro equivalent.')
    if subprocess.run(['/usr/bin/python3', '-IB', '-c', 'import numpy'],
                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
        raise RuntimeError('Install python3-numpy for the system Python first.')
    pack = runpy.run_path(str(bundle / 'tools/mabel-pack.py'))
    source = bundle / 'assets/mabel'
    pack['check_pack'](source)
    target = root / 'mabel'
    exists = os.path.lexists(target)
    if exists and (target.is_symlink() or not target.is_dir() or target.stat().st_mode & 0o077
                   or target.stat().st_uid != os.getuid() or not (target / MARKER).is_file()):
        raise RuntimeError('Found an existing custom Mabel folder. Left it unchanged.')
    with tempfile.TemporaryDirectory(dir=root, prefix='.voice-') as tmp:
        stage = Path(tmp)
        folder = target if exists else stage / 'mabel'
        if not exists:
            if shutil.disk_usage(root).free < 128 * 1024**2:
                raise RuntimeError('Allow 128 MiB for voice setup.')
            print('Installing the local Phonon engine and English model (~74 MB)…', flush=True)
            pack['stage_pack'](source, folder)
            wheel = stage / 'ptts.whl'
            url, size, sha = WHEEL
            upstream['download'](url, wheel, size, sha)
            lib = folder / 'lib/ptts'
            lib.mkdir(parents=True)
            with zipfile.ZipFile(wheel) as archive:
                for name in ('__init__.py', '_ptts.abi3.so'):
                    (lib / name).write_bytes(archive.read('ptts/' + name))
                for name in ('LICENSE-APACHE', 'LICENSE-MIT'):
                    (lib / name).write_bytes(archive.read('ptts-0.10.0.dist-info/licenses/' + name))
            model = folder / 'phonon'
            model.mkdir()
            for name, (size, sha) in FILES.items():
                upstream['download'](MODEL + name, model / name, size, sha)
        check_files(folder, pack, upstream['verify_file'])
        check_speech(bundle, folder, stage)
        if not exists:
            (folder / MARKER).touch(mode=0o600, exist_ok=False)
            if os.path.lexists(target):
                raise RuntimeError('Mabel folder changed during setup. Nothing replaced.')
            folder.rename(target)
    print('Mabel voice verified. Open Slopdive and select the third button beside the keyboard and waveform.')
    print('If you previously set showMabelButton to false, set it to true to show the button.')
