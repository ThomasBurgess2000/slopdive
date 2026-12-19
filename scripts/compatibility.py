#!/usr/bin/env python3
"""Print a small, local-only report for a Linux port. No users or paths."""
import argparse
import json
import os
from pathlib import Path
import platform
import re
import subprocess

VERSION = "26.1215.22330"
APP = Path("/usr/lib/chatgpt")


def field(value):
    value = str(value or '')
    return value if re.fullmatch(r'[A-Za-z0-9.+:_-]{1,60}', value) else 'unknown'


def desktop(session, x):
    if session == 'wayland':
        return 'wayland-with-x-display' if x else 'wayland'
    if session == 'x11' and x:
        return 'x11'
    return 'unknown'


def classify(report):
    reasons = []
    if report['architecture'] != 'x86_64':
        reasons.append('preview requires x86-64')
    if report['package'] != 'dpkg' or report['version'] != VERSION:
        reasons.append('check package layout and exact supported version')
    if report['session'] != 'x11':
        reasons.append('current launcher requires an X11 session')
    if 'gnome' not in report['desktop'].lower().split(':'):
        reasons.append('desktop outside the GNOME test matrix')
    return reasons


def collect():
    try:
        release = platform.freedesktop_os_release()
    except (OSError, AttributeError):
        release = {}
    version, package = 'unknown', 'unknown'
    try:
        raw = json.loads((APP / 'resources/linux-package-metadata.json').read_text())
        version = field(raw.get('version'))
        package = 'unverified'
    except (OSError, ValueError, AttributeError):
        pass
    try:
        result = subprocess.run(['/usr/bin/dpkg-query','-W','-f=${Status} ${Version} ${Architecture}','chatgpt'],
            capture_output=True, text=True, timeout=4, env={'PATH':'/usr/bin:/bin','LANG':'C'})
        if result.returncode == 0 and result.stdout.strip() == 'install ok installed '+version+' amd64':
            package = 'dpkg'
    except (OSError, subprocess.SubprocessError):
        pass
    env = os.environ
    report = dict(distro=field(release.get('ID')),distroVersion=field(release.get('VERSION_ID')),
                  architecture=field(platform.machine()),desktop=field(env.get('XDG_CURRENT_DESKTOP')),
                  session=desktop(env.get('XDG_SESSION_TYPE'),bool(env.get('DISPLAY'))),
                  package=package,version=version)
    report['review'] = classify(report)
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--json',action='store_true')
    args = parser.parse_args()
    report = collect()
    if args.json:
        print(json.dumps(report,sort_keys=True))
    else:
        for k,v in report.items():
            if k != 'review':
                print(f'{k:<16} {v}')
        for reason in report['review']:
            print('Review:',reason)
        if not report['review']:
            print('Matches the reference layout. The installer must still verify the app and media stack.')
