'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { decodeDaylog, DaylogError } = require('../lib/cloud/daylog');
const { describeEvent, resolveEventTime, isTestEvent } = require('../lib/cloud/events');
const { parseMessage } = require('../lib/cloud/push');
const { CATEGORY, PushError } = require('../lib/cloud/errors');
const setup = require('../lib/cloud/setup');
const { DEVICE_ID, buildDaylog, daylogBody, eventBody, userBody } = require('./helpers/fixtures');

const END = 1798761600; // 2027-01-01T00:00:00Z
const NOW = (END + 120) * 1000;

function category(fn) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof PushError, `expected PushError, got ${err}`);
    return err.category;
  }
  return null;
}

test('daylog: decodes time, slots and units', () => {
  const record = decodeDaylog(Array.from(buildDaylog({ endUtcSec: END, timezoneSec: 3600, cookingSeconds: 1800, cookings: 2 })));
  assert.equal(record.endAt, END * 1000, 'local epoch minus timezone gives UTC');
  assert.equal(record.samples.length, 48);
  assert.equal(record.samples[47].observedAt, END * 1000, 'last slot ends at the record end');
  assert.equal(record.samples[0].observedAt, (END - 47 * 1800) * 1000, 'slot 0 is the oldest');
  assert.equal(record.samples[0].temperature, 21.5);
  assert.equal(record.samples[47].temperature, 21.97);
  assert.equal(record.samples[0].tvoc, 300, 'tvoc is value * 100 µg/m³');
  assert.equal(record.samples[0].aqi, 20, 'aqi is value * 2');
  assert.equal(record.cookingSeconds, 1800);
  assert.equal(record.cookings.count, 2);
  assert.equal(record.stoveType, 'induction');
  assert.equal(record.crcOk, true);
});

test('daylog: negative timezone is read as signed', () => {
  const record = decodeDaylog(Array.from(buildDaylog({ endUtcSec: END, timezoneSec: -18000 })));
  assert.equal(record.timezoneSec, -18000);
  assert.equal(record.endAt, END * 1000);
});

test('daylog: without eCO2 the air quality values are unknown, not zero', () => {
  const record = decodeDaylog(Array.from(buildDaylog({ airQuality: false })));
  assert.equal(record.hasAirQuality, false);
  assert.equal(record.samples[10].eco2, null);
  assert.equal(record.samples[10].pm25, null);
  assert.equal(record.samples[10].tvoc, null);
  assert.equal(record.samples[10].temperature !== null, true);
});

test('daylog: battery flags and partial records', () => {
  const record = decodeDaylog(Array.from(buildDaylog({ miuFailures: 1 << 9, slots: 10, lengthSec: 18000 })));
  assert.equal(record.batteryLow, true);
  assert.equal(record.samples.length, 10);
});

test('daylog: rejects wrong length, bad checksum, bad bytes, unknown version and shapes', () => {
  const code = (input) => {
    try { decodeDaylog(input); } catch (err) { assert.ok(err instanceof DaylogError); return err.code; }
    return null;
  };
  const good = Array.from(buildDaylog());
  assert.equal(code(good.slice(0, 511)), 'wrong_length');
  const corrupt = good.slice(); corrupt[50] ^= 0xff;
  assert.equal(code(corrupt), 'crc_mismatch');
  const bad = good.slice(); bad[3] = 300;
  assert.equal(code(bad), 'invalid_byte');
  assert.equal(code(Array.from(buildDaylog({ version: 5 }))), 'unsupported_version');
  assert.equal(code('AAAA'), 'unsupported_shape');
  assert.equal(code({ type: 'Other', data: good }), 'unsupported_shape');
  assert.equal(code(null), 'unsupported_shape');
});

test('events: known, experimental and unknown codes', () => {
  assert.deepEqual(describeEvent(1), { code: 1, name: 'stove_alarm', kind: 'alarm_raised', known: true });
  assert.equal(describeEvent(21).kind, 'alarm_cleared');
  assert.equal(describeEvent(104).kind, 'notice');
  assert.equal(describeEvent(104).known, false);
  assert.equal(describeEvent(999).name, 'unknown_999');
  assert.equal(isTestEvent(24), true);
  assert.equal(isTestEvent(1), false);
});

