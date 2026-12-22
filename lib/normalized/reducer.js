'use strict';

// Tilstandsmaskinen for én Safera-enhet. Ren funksjonell kode: tilstand inn, ny tilstand
// og en liste over Flow-utløsere ut. Ingen klokke, ingen Homey.
//
// Grunnregler:
//  - Ukjent er en egen tilstand. Den er verken «av», «klar» eller null.
//  - En alarm klareres bare av en uttrykkelig klarering fra Safera, aldri av stillhet.
//  - En hendelse som er eldre enn det vi alt vet, endrer ingenting.
//  - Gamle hendelser (levert sent) oppdaterer tilstanden, men utløser ingen Flow.
//  - Tvil trekker alltid mot «ukjent» eller «aktiv», aldri mot «klar».
//
// Om tid:
//  - Hendelser fra samme komfyrvakt ordnes etter komfyrvaktens EGNE tidsstempler, slik de kom.
//    Den rekkefølgen er riktig uansett om stemplene er UTC eller lokal tid, og uansett om
//    klokka til komfyrvakten går litt feil.
//  - Om en hendelse er fersk, og hvordan den står mot en døgnlogg, krever derimot ekte tid.
//    Den tolkes ut fra bevis som samles opp per komfyrvakt, se lib/cloud/events.js.

const { resolveEventTime, decideBasis } = require('../cloud/events');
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
// Bevistellerne halveres når de blir store, slik at ferske bevis alltid veier.
const EVIDENCE_CAP = 200;
// Bevis telles høyst én gang per så lang tid. En hel kø som tømmes etter et utfall er ÉN
// leveranse, og skal ikke kunne velte det enheten har lært gjennom dager.
const EVIDENCE_INTERVAL_MS = 10 * 60 * 1000;

// Batteriet har sin egen tilstand, så de to batteriflaggene holdes utenfor feilvurderingen.
const MIU_ERROR_MASK = 0xffff & ~((1 << 9) | (1 << 13));
// Safera merker bit 6, 8, 9 og 11 i strømstyringens flagg som ikke kritiske eller ubrukte.
const PCU_ERROR_MASK = 0xffff & ~((1 << 6) | (1 << 8) | (1 << 9) | (1 << 11));

const ASPECTS = ['alarm', 'cooking', 'error', 'water', 'battery'];

// Feltene som forteller NÅR en tilstand ble satt:
//   since       ekte tid (epoch ms, hele sekunder)
//   stamp       komfyrvaktens eget tidsstempel i sekunder, når tilstanden kom fra en hendelse
//   tz          tidssonen hendelsen oppga
//   receivedAt  når Homey fikk hendelsen
const NO_ORIGIN = { since: null, stamp: null, tz: null, receivedAt: null };

function createState() {
  return {
    v: STATE_VERSION,
    alarm: { state: 'unknown', ...NO_ORIGIN, basis: null, type: null, missedAt: null },
    cooking: { state: 'unknown', ...NO_ORIGIN },
    error: { state: 'unknown', ...NO_ORIGIN, miu: null, pcu: null },
    water: { state: 'unknown', ...NO_ORIGIN },
    battery: { state: 'unknown', ...NO_ORIGIN },
    lastEvent: null,
    lastReceivedAt: null,
    daylog: null,
    // Slutten på den nyeste døgnloggen vi har sett, også de som var for gamle til å vises.
    daylogWatermark: null,
    // Tidspunktene for komfyralarmene vi selv har sett, til sammenligning med døgnloggen.
    raises: [],
    // Bevis for hvordan denne komfyrvaktens tidsstempler skal leses, se decideBasis.
    evidence: { utc: 0, local: 0 },
    // Når det sist ble talt et bevis (mottakstid).
    evidenceAt: null,
    // Hvor mange hendelser som faktisk ble lest på hver måte. Vises i diagnostikken.
    timeBasis: { utc: 0, local: 0 },
  };
}

function counters(saved) {
  const read = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
  return { utc: read(saved && saved.utc), local: read(saved && saved.local) };
}

/** Leser lagret tilstand defensivt. Ukjent eller ødelagt innhold gir en tom tilstand. */
function reviveState(saved) {
  const fresh = createState();
  if (!saved || typeof saved !== 'object' || saved.v !== STATE_VERSION) return fresh;
  const merged = { ...fresh, ...saved };
  for (const key of ASPECTS) {
    merged[key] = { ...fresh[key], ...(saved[key] && typeof saved[key] === 'object' ? saved[key] : {}) };
  }
  merged.evidence = counters(saved.evidence);
  merged.timeBasis = counters(saved.timeBasis);
  merged.raises = Array.isArray(saved.raises)
    ? saved.raises.filter((t) => typeof t === 'number' && Number.isFinite(t)).slice(-MAX_RAISES)
    : [];
  if (typeof merged.daylogWatermark !== 'number') merged.daylogWatermark = null;
  if (typeof merged.evidenceAt !== 'number') merged.evidenceAt = null;
  // Felt fra eldre versjoner som ikke lenger brukes.
  delete merged.eventBasis;
  return merged;
}

