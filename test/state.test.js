'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createState, reviveState, applyEvent, applyDaylog, forgetAspects } = require('../lib/normalized/reducer');
const caps = require('../lib/normalized/capabilities');
const fresh = require('../lib/normalized/freshness');
const { parseMessage } = require('../lib/cloud/push');
const { buildDiagnostics } = require('../lib/services/diagnostics');
const { DedupeStore } = require('../lib/services/dedupe');
const { DEVICE_ID, daylogBody, eventBody } = require('./helpers/fixtures');

const T0 = 1798761600; // sekunder
const HOUR = 3600;

const ev = (code, atSec, receivedSec = atSec + 2, extra) => parseMessage('event', eventBody(DEVICE_ID, code, atSec, extra), receivedSec * 1000);
const log = (options, receivedSec) => parseMessage('daylog', daylogBody(DEVICE_ID, options), receivedSec * 1000);
const triggers = (result) => result.effects.map((e) => e.trigger);

test('freshness: classification and fail-safe comparisons', () => {
  const now = 1_800_000_000_000;
  assert.equal(fresh.classify(null, now), 'unknown');
  assert.equal(fresh.classify(0, now), 'unknown');
  assert.equal(fresh.classify(now - 10 * fresh.MINUTE, now), 'fresh');
  assert.equal(fresh.classify(now - 5 * fresh.HOUR, now), 'delayed');
  assert.equal(fresh.classify(now - 40 * fresh.HOUR, now), 'stale');
  assert.equal(fresh.classify(now + fresh.HOUR, now), 'unknown', 'a future observation is not fresh');
  assert.equal(fresh.isFresherThan(null, now, fresh.HOUR), false);
  assert.equal(fresh.isFresherThan(now - 2 * fresh.HOUR, now, fresh.HOUR), false);
  assert.equal(fresh.isFresherThan(now - 10, now, fresh.HOUR), true);
  assert.equal(fresh.ageMinutes(now - 90 * 1000, now), 1);
  assert.equal(fresh.ageMinutes(undefined, now), null);
});

test('dedupe: bounded, serialisable and survives a restart', () => {
  const store = new DedupeStore({ limit: 3 });
  assert.equal(store.add('a', 1), true);
  assert.equal(store.add('a', 2), false);
  store.add('b', 2); store.add('c', 3); store.add('d', 4);
  assert.equal(store.size, 3);
  assert.equal(store.has('a'), false, 'oldest entry is dropped');
  const restored = new DedupeStore({ limit: 3, entries: JSON.parse(JSON.stringify(store)) });
  assert.equal(restored.add('d', 9), false);
  assert.equal(new DedupeStore({ entries: 'garbage' }).size, 0);
});

test('a new device starts with everything unknown', () => {
  const state = createState();
  const values = caps.toCapabilityValues(state, T0 * 1000);
  assert.equal(values.alarm_generic, null);
  assert.equal(values.safera_cooking, null);
  assert.equal(values.safera_alarm_battery, null);
  assert.equal(values.measure_temperature, null);
  assert.equal(values.safera_cooking_minutes_day, null);
  assert.equal(values.safera_data_quality, 'unknown');
  assert.equal(caps.resolveAlarm(state.alarm, state, T0 * 1000), 'unknown');
});

test('alarm: raise and explicit clear, each triggers once', () => {
  let r = applyEvent(createState(), ev(1, T0));
  assert.equal(r.state.alarm.state, 'active');
  assert.deepEqual(triggers(r), ['cooking_alarm_raised', 'safera_event_received']);
  assert.equal(r.effects[0].tokens.type, 'stove_alarm');
  assert.equal(r.effects[0].tokens.delay, 2);
  assert.equal(caps.toCapabilityValues(r.state, (T0 + 5) * 1000).alarm_generic, true);

  r = applyEvent(r.state, ev(21, T0 + 60));
  assert.equal(r.state.alarm.state, 'clear');
  assert.deepEqual(triggers(r), ['cooking_alarm_cleared', 'safera_event_received']);
  assert.equal(caps.toCapabilityValues(r.state, (T0 + 70) * 1000).alarm_generic, false);
});

test('alarm: an active alarm is never cleared by silence, a daylog or a lost link', () => {
  let state = applyEvent(createState(), ev(1, T0)).state;
  const weekLater = (T0 + 7 * 24 * HOUR) * 1000;
  assert.equal(caps.resolveAlarm(state.alarm, state, weekLater), 'active');
  assert.equal(caps.toCapabilityValues(state, weekLater).alarm_generic, true);

  state = applyDaylog(state, log({ endUtcSec: T0 + 24 * HOUR, alarms: 0 }, T0 + 24 * HOUR + 60)).state;
  assert.equal(state.alarm.state, 'active', 'a quiet daylog does not clear an alarm raised by an event');
});

test('alarm: "clear" becomes unknown when nothing has been heard for 36 hours', () => {
  const state = applyEvent(applyEvent(createState(), ev(1, T0)).state, ev(21, T0 + 60)).state;
  assert.equal(caps.resolveAlarm(state.alarm, state, (T0 + 35 * HOUR) * 1000), 'clear');
  assert.equal(caps.resolveAlarm(state.alarm, state, (T0 + 37 * HOUR) * 1000), 'unknown');
  assert.equal(caps.toCapabilityValues(state, (T0 + 37 * HOUR) * 1000).alarm_generic, null);
});

test('alarm: out-of-order and stale events do not overwrite newer state', () => {
  let r = applyEvent(createState(), ev(21, T0 + 100));
  r = applyEvent(r.state, ev(1, T0 + 50, T0 + 200));
  assert.equal(r.state.alarm.state, 'clear', 'older raise arriving late is ignored');
  assert.equal(r.changed, false);
  assert.deepEqual(triggers(r), ['safera_event_received']);
});

