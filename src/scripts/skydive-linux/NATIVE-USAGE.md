# Skydive usage and service errors

The reference is the arm64 Skydive executable from Mac build 26.1214.1002552,
SHA-256 `1d88c39b3933e46e785f795099e91bcd0ac0dd39a18489d3a60d681844266493`.
Inspect it locally with REA and Ghidra. Run
`python3 -IB connection/verify-mac.py "$SKYDIVE_EXECUTABLE"` from this
directory to check the pinned Swift fields and ARM64 instructions. Offsets
below are relative to image base 0x100000000.

| Reference sites | Observed behavior |
| --- | --- |
| 1615c, 16240, 163f0–164b0 | Signed-in usage read with a ten-second timeout, desktop origin and account context |
| 29ce4, 17080 | Match user and account, read primary and secondary windows, percentage, seconds and reset epoch |
| 28f38, 14ad0, 28d08 | Shared and model-specific credit warnings, dismissal ID, ambient default source and credit flags |
| 19fd4–19fe8, 1edb8–1edf4 | A one-minute refresh interval and a wait bounded by remaining time to reset |
| 1b430–1b684, 1c04c–1c090, 18ff4 | Unacknowledged midpoint at 50, ten-point buckets from 10 capped at 90, separate threshold 100, period matching within 60 seconds |
| d565c, d5c38, d75e0 | Continue, recovery actions, paused and exhausted copy, daily, weekly, monthly and duration labels |
| e1358, e19e0–e1a6c, e1c30 | Exclude the midpoint from timed dismissal. The Swift duration is 0x1_158e460913d00000 attoseconds, or 20 seconds |
| dd2894, bbbc8, c7188, e17c8, 1e91fc, 1e9888–1e9890, 193f8, 197dc, 19844–19864 | Admission cases and event intent. The editor and Continue pass false, voice actions pass true. The handler adds the flag to confirmed before yielding the result. No speech recognition is involved in this decision |
| 196d8–19714, 14430–14594, 145d4–14898 | Check period expiry before acknowledgement. Recovery destinations use the current account and the admin action also sets manage_usage |
| dd53c8, dd5400, 5e294c, 29d614–29d9e8 | Text and voice composer actions, the typing hint and the typed input message |

## Linux behavior

Only a trusted native Skydive launch with an eligible, signed-in window can
start the monitor. It uses the existing desktop authentication wrapper, a
fixed Mac usage URL, no redirects, and a current binding check. It never
reads credentials. Usage is checked before display permission and while
the call is active. An unavailable reading is recorded and leaves the
service in charge of admission. A confirmed exhaustion without credits
stops launch. A service limit error survives teardown as a separate notice.
No input count, duration or speech statistic is used to infer a quota.

The non-focusing GTK popup uses the work area of the display containing
the pointer. Dismissals are in memory for the authenticated login and account.
Changing the login clears that association. Expiring a prompt retires it.
A pending start reads fresh usage after reset, and never applies the old
confirmation to the new period. A refresh failure after expiry cancels that start.
A midpoint or credit confirmation before capture can continue the same
launch. A live pause releases sharing, desktop input, microphone and peer
first. Continue acknowledges it. While the midpoint prompt is visible, a
new voice click or Ctrl+Space in Codex acknowledges and launches in one
gesture after checking the same account and usage period again. Typed
input and credit prompts never imply voice permission. Only a user click
can open an account-scoped recovery link. Unknown options fall
back to View usage. The app never purchases credits or submits an increase
request. The Mac observations are static evidence. Confirm live behavior
separately on the exact canary.

## Inspect a failure

With `debugLogging` enabled, correlate these files in the selected private profile. Use
`skydive-debug.jsonl` and `skydive-errors.jsonl` by `errorId`, run and time.
The error file is created on the first failure. Read `raw` as a string to
recover the entire original UTF-8 payload. Non-UTF-8 bodies use base64.
Check `usage-read`, `usage-window`, `usage-warning`, `usage-response`,
`usage-unavailable`, `usage-ended` and `error-log-failed` in the timeline.

Full inbound error frames are saved before application decoding. HTTP
failure bodies come from the existing bounded response read. Session
admission excludes redirects, authorization failures (401, 403, 407),
workspace refusals and cancelled or oversized bodies. A usage read that
fails locally includes the exception details. Successful responses, offers,
headers, ordinary command text and media are outside this file. Errors may
contain private text supplied by the service. Files are owner-only and
rotate at 16 MiB with one previous copy. The terminal and renderer never
receive raw errors. A write failure must leave the call's outcome unchanged.

Use `node usage.test.mjs`, `node one-click.test.mjs` and
`/usr/bin/python3 -IB test-overlay-stop.py` for local regression checks.
Never force a real account to reach a limit to test the warnings.

## Command backlog

A data-channel invalid_request_error with code limit_exceeded can mean
the service is still awaiting desktop results. The active client classifies
this separately, warns that remaining actions were skipped and offers no
account recovery link. Other request limits of this type also remain separate
from account exhaustion. The diagnostic event is session-limit. Check the
matching raw error, the last desktop actions and outbound
computer.command.results frames before retrying anything with side effects.
