'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createHomey, createSession, flush } = require('./helpers/homey-stub');
const SaferaApp = require('../app');
const SaferaDriver = require('../drivers/safera-cloud/driver');
const SaferaDevice = require('../drivers/safera-cloud/device');
const manifest = require('../app.json');
const { MAX_DEVICES } = require('../lib/cloud/setup');
const { DEVICE_ID, OTHER_ID, daylogBody, eventBody, userBody } = require('./helpers/fixtures');

const ENV = {
  WEBHOOK_DEVICE_ID: 'wh-dev', WEBHOOK_DEVICE_SECRET: 'wh-dev-secret',
  WEBHOOK_USER_ID: 'wh-usr', WEBHOOK_USER_SECRET: 'wh-usr-secret',
  SAFERA_SID: 'PartnerSid123', SAFERA_TOKEN: '1111-2222-3333-4444',
};
const nowSec = () => Math.floor(Date.now() / 1000);
const ridOf = (url) => url.split('&rid=')[1];

/** Starter app og driver mot en falsk Homey, uten enheter. */
async function start(homeyOptions) {
  const homey = createHomey(homeyOptions);
  const app = new SaferaApp();
  app.homey = homey;
  homey.app = app;
  await app.onInit();
  const driver = new SaferaDriver();
  driver.homey = homey;
  driver.devices = [];
  await driver.onInit();
  homey.drivers.registry['safera-cloud'] = driver;
  return { homey, app, driver };
}

/** Lager en enhet slik Homey gjør det, uten å vente på at registreringen blir ferdig. */
async function createDevice({ homey, driver }, id, { store = {}, capabilities = manifest.drivers[0].capabilities } = {}) {
  const device = new SaferaDevice({ data: { id }, store, capabilities });
  device.homey = homey;
  device.driver = driver;
  driver.devices.push(device);
  await device.onInit();
  return device;
}

async function boot({ homeyOptions = { env: ENV }, store = {}, capabilities = manifest.drivers[0].capabilities, pair = true, confirm = true } = {}) {
  const context = await start(homeyOptions);
  const { homey, app, driver } = context;

  const live = () => homey.webhooks.filter((w) => !w.unregistered);
  const hook = (id) => live().find((w) => w.id === id) || null;
  // Meldinger sendes inn slik webhook-tjenesten ville gjort det: bare hvis nøkkelen er registrert.
  const deliver = async (id, key, body) => {
    const webhook = hook(id);
    if (!webhook || !webhook.data.$keys.includes(key)) return 'not_routed';
    webhook.handlers.message({ headers: {}, query: {}, body });
    await flush(homey);
    return 'delivered';
  };
  const sendEvent = (id, code, atSec) => deliver('wh-dev', id, eventBody(id, code, atSec));
  const sendDaylog = (id, options) => deliver('wh-dev', id, daylogBody(id, options));
  const sendUser = (rid, devices) => deliver('wh-usr', rid, userBody(devices, rid));

  // Den ekte veien inn: brukeren logger inn hos Safera, og Safera bekrefter hva som ble delt.
  const share = async (ids) => {
    const session = createSession();
    await driver.onPair(session);
    const rid = ridOf((await session.emit('start_sign_in')).url);
    await sendUser(rid, ids);
    await session.emit('disconnect');
    await flush(homey);
  };
  // `confirmed: false` hopper over delingen, som når noen lager enheten utenom veiviseren.
  const addDevice = async (id, { deviceStore = {}, confirmed = true } = {}) => {
    if (confirmed && !app.isConfirmed(id)) await share([id]);
    const added = await createDevice(context, id, { store: deviceStore, capabilities });
    await flush(homey);
    return added;
  };
  const device = pair ? await addDevice(DEVICE_ID, { deviceStore: store, confirmed: confirm && app.isReady() }) : null;
  const fired = (id) => homey.cards.get(id).fired;
  const condition = (id, args = {}) => homey.cards.get(id).listener({ device, ...args });
  return { homey, app, driver, device, addDevice, share, live, hook, deliver, sendEvent, sendDaylog, sendUser, fired, condition };
}

test('manifest: read-only, local platform, cards match the code', () => {
  assert.deepEqual(manifest.platforms, ['local']);
  assert.equal(manifest.sdk, 3);
  assert.equal(manifest.flow.actions, undefined, 'no Then cards: the app cannot change anything');
  for (const [id, capability] of Object.entries(manifest.capabilities)) {
    assert.equal(capability.setable, false, `${id} must not be setable`);
    assert.equal(capability.uiComponent, 'sensor');
  }
  const forbidden = /^(onoff|dim|target_|thermostat|fan_|button|locked|volume|speaker|windowcoverings)/;
  const caps = require('../lib/normalized/capabilities');
  for (const id of caps.ALL_CAPABILITIES) assert.equal(forbidden.test(id), false, `${id} is a control capability`);
  for (const id of manifest.drivers[0].capabilities) assert.ok(caps.BASE_CAPABILITIES.includes(id));
  for (const id of caps.ALL_CAPABILITIES) {
    assert.ok(manifest.capabilities[id] || ['alarm_generic', 'alarm_water', 'measure_temperature', 'measure_humidity', 'measure_co2', 'measure_pm25'].includes(id), `${id} is neither custom nor native`);
  }
  assert.deepEqual(manifest.flow.triggers.map((c) => c.id).sort(), SaferaDriver.TRIGGERS.slice().sort());
  for (const card of [...manifest.flow.triggers, ...manifest.flow.conditions]) {
    assert.match(card.id, /^[a-z][a-z0-9_]*$/);
    assert.ok(card.title.en && card.title.no, `${card.id} needs both languages`);
    assert.equal(card.args[0].filter, 'driver_id=safera-cloud');
  }
  assert.deepEqual(manifest.drivers[0].repair, [{ id: 'status' }]);
});

test('manifest: every trigger from the state machine carries exactly the declared tokens', () => {
  const { createState, applyEvent, applyDaylog } = require('../lib/normalized/reducer');
  const { parseMessage } = require('../lib/cloud/push');
  const at = 1798761600;
  const effects = [];
  let state = createState();
  for (const code of [1, 21, 3, 4, 14, 20, 13, 24]) {
    const r = applyEvent(state, parseMessage('event', eventBody(DEVICE_ID, code, at + code), (at + code + 1) * 1000));
    state = r.state;
    effects.push(...r.effects);
  }
  effects.push(...applyDaylog(createState(), parseMessage('daylog', daylogBody(DEVICE_ID, { endUtcSec: at, miuFailures: 1 << 9 }), (at + 60) * 1000)).effects);
  const seen = new Set();
  for (const effect of effects) {
    const card = manifest.flow.triggers.find((entry) => entry.id === effect.trigger);
    assert.ok(card, `${effect.trigger} has no card`);
    assert.deepEqual(Object.keys(effect.tokens).sort(), card.tokens.map((token) => token.name).sort(), effect.trigger);
    for (const token of card.tokens) assert.equal(typeof effect.tokens[token.name], token.type, `${effect.trigger}.${token.name}`);
    seen.add(effect.trigger);
  }
  for (const id of ['cooking_alarm_raised', 'cooking_alarm_cleared', 'cooking_started', 'cooking_ended', 'device_error_received', 'device_error_cleared', 'battery_warning_received', 'sensor_batch_received', 'safera_event_received']) {
    assert.ok(seen.has(id), `${id} was never produced`);
  }
});

