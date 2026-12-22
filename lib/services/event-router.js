'use strict';

// Tar imot alt som kommer inn på webhookene, avgjør om det hører hjemme her, og sender det
// til riktig enhet. Kjenner ikke Homey: klokke, logger og lagring sendes inn.
//
// Hva som slipper inn:
//   Hendelser og døgnlogger: bare for serienumre som er paret på denne Homeyen.
//   Brukerinfo: bare når den bærer en engangskode (rid) fra en paring eller reparasjon som
//   pågår akkurat nå. Koden er laget her, er tilfeldig og lever i en halvtime.
// Alt annet avvises og telles, uten at innholdet lagres.

const { CATEGORY, PushError } = require('../cloud/errors');
const { parseMessage, detectDeviceMessageType, MAX_BODY_CHARS } = require('../cloud/push');
const { generateRid } = require('../cloud/setup');
const { DedupeStore } = require('./dedupe');

const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 4;
const SHAPE_DEPTH = 4;
// Grov grense for alt som kommer inn, og en egen grense per komfyrvakt. Uten den siste kunne
// søppel adressert til én enhet bruke opp budsjettet og stenge ute en ekte alarm fra en annen.
const GLOBAL_LIMIT_PER_MINUTE = 600;
const DEVICE_LIMIT_PER_MINUTE = 60;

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

/**
 * Beskriver formen på en melding uten å ta med en eneste verdi: bare feltnavn og typer.
 * Brukes i diagnostikken for å se hva Safera faktisk sender, uten å lagre innholdet.
 */
function describeShape(value, depth = SHAPE_DEPTH) {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    if (depth <= 0) return 'array';
    // Bare første element beskrives. Det holder for å se hva slags liste det er.
    return value.length === 0 ? { length: 0 } : { length: value.length, of: describeShape(value[0], depth - 1) };
  }
  if (typeof value === 'object') {
    if (depth <= 0) return 'object';
    const out = Object.create(null);
    for (const key of Object.keys(value).slice(0, 24)) {
      // Feltnavnene kommer også utenfra. Alt annet enn bokstaver, tall og understrek byttes ut,
      // slik at ingen kan smugle tekst inn i en diagnostikk som limes inn offentlig.
      const name = String(key).slice(0, 32).replace(/[^A-Za-z0-9_]/g, '?');
      out[name] = describeShape(value[key], depth - 1);
    }
    return { ...out };
  }
  if (typeof value === 'string') return `string(${value.length})`;
  return typeof value;
}

class EventRouter {
  /**
   * @param {object} deps
   * @param {() => number} deps.clock
   * @param {{log: Function, error: Function}} [deps.logger]
   * @param {Array<[string, number]>} [deps.dedupeEntries]
   * @param {(entries: Array) => void} [deps.onDedupeChanged]
   * @param {() => void} [deps.onSessionsChanged] kalles når listen over aktive engangskoder endres
   * @param {(ids: string[]) => void} [deps.onShareConfirmed] kalles når Safera bekrefter en deling
   * @param {(deviceId: string) => boolean} [deps.isAllowed] er dette serienummeret bekreftet delt hit
   */
  constructor({ clock, logger, dedupeEntries, onDedupeChanged, onSessionsChanged, onShareConfirmed, isAllowed, limiter, deviceLimit }) {
    this.clock = clock;
    this.logger = logger || { log() {}, error() {} };
    this.limiter = limiter || new RateLimiter({ limit: GLOBAL_LIMIT_PER_MINUTE });
    this.deviceLimit = deviceLimit || DEVICE_LIMIT_PER_MINUTE;
    this.deviceLimiters = new Map();
    this.isAllowed = isAllowed || (() => true);
    this.onShareConfirmed = onShareConfirmed || (() => {});
    this.dedupe = new DedupeStore({ limit: 500, entries: dedupeEntries });
    this.onDedupeChanged = onDedupeChanged || (() => {});
    this.onSessionsChanged = onSessionsChanged || (() => {});
    this.devices = new Map();
    this.sessions = new Map();
    this.listeners = new Set();
    this.stats = {
      accepted: 0,
      rejected: {},
      lastAcceptedAt: null,
      lastAcceptedType: null,
      lastRejectedAt: null,
      lastRejectedCategory: null,
      lastUserInfoAt: null,
      shapes: { device: null, user: null },
    };
  }