function clone(state) {
  return JSON.parse(JSON.stringify(state));
}

/**
 * Alle tidspunkter i tilstanden holdes på hele sekunder, som Saferas egne tidsstempler.
 * Ellers ville et tidspunkt med millisekunder (mottak, tilbakestilling) se nyere ut enn en
 * ekte hendelse i samme sekund, og hendelsen ville bli forkastet.
 */
function wholeSecond(time) {
  return Math.floor(time / 1000) * 1000;
}

/** Er et tidspunkt satt av Homey eller en døgnlogg minst like nytt som det tilstanden har? */
function isNewer(time, since) {
  return since === null || since === undefined || time >= since;
}

/**
 * Er hendelsen minst like ny som det tilstanden bygger på?
 *
 * Kom tilstanden også fra en hendelse, sammenlignes komfyrvaktens egne tidsstempler direkte.
 * Da spiller det ingen rolle hvordan de tolkes. Saferas tidsstempler har hele sekunder, så to
 * hendelser kan ha samme tid. Da gjelder den som kom sist, ellers ville en kvittering i samme
 * sekund som alarmen bli forkastet og alarmen stå for alltid.
 *
 * Har tidssonen endret seg (sommertid), eller kom tilstanden fra en døgnlogg eller fra Homey
 * selv, sammenlignes ekte tid.
 */
function eventIsNewer(aspect, origin) {
  if (aspect.since === null || aspect.since === undefined) return true;
  if (typeof aspect.stamp === 'number' && typeof origin.stamp === 'number' && aspect.tz === origin.tz) {
    return origin.stamp >= aspect.stamp;
  }
  // Mot et tidspunkt Homey selv har satt holder det ikke med en gjetning: hendelsen må være
  // nyere også i den eldste tolkningen.
  return (typeof origin.oldest === 'number' ? origin.oldest : origin.since) >= aspect.since;
}

/**
 * En alarm (eller feil, eller lekkasje) får lov til å slå gjennom i ett tilfelle til: når det
 * vi vet er «ikke aktiv», men det ble datert ETTER at vi mottok det. Da gikk komfyrvaktens
 * klokke foran, og etter at klokka er stilt, ville en ekte alarm ellers se eldre ut og bli
 * forkastet. Tvil trekker mot aktiv.
 */
function raiseIsNewer(aspect, origin) {
  if (eventIsNewer(aspect, origin)) return true;
  if (aspect.state === 'active' || typeof aspect.receivedAt !== 'number') return false;
  const datedAhead = aspect.since > aspect.receivedAt;
  return datedAhead && origin.receivedAt >= aspect.receivedAt && origin.since >= wholeSecond(aspect.receivedAt);
}

function unknownAspect(key, origin) {
  const base = { state: 'unknown', ...NO_ORIGIN, ...origin };
  if (key === 'alarm') return { ...base, basis: null, type: null, missedAt: null };
  if (key === 'error') return { ...base, miu: null, pcu: null };
  return base;
}

/** Antall alarmer i et tidsrom. Hendelser tett på hverandre telles som én alarm. */
function countAlarms(raises, from, to) {
  let count = 0;
  let previous = null;
  for (const time of raises.slice().sort((a, b) => a - b)) {
    if (time < from || time > to) continue;
    if (previous === null || time - previous > SAME_ALARM_MS) count += 1;
    previous = time;
  }
  return count;
}

/**
 * Glemmer alt appen tror om alarm, matlaging, feil, lekkasje og batteri. Målingene beholdes.
 * Brukes fra reparasjon når brukeren vet at det Homey viser er utdatert.
 * Resultatet er alltid «ukjent», aldri «klar». Bevisene for tidstolkningen glemmes også, slik
 * at en feil slutning kan rettes herfra.
 */