test('app: with no devices nothing is registered, and it is still ready', async () => {
  const { app, live } = await boot({ pair: false });
  assert.equal(app.isReady(), true);
  assert.equal(app.getProblem(), null);
  assert.deepEqual(live(), []);
});

test('app: listens for exactly the confirmed, paired serial numbers', async () => {
  const { app, hook, addDevice, device, homey } = await boot();
  assert.deepEqual(hook('wh-dev').data, { $keys: [DEVICE_ID] });
  assert.equal(hook('wh-usr'), null, 'no user webhook outside a sign-in');
  assert.equal(app.listeningState(DEVICE_ID), 'listening');
  assert.equal(device.available, true);

  const second = await addDevice(OTHER_ID);
  assert.deepEqual(hook('wh-dev').data.$keys, [DEVICE_ID, OTHER_ID].sort());
  assert.equal(homey.webhooks.filter((w) => w.id === 'wh-dev' && !w.unregistered).length, 1);

  await second.onDeleted();
  await flush(homey);
  assert.deepEqual(hook('wh-dev').data.$keys, [DEVICE_ID], 'a deleted device is no longer listened for');
  assert.equal(app.isConfirmed(OTHER_ID), false, 'and its confirmation is forgotten');
});

test('app: a serial that Safera never confirmed is never listened for', async () => {
  const { app, hook, addDevice, homey, fired } = await boot();
  // Noen lager en enhet utenom veiviseren, med et serienummer som ikke er deres.
  const rogue = await addDevice('Sense_NEIGHBOUR', { confirmed: false });
  assert.deepEqual(hook('wh-dev').data.$keys, [DEVICE_ID], 'the foreign serial is not registered with the webhook service');
  assert.equal(app.listeningState('Sense_NEIGHBOUR'), 'not_confirmed');
  assert.equal(rogue.available, false);
  assert.match(rogue.unavailableMessage, /has not confirmed/);
  // Selv om en melding for det serienummeret skulle nå fram, forkastes den.
  hook('wh-dev').handlers.message({ body: eventBody('Sense_NEIGHBOUR', 1, nowSec() - 2) });
  await flush(homey);
  assert.equal(rogue.values.alarm_generic ?? null, null);
  assert.equal(fired('cooking_alarm_raised').length, 0);

  const invalid = await addDevice('not a serial!!', { confirmed: false });
  assert.equal(invalid.available, false);
  assert.deepEqual(hook('wh-dev').data.$keys, [DEVICE_ID]);
});

test('app: the number of stove guards one Homey can follow is bounded', async () => {
  const { app, share } = await boot();
  await share(Array.from({ length: 10 }, (_, i) => `Sense_BULK${i}`));
  assert.equal(app.confirmed.size, MAX_DEVICES);
  assert.equal(app.isConfirmed(DEVICE_ID), true, 'the device that was already there is kept');
});

test('app: a confirmation that never became a device is cleaned up', async () => {
  const { app, share, homey } = await boot();
  await share([OTHER_ID]);
  assert.equal(app.isConfirmed(OTHER_ID), true);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 2 * 3600 * 1000;
    await app.syncWebhooks();
    assert.equal(app.isConfirmed(OTHER_ID), false);
    assert.equal(app.isConfirmed(DEVICE_ID), true, 'a paired device keeps its confirmation');
    assert.deepEqual(Object.keys(homey.settings.get('confirmed')), [DEVICE_ID]);
  } finally {
    Date.now = realNow;
  }
});

test('app: confirmations survive a restart, however long ago the device was paired', async () => {
  const first = await boot();
  assert.equal(first.homey.settings.get('confirmed')[DEVICE_ID].paired, true);
  const realNow = Date.now;
  try {
    // Tre uker senere starter appen på nytt. Ved oppstart har ingen enhet rukket å melde seg ennå.
    Date.now = () => realNow() + 21 * 24 * 3600 * 1000;
    const context = await start({ env: ENV, settings: first.homey.settings.store });
    assert.equal(context.app.isConfirmed(DEVICE_ID), true, 'the confirmation is not pruned before the device has started');
    const device = await createDevice(context, DEVICE_ID);
    await flush(context.homey);
    assert.equal(context.app.listeningState(DEVICE_ID), 'listening');
    assert.equal(device.available, true);
    assert.deepEqual(context.homey.webhooks.filter((w) => !w.unregistered).map((w) => w.data.$keys), [[DEVICE_ID]]);
  } finally {
    Date.now = realNow;
  }
});

test('app: a damaged list of confirmations is read defensively', async () => {
  const settings = { confirmed: { [DEVICE_ID]: { at: Date.now(), paired: true }, 'bad id!': { at: 1, paired: true }, Sense_X: 12345, Sense_Y: null, Sense_Z: { at: 'x' } } };
  const { app } = await start({ env: ENV, settings });
  assert.deepEqual(Array.from(app.confirmed.keys()), [DEVICE_ID]);
});

test('app: several devices starting together cause one registration', async () => {
  const first = await boot();
  await first.share([OTHER_ID, 'Sense_TEST03']);
  const context = await start({ env: ENV, settings: first.homey.settings.store });
  for (const id of [DEVICE_ID, OTHER_ID, 'Sense_TEST03']) await createDevice(context, id);
  await flush(context.homey);
  assert.equal(context.homey.webhooks.length, 1);
  assert.equal(context.homey.webhooks[0].data.$keys.length, 3);
  assert.equal(context.driver.devices.every((d) => d.available), true);
});

test('app: configuration falls back to settings when env is empty', async () => {
  const settings = {};
  for (const [key, value] of Object.entries(ENV)) settings[key.toLowerCase()] = value;
  const { app, hook } = await boot({ homeyOptions: { env: {}, settings } });
  assert.equal(app.isReady(), true);
  assert.deepEqual(hook('wh-dev').data.$keys, [DEVICE_ID]);
});

test('app: missing configuration makes the device unavailable with an explanation', async () => {
  const { app, device } = await boot({ homeyOptions: { env: {} } });
  assert.equal(app.isReady(), false);
  assert.equal(app.getProblem(), 'not_configured');
  assert.equal(device.available, false);
  assert.match(device.unavailableMessage, /not fully set up/);

  const partial = await boot({ homeyOptions: { env: { ...ENV, SAFERA_TOKEN: '' } }, pair: false });
  assert.equal(partial.app.isReady(), false, 'webhooks alone are not enough to let a user sign in');
});