test('history: a late event updates state but triggers nothing', () => {
  const r = applyEvent(createState(), ev(1, T0, T0 + 3 * HOUR));
  assert.equal(r.live, false);
  assert.equal(r.state.alarm.state, 'active');
  assert.deepEqual(r.effects, []);
});

test('cooking: start, stop and expiry of an unfinished session', () => {
  let r = applyEvent(createState(), ev(3, T0));
  assert.deepEqual(triggers(r), ['cooking_started', 'safera_event_received']);
  assert.equal(caps.resolveCooking(r.state, (T0 + HOUR) * 1000), 'active');
  assert.equal(caps.resolveCooking(r.state, (T0 + 13 * HOUR) * 1000), 'unknown', 'no stop for 12 hours means unknown');
  r = applyEvent(r.state, ev(4, T0 + 1200));
  assert.deepEqual(triggers(r), ['cooking_ended', 'safera_event_received']);
  assert.equal(caps.toCapabilityValues(r.state, (T0 + 1300) * 1000).safera_cooking, false);
});

test('errors: flags are unpacked, and cleared only explicitly', () => {
  let r = applyEvent(createState(), ev(14, T0, T0 + 1, { param: (1 << 9) | (4 << 16) }));
  assert.equal(r.state.error.miu, 512);
  assert.equal(r.state.error.pcu, 4);
  assert.equal(r.effects[0].trigger, 'device_error_received');
  assert.equal(r.effects[0].tokens.sensor_flags, 512);
  r = applyEvent(r.state, ev(20, T0 + 10));
  assert.equal(r.state.error.state, 'clear');
  assert.equal(r.effects[0].trigger, 'device_error_cleared');
});

test('water and battery events', () => {
  assert.equal(caps.selectCapabilities(createState()).includes('alarm_water'), false, 'no water alarm before Safera has said anything about water');
  let r = applyEvent(createState(), ev(15, T0));
  assert.equal(caps.toCapabilityValues(r.state, (T0 + 5) * 1000).alarm_water, true);
  assert.ok(caps.selectCapabilities(r.state).includes('alarm_water'));
  assert.equal(caps.selectCapabilities(r.state).includes('safera_cooking_energy_day'), false);
  r = applyEvent(r.state, ev(22, T0 + 10));
  assert.equal(caps.toCapabilityValues(r.state, (T0 + 15) * 1000).alarm_water, false);

  r = applyEvent(createState(), ev(13, T0));
  assert.deepEqual(triggers(r), ['battery_warning_received', 'safera_event_received']);
  r = applyEvent(r.state, ev(13, T0 + 10));
  assert.deepEqual(triggers(r), ['safera_event_received'], 'a repeated warning does not trigger again');
});

test('notices change nothing but still reach the generic card', () => {
  for (const code of [6, 10, 11, 16, 24, 31, 104, 999]) {
    const r = applyEvent(createState(), ev(code, T0));
    assert.equal(r.changed, false);
    assert.equal(r.state.alarm.state, 'unknown');
    assert.deepEqual(triggers(r), ['safera_event_received']);
    assert.equal(r.effects[0].tokens.code, code);
  }
});

test('daylog: latest sample becomes the reading, with its real observation time', () => {
  const r = applyDaylog(createState(), log({ endUtcSec: T0, cookingSeconds: 1500, alarms: 0 }, T0 + 90));
  assert.equal(r.state.daylog.latest.observedAt, T0 * 1000);
  const values = caps.toCapabilityValues(r.state, (T0 + 90) * 1000, { locale: 'en-GB', timeZone: 'UTC' });
  assert.equal(values.measure_temperature, 21.97);
  assert.equal(values.measure_humidity, 40);
  assert.equal(values.measure_co2, 447);
  assert.equal(values.safera_cooking_minutes_day, 25);
  assert.equal(values.safera_alarm_count_day, 0);
  assert.equal(values.safera_cooking_energy_day, null, 'no power unit means no energy value');
  assert.equal(values.safera_data_quality, 'fresh');
  assert.equal(values.safera_last_observation, '01/01/2027, 00:00');
  assert.deepEqual(triggers(r), ['sensor_batch_received']);
  assert.equal(r.effects[0].tokens.samples, 48);
});

test('daylog: older and duplicate records never move state backwards', () => {
  const first = applyDaylog(createState(), log({ endUtcSec: T0, temperature: 25 }, T0 + 60));
  const older = applyDaylog(first.state, log({ endUtcSec: T0 - 24 * HOUR, temperature: 10 }, T0 + 120));
  assert.equal(older.newer, false);
  assert.deepEqual(older.effects, []);
  assert.equal(older.state.daylog.latest.temperature, 25.47);
  const same = applyDaylog(first.state, log({ endUtcSec: T0, temperature: 25 }, T0 + 180));
  assert.equal(same.newer, false);
});

test('daylog: a full quiet day moves alarm from unknown to clear, a partial or noisy one does not', () => {
  const quiet = applyDaylog(createState(), log({ endUtcSec: T0 }, T0 + 60));
  assert.equal(quiet.state.alarm.state, 'clear');
  assert.equal(quiet.state.alarm.basis, 'daylog');
  const partial = applyDaylog(createState(), log({ endUtcSec: T0, slots: 10, lengthSec: 18000 }, T0 + 60));
  assert.equal(partial.state.alarm.state, 'unknown');
  const noisy = applyDaylog(createState(), log({ endUtcSec: T0, alarms: 1 }, T0 + 60));
  assert.equal(noisy.state.alarm.state, 'unknown', 'an alarm during the day is not proof of the state at the end');
});

