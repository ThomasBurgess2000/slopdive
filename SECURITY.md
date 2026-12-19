# Security and privacy

Slopdive runs locally with the privileges of the signed-in desktop user. It is experimental and has no independent security audit. The separate profile reduces accidental changes to ordinary Codex state. It does not isolate the app from the rest of the user's files.

## Before use

- Review the scripts, source commit and archive digest. A checksum beside a download can detect corruption but cannot authenticate a publisher.
- Use a test account and disposable desktop for initial checks. Only share a display you are comfortable allowing the service to inspect and control. Opening text mode can grant the same desktop access as voice before your first message. Your screen may show a draft while you type.
- Use normal login and operating system permissions. Keep Chromium sandboxing enabled. Never import an existing token, profile or saved browser session.
- Stop ends a call. Hiding the composer does not. Check the desktop sharing and microphone indicators after stopping.

## Reports

Keep detailed debugging off unless you need it locally. Enabling `debugLogging` or setting `SKYDIVE_PREVIEW_DEBUG=1` can record raw service errors and, on a separately configured Mabel installation, the exact text of replies and playback timing. Treat profiles, logs, screenshots, video and command payloads as private. Report only sanitized symptoms and reproduction steps.

For a sensitive issue, contact the maintainer privately using the Git contact listed in [package.json](package.json). Do not open a public issue with exploit details or user data. Include the commit, affected versions, expected and actual behavior and a minimal synthetic reproduction. Wait for a response before publishing details.