test('app: a failed registration is retried by itself, with growing delay', async () => {
  const first = await boot();
  // Ny start med delingen bekreftet fra før, mens Homeys webhook-tjeneste er nede.
  const context = await start({ env: ENV, settings: first.homey.settings.store, webhookFails: true });
  const { homey, app } = context;
  const device = await createDevice(context, DEVICE_ID);
  await flush(homey);
  assert.equal(app.listeningState(DEVICE_ID), 'registration_failed');
  assert.equal(device.available, false);
  assert.match(device.unavailableMessage, /could not start listening/);

  // Ti minutter er den faste oppryddingen etter oppstart, ikke et nytt forsøk.
  const retries = () => Array.from(homey.timers.timeouts).filter((h) => h.delay >= 30000 && h.delay <= 15 * 60 * 1000 && h.delay !== 600000);
  const fireRetry = async () => {
    const [handle] = retries();
    homey.timers.timeouts.delete(handle);
    handle.fn();
    await flush(homey);
  };
  assert.deepEqual(retries().map((h) => h.delay), [30000], 'one retry is scheduled, not a pile of them');
  await fireRetry();
  assert.deepEqual(retries().map((h) => h.delay), [60000], 'the next attempt waits longer');

  homey.cloud.failures = 0;
  await fireRetry();
  assert.equal(app.listeningState(DEVICE_ID), 'listening');
  assert.equal(device.available, true, 'the device comes back without anyone opening Repair');
  assert.deepEqual(retries(), [], 'no retry is left once it works');
});

test('app: a failure while adding a second device is visible and heals itself', async () => {
  const { app, addDevice, share, homey, device, hook } = await boot();
  await share([OTHER_ID]);
  homey.cloud.failures = 1;
  const second = await addDevice(OTHER_ID);
  // Registreringen feilet midt i byttet. Da lytter Homey ikke, og det skal synes på begge.
  assert.equal(app.listeningState(DEVICE_ID), 'registration_failed');
  assert.equal(device.available, false);
  assert.equal(second.available, false);
  const retry = Array.from(homey.timers.timeouts).find((h) => h.delay === 30000);
  assert.ok(retry, 'and a retry is on its way');
  homey.timers.timeouts.delete(retry);
  retry.fn();
  await flush(homey);
  assert.deepEqual(hook('wh-dev').data.$keys, [DEVICE_ID, OTHER_ID].sort());
  assert.equal(device.available, true);
  assert.equal(second.available, true);
});

test('app: repair can retry a failed registration by hand', async () => {
  const { app, device, driver, homey } = await boot();
  homey.cloud.failures = Infinity;
  // Tving en ny registrering: en endret nøkkelliste mens tjenesten er nede.
  app.router.registerDevice('Sense_TEMP', { onSaferaEvent: async () => {}, onSaferaDaylog: async () => {} });
  app.confirmShare(['Sense_TEMP']);
  await app.syncWebhooks();
  assert.equal(app.listeningState(DEVICE_ID), 'registration_failed');
  assert.equal(device.available, false);
  homey.cloud.failures = 0;
  const session = createSession();
  await driver.onRepair(session, device);
  assert.deepEqual(await session.emit('retry'), { ok: true, problem: null });
  assert.equal(device.available, true, 'available again only after the registration worked');
  await session.emit('disconnect');
});

test('app: everything is unregistered and every timer cleared on shutdown', async () => {
  const { app, live, homey, driver } = await boot();
  const session = createSession();
  await driver.onPair(session);
  await session.emit('start_sign_in');
  assert.equal(live().length, 2);
  assert.ok(homey.timers.timeouts.size > 0);
  await app.onUninit();
  assert.equal(live().length, 0);
  assert.equal(homey.timers.timeouts.size, 0, 'no timer survives the app');
});

test('app: the list of seen messages survives a restart, so a replay triggers nothing', async () => {
  const first = await boot();
  const at = nowSec() - 2;
  await first.sendEvent(DEVICE_ID, 1, at);
  assert.equal(first.fired('cooking_alarm_raised').length, 1);
  await first.app.onUninit();
  assert.ok(first.homey.settings.get('dedupe').length >= 1, 'the list is written to app settings');

  const second = await boot({ store: first.device.store, homeyOptions: { env: ENV, settings: first.homey.settings.store } });
  assert.equal(await second.sendEvent(DEVICE_ID, 1, at), 'delivered');
  assert.equal(second.fired('cooking_alarm_raised').length, 0, 'Safera resending the same event after a restart fires nothing');
  assert.equal(second.app.router.getStats().rejected.duplicate, 1);
});

test('device: starts unknown, registers no capability listeners', async () => {
  const { device } = await boot();
  assert.equal(device.values.alarm_generic ?? null, null);
  assert.equal(device.values.measure_temperature ?? null, null);
  assert.equal(device.values.safera_data_quality, 'unknown');
  assert.equal(device.calls.some((c) => c[0] === 'listener'), false);
});

test('device: a live alarm sets the capability and triggers once', async () => {
  const { device, sendEvent, fired } = await boot();
  const at = nowSec() - 2;
  await sendEvent(DEVICE_ID, 1, at);
  await sendEvent(DEVICE_ID, 1, at);
  assert.equal(device.values.alarm_generic, true);
  assert.equal(fired('cooking_alarm_raised').length, 1);
  assert.equal(fired('cooking_alarm_raised')[0].tokens.type, 'stove_alarm');
  assert.equal(fired('safera_event_received').length, 1);
  await sendEvent(DEVICE_ID, 21, nowSec() - 1);
  assert.equal(device.values.alarm_generic, false);
  assert.equal(fired('cooking_alarm_cleared').length, 1);
});

test('device: an old event hydrates state without triggering', async () => {
  const { device, sendEvent, fired } = await boot();
  await sendEvent(DEVICE_ID, 1, nowSec() - 3 * 3600);
  assert.equal(device.values.alarm_generic, true);
  assert.equal(fired('cooking_alarm_raised').length, 0);
});

test('device: messages for another serial never reach it', async () => {
  const { device, sendEvent, hook, homey, app, fired } = await boot();
  assert.equal(await sendEvent(OTHER_ID, 1, nowSec() - 2), 'not_routed', 'Homey only asked for its own serials');
  hook('wh-dev').handlers.message({ body: eventBody(OTHER_ID, 1, nowSec() - 2) });
  await flush(homey);
  assert.equal(device.values.alarm_generic ?? null, null);
  assert.equal(fired('cooking_alarm_raised').length, 0);
  assert.equal(app.router.getStats().rejected.unknown_device, 1);
});

test('device: messages arriving together are applied in order, none is lost', async () => {
  const { device, hook, homey, fired } = await boot();
  const at = nowSec() - 5;
  // Lagringen tar tid på en ekte Homey. Her forsinkes den, slik at meldingene overlapper.
  const realStore = device.setStoreValue.bind(device);
  device.setStoreValue = async (key, value) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return realStore(key, value);
  };
  const { handlers } = hook('wh-dev');
  handlers.message({ body: eventBody(DEVICE_ID, 1, at) });
  handlers.message({ body: eventBody(DEVICE_ID, 3, at + 1) });
  handlers.message({ body: eventBody(DEVICE_ID, 21, at + 2) });
  await new Promise((resolve) => setTimeout(resolve, 60));
  await device.work;
  await flush(homey);
  assert.equal(device.state.alarm.state, 'clear');
  assert.equal(device.state.cooking.state, 'active', 'the cooking event between the two was not overwritten');
  assert.equal(device.values.alarm_generic, false);
  assert.equal(device.values.safera_cooking, true);
  assert.equal(device.getStoreValue('state').cooking.state, 'active');
  assert.equal(fired('cooking_alarm_raised').length, 1);
  assert.equal(fired('cooking_alarm_cleared').length, 1);
  assert.equal(fired('cooking_started').length, 1);
});

