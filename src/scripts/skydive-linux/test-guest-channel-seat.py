#!/usr/bin/python3 -IB
"""Offline composition only. Never boot an image or contact a guest."""
import hashlib
import mmap
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest

source = Path(__file__).with_name("guest-channel-seat.py")
seat = runpy.run_path(str(source))
revision = "a08f43ff62c1bc058ccb99db1eee64c10fe3de27"
manifest = "99768d5a692ee07e4f2c5d64170dd0aabaa2207bd6e20349ff99bf006fd6fcc1"
inputs = None


class Checks(unittest.TestCase):
    def test_init_and_desktop_require_exact_opt_in_and_revision(self):
        valid = list(seat["target_tokens"](revision))
        cases = [(valid, True), (["quiet", *reversed(valid)], True), ([], False)]
        for token in valid:
            other = [v for v in valid if v != token]
            cases.extend([(other, False), (valid + [token], False),
                          (valid + [token + "=0"], False), (other + [token + "=0"], False),
                          (other + ["x" + token], False)])
        for boot, expected in cases:
            self.assertEqual(seat["target_boot"](boot, revision), expected)
            run = subprocess.run(["/usr/bin/awk", seat["install_condition"](revision)],
                                 input=" ".join(boot) + "\n", text=True)
            self.assertEqual(run.returncode, int(not expected))
        with self.assertRaises(ValueError):
            seat["install_condition"]("not-a-target")

    def test_fail_closed_on_wrong_or_missing_input(self):
        with tempfile.TemporaryDirectory() as d:
            folder = Path(d)
            wrong = folder / "unexpected"
            wrong.write_bytes(b"not a kit")
            link = folder / "link"
            link.symlink_to(wrong)
            for _, digest in seat["FILES"].values():
                with self.assertRaises(ValueError):
                    seat["checked"](wrong, digest)
            with self.assertRaises(ValueError):
                seat["checked"](link, hashlib.sha256(wrong.read_bytes()).hexdigest())
            with self.assertRaises(ValueError):
                seat["compose"](b"", b"", revision, manifest)
            for args in ([], ["--check-only"], ["--media-kit", str(folder), "--check-only"],
                         ["--media-kit", str(folder), "--revision", revision, "--manifest", manifest]):
                proc = subprocess.run([sys.executable, "-IB", source, wrong, folder, *args],
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                self.assertEqual(proc.returncode, 2)
                self.assertEqual(proc.stdout, b"")

    def test_newc_members_have_no_hard_links_and_end_exactly_once(self):
        member = seat["member"]
        data = member("init", 2, b"abc", 0o755) + member("TRAILER!!!", 0, b"", 0)
        records = list(seat["records"](data))
        self.assertEqual([r[0] for r in records], ["init", "TRAILER!!!"])
        self.assertEqual(int(data[38:46], 16), 1)
        self.assertEqual(data[slice(*records[0][3:])], b"abc")
        for bad in [data[:-1], data + b"extra", data[1:]]:
            with self.assertRaises(ValueError):
                list(seat["records"](bad))

    def test_managed_calculator_boot_composition(self):
        if inputs is None or len(inputs) != 4:
            self.skipTest("Supply media seat, agent payloads, matching extracted kit and calculator packages")
        original, payload, kit, calculator = inputs
        rev = (kit / "REVISION").read_text().strip()
        pin = hashlib.sha256((kit / "SHA256SUMS").read_bytes()).hexdigest()
        with tempfile.TemporaryDirectory() as folder:
            dest = Path(folder, "combined.cpio")
            seat["build_media"](original, payload, dest, kit, rev, pin, calculator)
            def member(name):
                return subprocess.check_output(["cpio", "--quiet", "-F", dest, "-i", "--to-stdout", name])
            desktop = member("desktop.py")
            self.assertIn(b"skydive-chooser-bus", desktop)
            self.assertIn(b"skydive_wait_clips", desktop)
            self.assertIn(b"[str(binary), '--replace']", desktop)
            self.assertIn(b"GetConnectionUnixUser", desktop)
            self.assertIn(b"== proc.pid:", desktop)
            self.assertIn(b"def portal_api(", desktop)
            self.assertIn(b"settings-only", desktop)
            self.assertIn(b"registry=True", desktop)
            self.assertIn(b"skydive-calculator", member("init"))
            self.assertTrue(member("calculator-layer/usr/libexec/at-spi2-registryd").startswith(b"\x7fELF"))
            self.assertNotIn(b".wav", subprocess.check_output(["cpio", "--quiet", "-F", dest, "-it"]))

    def test_pinned_private_boot_composition(self):
        if inputs is None or len(inputs) != 3:
            self.skipTest("Supply original media seat, verified public payload and read-back kit")
        original, payload, kit = inputs
        build = seat["build_media"]
        with tempfile.TemporaryDirectory() as d:
            dest = Path(d, "managed.cpio")
            for rev, pin in (("0"*40, manifest), (revision, "0"*64)):
                with self.assertRaises(ValueError):
                    build(original, payload, dest, kit, rev, pin)
                self.assertFalse(dest.exists())
            digest = build(original, payload, dest, kit, revision, manifest)
            self.assertEqual(dest.stat().st_mode & 0o777, 0o400)
            with self.assertRaises(ValueError):
                build(original, payload, dest, kit, revision, manifest)
            def inspect(path):
                with path.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as data:
                    records = list(seat["records"](data))
                    hashes = {n: hashlib.sha256(memoryview(data)[s:e]).digest()
                              for n, s, e, _, _ in records if n != "TRAILER!!!"}
                    changed = {n: data[a:b].decode() for n, _, _, a, b in records if n in ("desktop.py", "init")}
                    return hashes, changed, hashlib.sha256(data).hexdigest()
            base, before, base_hash = inspect(original)
            result, after, result_hash = inspect(dest)
            self.assertEqual(base_hash, seat["MEDIA_SEAT"])
            self.assertEqual(result_hash, digest)
            self.assertEqual(digest, "8d9d85287c7ce1733a2cbcdcdf694b8dd355c0f29d9c5e8b1a147762ba16a1bc")
            self.assertEqual(len(result), 544)
            self.assertEqual(set(result) - set(base), set(seat["FILES"]))
            self.assertEqual({name for name in base if base[name] != result[name]}, {"init", "desktop.py"})
            for name in after:
                self.assertNotIn("guest-qga", before[name])
                self.assertIn("guest-qga", after[name])
            init = after["init"]
            self.assertEqual(init.count('OWNER="1000", MODE="0600"'), 1)
            self.assertEqual(init.count('ATTR{name}=="' + seat["PORT"] + '"'), 1)
            self.assertLess(init.index("/run/skydive-media.pending"), init.index("/run/guest-qga"))
            chapter = after["desktop.py"]
            self.assertIn(manifest, chapter)
            self.assertIn(revision, chapter)
            self.assertIn("os.getuid() != 1000", chapter)
            self.assertIn("'--no-new-privs'", chapter)
            self.assertEqual(chapter.count(seat["ALLOWED"]), 1)
            self.assertLess(chapter.index("GNOME_SEAT compositor ready"), chapter.index("channel = sp.Popen"))
            self.assertLess(chapter.index("channel = sp.Popen"), chapter.index("def start_portals"))
            self.assertIn("start_portals(bus, name_on, children, Gio, GLib)", chapter)
            self.assertIn("children.append(channel)", chapter)
            self.assertIn("for p in reversed(children)", chapter)
            print("PASS 539 unchanged records, two guarded startup edits, three pinned files, no launch")


if __name__ == "__main__":
    if len(sys.argv) in (4, 5):
        inputs = tuple(map(Path, sys.argv[1:]))
        del sys.argv[1:]
    unittest.main()
