'use strict';

// Begrenset minne over hendelser vi alt har behandlet. Kan serialiseres,
// slik at en hendelse som leveres på nytt etter en omstart ikke utløser en Flow to ganger.

class DedupeStore {
  /**
   * @param {{limit?: number, entries?: Array<[string, number]>}} [options]
   */
  constructor({ limit = 500, entries = [] } = {}) {
    this.limit = Math.max(1, limit);
    this.map = new Map();
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'number') {
          this.map.set(entry[0], entry[1]);
        }
      }
    }
    this.trim();
  }

  has(key) {
    return this.map.has(key);
  }

  /**
   * Registrerer nøkkelen. Returnerer true første gang, false ved duplikat.
   */
  add(key, seenAt) {
    if (typeof key !== 'string' || key.length === 0) return true;
    if (this.map.has(key)) return false;
    this.map.set(key, seenAt);
    this.trim();
    return true;
  }

  trim() {
    while (this.map.size > this.limit) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
  }

  get size() {
    return this.map.size;
  }

  toJSON() {
    return Array.from(this.map.entries());
  }
}

module.exports = { DedupeStore };
