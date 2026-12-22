'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { EventRouter, RateLimiter, describeShape, SESSION_TTL_MS } = require('../lib/services/event-router');
const { WebhookManager } = require('../lib/services/webhook-manager');
const { DEVICE_ID, OTHER_ID, daylogBody, eventBody, userBody } = require('./helpers/fixtures');

const T0 = 1798761600;

function setup(options = {}) {
  let now = (T0 + 10) * 1000;
  const saved = { dedupe: null, sessionChanges: 0 };
  const router = new EventRouter({
    clock: () => now,
    dedupeEntries: options.dedupeEntries,
    onDedupeChanged: (entries) => { saved.dedupe = entries; },
    onSessionsChanged: () => { saved.sessionChanges += 1; },
    onShareConfirmed: options.onShareConfirmed,
    isAllowed: options.isAllowed,
    limiter: options.limiter,
    deviceLimit: options.deviceLimit,
  });
  const received = { events: [], daylogs: [] };
  const handler = {
    onSaferaEvent: async (e) => { received.events.push(e); },
    onSaferaDaylog: async (d) => { received.daylogs.push(d); },
  };
  return { router, saved, received, handler, advance: (sec) => { now += sec * 1000; } };
}

const dev = (body) => ({ headers: {}, query: {}, body });

test('routes an event and a daylog for a paired device', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  assert.deepEqual(await s.router.handleMessage('device', dev(eventBody(DEVICE_ID, 1, T0))), { ok: true, type: 'event' });
  assert.deepEqual(await s.router.handleMessage('device', dev(daylogBody(DEVICE_ID, { endUtcSec: T0 }))), { ok: true, type: 'daylog' });
  assert.equal(s.received.events[0].kind, 'alarm_raised');
  assert.equal(s.received.daylogs.length, 1);
});

test('a serial that is not paired here is rejected and leaves no trace', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  const result = await s.router.handleMessage('device', dev(eventBody(OTHER_ID, 1, T0)));
  assert.deepEqual(result, { ok: false, category: 'unknown_device' });
  assert.equal(s.received.events.length, 0);
  assert.equal(s.router.getStats().accepted, 0);
  assert.equal(s.router.getStats().lastRejectedCategory, 'unknown_device');
  // Etter paring spilles ingenting av det som kom før.
  s.router.registerDevice(OTHER_ID, s.handler);
  assert.equal(s.received.events.length, 0);
});

test('events never make a device available for pairing', async () => {
  const s = setup();
  const rid = s.router.openSession();
  await s.router.handleMessage('device', dev(eventBody(OTHER_ID, 24, T0)));
  assert.deepEqual(s.router.getSession(rid).devices, []);
});

test('duplicates are delivered once, also after a restart', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  const message = dev(eventBody(DEVICE_ID, 1, T0));
  await s.router.handleMessage('device', message);
  assert.deepEqual(await s.router.handleMessage('device', message), { ok: false, category: 'duplicate' });
  assert.equal(s.received.events.length, 1);
  assert.equal(s.router.getStats().lastRejectedCategory, null, 'a duplicate is not reported as a problem');

  const restarted = setup({ dedupeEntries: JSON.parse(JSON.stringify(s.saved.dedupe)) });
  restarted.router.registerDevice(DEVICE_ID, restarted.handler);
  assert.equal((await restarted.router.handleMessage('device', message)).category, 'duplicate');
  assert.equal(restarted.received.events.length, 0);

  const daylog = dev(daylogBody(DEVICE_ID, { endUtcSec: T0 }));
  await s.router.handleMessage('device', daylog);
  assert.equal((await s.router.handleMessage('device', daylog)).category, 'duplicate');
});

test('malformed, unsupported, probe and misrouted messages are counted by category', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  const category = async (slot, body) => (await s.router.handleMessage(slot, dev(body))).category;
  assert.equal(await category('device', {}), 'probe');
  assert.equal(await category('device', { data: {} }), 'malformed');
  assert.equal(await category('device', 'not json'), 'malformed');
  assert.equal(await category('device', daylogBody(DEVICE_ID, { version: 7 })), 'unsupported');
  assert.equal(await category('device', userBody([DEVICE_ID], 'a'.repeat(24))), 'malformed', 'user info on the device webhook is not accepted');
  assert.equal(await category('bogus', eventBody(DEVICE_ID, 1, T0)), 'malformed');
  assert.equal((await s.router.handleMessage('device', undefined)).category, 'malformed');
  assert.equal(s.router.getStats().accepted, 0);
  assert.equal(s.received.events.length, 0);
});

