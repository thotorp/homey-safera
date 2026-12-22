'use strict';

// Oversetter enhetens tilstand til Homey-kapabiliteter. Fortsatt uten Homey:
// funksjonene returnerer rene verdier, og device.js gjør selve skrivingen.

const { QUALITY, HOUR, classify, isValidTime } = require('./freshness');

// Forbindelsen regnes som levende så lenge noe er mottatt innenfor denne tiden.
// Døgnloggen kommer én gang i døgnet, så 36 timer tåler én sen levering.
const LINK_MAX_AGE_MS = 36 * HOUR;
// En «matlaging pågår» uten avslutning blir ukjent etter så lang tid.
const COOKING_MAX_AGE_MS = 12 * HOUR;

const BASE_CAPABILITIES = Object.freeze([
  'alarm_generic',
  'safera_cooking',
  'safera_alarm_error',
  'safera_alarm_battery',
  'measure_temperature',
  'measure_humidity',
  'safera_cooking_minutes_day',
  'safera_alarm_count_day',
  'safera_data_quality',
  'safera_last_observation',
]);

const AIR_QUALITY_CAPABILITIES = Object.freeze(['measure_co2', 'measure_pm25', 'safera_tvoc', 'safera_aqi']);
// Strømstyringsenheten måler energi. Lekkasjesensoren er tilbehør, og Safera sier ingenting om
// den før den faktisk melder noe, så vannalarmen legges først til når en slik melding har kommet.
const POWER_UNIT_CAPABILITIES = Object.freeze(['safera_cooking_energy_day']);
const WATER_CAPABILITIES = Object.freeze(['alarm_water']);

// Ingen av disse kan skrives. Listen brukes av testene til å bevise det.
const ALL_CAPABILITIES = Object.freeze([
  ...BASE_CAPABILITIES,
  ...AIR_QUALITY_CAPABILITIES,
  ...POWER_UNIT_CAPABILITIES,
  ...WATER_CAPABILITIES,
]);

function isLinkHealthy(state, now) {
  return isValidTime(state.lastReceivedAt) && now - state.lastReceivedAt <= LINK_MAX_AGE_MS && now - state.lastReceivedAt >= -HOUR;
}

/**
 * Tre mulige svar: 'active', 'clear' eller 'unknown'.
 * «Klar» krever både en uttrykkelig klar tilstand OG en forbindelse som lever.
 * En aktiv alarm forblir aktiv uansett hvor lenge det er stille.
 */
function resolveAlarm(aspect, state, now) {
  if (!aspect || aspect.state === 'unknown') return 'unknown';
  if (aspect.state === 'active') return 'active';
  return isLinkHealthy(state, now) ? 'clear' : 'unknown';
}

function resolveCooking(state, now) {
  const { cooking } = state;
  if (cooking.state === 'active') {
    return isValidTime(cooking.since) && now - cooking.since <= COOKING_MAX_AGE_MS ? 'active' : 'unknown';
  }
  if (cooking.state === 'inactive') return isLinkHealthy(state, now) ? 'inactive' : 'unknown';
  return 'unknown';
}

function resolveBattery(state, now) {
  if (state.battery.state === 'low') return 'low';
  if (state.battery.state === 'ok') return isLinkHealthy(state, now) ? 'ok' : 'unknown';
  return 'unknown';
}

function triState(resolved, positive, negative) {
  if (resolved === positive) return true;
  if (resolved === negative) return false;
  return null;
}

/** Hvilke kapabiliteter enheten skal ha, ut fra det døgnloggene faktisk har vist. */
function selectCapabilities(state) {
  const list = [...BASE_CAPABILITIES];
  if (state.daylog && state.daylog.hasAirQuality) list.push(...AIR_QUALITY_CAPABILITIES);
  if (state.daylog && state.daylog.pcuPaired) list.push(...POWER_UNIT_CAPABILITIES);
  if (state.water.state !== 'unknown') list.push(...WATER_CAPABILITIES);
  return list;
}

function dataQuality(state, now) {
  const latest = state.daylog && state.daylog.latest;
  return latest ? classify(latest.observedAt, now, { staleMs: LINK_MAX_AGE_MS }) : QUALITY.UNKNOWN;
}

function formatObservation(observedAt, { locale = 'en', timeZone = 'UTC' } = {}) {
  if (!isValidTime(observedAt)) return null;
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(observedAt));
  } catch (err) {
    return new Date(observedAt).toISOString();
  }
}

/**
 * @returns {Record<string, boolean|number|string|null>} verdier for alle kapabiliteter. null betyr ukjent.
 */
function toCapabilityValues(state, now, format = {}) {
  const daylog = state.daylog;
  const latest = daylog && daylog.latest;
  const value = (key) => (latest && typeof latest[key] === 'number' ? latest[key] : null);
  return {
    alarm_generic: triState(resolveAlarm(state.alarm, state, now), 'active', 'clear'),
    alarm_water: triState(resolveAlarm(state.water, state, now), 'active', 'clear'),
    safera_alarm_error: triState(resolveAlarm(state.error, state, now), 'active', 'clear'),
    safera_alarm_battery: triState(resolveBattery(state, now), 'low', 'ok'),
    safera_cooking: triState(resolveCooking(state, now), 'active', 'inactive'),
    measure_temperature: value('temperature'),
    measure_humidity: value('humidity'),
    measure_co2: value('eco2'),
    measure_pm25: value('pm25'),
    safera_tvoc: value('tvoc'),
    safera_aqi: value('aqi'),
    safera_cooking_minutes_day: daylog ? Math.round(daylog.cookingSeconds / 60) : null,
    safera_cooking_energy_day: daylog && daylog.pcuPaired ? Math.round(daylog.cookingWh) / 1000 : null,
    safera_alarm_count_day: daylog ? daylog.alarmCount : null,
    safera_data_quality: dataQuality(state, now),
    safera_last_observation: latest ? formatObservation(latest.observedAt, format) : null,
  };
}

module.exports = {
  LINK_MAX_AGE_MS,
  COOKING_MAX_AGE_MS,
  BASE_CAPABILITIES,
  AIR_QUALITY_CAPABILITIES,
  POWER_UNIT_CAPABILITIES,
  WATER_CAPABILITIES,
  ALL_CAPABILITIES,
  isLinkHealthy,
  resolveAlarm,
  resolveCooking,
  resolveBattery,
  selectCapabilities,
  dataQuality,
  formatObservation,
  toCapabilityValues,
};
