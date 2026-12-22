'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const fs = require('node:fs');
const path = require('node:path');
const { decodeDaylog, DaylogError, crc16ccitt } = require('../lib/cloud/daylog');
const { describeEvent, resolveEventTime, isTestEvent } = require('../lib/cloud/events');
const { parseMessage, detectDeviceMessageType } = require('../lib/cloud/push');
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

test('events: an impossible reading proves the other one', () => {
  const received = 1_800_000_000_000;
  const sec = received / 1000;
  // Øst for Greenwich, lokal tid i tidsstempelet: UTC-tolkningen havner to timer inn i framtiden.
  assert.deepEqual(resolveEventTime(sec - 2 + 7200, 7200, received), { observedAt: received - 2000, basis: 'local', proven: true });
  // Vest for Greenwich, UTC i tidsstempelet: lokal-tolkningen havner i framtiden.
  assert.deepEqual(resolveEventTime(sec - 2, -18000, received), { observedAt: received - 2000, basis: 'utc', proven: true });
  // Begge mulige: nærmest mottak velges, men ingenting er bevist.
  assert.deepEqual(resolveEventTime(sec - 2, 7200, received), { observedAt: received - 2000, basis: 'utc', proven: false });
  assert.deepEqual(resolveEventTime(sec - 5, 0, received), { observedAt: received - 5000, basis: 'utc', proven: false });
});

test('events: a proven basis is kept for late deliveries', () => {
  const received = 1_800_000_000_000;
  const sec = received / 1000;
  // Hendelsen skjedde for tre timer siden, tidsstempelet er lokal tid (+2 t).
  const stamp = sec - 3 * 3600 + 7200;
  // Uten lås gjetter nærhetsregelen feil vei: den ser ut til å være én time gammel.
  assert.equal(resolveEventTime(stamp, 7200, received).observedAt, received - 3600 * 1000);
  // Med bevist grunnlag blir den riktig datert.
  assert.deepEqual(resolveEventTime(stamp, 7200, received, 'local'), { observedAt: received - 3 * 3600 * 1000, basis: 'local', proven: false });
  assert.equal(resolveEventTime(stamp, 7200, received, 'utc').observedAt, stamp * 1000);
});

test('daylog: checksum matches the published CRC-16/CCITT-FALSE check value', () => {
  // Uavhengig fasit: sjekkverdien for «123456789» er 0x29B1 for denne varianten.
  assert.equal(crc16ccitt(Buffer.from('123456789', 'ascii'), 0, 9, 0xffff), 0x29b1);
});

test('daylog: decodes the example from Safera\'s own documentation', (t) => {
  // Eksempelet er Saferas og ligger ikke i repoet. Finnes det lokalt i private/, brukes det som fasit.
  const file = path.join(__dirname, '..', 'private', 'safera-doc-example.json');
  if (!fs.existsSync(file)) {
    t.skip('private/safera-doc-example.json is not present');
    return;
  }
  const record = decodeDaylog(JSON.parse(fs.readFileSync(file, 'utf8')).data.daylog);
  assert.equal(record.crcOk, true);
  assert.equal(record.dayCount, 1142);
  assert.equal(record.timezoneSec, 7200);
  assert.equal(new Date(record.endAt).toISOString(), '2026-03-30T22:00:00.000Z');
  assert.equal(record.slotCount, 48);
  assert.equal(record.samples[0].temperature, 22.24);
  assert.equal(record.samples[0].eco2, 919);
  assert.deepEqual(record.cookings, { count: 1, slots: [33, 34, 35] });
  assert.equal(record.cookingSeconds, 1927);
  assert.equal(record.stoveType, 'induction');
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
  assert.equal(reject(eventBody(DEVICE_ID, 1, END + 120 + 30 * 60)), CATEGORY.IMPLAUSIBLE_TIME, 'half an hour ahead is not clock drift');
  assert.equal(parseMessage('event', eventBody(DEVICE_ID, 1, END + 120 + 5 * 60), NOW).kind, 'alarm_raised', 'a few minutes of drift is tolerated');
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
  assert.equal(category(() => parseMessage('daylog', daylogBody(DEVICE_ID, { endUtcSec: END + 3 * 3600 }), NOW)), CATEGORY.IMPLAUSIBLE_TIME);
});

const RID = 'a1b2c3d4e5f60718293a4b5c';

test('push: user info keeps only devices and rid', () => {
  const parsed = parseMessage('user', userBody([{ deviceID: 'Sense_A1', deviceName: ' Kitchen ' }, { deviceID: 'bad id' }, 7], RID), NOW);
  assert.deepEqual(parsed.devices, [{ id: 'Sense_A1', name: 'Kitchen' }]);
  assert.equal(parsed.rid, RID);
  assert.equal(parsed.sharedList, false, 'objects are a listing, not a confirmed share');
  const text = JSON.stringify(parsed);
  for (const secret of ['synthetic@example.invalid', 'Synthetic User', 'Nowhere']) assert.equal(text.includes(secret), false);
});

