#!/usr/bin/python3 -IB
"""Stage a committed app update for the private persistent VM.

Build a separate developer copy of our own launcher. The installed app, boot
kit, profile mounts, account checks, portal and ordinary launcher stay intact.
The command never stops a process, changes focus or starts a session.
"""
from pathlib import Path
import argparse
import base64
import hashlib
import json
import re
import runpy
import subprocess

HERE = Path(__file__).resolve().parent
BASE = "71176e4eda62bc48397b4df8756575e919a629e1"
VOICE_BASE = "c71e5b9ad7f3d165abae31ec90e12bdbe69afb64"
ROOT = Path("/opt/check/src/scripts/skydive-linux")
UPDATES = {"connection/admission.mts", "connection/outgoing.mts", "connection/linux-rtc.py", "connection/decoder.mts",
           "guest-desktop.py", "connection/session.mts",
           "launch-host.cjs", "browser-microphone.cjs", "live-voice.mts", "renderer-patch.mjs",
           "calculator-owner.cjs", "calculator-sandbox.py", "calculator-process.py", "calculator-surface.py", "manual-trial.mts",
           "connection/receiver.mts", "connection/owner.mts", "connection/native-peer.mjs",
           "connection/challenge.py", "guest-media.py", "launcher-ui.mjs", "portal-consent.py", "portal-request.py",
           "window-consent.cjs", "window-desktop.mts", "guest-consent.cjs", "launch-preflight.cjs"}


def digest(b):
    return hashlib.sha256(b).hexdigest()


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def once(text, before, after):
    require(text.count(before) == 1, "Unexpected build input")
    return text.replace(before, after)


def build(revision, kit, *, voice=False):
    base = VOICE_BASE if voice else BASE
    require(re.fullmatch("[0-9a-f]{40}", revision) and revision != BASE, "Expected full new source id")
    def source(rev, name):
        return subprocess.check_output(["git", "show", rev + ":src/scripts/skydive-linux/" + name], cwd=HERE)
    require((kit / "REVISION").read_text().strip() == revision, "Wrong staged revision")
    # The existing public kit remains the source of every unchanged file.
    # Only committed, allowlisted module changes cross the guest channel.
    prefix = "src/scripts/skydive-linux/"
    files, base_files = {}, {}
    for item in (kit / "SHA256SUMS").read_text().splitlines():
        h, name = item.split("  ", 1)
        if not name.startswith("src/scripts/"):
            continue
        require(".." not in name.split("/") and digest((kit / name).read_bytes()) == h, "Damaged kit")
        short = name.removeprefix(prefix)
        if short in UPDATES and (short == "guest-desktop.py" or digest(source(base, short)) != h):
            data = source(revision, short)
            require(digest(data) == h, "Uncommitted update")
            files[name] = data
        else:
            base_files[name] = h
    path = Path("/home/trial") / ("skydive-dev-" + revision)
    entry = path / prefix / "run-host.mjs"
    runner = source(base, "run-host.mjs").decode()
    guard = source(base, "disposable.cjs").decode()
    # Pin the developer entry to its own exact path and base. Never pose as
    # the boot launcher or enable alternate locations on the original.
    guard = once(guard, 'scriptURL !== "file:///opt/check/src/scripts/skydive-linux/run-host.mjs"',
                 'scriptURL !== "' + entry.as_uri() + '" || !persistent || ' +
                 'read("/opt/check/REVISION") !== "' + base + '"')
    mode = "--guest-voice" if voice else "--guest-persistent"
    runner = once(runner, 'const voiceGuest = values["guest-voice"];',
                  'assert.deepEqual(process.argv.slice(2), ["' + mode + '"]);\nconst voiceGuest = values["guest-voice"];')
    runner = once(runner, 'join(dir, "guest-portal.py"), "--check"',
                  '"' + str(ROOT / "guest-portal.py") + '", "--check"')
    seam = '    await stageConnection(destination, { nicePlugin });'
    # Never enable raw peer recording in a microphone build.
    if not voice:
        runner = once(runner, seam, seam + '\n    await writeFile(join(destination, "DEVELOPMENT_REVISION"), "' +
                      revision + '", {flag:"wx", mode:0o400});')
    require(digest(source(base,"run-host.mjs")) == base_files[prefix+"run-host.mjs"] and
            digest(source(base,"disposable.cjs")) == base_files[prefix+"disposable.cjs"], "Unsupported base runner")
    files[prefix+"run-host.mjs"] = runner.encode()
    files[prefix+"disposable.cjs"] = guard.encode()
    portal = files.get(prefix+"portal-consent.py",source(base,"portal-consent.py")).decode()
    portal = once(portal, 'HERE == Path("/opt/check/src/scripts/skydive-linux")',
                  'HERE == Path("' + str(entry.parent) + '")')
    portal = once(portal, 'str(HERE / "guest-portal.py")', '"' + str(ROOT / "guest-portal.py") + '"')
    files[prefix+"portal-consent.py"] = portal.encode()
    return {"root": str(path), "base": base, "revision": revision, "baseFiles": base_files,
            "files": {name: base64.b64encode(value).decode() for name,value in files.items()},
            "hashes": {name: digest(value) for name,value in files.items()}}