test('device: a daylog fills readings and adds capabilities on evidence only', async () => {
  const { device, sendDaylog, fired } = await boot();
  assert.equal(device.hasCapability('measure_co2'), false);
  await sendDaylog(DEVICE_ID, { endUtcSec: nowSec() - 60, cookingSeconds: 600 });
  assert.equal(device.values.measure_temperature, 21.97);
  assert.equal(device.values.safera_cooking_minutes_day, 10);
  assert.equal(device.values.safera_data_quality, 'fresh');
  assert.equal(typeof device.values.safera_last_observation, 'string');
  assert.equal(device.hasCapability('measure_co2'), true);
  assert.equal(device.values.measure_co2, 447);
  assert.equal(device.hasCapability('alarm_water'), false);
  assert.equal(device.values.alarm_generic, false, 'a full quiet day is evidence of no alarm');
  assert.equal(device.values.safera_alarm_error, false, 'and a day without error flags is evidence of no error');
  assert.equal(fired('sensor_batch_received').length, 1);
  assert.equal(fired('cooking_alarm_cleared').length, 0, 'a daylog never fakes a clear event');
});

test('device: the water alarm appears with the first water event, and shows it at once', async () => {
  const { device, sendEvent } = await boot();
  assert.equal(device.hasCapability('alarm_water'), false);
  await sendEvent(DEVICE_ID, 15, nowSec() - 2);
  assert.equal(device.hasCapability('alarm_water'), true);
  assert.equal(device.values.alarm_water, true, 'the very first leak event is visible, not just the second');
  await sendEvent(DEVICE_ID, 22, nowSec() - 1);
  assert.equal(device.values.alarm_water, false);
});

test('insights: a late burst of old logs writes no measurement and fakes no recovery', async () => {
  const { device, sendDaylog, fired } = await boot();
  await sendDaylog(DEVICE_ID, { endUtcSec: nowSec() - 60, temperature: 20 });
  const writes = () => device.calls.filter((c) => c[0] === 'set' && c[1] === 'measure_temperature').length;
  const before = writes();
  const realNow = Date.now;
  try {
    // Fem døgn uten kontakt. Så kommer tre gamle logger på rad, alle mer enn 36 timer for sent.
    Date.now = () => realNow() + 5 * 24 * 3600 * 1000;
    await device.refresh();
    assert.equal(device.values.safera_data_quality, 'stale');
    const base = Math.floor(realNow() / 1000);
    for (const day of [1, 2, 3]) await sendDaylog(DEVICE_ID, { endUtcSec: base + day * 24 * 3600, temperature: 20 + day });
    assert.equal(writes(), before, 'old samples are not written as if they were measured now');
    assert.equal(device.values.measure_temperature, 20.47);
    assert.equal(device.values.safera_data_quality, 'stale');
    assert.equal(fired('data_recovered').length, 0);
    assert.equal(fired('sensor_batch_received').length, 4, 'the arrival of each log is still reported');
    // Dagens logg, levert i tide, er derimot en ny måling.
    await sendDaylog(DEVICE_ID, { endUtcSec: Math.floor(Date.now() / 1000) - 60, temperature: 25 });
    assert.equal(writes(), before + 1);
    assert.equal(device.values.measure_temperature, 25.47);
    assert.equal(fired('data_recovered').length, 1);
  } finally {
    Date.now = realNow;
  }
});

test('device: state survives a restart and nothing is re-triggered', async () => {
  const first = await boot();
  await first.sendEvent(DEVICE_ID, 1, nowSec() - 2);
  const second = await boot({ store: first.device.store, homeyOptions: { env: ENV, settings: first.homey.settings.store } });
  assert.equal(second.device.values.alarm_generic, true);
  assert.equal(second.fired('cooking_alarm_raised').length, 0);
  assert.equal(second.fired('data_became_stale').length, 0);
  assert.deepEqual(second.hook('wh-dev').data.$keys, [DEVICE_ID], 'listening is restored after a restart');
  assert.equal(second.homey.webhooks.filter((w) => w.id === 'wh-usr').length, 0, 'without a new sign-in: the confirmation was remembered');
});

test('device: unknown leftover capabilities are removed, known ones kept', async () => {
  const { device } = await boot({ capabilities: [...manifest.drivers[0].capabilities, 'onoff', 'measure_co2'] });
  assert.equal(device.hasCapability('onoff'), false);
  assert.equal(device.hasCapability('measure_co2'), true, 'a learned capability is not removed on restart');
});

test('device: stale and recovered transitions trigger once each', async () => {
  const { device, sendDaylog, fired } = await boot();
  await sendDaylog(DEVICE_ID, { endUtcSec: nowSec() - 60 });
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 40 * 3600 * 1000;
    await device.refresh();
    await device.refresh();
    assert.equal(device.values.safera_data_quality, 'stale');
    assert.equal(fired('data_became_stale').length, 1);
    assert.equal(typeof fired('data_became_stale')[0].tokens.age, 'number');
    assert.equal(device.values.alarm_generic, null, 'clear turns unknown when the link is silent');
    assert.equal(device.values.measure_temperature, 21.97, 'the last reading stays readable');
    assert.equal(device.available, true, 'silence is not the same as an unreachable integration');
    await sendDaylog(DEVICE_ID, { endUtcSec: Math.floor(Date.now() / 1000) - 60 });
    assert.equal(fired('data_recovered').length, 1);
  } finally {
    Date.now = realNow;
  }
});

test('device: timers and routing are cleaned up on delete', async () => {
  const { homey, app, device, live } = await boot();
  assert.equal(homey.timers.intervals.size, 1);
  await device.onDeleted();
  await flush(homey);
  assert.equal(homey.timers.intervals.size, 0);
  assert.deepEqual(app.router.pairedIds(), []);
  assert.equal(live().length, 0);
});

test('conditions: unknown stops the Flow instead of answering', async () => {
  const { condition, sendEvent } = await boot();
  for (const id of ['cooking_alarm_confirmed_active', 'cooking_alarm_confirmed_clear', 'cooking_is_active', 'device_error_is_active', 'battery_warning_is_present']) {
    await assert.rejects(() => condition(id), /unknown/, `${id} must throw while unknown`);
  }
  await sendEvent(DEVICE_ID, 1, nowSec() - 2);
  assert.equal(await condition('cooking_alarm_confirmed_active'), true);
  assert.equal(await condition('cooking_alarm_confirmed_clear'), false);
  await sendEvent(DEVICE_ID, 21, nowSec() - 1);
  assert.equal(await condition('cooking_alarm_confirmed_clear'), true);
  assert.equal(await condition('cooking_alarm_confirmed_active'), false);
});