test('daylog: battery flag sets the warning, a later clean day removes it', () => {
  let r = applyDaylog(createState(), log({ endUtcSec: T0, miuFailures: 1 << 9 }, T0 + 60));
  assert.equal(r.state.battery.state, 'low');
  assert.ok(triggers(r).includes('battery_warning_received'));
  r = applyDaylog(r.state, log({ endUtcSec: T0 + 24 * HOUR }, T0 + 24 * HOUR + 60));
  assert.equal(r.state.battery.state, 'ok');
  // Et batterivarsel fra en hendelse midt i et døgn overlever den samme dagens logg.
  let s = applyEvent(createState(), ev(13, T0 - HOUR)).state;
  s = applyDaylog(s, log({ endUtcSec: T0 }, T0 + 60)).state;
  assert.equal(s.battery.state, 'low');
});

test('daylog: a late delivery does not announce an old battery warning', () => {
  const r = applyDaylog(createState(), log({ endUtcSec: T0, miuFailures: 1 << 9 }, T0 + 10 * HOUR));
  assert.equal(r.state.battery.state, 'low');
  assert.equal(triggers(r).includes('battery_warning_received'), false);
});

test('capabilities: air quality and power unit appear only on evidence', () => {
  assert.deepEqual(caps.selectCapabilities(createState()), [...caps.BASE_CAPABILITIES]);
  const plain = applyDaylog(createState(), log({ endUtcSec: T0, airQuality: false }, T0 + 60)).state;
  assert.equal(caps.selectCapabilities(plain).includes('measure_co2'), false);
  assert.equal(caps.toCapabilityValues(plain, (T0 + 60) * 1000).measure_pm25, null);
  const pro = applyDaylog(createState(), log({ endUtcSec: T0, pcuPaired: 1, cookingWh: 1250 }, T0 + 60)).state;
  const list = caps.selectCapabilities(pro);
  for (const id of ['measure_co2', 'measure_pm25', 'safera_tvoc', 'safera_aqi', 'safera_cooking_energy_day']) assert.ok(list.includes(id));
  assert.equal(list.includes('alarm_water'), false, 'a power unit alone says nothing about a leak sensor');
  assert.equal(caps.toCapabilityValues(pro, (T0 + 60) * 1000).safera_cooking_energy_day, 1.25);
});

test('data quality: fresh, delayed (normal), then stale', () => {
  const state = applyDaylog(createState(), log({ endUtcSec: T0 }, T0 + 60)).state;
  assert.equal(caps.dataQuality(state, (T0 + 600) * 1000), 'fresh');
  assert.equal(caps.dataQuality(state, (T0 + 12 * HOUR) * 1000), 'delayed');
  assert.equal(caps.dataQuality(state, (T0 + 37 * HOUR) * 1000), 'stale');
  // Verdiene blir stående lesbare også når de er gamle. Kvaliteten forteller alderen.
  assert.equal(caps.toCapabilityValues(state, (T0 + 37 * HOUR) * 1000).measure_temperature, 21.97);
});

test('state survives a restart and rejects garbage', () => {
  const state = applyEvent(createState(), ev(1, T0)).state;
  const revived = reviveState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(revived, state);
  assert.deepEqual(reviveState(null), createState());
  assert.deepEqual(reviveState({ v: 99, alarm: { state: 'clear' } }), createState());
  assert.equal(reviveState({ v: 1, alarm: 'broken' }).alarm.state, 'unknown');
});

test('event time basis is counted for later verification', () => {
  const r = applyEvent(createState(), ev(3, T0 + 3600, T0 + 2, { timezone: 3600 }));
  assert.deepEqual(r.state.timeBasis, { utc: 0, local: 1 });
});

test('diagnostics contain no identifiers, keys or measurements', () => {
  let state = applyEvent(createState(), ev(1, T0)).state;
  state = applyDaylog(state, log({ endUtcSec: T0 + 100 }, T0 + 160)).state;
  const report = buildDiagnostics({
    appVersion: '0.1.0', ready: true, webhooks: { configured: true, problem: null }, listening: 'listening',
    stats: { accepted: 2, rejected: { unauthorized: 1 }, lastAcceptedAt: T0 * 1000, lastAcceptedType: 'event', lastUserInfoAt: null, lastRejectedAt: null, lastRejectedCategory: null, pairedDevices: 1, shapes: { device: null, user: null } },
    deviceId: DEVICE_ID, state, now: (T0 + 200) * 1000,
  });
  const text = JSON.stringify(report);
  assert.equal(text.includes(DEVICE_ID), false);
  assert.equal(text.includes('21.97'), false);
  assert.equal(report.device.id, '••••01');
  assert.equal(report.device.alarm, 'active');
  assert.equal(report.messages.rejected.unauthorized, 1);
});

// ------------------------------------------------------------- funn fra granskingen

test('alarm: a late clear never overrides a newer raise', () => {
  let r = applyEvent(createState(), ev(1, T0 + 100));
  r = applyEvent(r.state, ev(21, T0 + 50, T0 + 200));
  assert.equal(r.state.alarm.state, 'active', 'an older clear arriving late must not silence a newer alarm');
  assert.equal(r.changed, false);
  assert.equal(triggers(r).includes('cooking_alarm_cleared'), false);
});

