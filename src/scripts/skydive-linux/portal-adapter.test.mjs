import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { LinuxCompanion } from "./local-companion.mts";
import { blocker } from "./portal-adapter.cjs";

// Source-only negative cases. No bus access, session handle or permission.
test("missing interfaces and malformed metadata are inconclusive or unavailable", () => {
  assert.equal(blocker({}), "capabilities-unknown");
  assert.equal(blocker({ screenCast: null }), "screen-cast-unavailable");
  assert.equal(blocker({ remoteDesktop: null }), "remote-desktop-unavailable");
  const unsupported = { types: 0, methods: true, version: 1 };
  for (const data of [{ version: -1 }, { types: -1 }, { types: "1" }, { methods: false }]) {
    assert.equal(blocker({ screenCast: { ...unsupported, ...data }, remoteDesktop: unsupported }),
      "capabilities-unknown");
  }
  assert.equal(blocker({ screenCast: unsupported, remoteDesktop: unsupported }), "monitor-unavailable");
  assert.equal(blocker({ screenCast: { ...unsupported, types: 1 }, remoteDesktop: unsupported }),
    "input-unavailable");
});

test("a missing portal stops the local lifecycle before onboarding or consent", async () => {
  const lost = new AbortController();
  const adapter = {
    lost: lost.signal, blocker: "discovering",
    async discover() {
      this.blocker = "screen-cast-unavailable";
      return { blocker: this.blocker, consent: "not-requested" };
    },
    get provider() { throw Error("must not touch a provider without the platform"); },
  };
  const companion = new LinuxCompanion(adapter);
  assert.equal(await companion.open(new AbortController().signal), "screen-cast-unavailable");
  assert.equal(companion.state.session, "closed");
  assert.equal(companion.state.preparation, "idle");
  await companion.shutdown();
});

test("late discovery cannot outlive a window or the bus", async () => {
  for (const loss of ["window", "bus", "shutdown"]) {
    const connection = new AbortController(), window = new AbortController();
    const discovery = Promise.withResolvers();
    const adapter = {
      lost: connection.signal, blocker: "discovering", discover: () => discovery.promise,
    };
    const companion = new LinuxCompanion(adapter);
    const opening = companion.open(window.signal);
    if (loss === "window") window.abort();
    if (loss === "bus") connection.abort();
    if (loss === "shutdown") await companion.shutdown();
    adapter.blocker = "remote-desktop-unavailable";
    discovery.resolve({ blocker: adapter.blocker, consent: "not-requested" });
    assert.equal(await opening, loss === "window" ? "retired" : "portal-unavailable");
    assert.equal(companion.state.session, "closed");
    await companion.shutdown();
  }
});

test("the observer has no interactive D-Bus call site or fallback connection", () => {
  const source = readFileSync(new URL("./portal-watch.py", import.meta.url), "utf8");
  assert.match(source, /Gio\.DBusCallFlags\.NO_AUTO_START/);
  assert.doesNotMatch(source, /bus_get|\.call_with_unix_fd_list|SessionBus|SystemBus/);
  assert.equal(source.match(/\.call_sync\(/g)?.length, 1);
  assert.deepEqual([...source.matchAll(/\bread\(owner, path, "[^"]+", "([^"]+)"/g)].map(m => m[1]),
    ["Introspect", "GetAll"]);
  assert.deepEqual([...source.matchAll(/\bdbus\("([^"]+)"/g)].map(m => m[1]),
    ["NameHasOwner", "GetNameOwner", "GetNameOwner"]);
});

test("the separate chooser adapter has a cancellation-only API surface", () => {
  const source = readFileSync(new URL("./portal-request.py", import.meta.url), "utf8");
  assert.deepEqual([...source.matchAll(/self\.request\("([^"]+)"/g)].map(m => m[1]),
    ["CreateSession", "SelectSources", "Start"]);
  assert.deepEqual([...source.matchAll(/self\.call\(self\.(\w+), (?:REQUEST|SESSION), "([^"]+)"/g)]
    .map(m => [m[1], m[2]]), [["handle", "Close"], ["handle", "Close"], ["session", "Close"]]);
  assert.match(source, /"types": variant\("u", 1\)/);
  assert.match(source, /"multiple": variant\("b", False\), "persist_mode": variant\("u", 0\)/);
  assert.doesNotMatch(source, /OpenPipeWireRemote|RemoteDesktop|SelectDevices|restore_token/);
  assert.doesNotMatch(source, /get_name\(|get_text\(|do_action\(|generate_(mouse|keyboard)_event/);
});

test("only the opt-in supervisor stages a request after host exit", () => {
  const runner = readFileSync(new URL("./run-host.mjs", import.meta.url), "utf8");
  assert.match(runner, /if \(cancelChooser\) hostFiles\.push\("portal-request.py", "test-portal-cancel.cjs"\)/);
  const desktop = readFileSync(new URL("./virtual-desktop.py", import.meta.url), "utf8");
  const host = desktop.indexOf("subprocess.run(host,");
  const check = desktop.indexOf("if cancel_chooser:", host);
  const request = desktop.indexOf('str(FIXTURE / "test-portal-cancel.cjs")');
  assert.ok(host > 0 && check > host && request > check);
  for (const name of ["launch-host.cjs", "renderer-patch.mjs", "portal-adapter.cjs", "portal-watch.py"]) {
    const text = readFileSync(new URL(name, import.meta.url), "utf8");
    assert.doesNotMatch(text, /portal-request|cancel_only|--cancel-chooser/);
  }
  const hostSource = readFileSync(new URL("./launch-host.cjs", import.meta.url), "utf8");
  assert.match(hostSource, /setup\(revision\) \{ return guard\.requestScreenPermission\(revision\); \}/);
  assert.doesNotMatch(hostSource, /(?:portal|companion)\.requestScreenPermission/);
  for (const name of ["launcher-ui.mjs", "renderer-patch.mjs"]) {
    const source = readFileSync(new URL(name, import.meta.url), "utf8");
    assert.doesNotMatch(source, /requestScreenPermission|createDesktop|desktopGrant|preparePeer/);
  }
});