test('events: fire extinguishing and unknown codes never change alarm state', () => {
  for (const code of [16, 5, 31, 999]) assert.equal(describeEvent(code).kind, 'notice');
});

test('events: timestamp basis is chosen by plausibility', () => {
  const received = 1_800_000_000_000;
  const sec = received / 1000;
  assert.deepEqual(resolveEventTime(sec - 2, 7200, received), { observedAt: received - 2000, basis: 'utc' });
  assert.deepEqual(resolveEventTime(sec - 2 + 7200, 7200, received), { observedAt: received - 2000, basis: 'local' });
  assert.equal(resolveEventTime(sec - 5, 0, received).basis, 'utc');
});

test('push: parses a documented event shape', () => {
  const parsed = parseMessage('event', eventBody(DEVICE_ID, 1, END + 100), NOW);
  assert.equal(parsed.kind, 'alarm_raised');
  assert.equal(parsed.deviceId, DEVICE_ID);
  assert.equal(parsed.observedAt, (END + 100) * 1000);
  assert.match(parsed.eventId, /^e\|Sense_TEST01\|1\|/);
});

test('push: accepts JSON strings for body and data', () => {
  const body = eventBody(DEVICE_ID, 3, END + 100);
  assert.equal(parseMessage('event', JSON.stringify(body), NOW).kind, 'cooking_started');
  assert.equal(parseMessage('event', { data: JSON.stringify(body.data) }, NOW).kind, 'cooking_started');
});

test('push: rejects malformed events', () => {
  const reject = (body) => category(() => parseMessage('event', body, NOW));
  assert.equal(reject({}), CATEGORY.PROBE);
  assert.equal(reject('not json'), CATEGORY.MALFORMED);
  assert.equal(reject([1, 2]), CATEGORY.MALFORMED);
  assert.equal(reject({ data: 5 }), CATEGORY.MALFORMED);
  assert.equal(reject({ data: { event: { code: 1, timestamp: END } } }), CATEGORY.MALFORMED);
  assert.equal(reject({ data: { id: '../etc', event: { code: 1, timestamp: END } } }), CATEGORY.MALFORMED);
  assert.equal(reject({ data: { id: DEVICE_ID, event: { timestamp: END } } }), CATEGORY.MALFORMED);
  assert.equal(reject({ data: { id: DEVICE_ID, event: { code: 'x', timestamp: END } } }), CATEGORY.MALFORMED);
  assert.equal(reject({ data: { id: DEVICE_ID, event: { code: 1 } } }), CATEGORY.MALFORMED);
  assert.equal(reject(eventBody(DEVICE_ID, 1, END, { timezone: 999999 })), CATEGORY.MALFORMED);
  assert.equal(reject(eventBody(DEVICE_ID, 1, END - 40 * 86400)), CATEGORY.IMPLAUSIBLE_TIME);
  assert.equal(reject(eventBody(DEVICE_ID, 1, END + 5 * 86400)), CATEGORY.IMPLAUSIBLE_TIME);
  assert.equal(reject({ data: { id: DEVICE_ID, event: {}, pad: 'x'.repeat(20000) } }), CATEGORY.TOO_LARGE);
  assert.equal(category(() => parseMessage('nonsense', eventBody(DEVICE_ID, 1, END), NOW)), CATEGORY.MALFORMED);
});

test('push: parses a daylog and maps decoder failures to categories', () => {
  const parsed = parseMessage('daylog', daylogBody(DEVICE_ID, { endUtcSec: END }), NOW);
  assert.equal(parsed.type, 'daylog');
  assert.equal(parsed.observedAt, END * 1000);
  const bad = daylogBody(DEVICE_ID, { endUtcSec: END });
  bad.data.daylog.data[100] ^= 1;
  assert.equal(category(() => parseMessage('daylog', bad, NOW)), CATEGORY.MALFORMED);
  assert.equal(category(() => parseMessage('daylog', daylogBody(DEVICE_ID, { version: 9 }), NOW)), CATEGORY.UNSUPPORTED);
  assert.equal(category(() => parseMessage('daylog', { data: { id: DEVICE_ID, daylog: 'abc' } }, NOW)), CATEGORY.UNSUPPORTED);
  assert.equal(category(() => parseMessage('daylog', daylogBody(DEVICE_ID, { endUtcSec: END - 90 * 86400 }), NOW)), CATEGORY.IMPLAUSIBLE_TIME);
});