  // ------------------------------------------------------------- enheter

  registerDevice(deviceId, handler) {
    this.devices.set(deviceId, handler);
  }

  unregisterDevice(deviceId, handler) {
    if (!handler || this.devices.get(deviceId) === handler) {
      this.devices.delete(deviceId);
      this.deviceLimiters.delete(deviceId);
    }
  }

  /** Serienummeret meldingen SIER den gjelder, hvis det er en komfyrvakt vi følger. Ellers null. */
  claimedDevice(body) {
    // Kroppen, eller `data` i den, kan komme som JSON i tekstform. Den leses da her også, slik at
    // en flom i den formen regnes mot komfyrvakten og ikke mot fellesbudsjettet.
    const open = (value) => {
      if (typeof value !== 'string') return value;
      if (value.length > MAX_BODY_CHARS) return null;
      try {
        return JSON.parse(value);
      } catch (err) {
        return null;
      }
    };
    const outer = open(body);
    if (outer === null || typeof outer !== 'object') return null;
    const data = open(outer.data);
    if (data === null || typeof data !== 'object') return null;
    return typeof data.id === 'string' && this.devices.has(data.id) ? data.id : null;
  }

  allowDevice(deviceId, now) {
    let limiter = this.deviceLimiters.get(deviceId);
    if (!limiter) {
      limiter = new RateLimiter({ limit: this.deviceLimit });
      this.deviceLimiters.set(deviceId, limiter);
    }
    return limiter.allow(now);
  }

  pairedIds() {
    return Array.from(this.devices.keys());
  }

  // ------------------------------------------------------------- paringsøkter

  /** Åpner en økt og gir tilbake engangskoden som skal følge med til Safera. */
  openSession() {
    const now = this.clock();
    this.pruneSessions(now);
    while (this.sessions.size >= MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value);
    const rid = generateRid();
    this.sessions.set(rid, { createdAt: now, names: new Map(), listed: null, shared: null, lastAt: null });
    this.onSessionsChanged();
    return rid;
  }

  closeSession(rid) {
    if (this.sessions.delete(rid)) this.onSessionsChanged();
  }

  pruneSessions(now) {
    let changed = false;
    for (const [rid, session] of this.sessions) {
      if (now - session.createdAt > SESSION_TTL_MS) {
        this.sessions.delete(rid);
        changed = true;
      }
    }
    if (changed) this.onSessionsChanged();
  }

  activeRids() {
    this.pruneSessions(this.clock());
    return Array.from(this.sessions.keys());
  }

