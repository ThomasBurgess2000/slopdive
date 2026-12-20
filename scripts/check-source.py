"""Check project text and the fixed Mabel asset set without printing matched content."""
import argparse
import ast
import json
import re
import runpy
from pathlib import Path
import subprocess
import sys
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
PACK = runpy.run_path(str(ROOT / 'scripts/mabel-pack.py'))
MABEL = Path('assets/mabel')
FORMATS = {'.py','.js','.mjs','.cjs','.mts','.cc','.rs','.md','.json','.sha256','.sh','.yml','.yaml'}
SPECIAL = {'.gitignore','LICENSE','dev','run','run-native-abi','run-native-video','open-voice','slopdive','CODEOWNERS'}
BLOCKED = {'node_modules','.git','.env','.codex','dist','build','target','__pycache__',
           'auth.json','channels.json','canary-profile','stable-profile','credentials.json','secrets.json'}
# Reference paths inside fixtures are deliberate. Local developer paths are not.
PATTERNS = {
    'home or mounted volume':r'/(?:Users|Volumes|media|mnt)/[^\s"<>]+|/home/(?!(?:trial|user|test|example|nonexistent)(?:/|\b))[\w.-]+',
    'private key':r'-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----',
    'token':r'(?:\bsk-[\w-]{32,}|Bearer\s+[a-zA-Z0-9_.-]{30,}|gh[pousr]_[a-zA-Z0-9]{28,}|eyJ[\w-]{18,}\.[\w-]{18,}\.[\w-]+)',
    'session reference':r'(?:codex|chatgpt)://(?:threads?|conversation)/[a-f0-9-]{12,}',
    'address':r'(?<!\w)[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}(?!\w)',
}


def issues(path, data):
    if set(path.parts) & BLOCKED or path.name.startswith('.env'):
        yield 'local state or build output'
    if path.is_relative_to(MABEL):
        try:
            PACK['verify_member'](path.relative_to(MABEL).as_posix(), data)
        except ValueError:
            yield 'unapproved or modified Mabel file'
            return
        if path.suffix not in ('.txt', '.json'):
            return
    elif path.suffix not in FORMATS and path.name not in SPECIAL:
        yield 'unapproved file type'
    if b'\x00' in data or len(data)>512*1024:
        yield 'binary or oversized source'
        return
    try:
        text=data.decode()
    except UnicodeDecodeError:
        yield 'expected UTF-8'
        return
    for kind,regex in PATTERNS.items():
        for match in re.finditer(regex,text):
            if kind=='address' and (match.group().endswith('.invalid') or
                    (path.as_posix()=='package.json' and 'author' in text[text.rfind('\n',0,match.start())+1:match.start()])):
                continue
            yield f'{kind} on line {text.count(chr(10),0,match.start())+1}'
    if path.suffix=='.py':
        ast.parse(text)
    if path.suffix=='.json':
        json.loads(text)
    if path.suffix=='.md':
        for link in re.findall(r'\]\(([^)\s]+)\)',text):
            target=unquote(link.split('#')[0])
            if not target or target.startswith(('https://','http://','mailto:')):
                continue
            local=(ROOT/path.parent/target).resolve()
            if not local.is_relative_to(ROOT) or not local.exists():
                yield 'unresolved documentation link'


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--export',action='store_true',help='scan an extracted source tree without Git')
    args=parser.parse_args()
    if args.export:
        paths=[p.relative_to(ROOT) for p in ROOT.rglob('*') if p.is_symlink() or not p.is_dir()]
    else:
        raw=subprocess.check_output(['git','ls-files','-z'],cwd=ROOT)
        paths=[Path(p.decode()) for p in raw.split(b'\0') if p]
    failed=False
    if not {MABEL/name for name in PACK['FILES']}.issubset(paths):
        print('Missing tracked Mabel assets',file=sys.stderr)
        failed=True
    for rel in paths:
        path=ROOT/rel
        try:
            if path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(ROOT):
                errors=['link or missing file']
            else:
                errors=list(issues(rel,path.read_bytes()))
        except (OSError,ValueError,SyntaxError) as error:
            errors=[type(error).__name__]
        for problem in errors:
            print(rel.as_posix(),problem,file=sys.stderr)
            failed=True
    if failed or not paths:
        sys.exit(1)
    print(f'Checked {len(paths)} source files, local documentation links and privacy patterns.')


if __name__=='__main__':
    main()