test('push: plain serials mark the list as the confirmed share', () => {
  const parsed = parseMessage('user', userBody(['Sense_A1', 'Sense_B2'], RID), NOW);
  assert.deepEqual(parsed.devices, [{ id: 'Sense_A1', name: null }, { id: 'Sense_B2', name: null }]);
  assert.equal(parsed.sharedList, true);
  assert.equal(parseMessage('user', userBody([], RID), NOW).sharedList, false);
});

test('push: a rid that is not one of ours in form is dropped', () => {
  for (const rid of ['', 'short', 'A1B2C3D4E5F60718293A4B5C', RID + '00', 42, null]) {
    assert.equal(parseMessage('user', userBody(['Sense_A1'], rid), NOW).rid, null);
  }
});

test('push: event and daylog are told apart by content', () => {
  assert.equal(detectDeviceMessageType(eventBody(DEVICE_ID, 1, END)), 'event');
  assert.equal(detectDeviceMessageType(daylogBody(DEVICE_ID, { endUtcSec: END })), 'daylog');
  assert.equal(category(() => detectDeviceMessageType({ data: { id: DEVICE_ID } })), CATEGORY.MALFORMED);
  assert.equal(category(() => detectDeviceMessageType({})), CATEGORY.PROBE);
  assert.equal(category(() => detectDeviceMessageType(userBody([DEVICE_ID], RID))), CATEGORY.MALFORMED);
});

test('setup: activation link carries the shared connection and a one-time code', () => {
  const link = setup.buildActivationLink({ sid: ' AbC123def ', token: '1111-2222-3333', rid: RID });
  assert.equal(link, 'https://cloud.safera.com/advanced/partner_login.html?sid=AbC123def&token=1111-2222-3333&redirect=' + setup.REDIRECT_URL + '&rid=' + RID);
  assert.equal(setup.REDIRECT_URL.includes('?') || setup.REDIRECT_URL.includes('&'), false);
  assert.throws(() => setup.buildActivationLink({ sid: 'a b', token: '1111-2222', rid: RID }), /invalid_sid/);
  assert.throws(() => setup.buildActivationLink({ sid: 'abcdef', token: 'x&redirect=evil', rid: RID }), /invalid_token/);
  assert.throws(() => setup.buildActivationLink({ sid: 'abcdef', rid: RID }), /invalid_token/);
  assert.throws(() => setup.buildActivationLink({ sid: 'abcdef', token: '1111-2222', rid: 'x&redirect=evil' }), /invalid_rid/);
});

test('setup: one-time codes are random and well formed', () => {
  const a = setup.generateRid();
  const b = setup.generateRid();
  assert.notEqual(a, b);
  assert.match(a, setup.RID_PATTERN);
  assert.ok(a.length <= 50, 'Safera allows at most 50 characters');
});

test('setup: partner addresses are static and carry no personal key', () => {
  const urls = setup.buildPartnerUrls({ deviceWebhookId: 'dev123', userWebhookId: 'usr456' });
  assert.deepEqual(urls, {
    event: 'https://webhooks.athom.com/webhook/dev123?t=event',
    daylog: 'https://webhooks.athom.com/webhook/dev123?t=daylog',
    user: 'https://webhooks.athom.com/webhook/usr456?t=user',
  });
  assert.equal(setup.buildPartnerUrls({ deviceWebhookId: 'dev123' }), null);
  assert.equal(setup.DEVICE_KEY_PATH, 'body.data.id');
  assert.equal(setup.USER_KEY_PATH, 'body.data.rid');
});

test('setup: masking hides identifiers', () => {
  assert.equal(setup.maskId('Sense_4DB009'), '••••09');
  assert.equal(setup.maskId('abc'), '••••');
  assert.equal(setup.maskId(undefined), '');
});

test('events: on-time delivery beats an earlier proof, so one bad event cannot age every alarm', () => {
  const received = 1_800_000_000_000;
  const sec = received / 1000;
  // Grunnlaget er (feilaktig) låst til lokal tid. En ekte hendelse med UTC-tid kommer i tide.
  assert.deepEqual(resolveEventTime(sec - 3, 7200, received, 'local'), { observedAt: received - 3000, basis: 'utc', proven: false });
  // Og motsatt vei.
  assert.deepEqual(resolveEventTime(sec - 3 + 7200, 7200, received, 'utc'), { observedAt: received - 3000, basis: 'local', proven: true });
  // Låsen brukes bare når ingen av tolkningene ser ut som en levering i tide.
  assert.equal(resolveEventTime(sec - 40 * 60, 7200, received, 'local').basis, 'local');
  assert.equal(resolveEventTime(sec - 40 * 60, 7200, received, 'utc').basis, 'utc');
});
