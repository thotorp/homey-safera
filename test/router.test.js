'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { EventRouter, RateLimiter } = require('../lib/services/event-router');
const { KeyRing } = require('../lib/cloud/setup');
const { DEVICE_ID, OTHER_ID, KEY, daylogBody, eventBody, userBody } = require('./helpers/fixtures');

const T0 = 1798761600;

function setup(options = {}) {
  let now = (T0 + 10) * 1000;
  const keys = new KeyRing({ current: KEY });
  const saved = { dedupe: null, promoted: 0 };
  const router = new EventRouter({
    clock: () => now,
    keys,
    dedupeEntries: options.dedupeEntries,
    onDedupeChanged: (entries) => { saved.dedupe = entries; },
    onKeyPromoted: () => { saved.promoted += 1; },
    limiter: options.limiter,
  });
  const received = { events: [], daylogs: [] };
  const handler = {
    onSaferaEvent: async (e) => { received.events.push(e); },
    onSaferaDaylog: async (d) => { received.daylogs.push(d); },
  };
  return { router, keys, saved, received, handler, advance: (sec) => { now += sec * 1000; } };
}

const msg = (t, body, ...rest) => ({ headers: {}, query: { homey: 'x', k: rest.length ? rest[0] : KEY, t }, body });

test('routes an authorised event to the right device', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  const result = await s.router.handleMessage(msg('event', eventBody(DEVICE_ID, 1, T0)));
  assert.deepEqual(result, { ok: true, type: 'event' });
  assert.equal(s.received.events.length, 1);
  assert.equal(s.received.events[0].kind, 'alarm_raised');
});

test('rejects a wrong, missing or empty key before reading the body', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  for (const k of ['wrong', '', undefined, KEY.slice(0, -1), ['a']]) {
    const result = await s.router.handleMessage(msg('event', eventBody(DEVICE_ID, 1, T0), k));
    assert.deepEqual(result, { ok: false, category: 'unauthorized' });
  }
  assert.equal(await s.router.handleMessage(undefined).then((r) => r.category), 'unauthorized');
  assert.equal(s.received.events.length, 0);
  assert.equal(s.router.getStats().rejected.unauthorized, 6);
  assert.equal(s.router.getStats().lastRejectedCategory, 'unauthorized');
});

test('a device serial alone is not authentication', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  const result = await s.router.handleMessage({ query: { t: 'event' }, body: eventBody(DEVICE_ID, 21, T0) });
  assert.equal(result.category, 'unauthorized');
  assert.equal(s.received.events.length, 0);
});

test('an event for another device never reaches this one', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  const result = await s.router.handleMessage(msg('event', eventBody(OTHER_ID, 1, T0)));
  assert.equal(result.category, 'unknown_device');
  assert.equal(s.received.events.length, 0);
  assert.deepEqual(s.router.listDiscovered().map((d) => d.id), [OTHER_ID]);
});

test('messages for an unpaired device are dropped, not replayed after pairing', async () => {
  const s = setup();
  await s.router.handleMessage(msg('event', eventBody(DEVICE_ID, 1, T0)));
  s.router.registerDevice(DEVICE_ID, s.handler);
  assert.equal(s.received.events.length, 0);
  assert.deepEqual(s.router.listDiscovered(), [], 'a paired device is no longer offered for pairing');
});

test('duplicates are delivered once, also after a restart', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  const message = msg('event', eventBody(DEVICE_ID, 1, T0));
  await s.router.handleMessage(message);
  assert.deepEqual(await s.router.handleMessage(message), { ok: false, category: 'duplicate' });
  assert.equal(s.received.events.length, 1);
  assert.equal(s.router.getStats().lastRejectedCategory, null, 'a duplicate is not reported as a problem');

  const restarted = setup({ dedupeEntries: JSON.parse(JSON.stringify(s.saved.dedupe)) });
  restarted.router.registerDevice(DEVICE_ID, restarted.handler);
  assert.equal((await restarted.router.handleMessage(message)).category, 'duplicate');
  assert.equal(restarted.received.events.length, 0);
});

test('daylogs are routed and deduplicated', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  const message = msg('daylog', daylogBody(DEVICE_ID, { endUtcSec: T0 }));
  assert.equal((await s.router.handleMessage(message)).ok, true);
  assert.equal((await s.router.handleMessage(message)).category, 'duplicate');
  assert.equal(s.received.daylogs.length, 1);
});

