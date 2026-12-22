'use strict';

// Tilstandsmaskinen for én Safera-enhet. Ren funksjonell kode: tilstand inn, ny tilstand
// og en liste over Flow-utløsere ut. Ingen klokke, ingen Homey.
//
// Grunnregler:
//  - Ukjent er en egen tilstand. Den er verken «av», «klar» eller null.
//  - En alarm klareres bare av en uttrykkelig klarering fra Safera, aldri av stillhet.
//  - En hendelse som er eldre enn det vi alt vet, endrer ingenting.
//  - Gamle hendelser (levert sent) oppdaterer tilstanden, men utløser ingen Flow.

const STATE_VERSION = 1;

// Eldre enn dette ved mottak regnes som historikk, ikke som noe som skjer nå.
const LIVE_MAX_AGE_MS = 60 * 60 * 1000;
// En døgnlogg må dekke minst så mye for å kunne si noe om hele døgnet.
const FULL_DAY_SECONDS = 23 * 60 * 60;

function createState() {
  return {
    v: STATE_VERSION,
    alarm: { state: 'unknown', since: null, basis: null, type: null },
    cooking: { state: 'unknown', since: null },
    error: { state: 'unknown', since: null, miu: null, pcu: null },
    water: { state: 'unknown', since: null },
    battery: { state: 'unknown', since: null },
    lastEvent: null,
    lastReceivedAt: null,
    daylog: null,
    timeBasis: { utc: 0, local: 0 },
  };
}

/** Leser lagret tilstand defensivt. Ukjent eller ødelagt innhold gir en tom tilstand. */
function reviveState(saved) {
  const fresh = createState();
  if (!saved || typeof saved !== 'object' || saved.v !== STATE_VERSION) return fresh;
  const merged = { ...fresh, ...saved };
  for (const key of ['alarm', 'cooking', 'error', 'water', 'battery', 'timeBasis']) {
    merged[key] = { ...fresh[key], ...(saved[key] && typeof saved[key] === 'object' ? saved[key] : {}) };
  }
  return merged;
}

function clone(state) {
  return JSON.parse(JSON.stringify(state));
}

function isNewer(observedAt, since) {
  return since === null || since === undefined || observedAt > since;
}

/**
 * @param {object} state
 * @param {object} event normalisert hendelse fra push.js
 * @param {{liveMaxAgeMs?: number}} [options]
 * @returns {{state: object, effects: Array<{trigger: string, tokens: object}>, changed: boolean, live: boolean}}
 */
function applyEvent(state, event, { liveMaxAgeMs = LIVE_MAX_AGE_MS } = {}) {
  const next = clone(state);
  const effects = [];
  const live = event.receivedAt - event.observedAt <= liveMaxAgeMs;
  const at = event.observedAt;
  let changed = false;

  next.lastReceivedAt = Math.max(next.lastReceivedAt || 0, event.receivedAt);
  if (event.timeBasis === 'utc' || event.timeBasis === 'local') next.timeBasis[event.timeBasis] += 1;
  if (!next.lastEvent || at >= next.lastEvent.observedAt) {
    next.lastEvent = { code: event.code, name: event.name, observedAt: at, receivedAt: event.receivedAt };
  }

  const baseTokens = {
    time: new Date(at).toISOString(),
    delay: Math.max(0, Math.round((event.receivedAt - at) / 1000)),
  };
  const emit = (trigger, tokens = {}) => {
    if (live) effects.push({ trigger, tokens: { ...baseTokens, ...tokens } });
  };

  switch (event.kind) {
    case 'alarm_raised':
      if (isNewer(at, next.alarm.since)) {
        next.alarm = { state: 'active', since: at, basis: 'event', type: event.name };
        changed = true;
        emit('cooking_alarm_raised', { type: event.name });
      }
      break;
    case 'alarm_cleared':
      if (isNewer(at, next.alarm.since)) {
        next.alarm = { state: 'clear', since: at, basis: 'event', type: null };
        changed = true;
        emit('cooking_alarm_cleared');
      }
      break;
    case 'cooking_started':
      if (isNewer(at, next.cooking.since)) {
        next.cooking = { state: 'active', since: at };
        changed = true;
        emit('cooking_started');
      }
      break;
    case 'cooking_ended':
      if (isNewer(at, next.cooking.since)) {
        next.cooking = { state: 'inactive', since: at };
        changed = true;
        emit('cooking_ended');
      }
      break;
    case 'error_raised':
      if (isNewer(at, next.error.since)) {
        const param = event.params[0] >>> 0;
        next.error = { state: 'active', since: at, miu: param & 0xffff, pcu: (param >>> 16) & 0xffff };
        changed = true;
        emit('device_error_received', { type: event.name, sensor_flags: next.error.miu, power_flags: next.error.pcu });
      }
      break;
    case 'error_cleared':
      if (isNewer(at, next.error.since)) {
        next.error = { state: 'clear', since: at, miu: null, pcu: null };
        changed = true;
        emit('device_error_cleared');
      }
      break;
    case 'water_raised':
      if (isNewer(at, next.water.since)) {
        next.water = { state: 'active', since: at };
        changed = true;
      }
      break;
    case 'water_cleared':
      if (isNewer(at, next.water.since)) {
        next.water = { state: 'clear', since: at };
        changed = true;
      }
      break;
    case 'battery_low':
      if (isNewer(at, next.battery.since)) {
        const wasLow = next.battery.state === 'low';
        next.battery = { state: 'low', since: at };
        changed = true;
        if (!wasLow) emit('battery_warning_received');
      }
      break;
    default:
      break;
  }

  // Alle ekte hendelser, også de uten tilstand, går til det generelle kortet.
  emit('safera_event_received', {
    code: event.code,
    name: event.name,
    param: event.params[0],
  });

  return { state: next, effects, changed, live };
}

