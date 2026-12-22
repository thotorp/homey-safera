'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createHomey, createSession, flush } = require('./helpers/homey-stub');
const SaferaApp = require('../app');
const SaferaDriver = require('../drivers/safera-cloud/driver');
const SaferaDevice = require('../drivers/safera-cloud/device');
const manifest = require('../app.json');
const { DEVICE_ID, OTHER_ID, daylogBody, eventBody, userBody } = require('./helpers/fixtures');

const ENV = {
  WEBHOOK_DEVICE_ID: 'wh-dev', WEBHOOK_DEVICE_SECRET: 'wh-dev-secret',
  WEBHOOK_USER_ID: 'wh-usr', WEBHOOK_USER_SECRET: 'wh-usr-secret',
  SAFERA_SID: 'PartnerSid123', SAFERA_TOKEN: '1111-2222-3333-4444',
};
const nowSec = () => Math.floor(Date.now() / 1000);

async function boot({ homeyOptions = { env: ENV }, store = {}, capabilities = manifest.drivers[0].capabilities, pair = true } = {}) {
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
  const addDevice = async (id, deviceStore = {}) => {
    const added = new SaferaDevice({ data: { id }, store: deviceStore, capabilities });
    added.homey = homey;
    added.driver = driver;
    driver.devices.push(added);
    await added.onInit();
    await flush(homey);
    return added;
  };
  const device = pair ? await addDevice(DEVICE_ID, store) : null;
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
  const fired = (id) => homey.cards.get(id).fired;
  const condition = (id, args = {}) => homey.cards.get(id).listener({ device, ...args });
  return { homey, app, driver, device, addDevice, live, hook, deliver, sendEvent, sendDaylog, sendUser, fired, condition };
}

const ridOf = (url) => url.split('&rid=')[1];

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

test('app: with no devices nothing is registered, and it is still ready', async () => {
  const { app, live } = await boot({ pair: false });
  assert.equal(app.isReady(), true);
  assert.equal(app.getProblem(), null);
  assert.deepEqual(live(), []);
});

test('app: listens for exactly the paired serial numbers', async () => {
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
});

