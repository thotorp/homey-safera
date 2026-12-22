'use strict';

// `require('homey')` finnes bare på en Homey. Denne erstatningen lar testene laste
// app.js, driver.js og device.js slik de faktisk kjører, med falske, observerbare tjenester.

const Module = require('node:module');
const path = require('node:path');

class Base {
  log() {}
  error(...args) { this.errors = (this.errors || []).concat([args.join(' ')]); }
}

class App extends Base {}

class Driver extends Base {
  getDevices() { return this.devices || []; }
}

class Device extends Base {
  constructor({ data, store = {}, capabilities = [], name = 'Stove guard' } = {}) {
    super();
    this.data = data;
    this.store = store;
    this.capabilities = capabilities.slice();
    this.values = {};
    this.name = name;
    this.available = true;
    this.unavailableMessage = null;
    this.calls = [];
  }

  getData() { return this.data; }
  getName() { return this.name; }
  getStoreValue(key) { return this.store[key] === undefined ? null : this.store[key]; }
  async setStoreValue(key, value) { this.store[key] = JSON.parse(JSON.stringify(value)); }
  getCapabilities() { return this.capabilities.slice(); }
  hasCapability(id) { return this.capabilities.includes(id); }
  async addCapability(id) { this.capabilities.push(id); this.calls.push(['add', id]); }
  async removeCapability(id) { this.capabilities = this.capabilities.filter((c) => c !== id); this.calls.push(['remove', id]); }
  getCapabilityValue(id) { return this.values[id] === undefined ? null : this.values[id]; }
  async setCapabilityValue(id, value) { this.values[id] = value; this.calls.push(['set', id, value]); }
  registerCapabilityListener(id) { this.calls.push(['listener', id]); }
  getAvailable() { return this.available; }
  async setAvailable() { this.available = true; this.unavailableMessage = null; }
  async setUnavailable(message) { this.available = false; this.unavailableMessage = message; }
}

const stub = { App, Driver, Device };

const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'homey') return stub;
  return originalLoad.call(this, request, ...rest);
};

function translate(locale) {
  return (key, tokens = {}) => {
    let value = key.split('.').reduce((node, part) => (node && node[part] !== undefined ? node[part] : undefined), locale);
    if (typeof value !== 'string') return key;
    for (const [name, replacement] of Object.entries(tokens)) value = value.replace(`__${name}__`, replacement);
    return value;
  };
}

/** En falsk `this.homey` med akkurat det appen bruker. */
function createHomey({ env = {}, settings = {}, webhookFails = false } = {}) {
  const locale = require(path.join(__dirname, '..', '..', 'locales', 'en.json'));
  const cards = new Map();
  const card = (id) => {
    if (!cards.has(id)) {
      cards.set(id, {
        id,
        fired: [],
        listener: null,
        async trigger(device, tokens) { this.fired.push({ device, tokens }); },
        registerRunListener(fn) { this.listener = fn; },
      });
    }
    return cards.get(id);
  };
  const homey = {
    env,
    manifest: require(path.join(__dirname, '..', '..', 'app.json')),
    cards,
    timers: { intervals: new Set(), timeouts: new Set() },
    webhooks: [],
    settings: {
      store: { ...settings },
      get(key) { return this.store[key] === undefined ? null : this.store[key]; },
      set(key, value) { this.store[key] = JSON.parse(JSON.stringify(value)); },
    },
    cloud: {
      async getHomeyId() { return 'homey-test-id'; },
      async createWebhook(id, secret, data) {
        if (webhookFails) throw new Error('offline');
        if (homey.webhooks.some((w) => w.id === id && !w.unregistered)) throw new Error('webhook already registered');
        const webhook = {
          id, secret, data: JSON.parse(JSON.stringify(data)), handlers: {}, unregistered: false,
          on(event, fn) { this.handlers[event] = fn; },
          async unregister() { this.unregistered = true; },
        };
        homey.webhooks.push(webhook);
        return webhook;
      },
    },
    drivers: {
      registry: {},
      getDriver(id) {
        if (!this.registry[id]) throw new Error('driver not ready');
        return this.registry[id];
      },
    },
    flow: {
      getDeviceTriggerCard: card,
      getConditionCard: card,
      getActionCard: card,
    },
    i18n: { getLanguage: () => 'en' },
    clock: { getTimezone: () => 'UTC' },
    __: translate(locale),
    setInterval(fn) { const handle = { fn }; homey.timers.intervals.add(handle); return handle; },
    clearInterval(handle) { homey.timers.intervals.delete(handle); },
    setTimeout(fn) { const handle = { fn }; homey.timers.timeouts.add(handle); return handle; },
    clearTimeout(handle) { homey.timers.timeouts.delete(handle); },
  };
  return homey;
}

/** Kjører ventende tidsur og lar påbegynt arbeid bli ferdig. */
async function flush(homey) {
  for (let round = 0; round < 6; round++) {
    for (const handle of Array.from(homey.timers.timeouts)) {
      homey.timers.timeouts.delete(handle);
      handle.fn();
    }
    if (homey.app && homey.app.webhooks) await homey.app.webhooks.queue;
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** En falsk paringsøkt: samler handlerne slik at testene kan kalle dem direkte. */
function createSession() {
  const handlers = {};
  return {
    handlers,
    setHandler(name, fn) { handlers[name] = fn; },
    emit(name, data) {
      if (!handlers[name]) throw new Error(`No handler for ${name}`);
      return handlers[name](data);
    },
  };
}

module.exports = { stub, createHomey, createSession, flush };
