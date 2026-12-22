'use strict';

// Hendelseskodene slik Safera dokumenterer dem i API-fanen i Safera Cloud.
// `kind` er vår egen inndeling og styrer hva hendelsen gjør med tilstanden i Homey.
//
//   alarm_raised / alarm_cleared      komfyralarm
//   cooking_started / cooking_ended   matlaging
//   error_raised / error_cleared      kritisk feil i sensor eller strømstyring
//   water_raised / water_cleared      lekkasjesensor på strømstyringen
//   battery_low                       batterivarsel
//   notice                            alt annet, endrer ingen tilstand

const EVENT_CODES = Object.freeze({
  1: { name: 'stove_alarm', kind: 'alarm_raised' },
  2: { name: 'stove_alarm_pcu_disconnected', kind: 'alarm_raised' },
  3: { name: 'cooking_start', kind: 'cooking_started' },
  4: { name: 'cooking_stop', kind: 'cooking_ended' },
  5: { name: 'air_quality_alarm', kind: 'notice' },
  6: { name: 'ok_button_press', kind: 'notice' },
  7: { name: 'button_1_press', kind: 'notice' },
  8: { name: 'button_2_press', kind: 'notice' },
  9: { name: 'total_reset_done', kind: 'notice' },
  10: { name: 'connection_test', kind: 'notice' },
  11: { name: 'stove_not_used', kind: 'notice' },
  12: { name: 'stove_usage_strange', kind: 'notice' },
  13: { name: 'battery_low', kind: 'battery_low' },
  14: { name: 'critical_error', kind: 'error_raised' },
  15: { name: 'water_leakage_alarm', kind: 'water_raised' },
  16: { name: 'fire_extinguish_alarm', kind: 'notice' },
  17: { name: 'factory_connection_test', kind: 'notice' },
  18: { name: 'air_quality_alarm_cleared', kind: 'notice' },
  19: { name: 'critical_error_pcu_shutdown', kind: 'error_raised' },
  20: { name: 'critical_error_cleared', kind: 'error_cleared' },
  21: { name: 'stove_alarm_cleared', kind: 'alarm_cleared' },
  22: { name: 'water_leakage_alarm_cleared', kind: 'water_cleared' },
  23: { name: 'device_reboot', kind: 'notice' },
  24: { name: 'connection_test_manual', kind: 'notice' },
  25: { name: 'lds_input_pcu_shutdown', kind: 'notice' },
  26: { name: 'migration_test', kind: 'notice' },
  27: { name: 'hub_node_critical_errors', kind: 'notice' },
  28: { name: 'hub_node_critical_errors_cleared', kind: 'notice' },
  29: { name: 'hub_enter_failsafe_mode', kind: 'notice' },
  30: { name: 'hub_leave_failsafe_mode', kind: 'notice' },
  31: { name: 'long_term_alarm', kind: 'notice' },
  32: { name: 'firmware_version_change', kind: 'notice' },
  130: { name: 'longterm_air_quality_alert', kind: 'notice' },
  131: { name: 'longterm_air_humidity_alert', kind: 'notice' },
  132: { name: 'longterm_air_temperature_alert', kind: 'notice' },
  133: { name: 'longterm_alarm_count', kind: 'notice' },
  134: { name: 'longterm_alarm_ratio', kind: 'notice' },
  135: { name: 'longterm_alarm_pattern_rising', kind: 'notice' },
});

// Hendelser som ikke sier noe om kjøkkenet, bare at forbindelsen virker.
const TEST_CODES = Object.freeze([10, 17, 23, 24, 26]);

function describeEvent(code) {
  const known = EVENT_CODES[code];
  if (known) return { code, name: known.name, kind: known.kind, known: true };
  // 100 + X er eksperimentelle luftkvalitetsalarmer. Saferas dokumentasjon oppgir ikke tallverdiene.
  if (Number.isInteger(code) && code >= 100 && code < 130) {
    return { code, name: `air_quality_alarm_${code}`, kind: 'notice', known: false };
  }
  return { code, name: `unknown_${code}`, kind: 'notice', known: false };
}

function isTestEvent(code) {
  return TEST_CODES.includes(code);
}

const ON_TIME_MS = 5 * 60 * 1000;
// Så langt fram i tid godtas et tidsstempel. Samme grense brukes ved mottak (push.js).
const MAX_FUTURE_MS = 10 * 60 * 1000;

