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

const FIVE_MINUTES = 5 * 60 * 1000;

/**
 * Dokumentasjonen sier at `timestamp` er Unix-tid og oppgir `timezone` ved siden av.
 * For døgnloggen står det uttrykkelig at tidsstempelet er LOKAL tid. For hendelser står det ikke.
 * Derfor finnes det to mulige tolkninger, og de avgjøres i denne rekkefølgen:
 *
 *  1. En hendelse kan ikke ha skjedd etter at vi mottok den. Havner den ene tolkningen i
 *     framtiden, er den andre BEVIST riktig (`proven`).
 *  2. Hendelser leveres normalt i løpet av sekunder. Ligger bare den ene tolkningen innenfor fem
 *     minutter fra mottak, er det den. Dette går foran et tidligere bevis, slik at én enkelt
 *     feil eller falsk hendelse aldri kan få ekte, ferske alarmer til å se timer gamle ut.
 *  3. Ellers er hendelsen levert sent. Da gjelder det som er bevist for enheten (`locked`).
 *  4. Uten bevis velges den tolkningen som ligger nærmest mottakstidspunktet.
 *
 * @param {number} timestampSec
 * @param {number} timezoneSec
 * @param {number} receivedAt epoch ms
 * @param {'utc'|'local'|null} [locked] grunnlaget som er bevist for denne enheten
 * @returns {{observedAt: number, basis: 'utc'|'local', proven: boolean}}
 */
function resolveEventTime(timestampSec, timezoneSec, receivedAt, locked = null) {
  const asUtc = timestampSec * 1000;
  const tz = Number.isFinite(timezoneSec) ? timezoneSec : 0;
  // Uten tidssone er de to tolkningene like. Da er det ingenting å avgjøre, og ingenting å bevise.
  if (tz === 0) return { observedAt: asUtc, basis: 'utc', proven: false };
  const asLocal = (timestampSec - tz) * 1000;
  const utcLag = receivedAt - asUtc;
  const localLag = receivedAt - asLocal;
  const pick = (basis, proven) => ({ observedAt: basis === 'utc' ? asUtc : asLocal, basis, proven });

  const utcImpossible = utcLag < -FIVE_MINUTES;
  const localImpossible = localLag < -FIVE_MINUTES;
  if (utcImpossible && !localImpossible) return pick('local', true);
  if (localImpossible && !utcImpossible) return pick('utc', true);

  const utcOnTime = Math.abs(utcLag) <= FIVE_MINUTES;
  const localOnTime = Math.abs(localLag) <= FIVE_MINUTES;
  if (utcOnTime && !localOnTime) return pick('utc', false);
  if (localOnTime && !utcOnTime) return pick('local', false);

  if (locked === 'utc' || locked === 'local') return pick(locked, false);
  return pick(Math.abs(localLag) < Math.abs(utcLag) ? 'local' : 'utc', false);
}

module.exports = { EVENT_CODES, TEST_CODES, describeEvent, isTestEvent, resolveEventTime };
