"""Test the actual bootstrap against synthetic local inputs only."""
import hashlib
import json
import os
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
up = runpy.run_path(str(HERE / 'upstream.py'))
boot = runpy.run_path(str(HERE.parent / 'packaging/bootstrap.py'))


class PinnedDesktop(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.stage = Path(temp.name).resolve()

    def test_one_source(self):
        self.assertEqual(up['URL'], 'https://persistent.oaistatic.com/codex-app-prod/linux/deb/'
                         'pool/main/c/chatgpt/chatgpt_26.1215.40051_amd64.deb')
        self.assertEqual(up['PIN']['size'], 538438054)
        self.assertEqual(up['PIN']['sha256'],
                         '8b754c36beda7e79bc8deeee2a81e674c7d23062a350019966ba76fbac1a68f5')
        self.assertEqual(set(up['PIN']['files']),
                         {'resources/node', 'ChatGPT', 'resources/app.asar', 'resources/webview.asar'})

    def test_incomplete_or_substituted_package_never_reaches_extractor(self):
        def corrupt(args, **kwargs):
            self.assertEqual(args[0], '/usr/bin/curl')
            self.assertEqual(args[-1], up['URL'])
            self.assertIn('--proto-redir', args)
            Path(args[args.index('--output') + 1]).write_bytes(b'fake')

        for size, message in ((5, 'Incomplete'), (4, 'SHA-256')):
            with patch.dict(up['PIN'], size=size), patch('subprocess.run', side_effect=corrupt) as run, \
                    patch('subprocess.check_output') as parse, patch('os.access', return_value=True), \
                    patch('platform.machine', return_value='x86_64'), \
                    patch.dict(os.environ, CONDUX_SKYDIVE_DEB='other.deb', CONDUX_NATIVE_LINUX_APP_ROOT='/other'):
                with self.assertRaisesRegex(RuntimeError, message):
                    up['extract'](self.stage)
                self.assertEqual(run.call_count, 1)
                parse.assert_not_called()
                self.assertEqual(list(self.stage.iterdir()), [])

    def test_wrong_name_version_or_architecture(self):
        fields = ['chatgpt', up['PACKAGE']['version'], 'amd64']
        for i in range(3):
            fake = fields.copy()
            fake[i] = 'unexpected'
            with patch('subprocess.check_output', side_effect=fake), self.assertRaises(RuntimeError):
                up['verify_identity']('fixture.deb')

    def test_extracted_files_and_metadata(self):
        resources = self.stage / 'resources'
        resources.mkdir()
        (resources / 'app.asar.unpacked').mkdir()
        metadata = resources / 'linux-package-metadata.json'
        metadata.write_text(json.dumps(up['PACKAGE']))
        hashes = {}
        for name in up['PIN']['files']:
            path = self.stage / name
            path.write_bytes(name.encode())
            path.chmod(0o700)
            hashes[name] = hashlib.sha256(name.encode()).hexdigest()
        with patch.dict(up['PIN'], files=hashes):
            up['verify_extracted'](self.stage)
            metadata.write_text('{"version":"wrong"}')
            with self.assertRaisesRegex(RuntimeError, 'version'):
                up['verify_extracted'](self.stage)
            node = resources / 'node'
            node.rename(resources / 'other')
            node.symlink_to('other')
            with self.assertRaisesRegex(RuntimeError, 'linked'):
                up['verify_extracted'](self.stage)

    def test_unrelated_installation_and_failed_prepare_are_preserved(self):
        apps = self.stage / 'app'
        with patch.dict(boot['prepare'].__globals__, ROOT=self.stage, APPS=apps), \
                patch('shutil.disk_usage') as usage:
            usage.return_value.free = 4 * 1024**3
            def fail(stage):
                (stage / 'runtime').mkdir()
                raise RuntimeError('fixture error')
            with self.assertRaisesRegex(RuntimeError, 'fixture error'):
                boot['prepare']({'extract': fail}, False)
            self.assertEqual(list(self.stage.iterdir()), [])
            apps.mkdir()
            (apps / 'keep').write_bytes(b'untouched')
            with self.assertRaisesRegex(RuntimeError, 'already installed'):
                boot['prepare']({'extract': fail}, False)
            self.assertEqual((apps / 'keep').read_bytes(), b'untouched')

    def test_ubuntu_fallback_is_scoped(self):
        for distro, version, supported in [('ubuntu', '24.04', True), ('ubuntu', '22.04', False),
                                            ('debian', '13', False)]:
            with patch('platform.freedesktop_os_release', return_value=dict(ID=distro, VERSION_ID=version)), \
                    patch('platform.machine', return_value='x86_64'):
                self.assertEqual(up['supports_private_ice'](), supported)


if __name__ == '__main__':
    unittest.main()
