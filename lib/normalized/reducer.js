'use strict';

// Tilstandsmaskinen for én Safera-enhet. Ren funksjonell kode: tilstand inn, ny tilstand
// og en liste over Flow-utløsere ut. Ingen klokke, ingen Homey.
//
// Grunnregler:
//  - Ukjent er en egen tilstand. Den er verken «av», «klar» eller null.
//  - En alarm klareres bare av en uttrykkelig klarering fra Safera, aldri av stillhet.
//  - En hendelse som er eldre enn det vi alt vet, endrer ingenting.
//  - Gamle hendelser (levert sent) oppdaterer tilstanden, men utløser ingen Flow.
//  - Ingenting kan dateres inn i framtiden. Da ville det skygge for alt ekte som kom etterpå.
//  - Tvil trekker alltid mot «ukjent», aldri mot «klar».

const { resolveEventTime } = require('../cloud/events');
const { HOUR } = require('./freshness');

const STATE_VERSION = 1;

// Eldre enn dette ved mottak regnes som historikk, ikke som noe som skjer nå.
const LIVE_MAX_AGE_MS = HOUR;
// En døgnlogg må dekke minst så mye for å kunne si noe om hele døgnet.
const FULL_DAY_SECONDS = 23 * 60 * 60;
// En døgnlogg kan bare si noe om tilstanden NÅ når den er levert like etter at døgnet sluttet.
const EVIDENCE_MAX_AGE_MS = 6 * HOUR;
// En døgnlogg som er eldre enn dette når den kommer, vises ikke som måling. Den er historikk.
const DISPLAY_MAX_AGE_MS = 36 * HOUR;
const SLOT_MS = 30 * 60 * 1000;
const MAX_RAISES = 64;
const TOTAL_RESET_CODE = 9;
// Safera sender én hendelse når alarmen starter og, med strømstyring, én til når strømmen kuttes
// sekunder senere. Hendelser så tett på hverandre er samme alarm.
const SAME_ALARM_MS = 2 * 60 * 1000;
// Komfyrvaktens klokke og Homeys klokke går ikke nødvendigvis likt. Så mye slingringsmonn får en
// hendelse når den sammenlignes med et tidspunkt Homey selv har satt.
const CLOCK_TOLERANCE_MS = 10 * 60 * 1000;

// Batteriet har sin egen tilstand, så de to batteriflaggene holdes utenfor feilvurderingen.
const MIU_ERROR_MASK = 0xffff & ~((1 << 9) | (1 << 13));
// Safera merker bit 6, 8, 9 og 11 i strømstyringens flagg som ikke kritiske eller ubrukte.
const PCU_ERROR_MASK = 0xffff & ~((1 << 6) | (1 << 8) | (1 << 9) | (1 << 11));

const ASPECTS = ['alarm', 'cooking', 'error', 'water', 'battery'];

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
    // Slutten på den nyeste døgnloggen vi har sett, også de som var for gamle til å vises.
    daylogWatermark: null,
    // Tidspunktene for komfyralarmene vi selv har sett, til sammenligning med døgnloggen.
    raises: [],
    // Bevist tidsgrunnlag for hendelsenes tidsstempler: 'utc', 'local' eller null (ikke bevist).
    eventBasis: null,
    timeBasis: { utc: 0, local: 0 },
  };
}

/** Leser lagret tilstand defensivt. Ukjent eller ødelagt innhold gir en tom tilstand. */
function reviveState(saved) {
  const fresh = createState();
  if (!saved || typeof saved !== 'object' || saved.v !== STATE_VERSION) return fresh;
  const merged = { ...fresh, ...saved };
  for (const key of [...ASPECTS, 'timeBasis']) {
    merged[key] = { ...fresh[key], ...(saved[key] && typeof saved[key] === 'object' ? saved[key] : {}) };
  }
  merged.raises = Array.isArray(saved.raises)
    ? saved.raises.filter((t) => typeof t === 'number' && Number.isFinite(t)).slice(-MAX_RAISES)
    : [];
  if (typeof merged.daylogWatermark !== 'number') merged.daylogWatermark = null;
  if (merged.eventBasis !== 'utc' && merged.eventBasis !== 'local') merged.eventBasis = null;
  return merged;
}

function clone(state) {
  return JSON.parse(JSON.stringify(state));
}

/**
 * Er dette minst like nytt som det vi alt vet? Saferas tidsstempler har hele sekunder, så to
 * hendelser kan ha samme tid. Da gjelder den som kom sist, ellers ville en kvittering i samme
 * sekund som alarmen bli forkastet og alarmen stå for alltid.
 */
function isNewer(observedAt, since) {
  return since === null || since === undefined || observedAt >= since;
}