/**
 * @param {object} state
 * @param {object} message normalisert døgnlogg fra push.js
 */
function applyDaylog(state, message) {
  const next = clone(state);
  const effects = [];
  const { record } = message;

  next.lastReceivedAt = Math.max(next.lastReceivedAt || 0, message.receivedAt);

  // Døgnlogger kan komme i klynger og i feil rekkefølge. Bare en nyere logg flytter tilstanden.
  if (next.daylog && record.endAt <= next.daylog.endAt) {
    return { state: next, effects, changed: false, newer: false };
  }

  let latest = null;
  for (let i = record.samples.length - 1; i >= 0; i--) {
    const sample = record.samples[i];
    if (sample.temperature !== null || sample.humidity !== null) {
      latest = {
        observedAt: sample.observedAt,
        temperature: sample.temperature,
        humidity: sample.humidity,
        eco2: sample.eco2,
        tvoc: sample.tvoc,
        pm25: sample.pm25,
        aqi: sample.aqi,
      };
      break;
    }
  }

  next.daylog = {
    endAt: record.endAt,
    startAt: record.startAt,
    receivedAt: message.receivedAt,
    dayCount: record.dayCount,
    slotCount: record.slotCount,
    latest,
    hasAirQuality: record.hasAirQuality,
    pcuPaired: record.pcuPaired,
    stoveType: record.stoveType,
    alarmCount: record.alarms.count,
    powerOffCount: record.powerOffs.count,
    cookingCount: record.cookings.count,
    cookingSeconds: record.cookingSeconds,
    cookingWh: record.cookingWh,
    miuFailures: record.miuFailures,
    pcuFailures: record.pcuFailures,
  };

  // Batteriflaggene i døgnloggen er en direkte tilstandsopplysning for det døgnet.
  if (record.batteryLow) {
    if (isNewer(record.endAt, next.battery.since)) {
      const wasLow = next.battery.state === 'low';
      next.battery = { state: 'low', since: record.endAt };
      // En logg som leveres sent, skal ikke varsle om noe som er dagevis gammelt.
      const live = message.receivedAt - record.endAt <= LIVE_MAX_AGE_MS;
      if (!wasLow && live) {
        effects.push({
          trigger: 'battery_warning_received',
          tokens: { time: new Date(record.endAt).toISOString(), delay: Math.round((message.receivedAt - record.endAt) / 1000) },
        });
      }
    }
  } else if (next.battery.state !== 'low' || record.startAt >= next.battery.since) {
    if (isNewer(record.endAt, next.battery.since)) next.battery = { state: 'ok', since: record.endAt };
  }

  // Den eneste veien fra «ukjent» til «klar» uten en klarering fra Safera: et helt døgn
  // uten en eneste alarm. En AKTIV alarm røres aldri av en døgnlogg.
  if (
    next.alarm.state === 'unknown'
    && record.lengthSec >= FULL_DAY_SECONDS
    && record.alarms.count === 0
    && record.powerOffs.count === 0
  ) {
    next.alarm = { state: 'clear', since: record.endAt, basis: 'daylog', type: null };
  }

  effects.push({
    trigger: 'sensor_batch_received',
    tokens: {
      samples: record.slotCount,
      from: new Date(record.startAt).toISOString(),
      to: new Date(record.endAt).toISOString(),
      delay: Math.max(0, Math.round((message.receivedAt - record.endAt) / 60000)),
    },
  });

  return { state: next, effects, changed: true, newer: true };
}

module.exports = {
  STATE_VERSION,
  LIVE_MAX_AGE_MS,
  createState,
  reviveState,
  applyEvent,
  applyDaylog,
};
