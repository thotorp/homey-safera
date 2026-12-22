'use strict';

// Kategorier for avviste og mislykkede meldinger. Diagnostikken viser kategorien,
// aldri innholdet i meldingen.

const CATEGORY = Object.freeze({
  NOT_CONFIGURED: 'not_configured',
  UNAUTHORIZED: 'unauthorized',
  RATE_LIMITED: 'rate_limited',
  TOO_LARGE: 'too_large',
  MALFORMED: 'malformed',
  UNSUPPORTED: 'unsupported',
  UNKNOWN_DEVICE: 'unknown_device',
  DUPLICATE: 'duplicate',
  IMPLAUSIBLE_TIME: 'implausible_time',
  PROBE: 'probe',
});

class PushError extends Error {
  constructor(category, message) {
    super(message || category);
    this.name = 'PushError';
    this.category = category;
  }
}

module.exports = { CATEGORY, PushError };
