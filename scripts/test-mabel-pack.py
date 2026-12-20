"""Offline asset, opt-in and failure checks for the optional speech setup."""
import json
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch
import wave

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'assets/mabel'
pack = runpy.run_path(str(ROOT / 'scripts/mabel-pack.py'))
scan = runpy.run_path(str(ROOT / 'scripts/check-source.py'))['issues']
installer = runpy.run_path(str(ROOT / 'packaging/setup-voice.py'))


class MabelTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.target = self.root / 'mabel'

    def test_only_the_pinned_assets_are_accepted(self):
        pack['check_pack'](SOURCE)
        for name in pack['FILES']:
            path = Path('assets/mabel') / name
            body = (ROOT / path).read_bytes()
            self.assertFalse(list(scan(path, body)))
            self.assertTrue(list(scan(path, body[:-1]+bytes([body[-1] ^ 1]))))
            self.assertTrue(list(scan(Path('other') / path.name, b'\0')))
        for name in ('other.pcm','last-greeting','model.q8.gguf','profile.json','scene/copied.png'):
            self.assertTrue(list(scan(Path('assets/mabel') / name, b'{}')))

    def test_pack_structure_and_audio(self):
        pack['stage_pack'](SOURCE, self.target)
        config = json.loads((self.target/'voice.json').read_text())
        self.assertEqual(set(config), {'clips','ptts'})
        self.assertEqual(set(config['clips'].values()), {p.name for p in self.target.glob('*.pcm')})
        self.assertEqual(len(config['clips']), 17)
        self.assertEqual(len(list(self.target.glob('welcome-*.pcm'))), 5)
        for path in self.target.glob('*.pcm'):
            data = path.read_bytes()
            self.assertTrue(len(data) % 2 == 0 and any(data) and len(data) <= 24000*2*30)
        with wave.open(str(self.target / 'reference.wav')) as w:
            self.assertEqual((w.getnchannels(), w.getsampwidth(), w.getframerate()), (1,2,24000))
        raw = (self.target / 'voice.safetensors').read_bytes()
        size = int.from_bytes(raw[:8], 'little')
        header = json.loads(raw[8:8+size])
        self.assertEqual(header['speaker_wavs']['shape'], [1,512,125])
        self.assertEqual(header['speaker_wavs']['data_offsets'], [0,len(raw)-8-size])

    def test_removed_extra_and_linked_files_rejected(self):
        pack['stage_pack'](SOURCE, self.target)
        extra = self.target/'user.wav'
        extra.write_bytes(b'private')
        with self.assertRaises(ValueError):
            pack['check_pack'](self.target)
        extra.unlink()
        p = self.target/'reference.wav'
        p.unlink()
        with self.assertRaises(ValueError):
            pack['check_pack'](self.target)
        p.symlink_to(SOURCE/'reference.wav')
        with self.assertRaises(ValueError):
            pack['check_pack'](self.target)

    def test_preserve_custom_voice(self):
        self.target.mkdir()
        custom = self.target/'voice.json'
        custom.write_bytes(b'custom')
        install = installer['install']
        with patch('os.access',return_value=True), patch('subprocess.run') as probe, \
             patch('runpy.run_path',return_value=pack), self.assertRaisesRegex(RuntimeError,'custom Mabel'):
            probe.return_value.returncode = 0
            install(self.root, ROOT, {})
        self.assertEqual(custom.read_bytes(),b'custom')
        self.assertFalse((self.target/installer['MARKER']).exists())

    def test_failed_download_cannot_activate_voice(self):
        install = installer['install']
        def fail(*args):
            raise RuntimeError('download interrupted')
        with patch('os.access',return_value=True), patch('subprocess.run') as probe, \
             patch('runpy.run_path',return_value=pack), patch('shutil.disk_usage') as disk, \
             self.assertRaisesRegex(RuntimeError,'download interrupted'):
            probe.return_value.returncode = 0
            disk.return_value.free = 512*1024**2
            install(self.root, ROOT, {'download':fail})
        self.assertEqual(list(self.root.iterdir()),[])

    def test_voice_worker_failure_disallows_activation(self):
        for output in [b'', b'ready\nend\n', b'ready\n+AAAAAA==\nend\n', b'ready\n+YWJjZA==\nerror\n']:
            with patch('subprocess.run') as worker, self.assertRaises(RuntimeError):
                worker.return_value.returncode = 0
                worker.return_value.stdout = output
                installer['check_speech'](ROOT, self.target, self.root)


if __name__ == '__main__':
    unittest.main()