test('order follows the stove guard\'s own clock, also when it runs ahead of Homey', () => {
  // Komfyrvaktens klokke går to minutter foran. Alarmen kommer fram med en gang.
  const skew = 120;
  let r = applyEvent(createState(), ev(1, T0 + skew, T0 + 1));
  assert.equal(r.state.alarm.since, (T0 + skew) * 1000, 'the device time is kept, not replaced by the time of arrival');
  assert.equal(r.live, true);
  // En kvittering fra ETT MINUTT FØR alarmen leveres sent, etter alarmen.
  r = applyEvent(r.state, ev(21, T0 - 60 + skew, T0 + 5));
  assert.equal(r.state.alarm.state, 'active', 'an older clear that arrives late does not silence the newer alarm');
  assert.equal(triggers(r).includes('cooking_alarm_cleared'), false);
  // Den ekte kvitteringen etterpå virker.
  r = applyEvent(r.state, ev(21, T0 + 30 + skew, T0 + 31));
  assert.equal(r.state.alarm.state, 'clear');
});

test('event time: a device that stamps local time is learned, and late events are then dated right', () => {
  // Tre hendelser i tide, med lokal tid i tidsstempelet (+2 t).
  let state = createState();
  for (const [code, offset] of [[3, 0], [4, 700], [6, 1400]]) {
    state = applyEvent(state, ev(code, T0 + offset + 7200, T0 + offset + 2, { timezone: 7200 })).state;
  }
  assert.deepEqual(state.evidence, { utc: 0, local: 3 });
  // En alarm som skjedde for tre timer siden, levert nå. En gjetning ville sagt én time gammel.
  const happened = T0 + 10 * 3600;
  const r = applyEvent(state, ev(1, happened + 7200, happened + 3 * 3600, { timezone: 7200 }));
  assert.equal(r.state.alarm.since, happened * 1000);
  assert.equal(r.live, false);
  assert.deepEqual(r.effects, [], 'a three hour old alarm is history, not a live trigger');
  assert.deepEqual(reviveState(JSON.parse(JSON.stringify(r.state))).evidence, { utc: 0, local: 3 });
  assert.deepEqual(reviveState({ v: 1, evidence: 'nonsense' }).evidence, { utc: 0, local: 0 });
});

test('event time: a queue flushed after an outage keeps its order and fires nothing as live', () => {
  // Komfyrvakten stempler lokal tid (+1 t) og er lært gjennom flere hendelser i tide.
  let state = createState();
  for (const offset of [-4000, -3000, -2000]) state = applyEvent(state, ev(6, T0 + offset + 3600, T0 + offset + 2, { timezone: 3600 })).state;
  state = applyEvent(state, ev(1, T0 - 120 + 3600, T0 - 118, { timezone: 3600 })).state;
  assert.equal(state.alarm.state, 'active');
  // Forbindelsen er nede i en time. Køen tømmes ved T0+3660:
  // kvitteringen fra T0 (forsinkelsen er da nesten nøyaktig lik tidssonen) ...
  let r = applyEvent(state, ev(21, T0 + 3600, T0 + 3660, { timezone: 3600 }));
  assert.equal(r.state.alarm.state, 'clear');
  assert.equal(r.state.alarm.since, T0 * 1000, 'dated when it happened, not an hour later');
  assert.equal(r.live, false, 'a clear that is 61 minutes old does not fire a card');
  // ... og en ny alarm fra T0+1200. Den er nyere enn kvitteringen og skal stå.
  r = applyEvent(r.state, ev(1, T0 + 1200 + 3600, T0 + 3661, { timezone: 3600 }));
  assert.equal(r.state.alarm.state, 'active');
  assert.equal(caps.toCapabilityValues(r.state, (T0 + 3700) * 1000).alarm_generic, true);

  // Samme to hendelser i motsatt rekkefølge gir samme svar.
  let other = applyEvent(state, ev(1, T0 + 1200 + 3600, T0 + 3660, { timezone: 3600 }));
  other = applyEvent(other.state, ev(21, T0 + 3600, T0 + 3661, { timezone: 3600 }));
  assert.equal(other.state.alarm.state, 'active', 'the older clear does not silence the newer alarm');
});

test('event time: one event with a wrong clock does not change how a known device is read', () => {
  // Komfyrvakten stempler UTC (+2 t tidssone) og har en historikk av hendelser i tide.
  let state = createState();
  for (const offset of [-5000, -4000, -3000, -2000]) state = applyEvent(state, ev(6, T0 + offset, T0 + offset + 2, { timezone: 7200 })).state;
  // Én hendelse stemplet seks minutter fram (klokka gikk feil et øyeblikk).
  state = applyEvent(state, ev(6, T0 + 360, T0 + 2, { timezone: 7200 })).state;
  // Dagen etter: kvittering i tide, så en alarm som leveres sju minutter for sent.
  const day = T0 + 86400;
  state = applyEvent(state, ev(21, day, day + 2, { timezone: 7200 })).state;
  const r = applyEvent(state, ev(1, day + 1800, day + 1800 + 420, { timezone: 7200 }));
  assert.equal(r.state.alarm.state, 'active');
  assert.equal(r.live, true);
  assert.ok(triggers(r).includes('cooking_alarm_raised'), 'a real alarm seven minutes late still fires');
});

test('event time: a daylight saving change does not turn a new alarm into an old one', () => {
  // Lokal tid i stemplene. Kvittering kl. 02.30 sommertid (+2 t), så stilles klokka tilbake,
  // og en alarm går kl. 02.10 vintertid (+1 t), som er 40 minutter senere.
  let state = createState();
  for (const offset of [-4000, -3000, -2000]) state = applyEvent(state, ev(6, T0 + offset + 7200, T0 + offset + 2, { timezone: 7200 })).state;
  state = applyEvent(state, ev(21, T0 + 7200, T0 + 2, { timezone: 7200 })).state;
  const later = T0 + 40 * 60;
  const r = applyEvent(state, ev(1, later + 3600, later + 2, { timezone: 3600 }));
  assert.ok(later + 3600 < T0 + 7200, 'the raw stamp really is lower than the earlier one');
  assert.equal(r.state.alarm.state, 'active');
});