INSTALL = r"""
from pathlib import Path
import sys,os,stat,json,hashlib,base64,subprocess,tempfile
os.umask(0o077)
cfg=json.load(sys.stdin)
dest=Path(cfg["root"])
assert os.getuid()==1000 and dest==Path('/home/trial')/('skydive-dev-'+cfg['revision'])
assert Path('/opt/check/REVISION').read_text().strip()==cfg['base']
assert Path('/home/trial').resolve()==Path('/home/trial')
for name,h in cfg['baseFiles'].items():
 f=Path('/opt/check')/name
 assert f.is_file() and f.resolve()==f and f.is_relative_to('/opt/check')
 assert hashlib.sha256(f.read_bytes()).hexdigest()==h
def member(name):
 assert name.startswith("src/scripts/") and ".." not in name.split("/")
 return Path(name)
if not dest.exists():
 tmp=Path(tempfile.mkdtemp(dir=dest.parent,prefix='.skydive-stage-'))
 for n in set(cfg['baseFiles']) | set(cfg['files']):
  f=tmp/member(n)
  f.parent.mkdir(parents=True,exist_ok=True)
  content=base64.b64decode(cfg['files'][n],validate=True) if n in cfg['files'] else (Path('/opt/check')/n).read_bytes()
  with f.open('xb') as stream: stream.write(content)
  f.chmod(0o400)
 for d in tmp.rglob('*'):
  if d.is_dir(): d.chmod(0o500)
 tmp.chmod(0o500)
 tmp.rename(dest)
assert dest.resolve()==dest and dest.stat().st_uid==os.getuid() and stat.S_IMODE(dest.stat().st_mode)==0o500
pins={**cfg['baseFiles'],**cfg['hashes']}
assert {str(p.relative_to(dest)) for p in dest.rglob('*') if p.is_file()}==set(pins)
for n,h in pins.items():
 f=dest/member(n)
 assert f.is_file() and f.resolve()==f and f.stat().st_uid==1000 and stat.S_IMODE(f.stat().st_mode)==0o400
 assert hashlib.sha256(f.read_bytes()).hexdigest()==h
 if n not in cfg['hashes']:continue
 if n.endswith('.py'):compile(f.read_bytes(),str(f),'exec')
 else:subprocess.run(['/usr/local/bin/node','--check',str(f)],check=True,stdout=subprocess.DEVNULL)
src=dest/'src/scripts/skydive-linux'
subprocess.run(['/usr/local/bin/node','-e','require("./disposable.cjs").requireOnlineGuest(process.argv[1],true)',(src/'run-host.mjs').as_uri()],cwd=src,check=True)
print('Verified base files',len(cfg['baseFiles']),'and developer build',cfg['revision'])
"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("revision")
    parser.add_argument("disc", type=Path)
    parser.add_argument("--stage", action="store_true")
    parser.add_argument("--voice", action="store_true")
    args = parser.parse_args()
    config = build(args.revision, args.disc, voice=args.voice)
    print("Checked app update", config['revision'], config['hashes'])
    if args.stage:
        agent = runpy.run_path(str(HERE / "guest-command.py"))
        result = agent['execute'](['/usr/bin/python3','-IB','-c',INSTALL], expected_revision=config["base"],
                                  stdin=json.dumps(config).encode(),seconds=30)
        require(result['exit']==0, 'Staging failed: '+result.get('stderr','')[-550:])
        print(result['stdout'].strip())
