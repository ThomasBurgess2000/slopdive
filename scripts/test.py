"""Run project checks without the user's desktop, microphone, app profile or login."""
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'src/scripts/skydive-linux'
PY = '/usr/bin/python3'


def run(*args, **options):
    subprocess.run(args, check=True, cwd=ROOT, **options)


def main():
    requested = sys.argv[1:] or ['unit']
    if len(requested) != 1 or requested[0] not in ('unit', 'media', 'all'):
        sys.exit('Usage: python3 scripts/test.py [unit | media | all]')
    if not os.environ.get('SKYDIVE_TEST_DIR'):
        os.execv(PY, [PY, '-IB', str(SRC / 'test-workspace.py'), 'run',
                      PY, '-IB', str(Path(__file__).resolve()), *requested])
    temp = Path(os.environ['SKYDIVE_TEST_DIR'])
    # Keep the caller's node search path but do not inherit any display,
    # profile path, auth variables or developer release directories.
    env = dict(PATH=os.environ['PATH'], HOME=str(temp), TMPDIR=str(temp),
               LANG='C.UTF-8', OPENBLAS_NUM_THREADS='1', GST_REGISTRY='/dev/null')
    if requested[0] in ('unit','all'):
        files = sorted((ROOT / 'src/scripts').rglob('*.test.mjs'))
        files.extend(sorted((ROOT / 'scripts').glob('*.test.mjs')))
        files = [str(f.relative_to(ROOT)) for f in files if f.name!='session.test.mjs']
        run('node', '--test', '--test-concurrency=4', *files, env=env)
        run(PY, "-IB", ROOT / "scripts/test-upstream.py", env=env)
        run(PY, "-IB", ROOT / "scripts/test-mabel-pack.py", env=env)
        for name in ('desktop-results','guest-command','guest-desktop','guest-dependencies','portal-consent','voice-viewer'):
            run(PY,'-IB',SRC / ('test-'+name+'.py'), env=env)
        print('Run test:session separately in a loopback-only namespace.',flush=True)
    if requested[0] in ('media','all'):
        for name in ('guest-channel-seat','guest-voice-console','guest-surface','voice-input',
                     'peer-diagnostics','overlay-stop','voice-chooser'):
            run(PY,'-IB',SRC / ('test-'+name+'.py'), env=env)


if __name__=='__main__':
    main()
