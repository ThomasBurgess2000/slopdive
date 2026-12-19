# Native reliability checks

Keep diagnostic mode opt-in. It can save private service errors. Validate changes in a disposable profile and test account. A healthy process alone does not prove a call worked.

## Evidence

Use normal signed-in sessions across canary or stable. Check
spoken instructions, visible replies, real actions such as opening Calculator
and entering a calculation, switching between apps, closing and reopening
calls, and stopping without leftover capture, input or network activity.
A VM demonstration, a passing doctor, idle uptime or a submitted portal
event alone does not establish success. Review failures and get the user's
confirmation of actual outcomes. A gap between log entries alone cannot
establish reliability.

## Periodic connection checks

The peer checks the active ICE agent before gathering. It preserves the
consent policy selected by GStreamer and enables libnice's request/reply
keepalives if absent. With diagnostics on, the `ice-checks` event reports
`keepalive` or `consent`. The doctor checks this without contacting a peer.
Use `connection/verify-results.py --sustain` in an isolated loopback-only
namespace to exercise more than a minute of data-channel traffic. This
checks local transport behaviour. A signed-in call is still required to
confirm whether a remote disconnect has been resolved.