test('a clear dated ahead by a fast clock does not hide the alarm that follows', () => {
  // Komfyrvaktens klokke går åtte minutter foran. Kvitteringen stemples T0+480, mottas T0+1.
  let r = applyEvent(createState(), ev(21, T0 + 480, T0 + 1));
  assert.equal(r.state.alarm.state, 'clear');
  // Klokka stilles. Tre minutter senere går en ekte alarm, stemplet T0+180.
  r = applyEvent(r.state, ev(1, T0 + 180, T0 + 181));
  assert.equal(r.state.alarm.state, 'active', 'doubt goes toward active');
  assert.ok(triggers(r).includes('cooking_alarm_raised'));
  // Den motsatte veien gjelder ikke: en eldre kvittering får ikke slå av en nyere alarm.
  let other = applyEvent(createState(), ev(1, T0 + 480, T0 + 1));
  other = applyEvent(other.state, ev(21, T0 + 180, T0 + 181));
  assert.equal(other.state.alarm.state, 'active');
});

test('daylog: an alarm we never heard about turns a known clear into unknown', () => {
  // Klarert i går. Dagens logg viser én alarm, men vi fikk aldri hendelsen.
  let state = applyEvent(applyEvent(createState(), ev(1, T0 - 3600)).state, ev(21, T0 - 3000)).state;
  const end = T0 + 24 * HOUR;
  const r = applyDaylog(state, log({ endUtcSec: end, alarms: 1 }, end + 60));
  assert.equal(r.state.alarm.state, 'unknown');
  assert.equal(r.state.alarm.basis, 'daylog');
  assert.equal(caps.toCapabilityValues(r.state, (end + 120) * 1000).alarm_generic, null);

  // Fikk vi derimot både alarmen og klareringen, står klareringen.
  state = createState();
  state = applyEvent(state, ev(1, T0 + 3600)).state;
  state = applyEvent(state, ev(21, T0 + 3700)).state;
  const seen = applyDaylog(state, log({ endUtcSec: end, alarms: 1 }, end + 60));
  assert.equal(seen.state.alarm.state, 'clear');
  assert.equal(seen.state.alarm.basis, 'event');
});

test('daylog: an alarm in the log never clears or downgrades an active alarm', () => {
  const state = applyEvent(createState(), ev(1, T0 + 3600)).state;
  const end = T0 + 24 * HOUR;
  for (const options of [{ alarms: 0 }, { alarms: 1 }, { alarms: 3 }]) {
    assert.equal(applyDaylog(state, log({ endUtcSec: end, ...options }, end + 60)).state.alarm.state, 'active');
  }
});

test('daylog: only a log delivered on time can turn unknown into clear', () => {
  const onTime = applyDaylog(createState(), log({ endUtcSec: T0 }, T0 + 5 * HOUR));
  assert.equal(onTime.state.alarm.state, 'clear');
  const late = applyDaylog(createState(), log({ endUtcSec: T0 }, T0 + 7 * HOUR));
  assert.equal(late.state.alarm.state, 'unknown', 'a seven hour old quiet day says nothing about now');
  assert.equal(late.state.error.state, 'unknown');
});

test('daylog: a log that arrives days late is history, not the latest measurement', () => {
  const first = applyDaylog(createState(), log({ endUtcSec: T0, temperature: 20 }, T0 + 60));
  const end = T0 + 24 * HOUR;
  const late = applyDaylog(first.state, log({ endUtcSec: end, temperature: 30, cookingSeconds: 900 }, end + 40 * HOUR));
  assert.equal(late.newer, true);
  assert.equal(late.displayed, false);
  assert.equal(late.state.daylog.latest.temperature, 20.47, 'the shown measurement does not jump to an old value');
  assert.equal(late.state.daylog.cookingSeconds, 0);
  assert.deepEqual(triggers(late), ['sensor_batch_received']);
  assert.equal(late.effects[0].tokens.delay, 40 * 60);
  // Rekkefølgen huskes likevel: den samme loggen eller en eldre flytter ingenting etterpå.
  const again = applyDaylog(late.state, log({ endUtcSec: end, temperature: 30 }, end + 41 * HOUR));
  assert.equal(again.newer, false);
  const older = applyDaylog(late.state, log({ endUtcSec: end - 12 * HOUR, temperature: 5 }, end + 41 * HOUR));
  assert.equal(older.newer, false);
});

test('errors: a clean full day answers unknown, error flags after a clear raise doubt', () => {
  let r = applyDaylog(createState(), log({ endUtcSec: T0 }, T0 + 60));
  assert.equal(r.state.error.state, 'clear');
  assert.equal(caps.toCapabilityValues(r.state, (T0 + 120) * 1000).safera_alarm_error, false);

  // Batteriflaggene og de ikke-kritiske flaggene teller ikke som enhetsfeil.
  r = applyDaylog(createState(), log({ endUtcSec: T0, miuFailures: (1 << 9) | (1 << 13) }, T0 + 60));
  assert.equal(r.state.error.state, 'clear');
  assert.equal(r.state.battery.state, 'low');

  r = applyDaylog(createState(), log({ endUtcSec: T0, miuFailures: 1 << 1 }, T0 + 60));
  assert.equal(r.state.error.state, 'unknown', 'a day with error flags is not a clean bill of health');

  let state = applyEvent(applyEvent(createState(), ev(14, T0 - 7200)).state, ev(20, T0 - 7000)).state;
  state = applyDaylog(state, log({ endUtcSec: T0 + 24 * HOUR, miuFailures: 1 << 1 }, T0 + 24 * HOUR + 60)).state;
  assert.equal(state.error.state, 'unknown');

  // En aktiv feil røres ikke av en ren logg. Bare Saferas egen melding retter den.
  state = applyEvent(createState(), ev(14, T0 + 100)).state;
  state = applyDaylog(state, log({ endUtcSec: T0 + 24 * HOUR }, T0 + 24 * HOUR + 60)).state;
  assert.equal(state.error.state, 'active');
});