  /**
   * Hva Safera har fortalt om denne økten så langt.
   * `confirmed` betyr at brukeren har trykket Connect hos Safera. Før det har vi i beste fall
   * bare en liste over enhetene på kontoen, og den sier ikke hvilke som er delt.
   * @returns {?{confirmed: boolean, lastAt: ?number, devices: Array<{id: string, name: ?string, paired: boolean}>}}
   */
  getSession(rid) {
    const session = this.sessions.get(rid);
    if (!session) return null;
    // En økt som er gått ut, finnes ikke lenger, selv om ingen har ryddet den bort ennå.
    if (this.clock() - session.createdAt > SESSION_TTL_MS) {
      this.sessions.delete(rid);
      this.onSessionsChanged();
      return null;
    }
    const ids = session.shared || session.listed || [];
    return {
      confirmed: session.shared !== null,
      lastAt: session.lastAt,
      devices: ids.map((id) => ({ id, name: session.names.get(id) || null, paired: this.devices.has(id) })),
    };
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
   * @param {'device'|'user'} slot hvilken webhook meldingen kom inn på
   * @param {{body?: any}} message slik Homeys CloudWebhook leverer den
   * @returns {Promise<{ok: boolean, category?: string, type?: string}>}
   */
  async handleMessage(slot, message) {
    const now = this.clock();
    if (slot !== 'device' && slot !== 'user') return this.reject(CATEGORY.MALFORMED, now);

    const body = message ? message.body : undefined;
    // Alt som bærer serienummeret til en komfyrvakt vi følger, regnes mot DEN komfyrvaktens
    // budsjett, ekte eller ikke. Bare resten regnes mot fellesbudsjettet. Slik kan ikke en flom
    // adressert til én komfyrvakt stenge ute en ekte alarm fra en annen, eller en innlogging.
    const claimed = slot === 'device' ? this.claimedDevice(body) : null;
    if (claimed !== null) {
      if (!this.allowDevice(claimed, now)) return this.reject(CATEGORY.RATE_LIMITED, now);
    } else if (!this.limiter.allow(now)) {
      return this.reject(CATEGORY.RATE_LIMITED, now);
    }
    let parsed;
    try {
      const type = slot === 'user' ? 'user' : detectDeviceMessageType(body);
      parsed = parseMessage(type, body, now);
    } catch (err) {
      if (err instanceof PushError) {
        // For store meldinger beskrives ikke: da ville beskrivelsen selv bli arbeidet vi ville unngå.
        if (err.category !== CATEGORY.PROBE && err.category !== CATEGORY.TOO_LARGE) this.rememberShape(slot, body);
        return this.reject(err.category, now);
      }
      this.logger.error('Unexpected parse failure:', err.message);
      return this.reject(CATEGORY.MALFORMED, now);
    }
    this.rememberShape(slot, body);

    if (parsed.type === 'user') return this.acceptUserInfo(parsed, now);

    const handler = this.devices.get(parsed.deviceId);
    // Et serienummer som ikke er paret her, eller som Safera aldri har bekreftet delt hit,
    // hører ikke hjemme her. Innholdet forkastes.
    if (!handler || !this.isAllowed(parsed.deviceId)) return this.reject(CATEGORY.UNKNOWN_DEVICE, now);

    if (this.dedupe.has(parsed.eventId)) return this.reject(CATEGORY.DUPLICATE, now);
    this.dedupe.add(parsed.eventId, now);
    this.onDedupeChanged(this.dedupe.toJSON());
    this.accepted(parsed.type, now);

    try {
      if (parsed.type === 'event') await handler.onSaferaEvent(parsed);
      else await handler.onSaferaDaylog(parsed);
    } catch (err) {
      this.logger.error('Device handler failed:', err.message);
    }
    this.notify({ type: parsed.type, deviceId: parsed.deviceId, test: Boolean(parsed.test), at: now });
    return { ok: true, type: parsed.type };
  }

  acceptUserInfo(parsed, now) {
    this.pruneSessions(now);
    const session = parsed.rid === null ? null : this.sessions.get(parsed.rid);
    // Uten en kode vi selv har delt ut, vet vi ikke hvem meldingen gjelder. Da er den ikke vår.
    if (!session) return this.reject(CATEGORY.UNAUTHORIZED, now);

    for (const device of parsed.devices) {
      if (device.name) session.names.set(device.id, device.name);
    }
    const ids = Array.from(new Set(parsed.devices.map((device) => device.id)));
    // Saferas samtykkeside sender to meldinger: først alle enhetene på kontoen (med navn),
    // så, når brukeren trykker Connect, de som faktisk ble delt (bare serienumre).
    if (parsed.sharedList) {
      session.shared = ids;
      this.onShareConfirmed(ids);
    } else {
      session.listed = ids;
    }
    session.lastAt = now;

    this.stats.lastUserInfoAt = now;
    this.accepted('user', now);
    this.notify({ type: 'user', rid: parsed.rid, confirmed: session.shared !== null, at: now });
    return { ok: true, type: 'user' };
  }

  rememberShape(slot, body) {
    try {
      this.stats.shapes[slot] = describeShape(body);
    } catch (err) {
      this.stats.shapes[slot] = null;
    }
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
      shapes: { ...this.stats.shapes },
      pairedDevices: this.devices.size,
      openSessions: this.sessions.size,
    };
  }
}

module.exports = { EventRouter, RateLimiter, describeShape, SESSION_TTL_MS };