test('rate limit holds, then recovers in the next window', async () => {
  const s = setup({ limiter: new RateLimiter({ limit: 2, windowMs: 60000 }) });
  // Meldinger som ikke hører til en komfyrvakt vi følger, deler ett felles budsjett.
  const junk = (i) => dev(eventBody('Sense_NOBODY', 1, T0 + i));
  assert.equal((await s.router.handleMessage('device', junk(1))).category, 'unknown_device');
  assert.equal((await s.router.handleMessage('device', junk(2))).category, 'unknown_device');
  assert.equal((await s.router.handleMessage('device', junk(3))).category, 'rate_limited');
  s.advance(61);
  assert.equal((await s.router.handleMessage('device', junk(4))).category, 'unknown_device');
});

test('one flooded stove guard cannot starve another, or a sign-in', async () => {
  const s = setup({ deviceLimit: 3, limiter: new RateLimiter({ limit: 5 }) });
  const other = { events: [] };
  s.router.registerDevice(DEVICE_ID, s.handler);
  s.router.registerDevice(OTHER_ID, { onSaferaEvent: async (e) => { other.events.push(e); }, onSaferaDaylog: async () => {} });
  let limited = 0;
  // Tusen meldinger adressert til én komfyrvakt, både gyldige og søppel.
  for (let i = 0; i < 1000; i++) {
    const body = i % 2 ? eventBody(DEVICE_ID, 6, T0 + i) : { data: { id: DEVICE_ID, junk: i } };
    if ((await s.router.handleMessage('device', dev(body))).category === 'rate_limited') limited += 1;
  }
  assert.equal(limited, 997);
  assert.equal((await s.router.handleMessage('device', dev(eventBody(OTHER_ID, 1, T0)))).ok, true);
  assert.equal(other.events[0].kind, 'alarm_raised', 'the alarm from the other stove guard still gets through');
  const rid = s.router.openSession();
  assert.equal((await s.router.handleMessage('user', dev(userBody([OTHER_ID], rid)))).ok, true, 'and so does a sign-in');
});

test('a paired serial that Safera never confirmed is treated as unknown', async () => {
  const allowed = new Set([DEVICE_ID]);
  const s = setup({ isAllowed: (id) => allowed.has(id) });
  s.router.registerDevice(DEVICE_ID, s.handler);
  s.router.registerDevice(OTHER_ID, s.handler);
  assert.equal((await s.router.handleMessage('device', dev(eventBody(OTHER_ID, 1, T0)))).category, 'unknown_device');
  assert.equal((await s.router.handleMessage('device', dev(eventBody(DEVICE_ID, 1, T0)))).ok, true);
  assert.equal(s.received.events.length, 1);
});

test('a confirmed share is reported once per confirmation, a listing is not', async () => {
  const confirmed = [];
  const s = setup({ onShareConfirmed: (ids) => confirmed.push(ids) });
  const rid = s.router.openSession();
  await s.router.handleMessage('user', dev(userBody([{ deviceID: DEVICE_ID, deviceName: 'Kitchen' }], rid)));
  assert.deepEqual(confirmed, []);
  await s.router.handleMessage('user', dev(userBody([DEVICE_ID], rid)));
  assert.deepEqual(confirmed, [[DEVICE_ID]]);
  await s.router.handleMessage('user', dev(userBody([DEVICE_ID], 'f'.repeat(24))));
  assert.equal(confirmed.length, 1, 'a share without our code confirms nothing');
});