test('conditions: freshness cards are false, never true, without data', async () => {
  const { condition, sendDaylog } = await boot();
  assert.equal(await condition('last_message_within', { minutes: 60 }), false);
  assert.equal(await condition('sensor_data_within', { hours: 25 }), false);
  await sendDaylog(DEVICE_ID, { endUtcSec: nowSec() - 2 * 3600 });
  assert.equal(await condition('last_message_within', { minutes: 60 }), true);
  assert.equal(await condition('sensor_data_within', { hours: 25 }), true);
  assert.equal(await condition('sensor_data_within', { hours: 1 }), false);
});

test('pair: sign in, share, and only the confirmed unpaired device is offered', async () => {
  const { driver, hook, sendUser, app } = await boot();
  const session = createSession();
  await driver.onPair(session);
  assert.deepEqual(await session.emit('get_setup'), { ready: true, problem: null, connection: { editable: false, configured: true } });
  assert.deepEqual(await session.emit('get_status'), { state: 'idle', available: 0, total: 0, full: false });
  await assert.rejects(() => session.emit('list_devices'), /did not share any new stove guard/);

  const { url } = await session.emit('start_sign_in');
  const rid = ridOf(url);
  assert.ok(url.startsWith('https://cloud.safera.com/advanced/partner_login.html?sid=PartnerSid123&token=1111-2222-3333-4444&redirect='));
  assert.deepEqual(hook('wh-usr').data, { $keys: [rid] }, 'Homey listens for the code before the user is sent to Safera');
  assert.equal((await session.emit('get_status')).state, 'waiting');

  // Safera lister først alt på kontoen. Det er ikke en deling, og ingenting kan legges til ennå.
  await sendUser(rid, [{ deviceID: DEVICE_ID, deviceName: 'Already here' }, { deviceID: OTHER_ID, deviceName: 'Kitchen' }, { deviceID: 'Sense_TEST03', deviceName: 'Cabin' }]);
  assert.deepEqual(await session.emit('get_status'), { state: 'listed', available: 0, total: 3, full: false });
  await assert.rejects(() => session.emit('list_devices'), /did not share any new stove guard/, 'a listing of the account is not enough to add anything');
  assert.equal(app.isConfirmed(OTHER_ID), false);

  // Så bekrefter Safera hva brukeren faktisk delte.
  await sendUser(rid, [DEVICE_ID, OTHER_ID]);
  assert.deepEqual(await session.emit('get_status'), { state: 'confirmed', available: 1, total: 2, full: false });
  assert.deepEqual(await session.emit('list_devices'), [{ name: 'Kitchen', data: { id: OTHER_ID } }]);
  assert.equal(app.isConfirmed('Sense_TEST03'), false, 'the cabin was listed but never shared');

  await session.emit('disconnect');
  await flush(app.homey);
  assert.equal(hook('wh-usr'), null, 'the one-time code is no longer listened for after pairing');
  assert.deepEqual(app.router.activeRids(), []);
});

test('pair: says so when the Homey already follows as many stove guards as it may', async () => {
  const { driver, addDevice, sendUser, app } = await boot();
  for (const id of ['Sense_A1', 'Sense_A2', 'Sense_A3']) await addDevice(id);
  assert.equal(app.confirmed.size, MAX_DEVICES);
  const session = createSession();
  await driver.onPair(session);
  const rid = ridOf((await session.emit('start_sign_in')).url);
  await sendUser(rid, ['Sense_ONE_TOO_MANY']);
  assert.deepEqual(await session.emit('get_status'), { state: 'confirmed', available: 0, total: 1, full: true });
  await assert.rejects(() => session.emit('list_devices'), /did not share any new stove guard/);
  assert.equal(app.isConfirmed('Sense_A1'), true, 'a stove guard in use is never pushed out');
  await session.emit('disconnect');
});

test('pair: a confirmation that was never used gives way to a new one', async () => {
  const { driver, share, sendUser, app } = await boot();
  await share(['Sense_OLD1', 'Sense_OLD2', 'Sense_OLD3']);
  assert.equal(app.confirmed.size, MAX_DEVICES);
  const session = createSession();
  await driver.onPair(session);
  const rid = ridOf((await session.emit('start_sign_in')).url);
  await sendUser(rid, ['Sense_NEW']);
  assert.deepEqual(await session.emit('get_status'), { state: 'confirmed', available: 1, total: 1, full: false });
  assert.equal(app.isConfirmed(DEVICE_ID), true, 'the paired device keeps its place');
  assert.equal(app.confirmed.size, MAX_DEVICES);
  await session.emit('disconnect');
});

test('pair: user info for another Homey is not routed here, and a forged one is refused', async () => {
  const { driver, sendUser, hook, homey, app } = await boot();
  const session = createSession();
  await driver.onPair(session);
  await session.emit('start_sign_in');
  const foreign = 'f'.repeat(24);
  assert.equal(await sendUser(foreign, [OTHER_ID]), 'not_routed');
  hook('wh-usr').handlers.message({ body: userBody([OTHER_ID], foreign) });
  await flush(homey);
  assert.equal((await session.emit('get_status')).state, 'waiting');
  assert.equal(app.router.getStats().rejected.unauthorized, 1);
  assert.equal(app.isConfirmed(OTHER_ID), false);
  await session.emit('disconnect');
});

test('pair: signing in again replaces the old code instead of piling up', async () => {
  const { driver, hook, app } = await boot();
  const session = createSession();
  await driver.onPair(session);
  const first = ridOf((await session.emit('start_sign_in')).url);
  const second = ridOf((await session.emit('start_sign_in')).url);
  assert.notEqual(first, second);
  assert.deepEqual(hook('wh-usr').data.$keys, [second]);
  assert.deepEqual(app.router.activeRids(), [second]);
  await session.emit('disconnect');
});

test('pair: a sign-in that is never finished expires by itself', async () => {
  const { driver, hook, app, homey } = await boot();
  const session = createSession();
  await driver.onPair(session);
  await session.emit('start_sign_in');
  const expiry = Array.from(homey.timers.timeouts).find((h) => h.delay > 30 * 60 * 1000);
  assert.ok(expiry, 'a timer ends the session after half an hour');
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 31 * 60 * 1000;
    assert.equal((await session.emit('get_status')).state, 'expired', 'the view is told at once, without waiting for cleanup');
    homey.timers.timeouts.delete(expiry);
    expiry.fn();
    await flush(homey);
    assert.deepEqual(app.router.activeRids(), []);
    assert.equal(hook('wh-usr'), null, 'and Homey stops listening for the expired code');
  } finally {
    Date.now = realNow;
  }
});

