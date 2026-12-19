import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { FixtureController } from './host-controller.cjs';
import { LocalSession } from './local-session.mts';

const devices = readFileSync('/proc/net/dev', 'utf8').trimEnd().split('\n').slice(2);
assert.ok(devices.every(line => line.split(':')[0].trim() === 'lo'), 'Private network namespace required');

const transport = Object.freeze({ kind: 'transport-ready' });
const app = Object.freeze({ kind: 'app-ready' });
const failed = Object.freeze({ kind: 'failed' });
const closed = Object.freeze({ kind: 'closed' });

function setup(t) {
  const controller = new FixtureController({ lifecycle: true });
  const states = [];
  controller.subscribeLauncher(state => states.push(state));
  const session = new LocalSession(controller);
  t.after(() => session.shutdown());
  return { session, controller, states };
}

function stopped(controller, reason) {
  const proof = controller.proof;
  assert.equal(controller.settings(), null);
  assert.equal(proof.mute.reason, reason);
  assert.equal(proof.mute.child_pid, proof.child_pid);
  assert.equal(proof.stop_reason, 'stop');
  assert.equal(proof.tree.event, 'tree_empty');
  assert.equal(proof.tree.role, 'peer');
  assert.equal(proof.exit, 0);
  assert.equal(proof.forced, false);
  return proof;
}

for (const [first, second, midway] of [[transport, app, 'transport-ready'], [app, transport, 'starting']]) {
  test(first.kind + ' alone cannot release the first sample', async t => {
    const { controller, session, states } = setup(t);
    const receive = await session.start();
    assert.equal(states.at(-1), 'working');
    assert.equal(session.state, 'starting');
    await assert.rejects(session.sample(), /not ready/);
    await receive(first);
    assert.equal(session.state, midway);
    await assert.rejects(session.sample(), /not ready/);
    await receive(second);
    assert.equal(session.state, 'app-ready');
    assert.equal(await receive(transport), 'unchanged');
    const sample = await session.sample();
    assert.equal(sample.step, 1);
    assert.equal(sample.muted, false);
    await session.shutdown();
    assert.equal(stopped(controller, 'shutdown').child_pid, sample.child_pid);
    assert.deepEqual(states, ['closed', 'visible', 'working', 'closed']);
  });
}

test('duplicate application readiness fails and drains the current peer', async t => {
  const { controller, session } = setup(t);
  const receive = await session.start();
  await receive(transport);
  assert.equal(await receive(transport), 'unchanged');
  assert.equal(session.state, 'transport-ready');
  await receive(app);
  const duplicate = receive(app);
  assert.equal(session.state, 'closing');
  await assert.rejects(duplicate, /Duplicate application readiness/);
  assert.equal(session.state, 'closed');
  stopped(controller, 'duplicate-ready');
  await assert.rejects(session.sample(), /not ready/);
});

test('old callbacks cannot ready, fail or close a replacement peer', async t => {
  const { controller, session, states } = setup(t);
  const old = await session.start();
  await old(transport);
  await old(app);
  const stopping = session.stop();
  assert.equal(await old(app), 'stale');
  await stopping;
  const previous = stopped(controller, 'stop');
  const current = await session.start();
  await current(transport);
  for (const event of [transport, app, failed, closed]) assert.equal(await old(event), 'stale');
  assert.equal(session.state, 'transport-ready');
  await assert.rejects(session.sample(), /not ready/);
  await current(app);
  for (const event of [app, closed, failed]) assert.equal(await old(event), 'stale');
  const sample = await session.sample();
  assert.notEqual(sample.child_pid, previous.child_pid);
  assert.equal(sample.step, 1);
  assert.equal(sample.muted, false);
  assert.equal(await current(closed), 'closed');
  assert.equal(stopped(controller, 'closed').child_pid, sample.child_pid);
  assert.deepEqual(states, ['closed', 'visible', 'working', 'closed', 'visible', 'working', 'closed']);
});

test('failure before application readiness ends the attempt', async t => {
  const { session, controller } = setup(t);
  const receive = await session.start();
  await receive(transport);
  assert.equal(await receive(failed), 'failed');
  assert.equal(await receive(app), 'stale');
  assert.equal(session.state, 'closed');
  stopped(controller, 'failed');
});

test('shutdown while opening mutes before child readiness', async t => {
  const { session, controller } = setup(t);
  const opening = session.start();
  const rejected = assert.rejects(opening, /Stopped during startup/);
  await Promise.all([session.shutdown(), rejected]);
  assert.equal(stopped(controller, 'shutdown').mute.before_ready, true);
  assert.equal(session.state, 'disposed');
  await assert.rejects(session.start(), /disposed/);
});

test('active shutdown revokes callbacks and outstanding samples once', async t => {
  const { session, controller, states } = setup(t);
  const receive = await session.start();
  await receive(transport);
  await receive(app);
  const late = assert.rejects(session.sample(), /Stale sample/);
  const closing = session.shutdown();
  assert.equal(session.shutdown(), closing);
  assert.equal(session.state, 'closing');
  assert.equal(await receive(app), 'stale');
  await Promise.all([closing, late]);
  assert.equal(session.state, 'disposed');
  await assert.rejects(session.start(), /disposed/);
  await assert.rejects(session.sample(), /not ready/);
  assert.equal(await receive(closed), 'stale');
  stopped(controller, 'shutdown');
  assert.deepEqual(states, ['closed', 'visible', 'working', 'closed']);
});
