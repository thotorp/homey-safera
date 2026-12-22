'use strict';

// Tar imot alt som kommer inn på webhooken, avgjør om det er ekte, og sender det
// til riktig enhet. Kjenner ikke Homey: klokke, logger og lagring sendes inn.

const { CATEGORY, PushError } = require('../cloud/errors');
const { MESSAGE_TYPES, parseMessage } = require('../cloud/push');
const { DedupeStore } = require('./dedupe');

const MAX_DISCOVERED = 32;
const MAX_RIDS = 8;
const RID_TTL_MS = 30 * 60 * 1000;

class RateLimiter {
  constructor({ limit = 120, windowMs = 60 * 1000 } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.windowStart = 0;
    this.count = 0;
  }

  allow(now) {
    if (now - this.windowStart >= this.windowMs) {
      this.windowStart = now;
      this.count = 0;
    }
    this.count += 1;
    return this.count <= this.limit;
  }
}

class EventRouter {
  /**
   * @param {object} deps
   * @param {() => number} deps.clock
   * @param {{match: (key: string) => ('current'|'pending'|null), promote: () => boolean}} deps.keys
   * @param {{log: Function, error: Function}} [deps.logger]
   * @param {Array<[string, number]>} [deps.dedupeEntries]
   * @param {(entries: Array) => void} [deps.onDedupeChanged]
   * @param {() => void} [deps.onKeyPromoted]
   */
  constructor({ clock, keys, logger, dedupeEntries, onDedupeChanged, onKeyPromoted, limiter }) {
    this.clock = clock;
    this.keys = keys;
    this.logger = logger || { log() {}, error() {} };
    this.limiter = limiter || new RateLimiter();
    this.dedupe = new DedupeStore({ limit: 500, entries: dedupeEntries });
    this.onDedupeChanged = onDedupeChanged || (() => {});
    this.onKeyPromoted = onKeyPromoted || (() => {});
    this.devices = new Map();
    this.discovered = new Map();
    this.rids = new Map();
    this.listeners = new Set();
    this.stats = {
      accepted: 0,
      rejected: {},
      lastAcceptedAt: null,
      lastAcceptedType: null,
      lastRejectedAt: null,
      lastRejectedCategory: null,
      lastUserInfoAt: null,
    };
  }

  // ------------------------------------------------------------- enheter

  registerDevice(deviceId, handler) {
    this.devices.set(deviceId, handler);
    this.discovered.delete(deviceId);
  }

  unregisterDevice(deviceId, handler) {
    if (!handler || this.devices.get(deviceId) === handler) this.devices.delete(deviceId);
  }

  /** Enheter Safera har fortalt oss om, og som ikke er lagt til i Homey ennå. */
  listDiscovered() {
    return Array.from(this.discovered.entries())
      .filter(([id]) => !this.devices.has(id))
      .map(([id, info]) => ({ id, name: info.name, seenAt: info.seenAt, via: info.via }));
  }

  remember(deviceId, name, via, now) {
    if (this.devices.has(deviceId)) return;
    const existing = this.discovered.get(deviceId);
    this.discovered.delete(deviceId);
    this.discovered.set(deviceId, {
      name: name || (existing && existing.name) || null,
      seenAt: now,
      via: existing && existing.via === 'user' ? 'user' : via,
    });
    while (this.discovered.size > MAX_DISCOVERED) {
      this.discovered.delete(this.discovered.keys().next().value);
    }
  }

  // ------------------------------------------------------------- paring

  /** Registrerer en `rid` vi venter på i brukerinfo fra Safera. */
  expectRid(rid) {
    const now = this.clock();
    for (const [key, createdAt] of this.rids) {
      if (now - createdAt > RID_TTL_MS) this.rids.delete(key);
    }
    this.rids.set(rid, now);
    while (this.rids.size > MAX_RIDS) this.rids.delete(this.rids.keys().next().value);
  }

  /** Lytter på aksepterte meldinger. Returnerer en funksjon som melder av igjen. */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(summary) {
    for (const listener of this.listeners) {
      try {
        listener(summary);
      } catch (err) {
        this.logger.error('Listener failed:', err.message);
      }
    }
  }

  // ------------------------------------------------------------- mottak