/**
 * Hvilken tolkning av hendelsenes tidsstempler bevisene peker på for én komfyrvakt.
 *
 * Dokumentasjonen sier at `timestamp` er Unix-tid og oppgir `timezone` ved siden av. For
 * døgnloggen står det uttrykkelig at tidsstempelet er LOKAL tid. For hendelser står det ikke.
 * Hendelser leveres normalt i løpet av sekunder, så hver hendelse der bare den ene tolkningen
 * ligger nær mottakstidspunktet, er et lite bevis for den tolkningen. Bevisene telles opp per
 * enhet. Én enkelt feil, forsinket eller falsk hendelse kan dermed ikke avgjøre noe alene.
 *
 * @param {{utc: number, local: number}} evidence
 * @returns {'utc'|'local'|null} null når bevisene er for få eller peker begge veier
 */
function decideBasis(evidence) {
  const utc = evidence && Number.isFinite(evidence.utc) ? evidence.utc : 0;
  const local = evidence && Number.isFinite(evidence.local) ? evidence.local : 0;
  if (local >= 2 && local > 2 * utc) return 'local';
  if (utc >= 2 && utc > 2 * local) return 'utc';
  return null;
}

/**
 * Tolker tidsstempelet til én hendelse.
 *
 * @param {number} timestampSec
 * @param {number} timezoneSec
 * @param {number} receivedAt epoch ms
 * @param {'utc'|'local'|null} [basis] det bevisene for enheten har avgjort, se decideBasis
 * @returns {{observedAt: number, oldest: number, basis: 'utc'|'local', evidence: 'utc'|'local'|null}}
 *   `evidence` er satt når akkurat denne hendelsen taler for én tolkning.
 *   `oldest` er det eldste tidspunktet hendelsen KAN ha skjedd på. Det er lik `observedAt` når
 *   tolkningen er sikker, og den eldste av de to tolkningene når den bare er en gjetning. Brukes
 *   der en gjetning ikke er godt nok: til å avgjøre om hendelsen er fersk, og om den er nyere
 *   enn noe Homey selv har datert.
 */
function resolveEventTime(timestampSec, timezoneSec, receivedAt, basis = null) {
  const asUtc = timestampSec * 1000;
  const tz = Number.isFinite(timezoneSec) ? timezoneSec : 0;
  // Uten tidssone er de to tolkningene like. Da er det ingenting å avgjøre.
  if (tz === 0) return { observedAt: asUtc, oldest: asUtc, basis: 'utc', evidence: null };
  const asLocal = (timestampSec - tz) * 1000;
  const utcLag = receivedAt - asUtc;
  const localLag = receivedAt - asLocal;

  const utcOnTime = Math.abs(utcLag) <= ON_TIME_MS;
  const localOnTime = Math.abs(localLag) <= ON_TIME_MS;
  let evidence = null;
  if (utcOnTime && !localOnTime) evidence = 'utc';
  else if (localOnTime && !utcOnTime) evidence = 'local';

  const utcFuture = utcLag < -MAX_FUTURE_MS;
  const localFuture = localLag < -MAX_FUTURE_MS;
  const pick = (chosen, sure) => {
    const observedAt = chosen === 'utc' ? asUtc : asLocal;
    return { observedAt, oldest: sure ? observedAt : Math.min(asUtc, asLocal), basis: chosen, evidence };
  };
  // Når enheten er avgjort, leses ALLE hendelsene dens likt, også de som leveres sent. Unntaket
  // er en tolkning som ville lagt hendelsen i framtiden: det kan den ikke ha vært.
  if (basis === 'utc' || basis === 'local') {
    const decidedFuture = basis === 'utc' ? utcFuture : localFuture;
    const otherFuture = basis === 'utc' ? localFuture : utcFuture;
    if (!decidedFuture || otherFuture) return pick(basis, true);
    return pick(basis === 'utc' ? 'local' : 'utc', true);
  }
  // Ellers: den som ser ut som en levering i tide.
  if (evidence) return pick(evidence, true);
  // Og hvis ingen gjør det: den som ikke havner i framtiden, eller den som ligger nærmest mottak.
  // Det siste er en ren gjetning, og merkes som det.
  if (utcFuture !== localFuture) return pick(utcFuture ? 'local' : 'utc', true);
  return pick(Math.abs(localLag) < Math.abs(utcLag) ? 'local' : 'utc', false);
}

module.exports = {
  EVENT_CODES, TEST_CODES, ON_TIME_MS, MAX_FUTURE_MS, describeEvent, isTestEvent, decideBasis, resolveEventTime,
};