test('total reset: what was remembered becomes unknown, never clear', () => {
  let state = applyEvent(createState(), ev(1, T0)).state;
  state = applyEvent(state, ev(3, T0 + 10)).state;
  const r = applyEvent(state, ev(9, T0 + 600));
  assert.equal(r.state.alarm.state, 'unknown');
  assert.equal(r.state.cooking.state, 'unknown');
  assert.equal(r.changed, true);
  assert.equal(triggers(r).includes('cooking_alarm_cleared'), false, 'a reset is not a clear');
  // En tilbakestilling som leveres sent, visker ikke ut noe nyere.
  const late = applyEvent(applyEvent(createState(), ev(1, T0 + 900)).state, ev(9, T0 + 600, T0 + 1000));
  assert.equal(late.state.alarm.state, 'active');
});

test('forget: every aspect becomes unknown, measurements stay', () => {
  let state = applyEvent(createState(), ev(1, T0)).state;
  for (const offset of [10, 700, 1400]) state = applyEvent(state, ev(6, T0 + offset + 7200, T0 + offset + 2, { timezone: 7200 })).state;
  state = applyDaylog(state, log({ endUtcSec: T0 + 1500 }, T0 + 1560)).state;
  assert.deepEqual(state.evidence, { utc: 0, local: 3 });
  const forgotten = forgetAspects(state, (T0 + 3600) * 1000);
  for (const key of ['alarm', 'cooking', 'error', 'water', 'battery']) assert.equal(forgotten[key].state, 'unknown');
  assert.equal(forgotten.daylog.latest.temperature, 21.97);
  assert.deepEqual(forgotten.evidence, { utc: 0, local: 0 }, 'a wrong conclusion about the time stamps can be corrected from Repair');
  assert.equal(state.alarm.state, 'active', 'the input is not mutated');
  // Noe gammelt som leveres etterpå, får ikke vekke det gamle til live.
  const stale = applyEvent(forgotten, ev(21, T0 + 600, T0 + 3700));
  assert.equal(stale.state.alarm.state, 'unknown');
  // Men en ekte alarm like etterpå virker, også når komfyrvaktens klokke går noen minutter etter Homeys.
  const behind = applyEvent(forgotten, ev(1, T0 + 3600 - 300, T0 + 3610));
  assert.equal(behind.state.alarm.state, 'active');
  assert.ok(triggers(behind).includes('cooking_alarm_raised'));
});

test('forget: never reaches further back than what was already known', () => {
  // Alarm mottatt ved T0. Tre minutter senere trykker brukeren «Glem».
  const state = applyEvent(createState(), ev(1, T0)).state;
  const forgotten = forgetAspects(state, (T0 + 180) * 1000);
  assert.equal(forgotten.alarm.since, T0 * 1000);
  // En forsinket kvittering fra en TIDLIGERE alarm kan ikke gjøre svaret til «klar».
  const r = applyEvent(forgotten, ev(21, T0 - 120, T0 + 240));
  assert.equal(r.state.alarm.state, 'unknown');
  assert.equal(triggers(r).includes('cooking_alarm_cleared'), false);
});

test('events in the same second: the one that arrived last decides', () => {
  // Saferas tidsstempler har hele sekunder. Alarm og kvittering kan dele sekund.
  let r = applyEvent(createState(), ev(1, T0, T0 + 1));
  r = applyEvent(r.state, ev(21, T0, T0 + 2));
  assert.equal(r.state.alarm.state, 'clear', 'a clear in the same second as the raise is not thrown away');
  assert.deepEqual(triggers(r), ['cooking_alarm_cleared', 'safera_event_received']);
  r = applyEvent(createState(), ev(3, T0, T0 + 1));
  r = applyEvent(r.state, ev(4, T0, T0 + 2));
  assert.equal(r.state.cooking.state, 'inactive');
});

test('raises are remembered in a bounded list and survive a restart', () => {
  let state = createState();
  for (let i = 0; i < 80; i++) state = applyEvent(state, ev(1, T0 + i * 10)).state;
  assert.equal(state.raises.length, 64);
  assert.equal(state.raises[63], (T0 + 790) * 1000);
  assert.deepEqual(reviveState(JSON.parse(JSON.stringify(state))).raises, state.raises);
  assert.deepEqual(reviveState({ v: 1, raises: 'x' }).raises, []);
});

test('one forged event cannot make every later real alarm look old', () => {
  // En falsk hendelse som taler for lokal tid. Alene avgjør den ingenting.
  let r = applyEvent(createState(), ev(6, T0 + 7200, T0 + 2, { timezone: 7200 }));
  assert.deepEqual(r.state.evidence, { utc: 0, local: 1 });
  // Ekte alarm med UTC-tid, levert i løpet av sekunder. Den skal være fersk og utløse kortet.
  r = applyEvent(r.state, ev(1, T0 + 600, T0 + 602, { timezone: 7200 }));
  assert.equal(r.live, true);
  assert.equal(r.state.alarm.since, (T0 + 600) * 1000);
  assert.deepEqual(triggers(r), ['cooking_alarm_raised', 'safera_event_received']);
});