test('user info is accepted only with a one-time code from an open session', async () => {
  const s = setup();
  const rid = s.router.openSession();
  for (const wrong of ['f'.repeat(24), '', undefined, 'not-a-rid']) {
    const result = await s.router.handleMessage('user', dev(userBody([DEVICE_ID], wrong)));
    assert.deepEqual(result, { ok: false, category: 'unauthorized' });
  }
  assert.equal(s.router.getSession(rid).lastAt, null);
  assert.equal((await s.router.handleMessage('user', dev(userBody([DEVICE_ID], rid)))).ok, true);
  s.router.closeSession(rid);
  assert.equal((await s.router.handleMessage('user', dev(userBody([DEVICE_ID], rid)))).category, 'unauthorized', 'a closed session no longer accepts anything');
});

test('consent flow: listing first, then the confirmed share, in either order', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  const seen = [];
  s.router.subscribe((summary) => seen.push(summary));
  const rid = s.router.openSession();
  const listing = userBody([{ deviceID: DEVICE_ID, deviceName: 'Hallway' }, { deviceID: OTHER_ID, deviceName: 'Kitchen' }, { deviceID: 'Sense_THIRD', deviceName: 'Cabin' }], rid);
  const share = userBody([OTHER_ID], rid);

  await s.router.handleMessage('user', dev(listing));
  let session = s.router.getSession(rid);
  assert.equal(session.confirmed, false, 'a listing of the account is not a share');
  assert.equal(session.devices.length, 3);

  await s.router.handleMessage('user', dev(share));
  session = s.router.getSession(rid);
  assert.equal(session.confirmed, true);
  assert.deepEqual(session.devices, [{ id: OTHER_ID, name: 'Kitchen', paired: false }], 'only the shared device, with the name from the listing');
  assert.deepEqual(seen.map((x) => x.confirmed), [false, true]);
  assert.equal(JSON.stringify(seen).includes('example.invalid'), false);

  // Kommer listingen etter bekreftelsen, skal den ikke oppheve den.
  await s.router.handleMessage('user', dev(listing));
  assert.equal(s.router.getSession(rid).confirmed, true);
  assert.deepEqual(s.router.getSession(rid).devices.map((d) => d.id), [OTHER_ID]);
});

test('a session marks devices that are already paired', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  const rid = s.router.openSession();
  await s.router.handleMessage('user', dev(userBody([DEVICE_ID, OTHER_ID], rid)));
  assert.deepEqual(s.router.getSession(rid).devices.map((d) => [d.id, d.paired]), [[DEVICE_ID, true], [OTHER_ID, false]]);
});

test('sessions expire, are bounded, and report changes', async () => {
  const s = setup();
  const first = s.router.openSession();
  assert.deepEqual(s.router.activeRids(), [first]);
  s.advance(SESSION_TTL_MS / 1000 + 1);
  // Økten er utløpt i det øyeblikket tiden er gått, også før noen har ryddet.
  assert.equal(s.router.getSession(first), null);
  assert.deepEqual(s.router.activeRids(), []);
  assert.equal((await s.router.handleMessage('user', dev(userBody([DEVICE_ID], first)))).category, 'unauthorized');
  const rids = [];
  for (let i = 0; i < 7; i++) rids.push(s.router.openSession());
  assert.equal(s.router.activeRids().length, 4);
  assert.equal(s.router.getSession(rids[0]), null, 'the oldest session is dropped first');
  assert.ok(s.saved.sessionChanges >= 8);
  assert.equal(new Set(rids).size, 7);
});

test('listeners: no leak after unsubscribe, a failing one does not break routing', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  const seen = [];
  s.router.subscribe(() => { throw new Error('boom'); });
  const unsubscribe = s.router.subscribe((summary) => seen.push(summary));
  await s.router.handleMessage('device', dev(eventBody(DEVICE_ID, 24, T0)));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].test, true);
  unsubscribe();
  await s.router.handleMessage('device', dev(eventBody(DEVICE_ID, 3, T0 + 1)));
  assert.equal(seen.length, 1);
});

test('a failing device handler does not break the router', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, { onSaferaEvent: async () => { throw new Error('boom'); }, onSaferaDaylog: async () => {} });
  assert.equal((await s.router.handleMessage('device', dev(eventBody(DEVICE_ID, 1, T0)))).ok, true);
});

test('unregister only removes the handler that registered', () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  s.router.unregisterDevice(DEVICE_ID, { onSaferaEvent: async () => {} });
  assert.deepEqual(s.router.pairedIds(), [DEVICE_ID]);
  s.router.unregisterDevice(DEVICE_ID, s.handler);
  assert.deepEqual(s.router.pairedIds(), []);
});

