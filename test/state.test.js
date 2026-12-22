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

test('event time: once the basis is proven, a late event is not mistaken for a live one', () => {
  // Første hendelse kommer i tide med lokal tid i tidsstempelet (+2 t). Det beviser grunnlaget.
  let r = applyEvent(createState(), ev(3, T0 + 7200, T0 + 2, { timezone: 7200 }));
  assert.equal(r.state.eventBasis, 'local');
  assert.equal(r.live, true);
  // En alarm som skjedde for tre timer siden, levert nå. Uten lås ville den sett én time gammel ut.
  const happened = T0 + 10 * 3600;
  r = applyEvent(r.state, ev(1, happened + 7200, happened + 3 * 3600, { timezone: 7200 }));
  assert.equal(r.state.alarm.since, happened * 1000);
  assert.equal(r.live, false);
  assert.deepEqual(r.effects, [], 'a three hour old alarm is history, not a live trigger');
  assert.equal(reviveState(JSON.parse(JSON.stringify(r.state))).eventBasis, 'local');
  assert.equal(reviveState({ v: 1, eventBasis: 'nonsense' }).eventBasis, null);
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
  state = applyEvent(state, ev(3, T0 + 7200, T0 + 2, { timezone: 7200 })).state;
  state = applyDaylog(state, log({ endUtcSec: T0 + 100 }, T0 + 160)).state;
  assert.equal(state.eventBasis, 'local');
  const forgotten = forgetAspects(state, (T0 + 3600) * 1000);
  for (const key of ['alarm', 'cooking', 'error', 'water', 'battery']) assert.equal(forgotten[key].state, 'unknown');
  assert.equal(forgotten.daylog.latest.temperature, 21.97);
  assert.equal(forgotten.eventBasis, null, 'a wrongly proven time basis can be corrected from Repair');
  assert.equal(state.alarm.state, 'active', 'the input is not mutated');
  // Noe gammelt som leveres etterpå, får ikke vekke det gamle til live.
  const stale = applyEvent(forgotten, ev(21, T0 + 600, T0 + 3700));
  assert.equal(stale.state.alarm.state, 'unknown');
  // Men en ekte alarm like etterpå virker, også når komfyrvaktens klokke går noen minutter etter Homeys.
  const behind = applyEvent(forgotten, ev(1, T0 + 3600 - 300, T0 + 3610));
  assert.equal(behind.state.alarm.state, 'active');
  assert.ok(triggers(behind).includes('cooking_alarm_raised'));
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
  // En falsk hendelse «beviser» lokal tid: UTC-tolkningen ville ligget to timer inn i framtiden.
  let r = applyEvent(createState(), ev(6, T0 + 7200, T0 + 2, { timezone: 7200 }));
  assert.equal(r.state.eventBasis, 'local');
  // Ekte alarm med UTC-tid, levert i løpet av sekunder. Den skal være fersk og utløse kortet.
  r = applyEvent(r.state, ev(1, T0 + 600, T0 + 602, { timezone: 7200 }));
  assert.equal(r.live, true);
  assert.equal(r.state.alarm.since, (T0 + 600) * 1000);
  assert.deepEqual(triggers(r), ['cooking_alarm_raised', 'safera_event_received']);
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
