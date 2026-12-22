'use strict';

// Dekoder for Saferas døgnlogg ("daylog"), versjon 4, 512 byte, little endian.
// Feltrekkefølgen følger Saferas egen dokumentasjon i API-fanen i Safera Cloud.
// Se docs/cloud-research.md for kilde og for hva som er bekreftet og ikke.

const RECORD_LENGTH = 512;
const SUPPORTED_VERSION = 4;
const SLOTS = 48;
const SLOT_SECONDS = 30 * 60;

const STOVE_TYPES = Object.freeze({
  0: 'unknown',
  1: 'oven',
  2: 'ceramic',
  3: 'induction',
  4: 'iron',
  5: 'iron_coil',
  6: 'gas',
});

// Bit 9 og 13 i sensorenhetens feilflagg gjelder batteriet.
const MIU_BATTERY_VERY_LOW = 1 << 9;
const MIU_BATTERY_CRITICAL = 1 << 13;

class DaylogError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DaylogError';
    this.code = code;
  }
}

/** CRC16-CCITT (polynom 0x1021). Startverdien er en parameter fordi dokumentasjonen ikke oppgir den. */
function crc16ccitt(bytes, start, end, init) {
  let crc = init & 0xffff;
  for (let i = start; i < end; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/**
 * Godtar formen dokumentasjonen viser, {type:'Buffer', data:[...]}, samt en ren tallrekke,
 * Buffer eller Uint8Array. Alt annet avvises.
 */
function toBytes(input) {
  let source = input;
  if (source && typeof source === 'object' && !Array.isArray(source) && !(source instanceof Uint8Array)) {
    if (source.type === 'Buffer' && Array.isArray(source.data)) source = source.data;
    else throw new DaylogError('unsupported_shape', 'Daylog has an unsupported shape');
  }
  if (source instanceof Uint8Array) return Buffer.from(source);
  if (!Array.isArray(source)) throw new DaylogError('unsupported_shape', 'Daylog has an unsupported shape');
  if (source.length !== RECORD_LENGTH) {
    throw new DaylogError('wrong_length', `Daylog must be ${RECORD_LENGTH} bytes, got ${source.length}`);
  }
  for (const value of source) {
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      throw new DaylogError('invalid_byte', 'Daylog contains a value that is not a byte');
    }
  }
  return Buffer.from(source);
}

function readTimemap(buf, offset) {
  // 64 bit: bit 0..7 antall, 8..15 reservert, 16..63 peker på tidsluke 0..47.
  const low = buf.readUInt32LE(offset);
  const high = buf.readUInt32LE(offset + 4);
  const count = low & 0xff;
  const slots = [];
  for (let slot = 0; slot < SLOTS; slot++) {
    const bit = slot + 16;
    const set = bit < 32 ? (low >>> bit) & 1 : (high >>> (bit - 32)) & 1;
    if (set) slots.push(slot);
  }
  return { count, slots };
}

/**
 * @param {*} input døgnloggen slik den kom i webhooken
 * @param {{verifyCrc?: boolean}} [options]
 */
function decodeDaylog(input, { verifyCrc = true } = {}) {
  const buf = toBytes(input);
  const version = buf.readUInt8(0);
  if (version !== SUPPORTED_VERSION) {
    throw new DaylogError('unsupported_version', `Daylog record version ${version} is not supported`);
  }

  const storedCrc = buf.readUInt16LE(510);
  // Dokumentert: CRC over hele strukturen unntatt meta_flags og crc16, altså byte 0..507.
  // Startverdi 0xFFFF er bekreftet mot eksempelet i Saferas dokumentasjon.
  const computedCrc = crc16ccitt(buf, 0, 508, 0xffff);
  const crcOk = storedCrc === computedCrc;
  if (verifyCrc && !crcOk) throw new DaylogError('crc_mismatch', 'Daylog checksum does not match');

  const localEpoch = buf.readUInt32LE(3);
  const timezoneSec = buf.readUInt32LE(7) | 0; // tolkes med fortegn, vest for Greenwich er negativt
  const lengthSec = buf.readUInt32LE(11);
  const slotCount = buf.readUInt8(15);
  if (slotCount > SLOTS) throw new DaylogError('invalid_slot_count', 'Daylog reports more than 48 slots');

  // unix_epoch er lokal tid og peker på SISTE sekund i posten.
  const endUtcSec = localEpoch - timezoneSec;
  const endAt = endUtcSec * 1000;

  const samples = [];
  for (let i = 0; i < slotCount; i++) {
    // Luke 0 er eldst. Siste luke slutter på postens sluttidspunkt.
    const observedAt = (endUtcSec - (slotCount - 1 - i) * SLOT_SECONDS) * 1000;
    const rawTemp = buf.readUInt16LE(41 + i * 2);
    const rawRh = buf.readUInt8(137 + i);
    const rawEco2 = buf.readUInt16LE(185 + i * 2);
    const rawTvoc = buf.readUInt8(281 + i);
    const rawPm25 = buf.readUInt8(329 + i);
    const rawAqi = buf.readUInt8(377 + i);
    samples.push({
      slot: i,
      observedAt,
      // 0 og 0xFFFF som råverdi ville gitt -50 og 605 grader. Det er ikke en måling.
      temperature: rawTemp === 0 || rawTemp === 0xffff ? null : Math.round((rawTemp / 100 - 50) * 100) / 100,
      humidity: rawRh === 0 || rawRh > 100 ? null : rawRh,
      // En ekte eCO2-sensor rapporterer aldri 0 ppm. 0 betyr at sensoren mangler eller ikke målte.
      eco2: rawEco2 === 0 || rawEco2 === 0xffff ? null : rawEco2,
      tvoc: rawTvoc === 0xff ? null : rawTvoc * 100,
      pm25: rawPm25 === 0xff ? null : rawPm25,
      aqi: rawAqi === 0xff ? null : rawAqi * 2,
    });
  }

  const hasAirQuality = samples.some((s) => s.eco2 !== null);
  if (!hasAirQuality) {
    // Uten eCO2 kan vi ikke skille «0 µg/m³» fra «ingen sensor». Da er verdiene ukjente.
    for (const sample of samples) {
      sample.tvoc = null;
      sample.pm25 = null;
      sample.aqi = null;
    }
  }

  const miuFailures = buf.readUInt16LE(469);
  const pcuFailures = buf.readUInt16LE(471);
  const stoveTypeRaw = buf.readUInt8(437);
  const batteryMv = buf.readUInt16LE(467);

  return {
    version,
    crcOk,
    dayCount: buf.readUInt16LE(1),
    endAt,
    startAt: endAt - lengthSec * 1000,
    timezoneSec,
    lengthSec,
    slotCount,
    samples,
    hasAirQuality,
    alarms: readTimemap(buf, 439),
    powerOffs: readTimemap(buf, 447),
    cookings: readTimemap(buf, 455),
    cookingSeconds: buf.readUInt16LE(463),
    // Feltet heter cooking_kwh, men inneholder wattimer.
    cookingWh: buf.readUInt16LE(465),
    // Dokumentert som millivolt, men eksempelet i dokumentasjonen gir 24,5 V, som ikke kan stemme
    // for en batteridrevet sensor. Enheten er derfor ubekreftet, og verdien vises ikke i Homey.
    batteryRaw: batteryMv === 0 || batteryMv === 0xffff ? null : batteryMv,
    miuFailures,
    pcuFailures,
    batteryLow: (miuFailures & (MIU_BATTERY_VERY_LOW | MIU_BATTERY_CRITICAL)) !== 0,
    pcuPaired: buf.readUInt8(438) !== 0,
    stoveType: STOVE_TYPES[stoveTypeRaw % 100] || 'unknown',
    stoveTypeManual: stoveTypeRaw >= 100,
  };
}

module.exports = {
  RECORD_LENGTH,
  SLOTS,
  SLOT_SECONDS,
  DaylogError,
  crc16ccitt,
  toBytes,
  decodeDaylog,
};