test('push: user info keeps only devices and rid', () => {
  const parsed = parseMessage('user', userBody([{ deviceID: 'Sense_A1', deviceName: ' Kitchen ' }, 'Sense_B2', { deviceID: 'bad id' }, 7], 'abc'), NOW);
  assert.deepEqual(parsed.devices, [{ id: 'Sense_A1', name: 'Kitchen' }, { id: 'Sense_B2', name: null }]);
  assert.equal(parsed.rid, 'abc');
  const text = JSON.stringify(parsed);
  for (const secret of ['synthetic@example.invalid', 'Synthetic User', 'Nowhere']) assert.equal(text.includes(secret), false);
});

test('setup: key ring keeps the old key until the new one is proven', () => {
  const ring = new setup.KeyRing({ current: 'old-key' });
  assert.equal(ring.match('old-key'), 'current');
  assert.equal(ring.match(''), null);
  assert.equal(ring.match(undefined), null);
  const pending = ring.beginRotation();
  assert.equal(ring.beginRotation(), pending, 'starting twice does not create a second key');
  assert.equal(ring.match('old-key'), 'current');
  assert.equal(ring.match(pending), 'pending');
  assert.equal(ring.promote(), true);
  assert.equal(ring.match('old-key'), null);
  assert.equal(ring.match(pending), 'current');
  assert.equal(ring.promote(), false);
});

test('setup: cancelled rotation leaves everything as it was', () => {
  const ring = new setup.KeyRing({ current: 'old-key' });
  const pending = ring.beginRotation();
  assert.equal(ring.cancelRotation(), true);
  assert.equal(ring.match(pending), null);
  assert.equal(ring.match('old-key'), 'current');
  assert.deepEqual(new setup.KeyRing(ring.toJSON()).toJSON(), { current: 'old-key', pending: null });
});

test('setup: generated keys are long and unique', () => {
  const a = new setup.KeyRing().current;
  const b = new setup.KeyRing().current;
  assert.notEqual(a, b);
  assert.ok(a.length >= 32);
});

test('setup: webhook urls and activation link', () => {
  const urls = setup.buildWebhookUrls({ webhookId: 'abc123', homeyId: 'homey1', key: 'k-1' });
  assert.equal(urls.event, 'https://webhooks.athom.com/webhook/abc123?homey=homey1&k=k-1&t=event');
  assert.ok(urls.daylog.endsWith('&t=daylog'));
  assert.ok(urls.user.endsWith('&t=user'));
  assert.equal(setup.buildWebhookUrls({ webhookId: '', homeyId: 'h', key: 'k' }), null);

  const link = setup.buildActivationLink({ sid: ' AbC123def ', token: '1111-2222-3333', rid: 'rid1' });
  assert.ok(link.startsWith('https://cloud.safera.com/advanced/partner_login.html?sid=AbC123def&token=1111-2222-3333&redirect=https://github.com/'));
  assert.ok(link.endsWith('&rid=rid1'));
  assert.equal(setup.REDIRECT_URL.includes('?') || setup.REDIRECT_URL.includes('&'), false);
  assert.throws(() => setup.buildActivationLink({ sid: 'a b', token: '1111-2222', rid: 'r' }), /invalid_sid/);
  assert.throws(() => setup.buildActivationLink({ sid: 'abcdef', token: 'x&redirect=evil', rid: 'r' }), /invalid_token/);
  assert.throws(() => setup.buildActivationLink({ sid: 'abcdef', rid: 'r' }), /invalid_token/);
});

test('setup: masking hides identifiers and keys', () => {
  assert.equal(setup.maskId('Sense_4DB009'), '••••B009');
  assert.equal(setup.maskId('abc'), '••••');
  const masked = setup.maskUrl('https://webhooks.athom.com/webhook/56db7fb12dcf?homey=5f8a9b7c&k=SECRETKEY&t=event');
  assert.equal(masked.includes('SECRETKEY'), false);
  assert.equal(masked.includes('56db7fb12dcf'), false);
  assert.equal(masked.includes('5f8a9b7c'), false);
  assert.ok(masked.endsWith('&t=event'));
});
