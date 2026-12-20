#!/usr/bin/env python3
"""Print a small, local-only report for a Linux port. No users or paths."""
import argparse
import json
import os
from pathlib import Path
import platform
import re
import shutil

PIN = json.loads(Path(__file__).with_name("upstream.json").read_text())
VERSION = PIN["package"]["version"]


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
    for tool in report['missingTools']:
        reasons.append('missing ' + tool)
    if report['freeMiB'] is not None and report['freeMiB'] < 3072:
        reasons.append('preparing a new copy needs 3 GiB free')
    if report['session'] == 'wayland-with-x-display' and report['desktop'] == 'KDE':
        reasons.append('Experimental KDE Wayland port. Check XWayland and portal support before use.')
        return reasons
    if report['session'] != 'x11':
        reasons.append('use X11 or KDE Wayland with XWayland')
    if 'gnome' not in report['desktop'].lower().split(':'):
        reasons.append('desktop outside the GNOME test matrix')
    return reasons


def collect():
    try:
        release = platform.freedesktop_os_release()
    except (OSError, AttributeError):
        release = {}
    try:
        free = shutil.disk_usage(Path.home()).free // 2**20
    except OSError:
        free = None
    missing = [tool for tool in ('curl', 'dpkg-deb') if not os.access('/usr/bin/' + tool, os.X_OK)]
    env = os.environ
    report = dict(distro=field(release.get('ID')),distroVersion=field(release.get('VERSION_ID')),
                  architecture=field(platform.machine()),desktop=field(env.get('XDG_CURRENT_DESKTOP')),
                  session=desktop(env.get('XDG_SESSION_TYPE'),bool(env.get('DISPLAY'))),
                  targetCodex=VERSION,downloadBytes=PIN["size"],missingTools=missing,freeMiB=free)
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