test('pair: not configured or unable to listen gives a readable error and leaves nothing behind', async () => {
  const unconfigured = await boot({ homeyOptions: { env: {} }, pair: false });
  const s1 = createSession();
  await unconfigured.driver.onPair(s1);
  assert.deepEqual(await s1.emit('get_setup'), { ready: false, problem: 'not_configured', connection: { editable: false, configured: false } });
  await assert.rejects(() => s1.emit('start_sign_in'), /not fully set up/);
  assert.deepEqual(unconfigured.app.router.activeRids(), []);

  const offline = await boot({ homeyOptions: { env: ENV, webhookFails: true }, pair: false });
  const s2 = createSession();
  await offline.driver.onPair(s2);
  await assert.rejects(() => s2.emit('start_sign_in'), (err) => {
    assert.match(err.message, /could not start listening for the answer/);
    assert.doesNotMatch(err.message, /Repair/, 'there is no device to repair while pairing the first one');
    return true;
  });
  assert.deepEqual(offline.app.router.activeRids(), [], 'a failed start does not leave an open session');
});

test('pair: no credentials are asked for, stored or exposed to the view', async () => {
  const { driver, homey } = await boot();
  const session = createSession();
  await driver.onPair(session);
  assert.deepEqual(Object.keys(session.handlers).sort(), ['disconnect', 'get_setup', 'get_status', 'list_devices', 'retry', 'save_connection', 'start_sign_in']);
  const setup = JSON.stringify(await session.emit('get_setup'));
  for (const secret of Object.values(ENV)) assert.equal(setup.includes(secret), false);
  await session.emit('start_sign_in');
  const stored = JSON.stringify(homey.settings.store);
  for (const secret of Object.values(ENV)) assert.equal(stored.includes(secret), false);
  await session.emit('disconnect');
});

test('repair: overview is masked and identity is untouched', async () => {
  const { driver, device, sendEvent } = await boot();
  await sendEvent(DEVICE_ID, 24, nowSec() - 2);
  const session = createSession();
  await driver.onRepair(session, device);
  const overview = await session.emit('get_overview');
  assert.equal(overview.id, '••••01');
  assert.equal(overview.listening, 'listening');
  assert.equal(overview.lastEventName, 'connection_test_manual');
  assert.equal(overview.lastEventCode, 24);
  assert.equal(JSON.stringify(overview).includes(DEVICE_ID), false);
  assert.deepEqual(device.getData(), { id: DEVICE_ID });
  await session.emit('disconnect');
});

test('repair: connection test only accepts this device', async () => {
  const { driver, device, addDevice, sendEvent } = await boot();
  await addDevice(OTHER_ID);
  const session = createSession();
  await driver.onRepair(session, device);
  await sendEvent(OTHER_ID, 24, nowSec() - 2);
  let status = await session.emit('get_status');
  assert.equal(status.ownAt, null, 'another device answering proves nothing');
  assert.notEqual(status.otherAt, null);
  await sendEvent(DEVICE_ID, 24, nowSec() - 1);
  status = await session.emit('get_status');
  assert.notEqual(status.ownAt, null);
  assert.equal(status.ownTest, true);
  await session.emit('disconnect');
});

test('repair: sharing again counts only when this device is included', async () => {
  const { driver, device, sendUser, app, hook, homey } = await boot();
  const before = JSON.stringify(device.store);
  const session = createSession();
  await driver.onRepair(session, device);
  assert.equal((await session.emit('get_status')).signIn, 'idle');

  let rid = ridOf((await session.emit('start_sign_in')).url);
  await sendUser(rid, [OTHER_ID]);
  let status = await session.emit('get_status');
  assert.equal(status.signIn, 'confirmed');
  assert.equal(status.includesThisDevice, false, 'a different stove guard is rejected');

  rid = ridOf((await session.emit('start_sign_in')).url);
  await sendUser(rid, [DEVICE_ID, OTHER_ID]);
  status = await session.emit('get_status');
  assert.equal(status.includesThisDevice, true);

  assert.deepEqual(device.getData(), { id: DEVICE_ID }, 'identity is never replaced');
  assert.equal(JSON.stringify(device.store), before, 'repair does not touch stored state');
  assert.deepEqual(app.router.pairedIds(), [DEVICE_ID]);
  await session.emit('disconnect');
  await flush(homey);
  assert.equal(hook('wh-usr'), null);
  assert.equal(app.router.listeners.size, 0);
});

test('repair: signing in again brings back a device whose confirmation was lost', async () => {
  const { driver, addDevice, sendUser, app, hook } = await boot();
  const lost = await addDevice(OTHER_ID, { confirmed: false });
  assert.equal(lost.available, false);
  const session = createSession();
  await driver.onRepair(session, lost);
  assert.equal((await session.emit('get_overview')).listening, 'not_confirmed');
  const rid = ridOf((await session.emit('start_sign_in')).url);
  await sendUser(rid, [OTHER_ID]);
  assert.equal((await session.emit('get_status')).includesThisDevice, true);
  assert.equal(app.listeningState(OTHER_ID), 'listening');
  assert.equal(lost.available, true);
  assert.ok(hook('wh-dev').data.$keys.includes(OTHER_ID));
  assert.equal(app.confirmed.get(OTHER_ID).paired, true, 'a repaired device is in use from the start');
  assert.deepEqual(lost.getData(), { id: OTHER_ID });
  await session.emit('disconnect');
});

test('repair: success is only reported when Homey really took the stove guard back', async () => {
  const { driver, addDevice, sendUser, app } = await boot();
  for (const id of ['Sense_A1', 'Sense_A2', 'Sense_A3']) await addDevice(id);
  const lost = await addDevice('Sense_FIFTH', { confirmed: false });
  const session = createSession();
  await driver.onRepair(session, lost);
  const rid = ridOf((await session.emit('start_sign_in')).url);
  await sendUser(rid, ['Sense_FIFTH']);
  const status = await session.emit('get_status');
  assert.equal(status.signIn, 'confirmed');
  assert.equal(status.includesThisDevice, false, 'Safera said yes, but four stove guards are already in use');
  assert.equal(app.listeningState('Sense_FIFTH'), 'not_confirmed');
  await session.emit('disconnect');
});

test('repair: forgetting remembered status gives unknown, keeps measurements and identity', async () => {
  const { driver, device, sendEvent, sendDaylog, condition, fired } = await boot();
  await sendDaylog(DEVICE_ID, { endUtcSec: nowSec() - 3600 });
  await sendEvent(DEVICE_ID, 1, nowSec() - 60);
  assert.equal(device.values.alarm_generic, true);
  const session = createSession();
  await driver.onRepair(session, device);
  assert.equal(await session.emit('forget_state'), true);
  assert.equal(device.values.alarm_generic, null, 'unknown, not clear');
  await assert.rejects(() => condition('cooking_alarm_confirmed_clear'), /unknown/);
  assert.equal(device.values.measure_temperature, 21.97);
  assert.equal(fired('cooking_alarm_cleared').length, 0, 'forgetting is not a clear');
  assert.deepEqual(device.getData(), { id: DEVICE_ID });
  assert.equal(device.getStoreValue('state').alarm.state, 'unknown');
  // En ny alarm etterpå virker som før.
  await sendEvent(DEVICE_ID, 2, nowSec());
  assert.equal(device.values.alarm_generic, true);
  await session.emit('disconnect');
});