test('app: several devices starting together cause one registration', async () => {
  const homey = createHomey({ env: ENV });
  const app = new SaferaApp();
  app.homey = homey;
  homey.app = app;
  await app.onInit();
  const driver = new SaferaDriver();
  driver.homey = homey;
  driver.devices = [];
  await driver.onInit();
  homey.drivers.registry['safera-cloud'] = driver;
  for (const id of [DEVICE_ID, OTHER_ID, 'Sense_TEST03']) {
    const device = new SaferaDevice({ data: { id }, capabilities: manifest.drivers[0].capabilities });
    device.homey = homey;
    device.driver = driver;
    driver.devices.push(device);
    await device.onInit();
  }
  await flush(homey);
  assert.equal(homey.webhooks.length, 1);
  assert.equal(homey.webhooks[0].data.$keys.length, 3);
  assert.equal(driver.devices.every((d) => d.available), true);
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

test('app: a failed registration is reported, and repair can retry it', async () => {
  const { app, device, driver, homey } = await boot({ homeyOptions: { env: ENV, webhookFails: true } });
  assert.equal(app.listeningState(DEVICE_ID), 'registration_failed');
  assert.equal(device.available, false);
  assert.match(device.unavailableMessage, /could not start listening/);

  homey.cloud.createWebhook = async (id, secret, data) => {
    const webhook = { id, secret, data, handlers: {}, unregistered: false, on(e, fn) { this.handlers[e] = fn; }, async unregister() { this.unregistered = true; } };
    homey.webhooks.push(webhook);
    return webhook;
  };
  const session = createSession();
  await driver.onRepair(session, device);
  assert.deepEqual(await session.emit('retry'), { ok: true, problem: null });
  assert.equal(device.available, true, 'available again only after the registration worked');
  await session.emit('disconnect');
});

test('app: everything is unregistered on shutdown', async () => {
  const { app, live } = await boot();
  assert.equal(live().length, 1);
  await app.onUninit();
  assert.equal(live().length, 0);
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
  // Selv om en melding for et fremmed serienummer skulle komme fram, forkastes den.
  hook('wh-dev').handlers.message({ body: eventBody(OTHER_ID, 1, nowSec() - 2) });
  await flush(homey);
  assert.equal(device.values.alarm_generic ?? null, null);
  assert.equal(fired('cooking_alarm_raised').length, 0);
  assert.equal(app.router.getStats().rejected.unknown_device, 1);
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
  assert.equal(fired('sensor_batch_received').length, 1);
  assert.equal(fired('cooking_alarm_cleared').length, 0, 'a daylog never fakes a clear event');
});

test('device: state survives a restart and nothing is re-triggered', async () => {
  const first = await boot();
  await first.sendEvent(DEVICE_ID, 1, nowSec() - 2);
  const second = await boot({ store: first.device.store, homeyOptions: { env: ENV, settings: first.homey.settings.store } });
  assert.equal(second.device.values.alarm_generic, true);
  assert.equal(second.fired('cooking_alarm_raised').length, 0);
  assert.equal(second.fired('data_became_stale').length, 0);
  assert.deepEqual(second.hook('wh-dev').data.$keys, [DEVICE_ID], 'listening is restored after a restart');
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

test('pair: sign in, share, and only the shared unpaired device is offered', async () => {
  const { driver, hook, sendUser, app } = await boot();
  const session = createSession();
  await driver.onPair(session);
  assert.deepEqual(await session.emit('get_setup'), { ready: true, problem: null });
  assert.deepEqual(await session.emit('get_status'), { state: 'idle', available: 0, total: 0 });
  await assert.rejects(() => session.emit('list_devices'), /did not share any new stove guard/);

  const { url } = await session.emit('start_sign_in');
  const rid = ridOf(url);
  assert.ok(url.startsWith('https://cloud.safera.com/advanced/partner_login.html?sid=PartnerSid123&token=1111-2222-3333-4444&redirect='));
  assert.deepEqual(hook('wh-usr').data, { $keys: [rid] }, 'Homey listens for the code before the user is sent to Safera');
  assert.equal((await session.emit('get_status')).state, 'waiting');

  // Safera lister først alt på kontoen, deretter det som ble delt.
  await sendUser(rid, [{ deviceID: DEVICE_ID, deviceName: 'Already here' }, { deviceID: OTHER_ID, deviceName: 'Kitchen' }, { deviceID: 'Sense_TEST03', deviceName: 'Cabin' }]);
  assert.deepEqual(await session.emit('get_status'), { state: 'listed', available: 2, total: 3 });
  await sendUser(rid, [DEVICE_ID, OTHER_ID]);
  assert.deepEqual(await session.emit('get_status'), { state: 'confirmed', available: 1, total: 2 });
  assert.deepEqual(await session.emit('list_devices'), [{ name: 'Kitchen', data: { id: OTHER_ID } }]);

  await session.emit('disconnect');
  await flush(app.homey);
  assert.equal(hook('wh-usr'), null, 'the one-time code is no longer listened for after pairing');
  assert.deepEqual(app.router.activeRids(), []);
});

test('pair: user info for another Homey is not routed here, and a forged one is refused', async () => {
  const { driver, sendUser, hook, homey, app } = await boot();
  const session = createSession();
  await driver.onPair(session);
  const { url } = await session.emit('start_sign_in');
  const foreign = 'f'.repeat(24);
  assert.equal(await sendUser(foreign, [OTHER_ID]), 'not_routed');
  hook('wh-usr').handlers.message({ body: userBody([OTHER_ID], foreign) });
  await flush(homey);
  assert.equal((await session.emit('get_status')).state, 'waiting');
  assert.equal(app.router.getStats().rejected.unauthorized, 1);
  assert.equal(ridOf(url).length, 24);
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

test('pair: not configured or unable to listen gives a readable error and leaves nothing behind', async () => {
  const unconfigured = await boot({ homeyOptions: { env: {} }, pair: false });
  const s1 = createSession();
  await unconfigured.driver.onPair(s1);
  assert.deepEqual(await s1.emit('get_setup'), { ready: false, problem: 'not_configured' });
  await assert.rejects(() => s1.emit('start_sign_in'), /not fully set up/);
  assert.deepEqual(unconfigured.app.router.activeRids(), []);

  const offline = await boot({ homeyOptions: { env: ENV, webhookFails: true }, pair: false });
  const s2 = createSession();
  await offline.driver.onPair(s2);
  await assert.rejects(() => s2.emit('start_sign_in'), /could not start listening/);
  assert.deepEqual(offline.app.router.activeRids(), [], 'a failed start does not leave an open session');
});

test('pair: no credentials are asked for, stored or exposed to the view', async () => {
  const { driver, homey } = await boot();
  const session = createSession();
  await driver.onPair(session);
  assert.deepEqual(Object.keys(session.handlers).sort(), ['disconnect', 'get_setup', 'get_status', 'list_devices', 'retry', 'start_sign_in']);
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
  assert.equal(overview.id, '••••ST01');
  assert.equal(overview.listening, 'listening');
  assert.equal(overview.lastEventName, 'connection_test_manual');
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
  for (const secret of Object.values(ENV)) assert.equal(text.includes(secret), false);
  assert.equal(text.includes('21.97'), false);
  const report = JSON.parse(text);
  assert.equal(report.device.dataQuality, 'fresh');
  assert.equal(report.listeningForThisDevice, 'listening');
  assert.deepEqual(report.messages.lastShapes.device.data.daylog.data, { length: 512, of: 'number' });
  await session.emit('disconnect');
});