test('shape summary holds field names and types, never values', async () => {
  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  const rid = s.router.openSession();
  await s.router.handleMessage('device', dev(daylogBody(DEVICE_ID, { endUtcSec: T0 })));
  await s.router.handleMessage('user', dev(userBody([{ deviceID: OTHER_ID, deviceName: 'Kitchen' }], rid)));
  const { shapes } = s.router.getStats();
  assert.deepEqual(shapes.device, { data: { id: 'string(12)', daylog: { type: 'string(6)', data: { length: 512, of: 'number' } } } });
  assert.equal(shapes.user.data.email, 'string(25)');
  assert.deepEqual(shapes.user.data.devices, { length: 1, of: { deviceID: 'string(12)', deviceName: 'string(7)' } });
  const text = JSON.stringify(shapes);
  for (const value of [DEVICE_ID, OTHER_ID, 'Kitchen', 'synthetic@example.invalid', rid]) assert.equal(text.includes(value), false);
  assert.equal(describeShape('{"data":"x"}'), 'string(12)');
  assert.equal(describeShape({ data: '{"id":1}' }).data, 'string(8)', 'a JSON string inside data is visible as such');
});

test('shape summary is safe against hostile bodies', async () => {
  let deep = [];
  const top = deep;
  for (let i = 0; i < 20000; i++) { const inner = []; deep.push(inner); deep = inner; }
  assert.doesNotThrow(() => describeShape(top), 'deeply nested arrays do not overflow the stack');
  const named = describeShape({ 'evil <b>name</b>': 1, 'a\nb': 2 });
  assert.deepEqual(Object.keys(named), ['evil??b?name??b?', 'a?b'], 'field names cannot carry text into pasted diagnostics');
  describeShape(JSON.parse('{"__proto__":{"polluted":true}}'));
  assert.equal({}.polluted, undefined);

  const s = setup();
  s.router.registerDevice(DEVICE_ID, s.handler);
  await s.router.handleMessage('device', dev({ data: { id: DEVICE_ID, event: {}, pad: 'x'.repeat(20000) } }));
  assert.equal(s.router.getStats().rejected.too_large, 1);
  assert.equal(s.router.getStats().shapes.device, null, 'an oversized body is not described');
  assert.equal((await s.router.handleMessage('device', dev(top))).category, 'malformed');
});

// ------------------------------------------------------------- WebhookManager

function manager({ fail = () => false } = {}) {
  const calls = [];
  const live = new Set();
  const messages = [];
  const m = new WebhookManager({
    createWebhook: async (id, secret, data) => {
      if (fail(id)) throw new Error('offline');
      assert.equal([...live].some((w) => w.id === id), false, 'never two registrations for the same webhook');
      const webhook = { id, secret, data, on(event, fn) { this.handler = fn; }, async unregister() { live.delete(this); calls.push(['unregister', id]); } };
      live.add(webhook);
      calls.push(['create', id, data.$keys.slice()]);
      return webhook;
    },
    onMessage: (slot, message) => messages.push([slot, message]),
  });
  m.configure({ device: { id: 'dev', secret: 's1' }, user: { id: 'usr', secret: 's2' } });
  return { m, calls, live, messages };
}

test('webhooks: nothing is registered without keys', async () => {
  const { m, calls } = manager();
  await m.sync();
  assert.deepEqual(calls, []);
  assert.equal(m.isHealthy(), true);
  assert.equal(m.getStatus().problem, null);
});

test('webhooks: registers the wanted keys and routes messages by slot', async () => {
  const { m, calls, live, messages } = manager();
  m.setKeys('device', ['b', 'a', 'a', '', null]);
  await m.sync();
  assert.deepEqual(calls, [['create', 'dev', ['a', 'b']]]);
  assert.equal(m.isRegisteredFor('device', 'a'), true);
  assert.equal(m.isRegisteredFor('device', 'c'), false);
  assert.equal(m.isRegisteredFor('user', 'a'), false);
  [...live][0].handler({ body: 1 });
  assert.deepEqual(messages, [['device', { body: 1 }]]);
});