function forgetAspects(state, at) {
  const next = clone(state);
  // Tidspunktet settes litt tilbake: komfyrvaktens klokke kan gå etter Homeys, og en ekte
  // hendelse rett etterpå skal ikke forkastes som «eldre enn glemmingen». Men aldri lenger
  // tilbake enn det vi alt visste, for da kunne noe eldre enn det komme tilbake.
  const now = wholeSecond(at);
  const floor = wholeSecond(at - CLOCK_TOLERANCE_MS);
  for (const key of ASPECTS) {
    const known = next[key];
    if (typeof known.since === 'number' && known.since >= floor && known.since <= now) {
      // Det vi visste er nyere enn slingringsmonnet. Da beholdes også komfyrvaktens eget stempel,
      // slik at eldre hendelser fortsatt ordnes riktig mot det, uansett hvordan de tolkes.
      next[key] = unknownAspect(key, { since: known.since, stamp: known.stamp, tz: known.tz, receivedAt: known.receivedAt });
    } else {
      // Aldri senere enn nå: et tidspunkt datert fram av en klokke som gikk foran, ville ellers
      // skygget for en ekte alarm etterpå.
      next[key] = unknownAspect(key, { since: floor });
    }
  }
  next.evidence = { utc: 0, local: 0 };
  next.evidenceAt = null;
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

  // Enheten kjenner bevisene for hvordan tidsstemplene dens skal leses. Derfor avgjøres
  // tidspunktet her og ikke ved mottak.
  let observedAt = event.observedAt;
  let oldest = event.observedAt;
  let basis = event.timeBasis;
  const hasStamp = typeof event.timestampSec === 'number';
  if (hasStamp) {
    const resolved = resolveEventTime(event.timestampSec, event.timezoneSec, event.receivedAt, decideBasis(next.evidence));
    observedAt = resolved.observedAt;
    basis = resolved.basis;
    oldest = resolved.oldest;
    const spaced = next.evidenceAt === null || Math.abs(event.receivedAt - next.evidenceAt) >= EVIDENCE_INTERVAL_MS;
    if (resolved.evidence && spaced) {
      next.evidence[resolved.evidence] += 1;
      next.evidenceAt = event.receivedAt;
      if (next.evidence.utc + next.evidence.local > EVIDENCE_CAP) {
        next.evidence = { utc: Math.floor(next.evidence.utc / 2), local: Math.floor(next.evidence.local / 2) };
      }
    }
  }
  const at = wholeSecond(observedAt);
  // Fersk er bare det som er ferskt også i den eldste tolkningen. En gjetning skal ikke kunne
  // gjøre en timer gammel hendelse til noe som skjer nå.
  const live = event.receivedAt - wholeSecond(oldest) <= liveMaxAgeMs;
  const origin = {
    since: at,
    oldest: wholeSecond(oldest),
    stamp: hasStamp ? event.timestampSec : null,
    tz: hasStamp ? event.timezoneSec : null,
    receivedAt: event.receivedAt,
  };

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
      if (raiseIsNewer(next.alarm, origin)) {
        // En alarm fra FØR den tapte alarmen døgnloggen fortalte om, endrer ikke at den mangler.
        const missedAt = typeof next.alarm.missedAt === 'number' && at < next.alarm.missedAt ? next.alarm.missedAt : null;
        next.alarm = { state: 'active', ...origin, basis: 'event', type: event.name, missedAt };
        changed = true;
        emit('cooking_alarm_raised', { type: event.name });
      }
      break;
    case 'alarm_cleared':
      if (eventIsNewer(next.alarm, origin)) {
        const missedAt = typeof next.alarm.missedAt === 'number' ? next.alarm.missedAt : null;
        if (missedAt !== null && at < missedAt) {
          // Kvitteringen gjelder en alarm fra før den vi aldri hørte om. Den senere alarmen
          // er fortsatt uavklart, så svaret er «ukjent», ikke «klar». Kortet «alarmen ble
          // kvittert» utløses da heller ikke: appen vet ikke at det ikke står en alarm.
          next.alarm = { state: 'unknown', ...origin, basis: 'daylog', type: null, missedAt };
        } else {
          next.alarm = { state: 'clear', ...origin, basis: 'event', type: null, missedAt: null };
          emit('cooking_alarm_cleared');
        }
        changed = true;
      }
      break;
    case 'cooking_started':
      if (eventIsNewer(next.cooking, origin)) {
        next.cooking = { state: 'active', ...origin };
        changed = true;
        emit('cooking_started');
      }
      break;
    case 'cooking_ended':
      if (eventIsNewer(next.cooking, origin)) {
        next.cooking = { state: 'inactive', ...origin };
        changed = true;
        emit('cooking_ended');
      }
      break;
    case 'error_raised':
      if (raiseIsNewer(next.error, origin)) {
        const param = event.params[0] >>> 0;
        next.error = { state: 'active', ...origin, miu: param & 0xffff, pcu: (param >>> 16) & 0xffff };
        changed = true;
        emit('device_error_received', { type: event.name, sensor_flags: next.error.miu, power_flags: next.error.pcu });
      }
      break;
    case 'error_cleared':
      if (eventIsNewer(next.error, origin)) {
        next.error = { state: 'clear', ...origin, miu: null, pcu: null };
        changed = true;
        emit('device_error_cleared');
      }
      break;
    case 'water_raised':
      if (raiseIsNewer(next.water, origin)) {
        next.water = { state: 'active', ...origin };
        changed = true;
      }
      break;
    case 'water_cleared':
      if (eventIsNewer(next.water, origin)) {
        next.water = { state: 'clear', ...origin };
        changed = true;
      }
      break;
    case 'battery_low':
      if (eventIsNewer(next.battery, origin)) {
        const wasLow = next.battery.state === 'low';
        next.battery = { state: 'low', ...origin };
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
      if (!eventIsNewer(next[key], origin)) continue;
      if (next[key].state !== 'unknown') changed = true;
      // Tidspunktet settes også på det som alt var ukjent, slik at en hendelse fra FØR
      // tilbakestillingen ikke kan legge seg oppå den når den leveres sent.
      next[key] = unknownAspect(key, origin);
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

/**
 * Slutten på den siste halvtimen døgnloggen merker med en alarm. En alarm vi aldri hørte om
 * kan ha gått når som helst fram til da, så bare en kvittering fra ETTER dette tidspunktet kan
 * gjøre svaret til «klar». Uten tidsmerker antas alarmen å ha vært helt sist i døgnet.
 */
function latestAlarmEnd(record, endAt) {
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
  // Slutten på en døgnlogg er ekte tid, og kan ikke ligge etter at vi mottok den.
  const endAt = wholeSecond(Math.min(record.endAt, message.receivedAt));
  const age = message.receivedAt - endAt;
  // Det døgnloggen forteller, er datert av Homey og ikke av en hendelse.
  const origin = { since: endAt, stamp: null, tz: null, receivedAt: message.receivedAt };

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

  // Bare en hel døgnlogg levert i tide kan si noe om hvordan det står til nå.
  const current = age <= EVIDENCE_MAX_AGE_MS && record.lengthSec >= FULL_DAY_SECONDS;

  // ---- Batteri. Et varsel settes også av en gammel logg. «Batteriet er i orden» er derimot
  // et svar om nåtiden, og krever en fersk logg, akkurat som for alarm og feil.
  if (record.batteryLow) {
    if (isNewer(endAt, next.battery.since)) {
      const wasLow = next.battery.state === 'low';
      next.battery = { state: 'low', ...origin };
      // En logg som leveres sent, skal ikke varsle om noe som er dagevis gammelt.
      if (!wasLow && age <= LIVE_MAX_AGE_MS) {
        effects.push({
          trigger: 'battery_warning_received',
          tokens: { time: new Date(endAt).toISOString(), delay: Math.round(age / 1000) },
        });
      }
    }
  } else if (
    current
    && (next.battery.state !== 'low' || record.startAt >= next.battery.since)
    && isNewer(endAt, next.battery.since)
  ) {
    next.battery = { state: 'ok', ...origin };
  }

  // ---- Komfyralarm.
  // Har døgnloggen flere alarmer enn vi selv fikk hendelser om, har vi gått glipp av noe.
  const seen = countAlarms(next.raises, record.startAt - 60000, endAt + 60000);
  const missed = record.alarms.count > seen;
  const missedAt = latestAlarmEnd(record, endAt);
  if (missed && isNewer(missedAt, next.alarm.since)) {
    // En alarm vi aldri hørte om, etter det siste vi kjenner. `missedAt` husker NÅR, slik at en
    // kvittering fra før den ikke kan gjøre svaret til «klar». Tidspunktet vi alt hadde beholdes:
    // skulle selve alarmhendelsen komme etter loggen, skal den fortsatt regnes som ny og
    // utløse varselet sitt.
    if (next.alarm.state === 'active') {
      // En aktiv alarm står. Men kvitteringen for DEN gjelder ikke for den vi gikk glipp av.
      next.alarm = { ...next.alarm, missedAt };
    } else {
      next.alarm = { ...next.alarm, state: 'unknown', basis: 'daylog', type: null, missedAt };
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
    next.alarm = { state: 'clear', ...origin, basis: 'daylog', type: null, missedAt: null };
  }

  // ---- Enhetsfeil. Samme prinsipp: et helt, ferskt døgn uten feilflagg er et svar.
  const hasErrors = (record.miuFailures & MIU_ERROR_MASK) !== 0 || (record.pcuFailures & PCU_ERROR_MASK) !== 0;
  if (next.error.state === 'clear' && hasErrors && isNewer(endAt, next.error.since)) {
    // Feilflagg i et døgn etter at feilen ble meldt rettet: om den fortsatt står, vet vi ikke.
    next.error = { state: 'unknown', ...origin, miu: null, pcu: null };
  } else if (next.error.state === 'unknown' && current && !hasErrors && isNewer(endAt, next.error.since)) {
    next.error = { state: 'clear', ...origin, miu: null, pcu: null };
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