/**
 * Alle tidspunkter i tilstanden holdes på hele sekunder, som Saferas egne tidsstempler.
 * Ellers ville et tidspunkt med millisekunder (mottak, tilbakestilling) se nyere ut enn en
 * ekte hendelse i samme sekund, og hendelsen ville bli forkastet.
 */
function wholeSecond(time) {
  return Math.floor(time / 1000) * 1000;
}

function unknownAspect(key, at) {
  if (key === 'alarm') return { state: 'unknown', since: at, basis: null, type: null };
  if (key === 'error') return { state: 'unknown', since: at, miu: null, pcu: null };
  return { state: 'unknown', since: at };
}

/** Antall alarmer i et tidsrom. Hendelser tett på hverandre telles som én alarm. */
function countAlarms(raises, from, to) {
  let count = 0;
  let previous = null;
  for (const time of raises) {
    if (time < from || time > to) continue;
    if (previous === null || time - previous > SAME_ALARM_MS) count += 1;
    previous = time;
  }
  return count;
}

/**
 * Glemmer alt appen tror om alarm, matlaging, feil, lekkasje og batteri. Målingene beholdes.
 * Brukes fra reparasjon når brukeren vet at det Homey viser er utdatert.
 * Resultatet er alltid «ukjent», aldri «klar». Det beviste tidsgrunnlaget glemmes også, slik at
 * en feil låsing kan rettes herfra.
 */
function forgetAspects(state, at) {
  const next = clone(state);
  // Tidspunktet settes litt tilbake: komfyrvaktens klokke kan gå etter Homeys, og en ekte
  // hendelse rett etterpå skal ikke forkastes som «eldre enn glemmingen».
  const since = wholeSecond(at - CLOCK_TOLERANCE_MS);
  for (const key of ASPECTS) next[key] = unknownAspect(key, since);
  next.eventBasis = null;
  return next;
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
  let changed = false;

  // Enheten vet om tidsgrunnlaget er bevist. Derfor avgjøres tidspunktet her og ikke ved mottak.
  let observedAt = event.observedAt;
  let basis = event.timeBasis;
  if (typeof event.timestampSec === 'number') {
    const resolved = resolveEventTime(event.timestampSec, event.timezoneSec, event.receivedAt, next.eventBasis);
    observedAt = resolved.observedAt;
    basis = resolved.basis;
    if (resolved.proven) next.eventBasis = resolved.basis;
  }
  // Rekkefølgen følger komfyrvaktens egne tidsstempler, også når klokka dens går litt foran
  // Homeys. Meldinger datert mer enn ti minutter fram er alt avvist ved mottak.
  const at = wholeSecond(observedAt);
  const live = event.receivedAt - at <= liveMaxAgeMs;

  next.lastReceivedAt = Math.max(next.lastReceivedAt || 0, event.receivedAt);
  if (basis === 'utc' || basis === 'local') next.timeBasis[basis] += 1;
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
      if (!next.raises.includes(at)) {
        next.raises = [...next.raises, at].sort((a, b) => a - b).slice(-MAX_RAISES);
      }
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

  // Full tilbakestilling av komfyrvakten: det vi husket fra før, gjelder ikke lenger.
  // Det som er nyere enn tilbakestillingen, har vi alt fått vite om, og det står.
  if (event.code === TOTAL_RESET_CODE) {
    for (const key of ASPECTS) {
      if (!isNewer(at, next[key].since)) continue;
      if (next[key].state !== 'unknown') changed = true;
      // Tidspunktet settes også på det som alt var ukjent, slik at en hendelse fra FØR
      // tilbakestillingen ikke kan legge seg oppå den når den leveres sent.
      next[key] = unknownAspect(key, at);
    }
  }

  // Alle ekte hendelser, også de uten tilstand, går til det generelle kortet.
  emit('safera_event_received', {
    code: event.code,
    name: event.name,
    param: event.params[0],
  });

  return { state: next, effects, changed, live };
}

/** Sluttidspunktet for den siste halvtimen døgnloggen sier det gikk en alarm i. */
function latestAlarmAt(record, endAt) {
  const { slots } = record.alarms;
  if (slots.length === 0) return endAt;
  const last = Math.min(Math.max(...slots), record.slotCount - 1);
  return endAt - (record.slotCount - 1 - last) * SLOT_MS;
}

/**
 * @param {object} state
 * @param {object} message normalisert døgnlogg fra push.js
 */
