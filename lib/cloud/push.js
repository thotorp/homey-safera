'use strict';

// Oversetter en innkommende webhook fra Safera Cloud til vårt eget, normaliserte format.
// Ingenting her kjenner til Homey. Ingenting herfra logges i råform.

const { CATEGORY, PushError } = require('./errors');
const { decodeDaylog, DaylogError } = require('./daylog');
const { describeEvent, isTestEvent, resolveEventTime, MAX_FUTURE_MS } = require('./events');
const { RID_PATTERN } = require('./setup');

const MESSAGE_TYPES = Object.freeze(['event', 'daylog', 'user']);
const MAX_BODY_CHARS = 16 * 1024;
const MAX_DEVICE_ID_LENGTH = 64;
const DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

// Hendelser eldre enn dette ved mottak, eller mer enn litt inn i framtiden, er ikke troverdige.
const MAX_EVENT_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_DAYLOG_AGE_MS = 45 * 24 * 60 * 60 * 1000;
// Framtidige tidsstempler godtas bare innenfor det en klokke kan gå feil. En melding datert
// langt fram ville ellers skygge for alt ekte som kommer etterpå.
const MAX_EVENT_FUTURE_MS = MAX_FUTURE_MS;
const MAX_DAYLOG_FUTURE_MS = 2 * 60 * 60 * 1000;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseMaybeJson(value) {
  if (typeof value !== 'string') return value;
  if (value.length > MAX_BODY_CHARS) throw new PushError(CATEGORY.TOO_LARGE);
  try {
    return JSON.parse(value);
  } catch (err) {
    throw new PushError(CATEGORY.MALFORMED, 'Body is not valid JSON');
  }
}

/**
 * Dokumentasjonen viser alle meldinger pakket i `data`. Vi godtar også at `data`
 * kommer som en JSON-streng, siden det ikke er avklart hvordan Safera serialiserer.
 */
function unwrap(body) {
  const parsed = parseMaybeJson(body);
  if (!isPlainObject(parsed)) throw new PushError(CATEGORY.MALFORMED, 'Body is not an object');
  if (Object.keys(parsed).length === 0) throw new PushError(CATEGORY.PROBE, 'Empty body');
  let size;
  try {
    size = JSON.stringify(parsed).length;
  } catch (err) {
    throw new PushError(CATEGORY.MALFORMED);
  }
  if (size > MAX_BODY_CHARS) throw new PushError(CATEGORY.TOO_LARGE);
  const data = parseMaybeJson(parsed.data);
  if (!isPlainObject(data)) throw new PushError(CATEGORY.MALFORMED, 'Missing data object');
  return data;
}

function validDeviceId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_DEVICE_ID_LENGTH && DEVICE_ID_PATTERN.test(id);
}

function requireDeviceId(id) {
  if (!validDeviceId(id)) throw new PushError(CATEGORY.MALFORMED, 'Missing or invalid device id');
  return id;
}

function toInteger(value, fallback = null) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return fallback;
}

function parseEvent(body, receivedAt) {
  const data = unwrap(body);
  const deviceId = requireDeviceId(data.id);
  const event = parseMaybeJson(data.event);
  if (!isPlainObject(event)) throw new PushError(CATEGORY.MALFORMED, 'Missing event object');
  const code = toInteger(event.code);
  const timestamp = toInteger(event.timestamp);
  if (code === null || code < 0 || code > 65535) throw new PushError(CATEGORY.MALFORMED, 'Missing event code');
  if (timestamp === null || timestamp <= 0) throw new PushError(CATEGORY.MALFORMED, 'Missing event timestamp');
  const timezone = toInteger(event.timezone, 0);
  if (Math.abs(timezone) > 15 * 3600) throw new PushError(CATEGORY.MALFORMED, 'Invalid timezone');

  const { observedAt, basis } = resolveEventTime(timestamp, timezone, receivedAt);
  const age = receivedAt - observedAt;
  if (age > MAX_EVENT_AGE_MS || age < -MAX_EVENT_FUTURE_MS) throw new PushError(CATEGORY.IMPLAUSIBLE_TIME);

  const params = [toInteger(event.param, 0), toInteger(event.p2, 0), toInteger(event.p3, 0), toInteger(event.p4, 0)];
  const described = describeEvent(code);
  return {
    type: 'event',
    source: 'push',
    deviceId,
    code,
    name: described.name,
    kind: described.kind,
    known: described.known,
    test: isTestEvent(code),
    version: toInteger(event.v),
    params,
    // Foreløpig tolkning. Enheten avgjør endelig, siden den vet om tidsgrunnlaget er bevist.
    observedAt,
    receivedAt,
    timeBasis: basis,
    timestampSec: timestamp,
    timezoneSec: timezone,
    // Safera sender ingen hendelses-id. Innholdet er nøkkelen.
    eventId: `e|${deviceId}|${code}|${timestamp}|${params.join(',')}`,
  };
}

