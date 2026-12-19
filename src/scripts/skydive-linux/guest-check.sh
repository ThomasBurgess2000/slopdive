#!/bin/sh
# Run inside a new, disconnected, non-personal VM. This entry never launches
# the legacy diagnostic profile or requests desktop permissions.
set -eu
test "$#" -eq 0 || exit 64
cd "$(dirname "$0")"
sha256sum --quiet -c SHA256SUMS
if [ "$(id -u)" -eq 0 ] || [ "$(uname -m)" != x86_64 ]; then
    echo "An unprivileged x86-64 guest account is required" >&2
    exit 78
fi
if ! awk 'NR > 2 && $1 != "lo:" {exit 1}' /proc/net/dev; then
    echo "Use a fresh guest without an external network interface" >&2
    exit 78
fi
for command in /usr/bin/bwrap /usr/bin/unshare /usr/bin/python3 /usr/bin/mutter /usr/bin/pipewire \
    /usr/bin/pw-cli /usr/bin/dbus-run-session /usr/libexec/xdg-desktop-portal \
    /usr/libexec/xdg-desktop-portal-gnome /usr/lib/chatgpt/ChatGPT
do
    if [ ! -x "$command" ]; then
        echo "Required guest component unavailable: $command" >&2
        exit 78
    fi
done
node --input-type=module -e 'import {stripTypeScriptTypes} from "node:module"; if (!stripTypeScriptTypes) process.exit(78)'
/usr/bin/python3 -IB -c 'from gi.repository import Gio, GLib'
runner=src/scripts/skydive-linux/run-host.mjs
node "$runner" --sandbox-readiness
exec node "$runner" --sandboxed-launcher
