'use strict';

// Datakvalitet regnes alltid fra observasjonstidspunktet, aldri fra mottakstidspunktet.
// Et døgnvis sensorbatch er forsinket per definisjon, men det er ikke en feil.

const QUALITY = Object.freeze({
  UNKNOWN: 'unknown',
  FRESH: 'fresh',
  DELAYED: 'delayed',
  STALE: 'stale',
});

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// Standardgrenser. `freshMs` er hvor lenge en måling regnes som nåtid.
// `staleMs` er når vi slutter å stole på den i det hele tatt.
const DEFAULT_LIMITS = Object.freeze({
  freshMs: 45 * MINUTE,
  staleMs: 36 * HOUR,
});

function isValidTime(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * @param {number|null|undefined} observedAt epoch ms for selve observasjonen
 * @param {number} now epoch ms
 * @param {{freshMs?: number, staleMs?: number}} [limits]
 * @returns {'unknown'|'fresh'|'delayed'|'stale'}
 */
function classify(observedAt, now, limits = {}) {
  if (!isValidTime(observedAt) || !isValidTime(now)) return QUALITY.UNKNOWN;
  const freshMs = isValidTime(limits.freshMs) ? limits.freshMs : DEFAULT_LIMITS.freshMs;
  const staleMs = isValidTime(limits.staleMs) ? limits.staleMs : DEFAULT_LIMITS.staleMs;
  const age = now - observedAt;
  // En observasjon fra framtiden (klokkefeil hos avsender) får litt slingringsmonn,
  // men er ellers ukjent. Vi later ikke som den er fersk.
  if (age < -5 * MINUTE) return QUALITY.UNKNOWN;
  if (age <= freshMs) return QUALITY.FRESH;
  if (age <= staleMs) return QUALITY.DELAYED;
  return QUALITY.STALE;
}

/** Alder i hele minutter, eller null når den ikke kan regnes ut. */
function ageMinutes(observedAt, now) {
  if (!isValidTime(observedAt) || !isValidTime(now)) return null;
  return Math.max(0, Math.floor((now - observedAt) / MINUTE));
}

/**
 * Er observasjonen nyere enn `maxAgeMs`? Ukjent tid gir alltid false,
 * slik at et vilkår i en Flow stopper i stedet for å slippe gjennom.
 */
function isFresherThan(observedAt, now, maxAgeMs) {
  if (!isValidTime(observedAt) || !isValidTime(now) || !isValidTime(maxAgeMs)) return false;
  const age = now - observedAt;
  return age >= -5 * MINUTE && age <= maxAgeMs;
}

module.exports = { QUALITY, DEFAULT_LIMITS, MINUTE, HOUR, classify, ageMinutes, isFresherThan, isValidTime };