function parseDaylog(body, receivedAt) {
  const data = unwrap(body);
  const deviceId = requireDeviceId(data.id);
  let record;
  try {
    record = decodeDaylog(data.daylog);
  } catch (err) {
    if (err instanceof DaylogError) {
      const category = err.code === 'unsupported_version' || err.code === 'unsupported_shape'
        ? CATEGORY.UNSUPPORTED
        : CATEGORY.MALFORMED;
      throw new PushError(category, err.message);
    }
    throw err;
  }
  const age = receivedAt - record.endAt;
  if (age > MAX_DAYLOG_AGE_MS || age < -MAX_DAYLOG_FUTURE_MS) throw new PushError(CATEGORY.IMPLAUSIBLE_TIME);
  return {
    type: 'daylog',
    source: 'push',
    deviceId,
    observedAt: record.endAt,
    receivedAt,
    record,
    eventId: `d|${deviceId}|${record.endAt}|${record.dayCount}`,
  };
}

/**
 * Brukerinfo inneholder e-post, telefon og navn. Vi plukker ut enhetslisten og `rid`
 * og lar resten ligge. Ingenting annet lagres eller logges.
 */
function parseUserInfo(body, receivedAt) {
  const data = unwrap(body);
  const list = Array.isArray(data.devices) ? data.devices.slice(0, 64) : [];
  const devices = [];
  let sharedList = false;
  for (const entry of list) {
    // Dokumentasjonen viser objekter. Samtykkesiden sender rene serienumre for de enhetene
    // brukeren faktisk delte, og det er den formen som bekrefter en deling.
    if (typeof entry === 'string') {
      sharedList = true;
      if (validDeviceId(entry)) devices.push({ id: entry, name: null });
    } else if (isPlainObject(entry) && validDeviceId(entry.deviceID)) {
      const name = typeof entry.deviceName === 'string' ? entry.deviceName.trim().slice(0, 60) : '';
      devices.push({ id: entry.deviceID, name: name || null });
    }
  }
  const rid = typeof data.rid === 'string' && RID_PATTERN.test(data.rid) ? data.rid : null;
  return { type: 'user', source: 'push', receivedAt, rid, devices, sharedList };
}

/**
 * Hendelser og døgnlogger kommer inn på samme webhook. Innholdet avgjør hva det er.
 * @returns {'event'|'daylog'}
 */
function detectDeviceMessageType(body) {
  const data = unwrap(body);
  if (data.daylog !== undefined) return 'daylog';
  if (data.event !== undefined) return 'event';
  throw new PushError(CATEGORY.MALFORMED, 'Neither event nor daylog');
}

function parseMessage(type, body, receivedAt) {
  if (type === 'event') return parseEvent(body, receivedAt);
  if (type === 'daylog') return parseDaylog(body, receivedAt);
  if (type === 'user') return parseUserInfo(body, receivedAt);
  throw new PushError(CATEGORY.MALFORMED, 'Unknown message type');
}

module.exports = {
  MESSAGE_TYPES,
  MAX_BODY_CHARS,
  parseMessage,
  detectDeviceMessageType,
  parseEvent,
  parseDaylog,
  parseUserInfo,
  validDeviceId,
};