  reject(category, now) {
    this.stats.rejected[category] = (this.stats.rejected[category] || 0) + 1;
    // Sonder og duplikater er normalt, og skal ikke overskrive en ekte feil i diagnostikken.
    if (category !== CATEGORY.PROBE && category !== CATEGORY.DUPLICATE) {
      this.stats.lastRejectedAt = now;
      this.stats.lastRejectedCategory = category;
    }
    return { ok: false, category };
  }

  /**
   * @param {{query?: object, body?: any}} message slik Homeys CloudWebhook leverer den
   * @returns {Promise<{ok: boolean, category?: string, type?: string}>}
   */
  async handleMessage(message) {
    const now = this.clock();
    const query = (message && message.query) || {};

    if (!this.limiter.allow(now)) return this.reject(CATEGORY.RATE_LIMITED, now);

    // Nøkkelen sjekkes før vi ser på innholdet i det hele tatt.
    const matched = this.keys.match(typeof query.k === 'string' ? query.k : '');
    if (!matched) return this.reject(CATEGORY.UNAUTHORIZED, now);

    const type = typeof query.t === 'string' ? query.t : '';
    if (!MESSAGE_TYPES.includes(type)) return this.reject(CATEGORY.MALFORMED, now);

    let parsed;
    try {
      parsed = parseMessage(type, message.body, now);
    } catch (err) {
      if (err instanceof PushError) return this.reject(err.category, now);
      this.logger.error('Unexpected parse failure:', err.message);
      return this.reject(CATEGORY.MALFORMED, now);
    }

    // Først nå er det bevist at Safera leverer med den nye nøkkelen.
    if (matched === 'pending' && this.keys.promote()) this.onKeyPromoted();

    if (parsed.type === 'user') return this.acceptUserInfo(parsed, now);

    if (this.dedupe.has(parsed.eventId)) return this.reject(CATEGORY.DUPLICATE, now);

    const handler = this.devices.get(parsed.deviceId);
    if (!handler) {
      // Riktig nøkkel, men en enhet som ikke er lagt til. Den huskes for paringen,
      // og innholdet forkastes. Ingen historikk spilles av senere.
      this.remember(parsed.deviceId, null, 'event', now);
      this.accepted(parsed.type, now);
      this.notify({ type: parsed.type, deviceId: parsed.deviceId, paired: false, test: Boolean(parsed.test), at: now });
      return { ok: true, type: parsed.type, category: CATEGORY.UNKNOWN_DEVICE };
    }

    this.dedupe.add(parsed.eventId, now);
    this.onDedupeChanged(this.dedupe.toJSON());
    this.accepted(parsed.type, now);

    try {
      if (parsed.type === 'event') await handler.onSaferaEvent(parsed);
      else await handler.onSaferaDaylog(parsed);
    } catch (err) {
      this.logger.error('Device handler failed:', err.message);
    }
    this.notify({ type: parsed.type, deviceId: parsed.deviceId, paired: true, test: Boolean(parsed.test), at: now });
    return { ok: true, type: parsed.type };
  }

  acceptUserInfo(parsed, now) {
    const expected = parsed.rid !== null && this.rids.has(parsed.rid);
    for (const device of parsed.devices) this.remember(device.id, device.name, 'user', now);
    // Navn fra Safera kan også brukes på enheter som alt er paret.
    for (const device of parsed.devices) {
      const handler = this.devices.get(device.id);
      if (handler && typeof handler.onSaferaDeviceInfo === 'function') {
        Promise.resolve(handler.onSaferaDeviceInfo({ name: device.name })).catch(() => {});
      }
    }
    this.stats.lastUserInfoAt = now;
    this.accepted('user', now);
    this.notify({ type: 'user', ridMatched: expected, deviceCount: parsed.devices.length, at: now });
    return { ok: true, type: 'user' };
  }

  accepted(type, now) {
    this.stats.accepted += 1;
    this.stats.lastAcceptedAt = now;
    this.stats.lastAcceptedType = type;
  }

  getStats() {
    return {
      ...this.stats,
      rejected: { ...this.stats.rejected },
      pairedDevices: this.devices.size,
      discoveredDevices: this.listDiscovered().length,
    };
  }
}

module.exports = { EventRouter, RateLimiter, RID_TTL_MS };