test('daylog: a late pair from an earlier alarm does not answer for the alarm that was missed', () => {
  // Klarert kl. 10. Døgnloggen sier to alarmer, og vi har ikke sett noen av dem.
  let state = applyEvent(createState(), ev(21, T0 + 10 * HOUR)).state;
  const end = T0 + 24 * HOUR;
  state = applyDaylog(state, log({ endUtcSec: end, alarms: 2 }, end + 60)).state;
  assert.equal(state.alarm.state, 'unknown');
  assert.equal(typeof state.alarm.missedAt, 'number');
  // Så kommer hendelsene fra den FØRSTE alarmen, kl. 14, forsinket.
  state = applyEvent(state, ev(1, T0 + 14 * HOUR, end + 120)).state;
  assert.equal(state.alarm.state, 'active');
  state = applyEvent(state, ev(21, T0 + 14 * HOUR + 300, end + 121)).state;
  assert.equal(state.alarm.state, 'unknown', 'the later alarm in the log is still unaccounted for');
  assert.equal(caps.toCapabilityValues(state, (end + 200) * 1000).alarm_generic, null);
  // Først et helt, stille døgn (eller en kvittering etter den tapte alarmen) gir «klar».
  const next = applyDaylog(state, log({ endUtcSec: end + 24 * HOUR }, end + 24 * HOUR + 60));
  assert.equal(next.state.alarm.state, 'clear');
  assert.equal(next.state.alarm.missedAt, null);
});

test('daylog: the missed alarm itself still triggers when its event arrives after the log', () => {
  let state = applyEvent(applyEvent(createState(), ev(1, T0 - 3600)).state, ev(21, T0 - 3000)).state;
  const end = T0 + 24 * HOUR;
  // Alarmen gikk ti minutter før midnatt. Døgnloggen kommer først, hendelsen ett minutt senere.
  state = applyDaylog(state, log({ endUtcSec: end, alarms: 1 }, end + 60)).state;
  assert.equal(state.alarm.state, 'unknown');
  const r = applyEvent(state, ev(1, end - 600, end + 120));
  assert.equal(r.state.alarm.state, 'active');
  assert.equal(r.live, true);
  assert.ok(triggers(r).includes('cooking_alarm_raised'), 'the real alarm is not thrown away as older than the log');
});

test('daylog: one alarm is one alarm, whichever of Safera\'s two alarm events we received', () => {
  const end = T0 + 24 * HOUR;
  // Bare «strøm kuttet» (kode 2) kom fram, ikke kode 1. Det er likevel en alarm vi har sett.
  let state = applyEvent(createState(), ev(2, T0 + 3600)).state;
  state = applyEvent(state, ev(21, T0 + 3700)).state;
  assert.equal(applyDaylog(state, log({ endUtcSec: end, alarms: 1 }, end + 60)).state.alarm.state, 'clear');
  // Kode 1 og kode 2 femten sekunder senere er SAMME alarm. To alarmer i loggen betyr én tapt.
  state = applyEvent(createState(), ev(1, T0 + 3600)).state;
  state = applyEvent(state, ev(2, T0 + 3615)).state;
  state = applyEvent(state, ev(21, T0 + 3700)).state;
  assert.equal(applyDaylog(state, log({ endUtcSec: end, alarms: 1 }, end + 60)).state.alarm.state, 'clear');
  assert.equal(applyDaylog(state, log({ endUtcSec: end, alarms: 2 }, end + 60)).state.alarm.state, 'unknown');
});

test('total reset also guards what was already unknown against older events', () => {
  let r = applyEvent(createState(), ev(9, T0 + 600));
  assert.equal(r.state.alarm.since, (T0 + 600) * 1000);
  // En alarm fra FØR tilbakestillingen leveres sent. Den legger seg ikke oppå.
  r = applyEvent(r.state, ev(1, T0 + 300, T0 + 700));
  assert.equal(r.state.alarm.state, 'unknown');
  r = applyEvent(r.state, ev(1, T0 + 900));
  assert.equal(r.state.alarm.state, 'active');
});

test('battery: an old log can raise a warning but cannot say the battery is fine', () => {
  const old = applyDaylog(createState(), log({ endUtcSec: T0 }, T0 + 10 * 24 * HOUR));
  assert.equal(old.state.battery.state, 'unknown', 'a ten day old log says nothing about the battery now');
  assert.equal(caps.toCapabilityValues(old.state, (T0 + 10 * 24 * HOUR) * 1000).safera_alarm_battery, null);
  const oldLow = applyDaylog(createState(), log({ endUtcSec: T0, miuFailures: 1 << 9 }, T0 + 10 * 24 * HOUR));
  assert.equal(oldLow.state.battery.state, 'low');
  assert.equal(triggers(oldLow).includes('battery_warning_received'), false);
  const onTime = applyDaylog(createState(), log({ endUtcSec: T0 }, T0 + 60));
  assert.equal(onTime.state.battery.state, 'ok');
});

// ------------------------------------------------------------- fjerde kontrollrunde