test('malformed, unsupported and probe messages are counted by category', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  assert.equal((await s.router.handleMessage(msg('event', {}))).category, 'probe');
  assert.equal((await s.router.handleMessage(msg('event', { data: {} }))).category, 'malformed');
  assert.equal((await s.router.handleMessage(msg('bogus', eventBody(DEVICE_ID, 1, T0)))).category, 'malformed');
  assert.equal((await s.router.handleMessage(msg('daylog', daylogBody(DEVICE_ID, { version: 7 })))).category, 'unsupported');
  const stats = s.router.getStats();
  assert.deepEqual(stats.rejected, { probe: 1, malformed: 2, unsupported: 1 });
  assert.equal(stats.accepted, 0);
});

test('rate limit holds, then recovers in the next window', async () => {
  const s = setup({ limiter: new RateLimiter({ limit: 2, windowMs: 60000 }) });
  s.router.registerDevice(DEVICE_ID, s.handler);
  await s.router.handleMessage(msg('event', eventBody(DEVICE_ID, 3, T0)));
  await s.router.handleMessage(msg('event', eventBody(DEVICE_ID, 4, T0 + 1)));
  assert.equal((await s.router.handleMessage(msg('event', eventBody(DEVICE_ID, 1, T0 + 2)))).category, 'rate_limited');
  s.advance(61);
  assert.equal((await s.router.handleMessage(msg('event', eventBody(DEVICE_ID, 1, T0 + 2)))).ok, true);
});

test('user info discovers devices and confirms the expected rid', async () => {
  const s = setup();
  const seen = [];
  const unsubscribe = s.router.subscribe((summary) => seen.push(summary));
  s.router.expectRid('rid-123');
  await s.router.handleMessage(msg('user', userBody([{ deviceID: DEVICE_ID, deviceName: 'Kitchen' }, OTHER_ID], 'rid-123')));
  assert.deepEqual(s.router.listDiscovered().map((d) => [d.id, d.name, d.via]), [[DEVICE_ID, 'Kitchen', 'user'], [OTHER_ID, null, 'user']]);
  assert.equal(seen[0].ridMatched, true);
  assert.equal(seen[0].deviceCount, 2);
  assert.equal(JSON.stringify(seen).includes('example.invalid'), false);

  await s.router.handleMessage(msg('user', userBody([DEVICE_ID], 'someone-else')));
  assert.equal(seen[1].ridMatched, false);
  unsubscribe();
  await s.router.handleMessage(msg('user', userBody([DEVICE_ID], 'rid-123')));
  assert.equal(seen.length, 2, 'no listener leak after unsubscribe');
});

test('discovery list is bounded', async () => {
  const s = setup({ limiter: new RateLimiter({ limit: 1000 }) });
  for (let i = 0; i < 50; i++) await s.router.handleMessage(msg('event', eventBody(`Sense_X${i}`, 10, T0)));
  assert.equal(s.router.listDiscovered().length, 32);
});

test('key rotation: old key works until the new one has delivered', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  const pending = s.keys.beginRotation();
  assert.equal((await s.router.handleMessage(msg('event', eventBody(DEVICE_ID, 3, T0)))).ok, true);
  assert.equal(s.saved.promoted, 0);
  // En ugyldig melding med den nye nøkkelen beviser ingenting.
  await s.router.handleMessage(msg('event', { data: {} }, pending));
  assert.equal(s.saved.promoted, 0);
  assert.equal((await s.router.handleMessage(msg('event', eventBody(DEVICE_ID, 4, T0 + 5), pending))).ok, true);
  assert.equal(s.saved.promoted, 1);
  assert.equal((await s.router.handleMessage(msg('event', eventBody(DEVICE_ID, 1, T0 + 6)))).category, 'unauthorized');
});

test('a failing device handler does not break the router', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, { onSaferaEvent: async () => { throw new Error('boom'); }, onSaferaDaylog: async () => {} });
  assert.equal((await s.router.handleMessage(msg('event', eventBody(DEVICE_ID, 1, T0)))).ok, true);
});

test('unregister only removes the handler that registered', () => {
  const s = setup();
  const other = { onSaferaEvent: async () => {} };
  s.router.registerDevice(DEVICE_ID, s.handler);
  s.router.unregisterDevice(DEVICE_ID, other);
  assert.equal(s.router.getStats().pairedDevices, 1);
  s.router.unregisterDevice(DEVICE_ID, s.handler);
  assert.equal(s.router.getStats().pairedDevices, 0);
});