test('webhooks: an unchanged key set causes no traffic, a changed one replaces the registration', async () => {
  const { m, calls, live } = manager();
  m.setKeys('device', ['a']);
  await m.sync();
  m.setKeys('device', ['a']);
  await m.sync();
  await m.sync();
  assert.equal(calls.length, 1);
  m.setKeys('device', ['a', 'b']);
  m.setKeys('user', ['rid1']);
  await m.sync();
  assert.deepEqual(calls.slice(1), [['unregister', 'dev'], ['create', 'dev', ['a', 'b']], ['create', 'usr', ['rid1']]]);
  assert.equal(live.size, 2);
});

test('webhooks: concurrent syncs are serialised', async () => {
  const { m, calls, live } = manager();
  m.setKeys('device', ['a']);
  const first = m.sync();
  m.setKeys('device', ['a', 'b']);
  const second = m.sync();
  m.setKeys('device', ['c']);
  await Promise.all([first, second, m.sync()]);
  assert.equal(live.size, 1);
  assert.deepEqual([...live][0].data.$keys, ['c']);
  assert.equal(calls.filter((c) => c[0] === 'create').length - calls.filter((c) => c[0] === 'unregister').length, 1);
});

test('webhooks: removing the last key unregisters', async () => {
  const { m, live } = manager();
  m.setKeys('user', ['rid1']);
  await m.sync();
  m.setKeys('user', []);
  await m.sync();
  assert.equal(live.size, 0);
  assert.equal(m.isHealthy(), true);
});

test('webhooks: a failed registration is reported and retried on the next sync', async () => {
  let down = true;
  const { m, live } = manager({ fail: () => down });
  m.setKeys('device', ['a']);
  await m.sync();
  assert.equal(m.getStatus().problem, 'registration_failed');
  assert.equal(m.isHealthy(), false);
  assert.equal(m.isRegisteredFor('device', 'a'), false);
  down = false;
  await m.sync();
  assert.equal(m.getStatus().problem, null);
  assert.equal(live.size, 1);
});

test('webhooks: missing configuration is a distinct problem', async () => {
  const { m, calls } = manager();
  m.configure({ device: { id: 'dev', secret: 's1' }, user: null });
  m.setKeys('device', ['a']);
  m.setKeys('user', ['rid1']);
  await m.sync();
  assert.equal(m.isConfigured(), false);
  assert.equal(m.getStatus().problem, 'not_configured');
  assert.deepEqual(calls, [['create', 'dev', ['a']]]);
});

test('webhooks: stop unregisters everything and stays stopped', async () => {
  const { m, live } = manager();
  m.setKeys('device', ['a']);
  m.setKeys('user', ['rid1']);
  await m.sync();
  assert.equal(live.size, 2);
  await m.stop();
  assert.equal(live.size, 0);
  await m.sync();
  assert.equal(live.size, 0);
});

test('bodies that arrive as JSON text count against their stove guard, not the shared budget', async () => {
  const s = setup({ deviceLimit: 3, limiter: new RateLimiter({ limit: 5 }) });
  s.router.registerDevice(DEVICE_ID, s.handler);
  let accepted = 0;
  for (let i = 0; i < 50; i++) {
    const body = eventBody(DEVICE_ID, 6, T0 + i);
    const asText = i % 2 ? JSON.stringify(body) : { data: JSON.stringify(body.data) };
    if ((await s.router.handleMessage('device', dev(asText))).ok) accepted += 1;
  }
  assert.equal(accepted, 3);
  assert.equal(s.received.events.length, 3);
  // Fellesbudsjettet (fem) er urørt: en innlogging slipper fortsatt gjennom.
  const rid = s.router.openSession();
  assert.equal((await s.router.handleMessage('user', dev(userBody([OTHER_ID], rid)))).ok, true);
  // Tekst som ikke er JSON, eller er for stor, skader ikke og regnes mot fellesbudsjettet.
  assert.equal((await s.router.handleMessage('device', dev('{not json'))).category, 'malformed');
  assert.equal((await s.router.handleMessage('device', dev('x'.repeat(40000)))).category, 'too_large');
});