test('daylog: a missed alarm is remembered also while an earlier alarm is still active', () => {
  // Alarm kl. 14 mottatt i tide. Døgnloggen sier to alarmer: én til som vi aldri så.
  let state = applyEvent(createState(), ev(1, T0 + 14 * HOUR)).state;
  const end = T0 + 24 * HOUR;
  state = applyDaylog(state, log({ endUtcSec: end, alarms: 2 }, end + 60)).state;
  assert.equal(state.alarm.state, 'active', 'an active alarm is never changed by a daily log');
  assert.equal(typeof state.alarm.missedAt, 'number');
  // Kvitteringen fra 14.05 kommer etter loggen. Den gjelder ikke alarmen vi gikk glipp av.
  const r = applyEvent(state, ev(21, T0 + 14 * HOUR + 300, end + 120));
  assert.equal(r.state.alarm.state, 'unknown');
  assert.equal(triggers(r).includes('cooking_alarm_cleared'), false, 'no "cleared" card while the app does not know');
  assert.ok(triggers(r).includes('safera_event_received') || r.live === false);
});

test('forget: a late clear from an earlier alarm cannot answer for a newer one, however it is read', () => {
  // Enheten stempler lokal tid (+1 t). Alarm for 30 minutter siden, mottatt i tide.
  const tz = 3600;
  let state = createState();
  for (const offset of [-9000, -8000, -7000]) state = applyEvent(state, ev(6, T0 + offset + tz, T0 + offset + 2, { timezone: tz })).state;
  state = applyEvent(state, ev(1, T0 - 1800 + tz, T0 - 1798, { timezone: tz })).state;
  assert.equal(state.alarm.state, 'active');
  // Brukeren trykker «Glem». Bevisene for tidstolkningen er dermed borte.
  const forgotten = forgetAspects(state, T0 * 1000);
  // En kvittering fra en TIDLIGERE alarm (for 65 minutter siden) leveres nå. Gjettet som UTC
  // ville den sett fem minutter gammel ut.
  const r = applyEvent(forgotten, ev(21, T0 - 65 * 60 + tz, T0 + 60, { timezone: tz }));
  assert.equal(r.state.alarm.state, 'unknown', 'a guess is not enough to turn unknown into clear');
  assert.equal(r.live, false);
  assert.equal(triggers(r).includes('cooking_alarm_cleared'), false);
});

test('forget: a state dated ahead by a fast clock does not survive as a shadow', () => {
  // Kvittering stemplet åtte minutter fram (klokka gikk foran), mottatt ved T0.
  const state = applyEvent(createState(), ev(21, T0 + 480, T0 + 1)).state;
  const forgotten = forgetAspects(state, (T0 + 60) * 1000);
  assert.ok(forgotten.alarm.since <= (T0 + 60) * 1000, 'nothing is kept later than now');
  // Klokka er stilt. En ekte alarm to minutter senere slipper gjennom.
  const r = applyEvent(forgotten, ev(1, T0 + 180, T0 + 181));
  assert.equal(r.state.alarm.state, 'active');
});

test('event time: an undecided device does not fire a late event as live', () => {
  // Ny enhet, lokal tid (+2 t). Alarm for 2,5 time siden leveres nå. Som UTC ser den 30 min gammel ut.
  const r = applyEvent(createState(), ev(1, T0 + 7200, T0 + 9000, { timezone: 7200 }));
  assert.equal(r.state.alarm.state, 'active', 'the state is still updated');
  assert.equal(r.live, false);
  assert.deepEqual(r.effects, []);
  // En hendelse i tide er derimot fersk, også fra en ny enhet.
  const onTime = applyEvent(createState(), ev(1, T0 + 7200, T0 + 3, { timezone: 7200 }));
  assert.equal(onTime.live, true);
  assert.ok(triggers(onTime).includes('cooking_alarm_raised'));
});

test('event time: a whole queue delivered at once counts as one piece of evidence', () => {
  // Lokal tid (+2 t), lært gjennom tre hendelser i tide.
  const tz = 7200;
  let state = createState();
  for (const offset of [-9000, -8000, -7000]) state = applyEvent(state, ev(6, T0 + offset + tz, T0 + offset + 2, { timezone: tz })).state;
  assert.deepEqual(state.evidence, { utc: 0, local: 3 });
  // Utfall i to timer. Fem hendelser fra T0 og utover leveres samtidig ved T0+7260.
  const fired = [];
  for (const [code, offset] of [[3, 0], [1, 120], [2, 135], [21, 200], [4, 260]]) {
    const r = applyEvent(state, ev(code, T0 + offset + tz, T0 + 7260, { timezone: tz }));
    state = r.state;
    fired.push(...triggers(r));
  }
  assert.deepEqual(state.evidence, { utc: 1, local: 3 }, 'the burst cannot outvote what was learned over days');
  assert.deepEqual(fired, [], 'nothing two hours old is fired as live');
  assert.equal(state.alarm.state, 'clear');
  assert.equal(state.alarm.since, (T0 + 200) * 1000);
  assert.deepEqual(state.raises.filter((t) => t >= T0 * 1000), [(T0 + 120) * 1000, (T0 + 135) * 1000], 'the alarm is not recorded twice two hours apart');
});

test('stored state from an older version is read without leftovers', () => {
  const old = { v: 1, alarm: { state: 'clear', since: T0 * 1000, basis: 'event', type: null }, eventBasis: 'local', timeBasis: { utc: 1, local: 2 } };
  const revived = reviveState(old);
  assert.equal(revived.eventBasis, undefined);
  assert.deepEqual(revived.evidence, { utc: 0, local: 0 });
  assert.equal(revived.alarm.stamp, null);
  assert.equal(revived.alarm.missedAt, null);
  // En ny alarm etter den lagrede tilstanden virker som den skal.
  const r = applyEvent(revived, ev(1, T0 + 60));
  assert.equal(r.state.alarm.state, 'active');
});
