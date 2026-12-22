'use strict';

// SYNTETISKE testdata. Ingenting her er fanget fra en ekte Safera-enhet eller konto.
// Døgnloggen bygges byte for byte etter den dokumenterte feltrekkefølgen.

const { crc16ccitt, RECORD_LENGTH } = require('../../lib/cloud/daylog');

const DEVICE_ID = 'Sense_TEST01';
const OTHER_ID = 'Sense_TEST02';
const KEY = 'test-route-key-0123456789';

/**
 * @param {object} [o]
 * @param {number} [o.endUtcSec] postens slutt i UTC
 * @param {number} [o.timezoneSec]
 * @param {number} [o.slots]
 * @param {boolean} [o.airQuality]
 */
function buildDaylog(o = {}) {
  const {
    endUtcSec = 1798761600, timezoneSec = 3600, slots = 48, lengthSec = 86400, airQuality = true,
    alarms = 0, powerOffs = 0, cookings = 0, cookingSeconds = 0, cookingWh = 0,
    miuFailures = 0, pcuPaired = 0, version = 4, dayCount = 100, temperature = 21.5, humidity = 40,
  } = o;
  const buf = Buffer.alloc(RECORD_LENGTH);
  buf.writeUInt8(version, 0);
  buf.writeUInt16LE(dayCount, 1);
  buf.writeUInt32LE(endUtcSec + timezoneSec, 3);
  buf.writeInt32LE(timezoneSec, 7);
  buf.writeUInt32LE(lengthSec, 11);
  buf.writeUInt8(slots, 15);
  for (let i = 0; i < slots; i++) {
    // Luke i får temperatur + i/100, slik at testene kan se hvilken luke som ble valgt.
    buf.writeUInt16LE(Math.round((temperature + i / 100 + 50) * 100), 41 + i * 2);
    buf.writeUInt8(humidity, 137 + i);
    if (airQuality) {
      buf.writeUInt16LE(400 + i, 185 + i * 2);
      buf.writeUInt8(3, 281 + i);
      buf.writeUInt8(5, 329 + i);
      buf.writeUInt8(10, 377 + i);
    }
  }
  buf.writeUInt8(90, 436);
  buf.writeUInt8(3, 437);
  buf.writeUInt8(pcuPaired, 438);
  buf.writeUInt8(alarms, 439);
  buf.writeUInt8(powerOffs, 447);
  buf.writeUInt8(cookings, 455);
  buf.writeUInt16LE(cookingSeconds, 463);
  buf.writeUInt16LE(cookingWh, 465);
  buf.writeUInt16LE(miuFailures, 469);
  buf.writeUInt16LE(crc16ccitt(buf, 0, 508, 0xffff), 510);
  return buf;
}

function daylogBody(id = DEVICE_ID, options = {}) {
  return { data: { id, daylog: { type: 'Buffer', data: Array.from(buildDaylog(options)) } } };
}

function eventBody(id, code, timestampSec, extra = {}) {
  return { data: { id, event: { v: 1, code, param: 0, p2: 0, p3: 0, p4: 0, timestamp: timestampSec, timezone: 0, ...extra } } };
}

function userBody(devices, rid = '') {
  return {
    data: {
      email: 'synthetic@example.invalid', rid, phone_number: '000', display_name: 'Synthetic User',
      city: 'Nowhere', country: 'Nowhere', created_timestamp: 1, devices,
    },
  };
}

module.exports = { DEVICE_ID, OTHER_ID, KEY, buildDaylog, daylogBody, eventBody, userBody };