test('repair: cancelling midway leaves no session and no listener', async () => {
  const { driver, device, app, homey, hook } = await boot();
  const session = createSession();
  await driver.onRepair(session, device);
  await session.emit('start_sign_in');
  await session.emit('disconnect');
  await flush(homey);
  assert.deepEqual(app.router.activeRids(), []);
  assert.equal(app.router.listeners.size, 0);
  assert.equal(hook('wh-usr'), null);
  assert.deepEqual(hook('wh-dev').data.$keys, [DEVICE_ID], 'the device keeps listening');
});

test('repair: diagnostics are redacted', async () => {
  const { driver, device, sendDaylog } = await boot();
  await sendDaylog(DEVICE_ID, { endUtcSec: nowSec() - 60 });
  const session = createSession();
  await driver.onRepair(session, device);
  const text = await session.emit('get_diagnostics');
  assert.equal(text.includes(DEVICE_ID), false);
  assert.equal(text.includes(DEVICE_ID.slice(-4)), false, 'no more than the last two characters of the serial');
  for (const secret of Object.values(ENV)) assert.equal(text.includes(secret), false);
  assert.equal(text.includes('21.97'), false);
  const report = JSON.parse(text);
  assert.equal(report.device.dataQuality, 'fresh');
  assert.equal(report.listeningForThisDevice, 'listening');
  assert.deepEqual(report.messages.lastShapes.device.data.daylog.data, { length: 512, of: 'number' });
  await session.emit('disconnect');
});

// ------------------------------------------------------------- veiledningen i paringen

const WEBHOOKS_ONLY = {
  WEBHOOK_DEVICE_ID: 'wh-dev', WEBHOOK_DEVICE_SECRET: 'wh-dev-secret',
  WEBHOOK_USER_ID: 'wh-usr', WEBHOOK_USER_SECRET: 'wh-usr-secret',
};

