#!/usr/bin/env python3
"""Create a deterministic installer from checked source and pinned Mabel assets."""
import argparse
import gzip
import hashlib
import json
import runpy
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT)


def sha(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def check(condition, reason):
    if not condition:
        raise SystemExit(reason)


def package(output):
    check(not git('status', '--porcelain', '--untracked-files=normal'),
          'Commit your changes or use a clean checkout before packaging.')
    revision = git('rev-parse', 'HEAD').decode().strip()
    stamp = int(git('log', '-1', '--format=%ct', revision))
    version = json.loads((ROOT / 'package.json').read_text())['version']
    name = f'slopdive-{version}-{revision[:12]}'
    output = output.resolve()
    output.mkdir(parents=True,exist_ok=True)
    with TemporaryDirectory(prefix='slopdive-package-') as path:
        work = Path(path)
        src, kit = work/'source',work/name
        src.mkdir()
        # Start from git archive. Ignored local files, working profiles,
        # auth state and the compiled desktop are never packaging inputs.
        archive=work/'source.tar'
        archive.write_bytes(git('archive','--format=tar',revision))
        with tarfile.open(archive) as stream:
            check(all(f.isfile() or f.isdir() for f in stream),'Source contains a link or special file')
            stream.extractall(src,filter='data')
        subprocess.run([sys.executable,'-IB',src/'scripts/check-source.py','--export'],cwd=src,check=True)
        subprocess.run(['node',src/'packaging/assemble.mjs',kit,revision],cwd=src,check=True)
        pack=runpy.run_path(str(src/'scripts/mabel-pack.py'))
        pack['stage_pack'](src/'assets/mabel',kit/'assets/mabel')
        paths=sorted(kit.rglob('*'))
        rows=[]
        for f in paths:
            check(not f.is_symlink(),'Symlink in kit')
            if f.is_dir():
                continue
            rel=f.relative_to(kit).as_posix()
            if rel.startswith('assets/mabel/'):
                pack['verify_member'](rel.removeprefix('assets/mabel/'),f.read_bytes())
                rows.append(f'{sha(f)}  {rel}\n')
                continue
            check(f.is_file() and (rel in ('LICENSE','slopdive','tools/upstream.json') or f.suffix in ('.py','.mjs','.cjs','.md')),
                  'Unexpected package member')
            check(f.stat().st_size<400000 and '\x00' not in f.read_text(),'Invalid text payload')
            rows.append(f'{sha(f)}  {rel}\n')
        (kit/'SHA256SUMS').write_text(''.join(rows))
        dest=work/(name+'.tar.gz')
        with dest.open('xb') as raw, gzip.GzipFile(filename='',mode='wb',fileobj=raw,mtime=0) as gz, \
                tarfile.open(mode='w|',fileobj=gz,format=tarfile.GNU_FORMAT) as out:
            for f in [kit,*sorted(kit.rglob('*'))]:
                entry=out.gettarinfo(str(f),arcname=f.relative_to(work).as_posix())
                entry.mtime=stamp
                entry.uid=entry.gid=0
                entry.uname=entry.gname=''
                entry.mode=0o755 if f.is_dir() or f.name=='slopdive' else 0o644
                if f.is_dir():
                    out.addfile(entry)
                else:
                    with f.open('rb') as data:
                        out.addfile(entry,data)
        checksum=sha(dest)
        receipt=work/(dest.name+'.sha256')
        receipt.write_text(f'{checksum}  {dest.name}\n')
        for f in (dest,receipt):
            target=output/f.name
            if target.is_symlink() or (target.exists() and sha(target)!=sha(f)):
                raise SystemExit('Refusing to overwrite a different artifact: '+target.name)
            if not target.exists():
                with target.open('xb') as stream, f.open('rb') as data:
                    shutil.copyfileobj(data,stream)
        print('Source commit',revision)
        print('Package',dest.name,'with',len(rows),'checked files')
        print('SHA-256',checksum)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,default=ROOT/'dist')
    package(parser.parse_args().output)