function applyDaylog(state, message) {
  const next = clone(state);
  const effects = [];
  const { record } = message;
  const endAt = wholeSecond(Math.min(record.endAt, message.receivedAt));
  const age = message.receivedAt - endAt;

  next.lastReceivedAt = Math.max(next.lastReceivedAt || 0, message.receivedAt);

  // Døgnlogger kan komme i klynger og i feil rekkefølge. Bare en nyere logg flytter tilstanden.
  const watermark = Math.max(next.daylogWatermark || 0, next.daylog ? next.daylog.endAt : 0);
  if (endAt <= watermark) return { state: next, effects, changed: false, newer: false, displayed: false };
  next.daylogWatermark = endAt;

  // En logg som kommer dagevis for sent er historikk. Den vises ikke som «siste måling», for da
  // ville en klynge med gamle logger tegne falske punkter i Insights på mottakstidspunktet.
  const displayed = age <= DISPLAY_MAX_AGE_MS;
  if (displayed) {
    let latest = null;
    for (let i = record.samples.length - 1; i >= 0; i--) {
      const sample = record.samples[i];
      if (sample.temperature !== null || sample.humidity !== null) {
        latest = {
          observedAt: wholeSecond(Math.min(sample.observedAt, message.receivedAt)),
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
      endAt,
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
  }

  // ---- Batteri. Flaggene i døgnloggen er en direkte opplysning for det døgnet.
  if (record.batteryLow) {
    if (isNewer(endAt, next.battery.since)) {
      const wasLow = next.battery.state === 'low';
      next.battery = { state: 'low', since: endAt };
      // En logg som leveres sent, skal ikke varsle om noe som er dagevis gammelt.
      if (!wasLow && age <= LIVE_MAX_AGE_MS) {
        effects.push({
          trigger: 'battery_warning_received',
          tokens: { time: new Date(endAt).toISOString(), delay: Math.round(age / 1000) },
        });
      }
    }
  }

  // Bare en hel døgnlogg levert i tide kan si noe om hvordan det står til nå.
  const current = age <= EVIDENCE_MAX_AGE_MS && record.lengthSec >= FULL_DAY_SECONDS;

  // «Batteriet er i orden» er et svar om nåtiden, og krever derfor en fersk logg, akkurat som
  // for alarm og feil. Et batterivarsel settes derimot også av en gammel logg (se over).
  if (
    !record.batteryLow
    && current
    && (next.battery.state !== 'low' || record.startAt >= next.battery.since)
    && isNewer(endAt, next.battery.since)
  ) {
    next.battery = { state: 'ok', since: endAt };
  }

  // ---- Komfyralarm.
  // Har døgnloggen flere alarmer enn vi selv fikk hendelser om, har vi gått glipp av noe.
  const seen = countAlarms(next.raises, record.startAt - 60000, endAt + 60000);
  const missed = record.alarms.count > seen;
  if (next.alarm.state === 'clear' && missed) {
    // En alarm vi aldri hørte om, etter den siste klareringen vi kjenner: da vet vi ikke lenger.
    // Tidspunktet for klareringen beholdes. Skulle selve alarmhendelsen komme etter loggen,
    // skal den fortsatt regnes som ny og utløse varselet sitt.
    if (isNewer(latestAlarmAt(record, endAt), next.alarm.since)) {
      next.alarm = { state: 'unknown', since: next.alarm.since, basis: 'daylog', type: null };
    }
  } else if (
    // Den eneste veien fra «ukjent» til «klar» uten en klarering fra Safera: et helt, ferskt døgn
    // uten en eneste alarm. En AKTIV alarm røres aldri av en døgnlogg.
    next.alarm.state === 'unknown'
    && current
    && record.alarms.count === 0
    && record.powerOffs.count === 0
    && isNewer(endAt, next.alarm.since)
  ) {
    next.alarm = { state: 'clear', since: endAt, basis: 'daylog', type: null };
  }

  // ---- Enhetsfeil. Samme prinsipp: et helt, ferskt døgn uten feilflagg er et svar.
  const hasErrors = (record.miuFailures & MIU_ERROR_MASK) !== 0 || (record.pcuFailures & PCU_ERROR_MASK) !== 0;
  if (next.error.state === 'clear' && hasErrors && isNewer(endAt, next.error.since)) {
    // Feilflagg i et døgn etter at feilen ble meldt rettet: om den fortsatt står, vet vi ikke.
    next.error = { state: 'unknown', since: endAt, miu: null, pcu: null };
  } else if (next.error.state === 'unknown' && current && !hasErrors && isNewer(endAt, next.error.since)) {
    next.error = { state: 'clear', since: endAt, miu: null, pcu: null };
  }

  effects.push({
    trigger: 'sensor_batch_received',
    tokens: {
      samples: record.slotCount,
      from: new Date(record.startAt).toISOString(),
      to: new Date(endAt).toISOString(),
      delay: Math.max(0, Math.round(age / 60000)),
    },
  });

  return { state: next, effects, changed: true, newer: true, displayed };
}

module.exports = {
  STATE_VERSION,
  LIVE_MAX_AGE_MS,
  EVIDENCE_MAX_AGE_MS,
  DISPLAY_MAX_AGE_MS,
  createState,
  reviveState,
  forgetAspects,
  applyEvent,
  applyDaylog,
};