test('guide: without a Safera connection, pairing offers the setup guide with everything to copy', async () => {
  const { driver, app } = await boot({ homeyOptions: { env: WEBHOOKS_ONLY }, pair: false });
  assert.equal(app.isReady(), false);
  const session = createSession();
  await driver.onPair(session);
  const setup = await session.emit('get_setup');
  assert.equal(setup.ready, false);
  assert.equal(setup.problem, 'needs_connection');
  assert.deepEqual(setup.connection, {
    editable: true,
    configured: false,
    name: 'Safera for Homey',
    urls: {
      event: 'https://webhooks.athom.com/webhook/wh-dev?t=event',
      daylog: 'https://webhooks.athom.com/webhook/wh-dev?t=daylog',
      user: 'https://webhooks.athom.com/webhook/wh-usr?t=user',
    },
    privacyUrl: 'https://github.com/thotorp/homey-safera/blob/main/docs/privacy.md',
    termsUrl: 'https://github.com/thotorp/homey-safera/blob/main/docs/terms.md',
    saferaUrl: 'https://cloud.safera.com/',
    guideUrl: setup.connection.guideUrl,
  });
  assert.match(setup.connection.guideUrl, /^https:\/\/support\.safera\.com\//);
  const text = JSON.stringify(setup);
  assert.equal(text.includes('wh-dev-secret'), false, 'the webhook secrets never reach the view');
  assert.equal(text.includes('wh-usr-secret'), false);
  // Uten tilkobling kan ingen logge inn ennå, og ingenting blir liggende etter forsøket.
  await assert.rejects(() => session.emit('start_sign_in'), /Safera is not connected to this Homey yet/);
  assert.deepEqual(app.router.activeRids(), []);
});

test('guide: the two codes are checked, stored on the Homey, and then sign-in works', async () => {
  const { driver, app, homey, hook } = await boot({ homeyOptions: { env: WEBHOOKS_ONLY }, pair: false });
  const session = createSession();
  await driver.onPair(session);
  await assert.rejects(() => session.emit('save_connection', { sid: '', token: 'aaaa-bbbb-cccc' }), /ACCOUNT SID does not look right/);
  await assert.rejects(() => session.emit('save_connection', { sid: 'AbCdEf123456', token: 'has spaces in it' }), /AUTH TOKEN does not look right/);
  await assert.rejects(() => session.emit('save_connection', { sid: 'AbCdEf123456', token: 'x&redirect=https://evil' }), /AUTH TOKEN does not look right/);
  await assert.rejects(() => session.emit('save_connection'), /ACCOUNT SID does not look right/);
  // Safera viser tokenet slik til man trykker på øyet. Limer hun inn det, får hun vite hvorfor.
  await assert.rejects(() => session.emit('save_connection', { sid: 'AbCdEf123456', token: 'xxx-xxx-xxx-xxx-xxx-xxx' }), /press the eye/i);
  // De to kodene i feil felt.
  await assert.rejects(() => session.emit('save_connection', { sid: '3f2b8c1e-9a4d-4e7b-8f1a-2c3d4e5f6a7b', token: 'Zk3LmN8pQr5StUv2WxYz' }), /wrong fields/);
  assert.equal(homey.settings.get('safera_sid'), null, 'a rejected attempt stores nothing');

  const saved = await session.emit('save_connection', { sid: '  AbCdEf123456 ', token: ' aaaa-bbbb-cccc-dddd\n' });
  assert.equal(saved.ready, true);
  assert.equal(saved.problem, null);
  assert.equal(saved.connection.editable, true);
  assert.equal(saved.connection.configured, true);
  assert.equal(JSON.stringify(saved).includes('aaaa-bbbb-cccc-dddd'), false, 'the token is never handed back to the view');
  assert.equal(homey.settings.get('safera_sid'), 'AbCdEf123456');
  assert.equal(homey.settings.get('safera_token'), 'aaaa-bbbb-cccc-dddd');

  const { url } = await session.emit('start_sign_in');
  assert.ok(url.startsWith('https://cloud.safera.com/advanced/partner_login.html?sid=AbCdEf123456&token=aaaa-bbbb-cccc-dddd&redirect='));
  assert.deepEqual(hook('wh-usr').data.$keys, [ridOf(url)]);
  assert.equal(app.isReady(), true);
  await session.emit('disconnect');
});

test('guide: the connection survives a restart and can be replaced', async () => {
  const first = await boot({ homeyOptions: { env: WEBHOOKS_ONLY }, pair: false });
  const s1 = createSession();
  await first.driver.onPair(s1);
  await s1.emit('save_connection', { sid: 'FirstSid12345', token: 'aaaa-bbbb-cccc-dddd' });
  await s1.emit('disconnect');

  const second = await boot({ homeyOptions: { env: WEBHOOKS_ONLY, settings: first.homey.settings.store }, pair: false });
  assert.equal(second.app.isReady(), true, 'no guide the second time');
  const s2 = createSession();
  await second.driver.onPair(s2);
  assert.equal((await s2.emit('get_setup')).connection.configured, true);
  // Feil kode første gang: da må det gå an å sette opp på nytt.
  await s2.emit('save_connection', { sid: 'SecondSid6789', token: 'eeee-ffff-0000-1111' });
  const { url } = await s2.emit('start_sign_in');
  assert.ok(url.includes('sid=SecondSid6789&token=eeee-ffff-0000-1111&'));
  await s2.emit('disconnect');
});

test('guide: a connection that ships with the app cannot be changed from pairing', async () => {
  const { driver, homey } = await boot({ pair: false });
  const session = createSession();
  await driver.onPair(session);
  assert.deepEqual((await session.emit('get_setup')).connection, { editable: false, configured: true });
  await assert.rejects(() => session.emit('save_connection', { sid: 'AbCdEf123456', token: 'aaaa-bbbb-cccc-dddd' }), /not fully set up/);
  assert.equal(homey.settings.get('safera_sid'), null);
});

test('guide: without the webhooks there is nothing a user can set up', async () => {
  const { driver } = await boot({ homeyOptions: { env: {} }, pair: false });
  const session = createSession();
  await driver.onPair(session);
  const setup = await session.emit('get_setup');
  assert.equal(setup.problem, 'not_configured');
  assert.deepEqual(setup.connection, { editable: false, configured: false });
  await assert.rejects(() => session.emit('save_connection', { sid: 'AbCdEf123456', token: 'aaaa-bbbb-cccc-dddd' }), /not fully set up/);
});

test('guide: every text the two views use exists in both languages', () => {
  const fsx = require('node:fs');
  const pathx = require('node:path');
  const flatten = (obj, prefix = '') => Object.entries(obj).flatMap(([k, v]) => (v && typeof v === 'object' ? flatten(v, prefix + k + '.') : [prefix + k]));
  const en = flatten(JSON.parse(fsx.readFileSync(pathx.join(__dirname, '..', 'locales', 'en.json'), 'utf8')));
  const no = flatten(JSON.parse(fsx.readFileSync(pathx.join(__dirname, '..', 'locales', 'no.json'), 'utf8')));
  assert.deepEqual(en.slice().sort(), no.slice().sort());
  for (const view of ['pair/setup.html', 'repair/status.html']) {
    const html = fsx.readFileSync(pathx.join(__dirname, '..', 'drivers', 'safera-cloud', view), 'utf8');
    const keys = Array.from(html.matchAll(/(?:data-i18n=|\btr\(\s*)["']([a-z0-9_.]+)["']/g)).map((m) => m[1]).filter((key) => !/[._]$/.test(key));
    assert.ok(keys.length > 10, view);
    for (const key of keys) assert.ok(en.includes(key), view + ' uses ' + key + ', which has no translation');
    // Hvert element som skriptet henter med byId, må finnes i markeringen.
    for (const [, id] of html.matchAll(/byId\('([a-z-]+)'\)/g)) assert.ok(html.includes('id="' + id + '"'), view + ' looks up #' + id + ', which is not in the markup');
    assert.equal(/<script[^>]+src=/.test(html), false, 'a pairing view must not load homey.js itself');
    assert.equal(html.includes('onHomeyReady'), false);
  }
});

test('app: a stove guard deleted while the app was not running frees its place again', async () => {
  const first = await boot();
  for (const id of ['Sense_A1', 'Sense_A2', 'Sense_A3']) await first.addDevice(id);
  assert.equal(first.app.confirmed.size, MAX_DEVICES);
  // Appen stoppes. To enheter slettes i Homey uten at appen får beskjed. Så starter den igjen.
  const context = await start({ env: ENV, settings: first.homey.settings.store });
  for (const id of [DEVICE_ID, 'Sense_A1']) await createDevice(context, id);
  await flush(context.homey);
  assert.equal(context.app.confirmed.size, MAX_DEVICES, 'nothing is dropped at startup, before every device has had time to start');
  const reconcile = Array.from(context.homey.timers.timeouts).find((h) => h.delay === 600000);
  assert.ok(reconcile, 'a cleanup runs ten minutes after start');
  context.homey.timers.timeouts.delete(reconcile);
  reconcile.fn();
  assert.equal(context.app.confirmed.get('Sense_A2').paired, false);
  assert.equal(context.app.confirmed.get('Sense_A1').paired, true, 'devices that exist are left alone');
  // Plassen er nå ledig for en ny komfyrvakt, uten å vente en time.
  context.app.confirmShare(['Sense_NEW']);
  assert.equal(context.app.isConfirmed('Sense_NEW'), true);
  assert.equal(context.app.isConfirmed(DEVICE_ID), true);
  assert.equal(context.app.confirmed.size, MAX_DEVICES);
});

test('guide: a build with half a connection never mixes its half with what the user typed', async () => {
  for (const half of [{ SAFERA_SID: 'BuildSid12345' }, { SAFERA_TOKEN: 'bbbb-uuuu-iiii-llll' }, { SAFERA_SID: 'x', SAFERA_TOKEN: 'not valid!' }]) {
    const { driver, app } = await boot({ homeyOptions: { env: { ...WEBHOOKS_ONLY, ...half } }, pair: false });
    const session = createSession();
    await driver.onPair(session);
    const before = await session.emit('get_setup');
    assert.equal(before.problem, 'needs_connection', 'an incomplete or invalid built-in connection leaves the guide available');
    assert.equal(before.connection.editable, true);
    await session.emit('save_connection', { sid: 'HerOwnSid6789', token: 'aaaa-bbbb-cccc-dddd' });
    const { url } = await session.emit('start_sign_in');
    assert.ok(url.includes('sid=HerOwnSid6789&token=aaaa-bbbb-cccc-dddd&'), 'both values come from the guide');
    assert.equal(app.isReady(), true);
    await session.emit('disconnect');
  }
});

test('guide: repair points to the guide when the connection is hers, and says so when it is missing', async () => {
  const first = await boot({ homeyOptions: { env: WEBHOOKS_ONLY }, pair: false });
  const s1 = createSession();
  await first.driver.onPair(s1);
  await s1.emit('save_connection', { sid: 'HerOwnSid6789', token: 'aaaa-bbbb-cccc-dddd' });
  await s1.emit('disconnect');
  const device = await first.addDevice(DEVICE_ID);
  const repair = createSession();
  await first.driver.onRepair(repair, device);
  assert.equal((await repair.emit('get_overview')).connectionEditable, true);
  assert.ok((await repair.emit('start_sign_in')).url.includes('sid=HerOwnSid6789&'));
  await repair.emit('disconnect');

  // Kodene er borte (for eksempel slettet). Da skal reparasjonen vise til veiledningen, ikke til utvikleren.
  first.homey.settings.set('safera_token', '');
  first.app.loadConfig();
  const again = createSession();
  await first.driver.onRepair(again, device);
  await assert.rejects(() => again.emit('start_sign_in'), /follow the guide/);
  await again.emit('disconnect');

  const shipped = await boot();
  const s3 = createSession();
  await shipped.driver.onRepair(s3, shipped.device);
  assert.equal((await s3.emit('get_overview')).connectionEditable, false);
  await s3.emit('disconnect');
});
