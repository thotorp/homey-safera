'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createHomey, createSession } = require('./helpers/homey-stub');
const SaferaApp = require('../app');
const SaferaDriver = require('../drivers/safera-cloud/driver');
const SaferaDevice = require('../drivers/safera-cloud/device');
const manifest = require('../app.json');
const { DEVICE_ID, OTHER_ID, daylogBody, eventBody, userBody } = require('./helpers/fixtures');

const ENV = { WEBHOOK_ID: 'wh-id', WEBHOOK_SECRET: 'wh-secret' };
const nowSec = () => Math.floor(Date.now() / 1000);

async function boot({ homeyOptions = { env: ENV }, store = {}, capabilities = manifest.drivers[0].capabilities, pair = true } = {}) {
  const homey = createHomey(homeyOptions);
  const app = new SaferaApp();
  app.homey = homey;
  homey.app = app;
  await app.onInit();
  const driver = new SaferaDriver();
  driver.homey = homey;
  await driver.onInit();
  let device = null;
  if (pair) {
    device = new SaferaDevice({ data: { id: DEVICE_ID }, store, capabilities });
    device.homey = homey;
    device.driver = driver;
    driver.devices = [device];
    await device.onInit();
  }
  const send = (t, body, key = app.keys.current) => app.router.handleMessage({ query: { k: key, t }, body });
  const fired = (id) => homey.cards.get(id).fired;
  const condition = (id, args = {}) => homey.cards.get(id).listener({ device, ...args });
  return { homey, app, driver, device, send, fired, condition };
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

test('app: registers one webhook, creates a route key, and cleans up', async () => {
  const { homey, app } = await boot({ pair: false });
  assert.equal(homey.webhooks.length, 1);
  assert.deepEqual(homey.webhooks[0].data, {});
  const info = app.getSetupInfo();
  assert.equal(info.configured, true);
  assert.ok(info.urls.event.startsWith('https://webhooks.athom.com/webhook/wh-id?homey=homey-test-id&k='));
  assert.equal(homey.settings.get('route_keys').current, app.keys.current);
  await app.registerWebhook();
  assert.equal(homey.webhooks[0].unregistered, true, 'registering again never leaves two subscriptions');
  assert.equal(homey.webhooks.filter((w) => !w.unregistered).length, 1);
  await app.onUninit();
  assert.equal(homey.webhooks.every((w) => w.unregistered), true);
});

test('app: route key survives a restart', async () => {
  const first = await boot({ pair: false });
  const second = await boot({ pair: false, homeyOptions: { env: ENV, settings: first.homey.settings.store } });
  assert.equal(second.app.keys.current, first.app.keys.current);
});

test('app: webhook credentials fall back to settings when env is empty', async () => {
  const { app } = await boot({ pair: false, homeyOptions: { env: {}, settings: { webhook_id: 'from-settings', webhook_secret: 's' } } });
  assert.equal(app.isWebhookRegistered(), true);
  assert.ok(app.getSetupInfo().urls.event.includes('/webhook/from-settings?'));
});

test('app: without a webhook the device is unavailable with an explanation', async () => {
  const { app, device } = await boot({ homeyOptions: { env: {} } });
  assert.equal(app.getSetupInfo().configured, false);
  assert.equal(app.getSetupInfo().problem, 'not_configured');
  assert.equal(device.available, false);
  assert.match(device.unavailableMessage, /webhook/);
  const failing = await boot({ homeyOptions: { env: ENV, webhookFails: true } });
  assert.equal(failing.app.webhookError, 'registration_failed');
  assert.match(failing.device.unavailableMessage, /could not register/);
});

test('device: starts unknown, registers no capability listeners', async () => {
  const { device } = await boot();
  assert.equal(device.available, true);
  assert.equal(device.values.alarm_generic ?? null, null);
  assert.equal(device.values.measure_temperature ?? null, null);
  assert.equal(device.values.safera_data_quality, 'unknown');
  assert.equal(device.calls.some((c) => c[0] === 'listener'), false);
});

test('device: a live alarm sets the capability and triggers once', async () => {
  const { device, send, fired } = await boot();
  const body = eventBody(DEVICE_ID, 1, nowSec() - 2);
  await send('event', body);
  await send('event', body);
  assert.equal(device.values.alarm_generic, true);
  assert.equal(fired('cooking_alarm_raised').length, 1);
  assert.equal(fired('cooking_alarm_raised')[0].tokens.type, 'stove_alarm');
  assert.equal(fired('safera_event_received').length, 1);
  await send('event', eventBody(DEVICE_ID, 21, nowSec() - 1));
  assert.equal(device.values.alarm_generic, false);
  assert.equal(fired('cooking_alarm_cleared').length, 1);
});

test('device: an old event hydrates state without triggering', async () => {
  const { device, send, fired } = await boot();
  await send('event', eventBody(DEVICE_ID, 1, nowSec() - 3 * 3600));
  assert.equal(device.values.alarm_generic, true);
  assert.equal(fired('cooking_alarm_raised').length, 0);
});

test('device: a wrong key or another device changes nothing', async () => {
  const { device, send, fired } = await boot();
  await send('event', eventBody(DEVICE_ID, 1, nowSec() - 2), 'wrong-key');
  await send('event', eventBody(OTHER_ID, 1, nowSec() - 2));
  assert.equal(device.values.alarm_generic ?? null, null);
  assert.equal(fired('cooking_alarm_raised').length, 0);
});

test('device: a daylog fills readings and adds capabilities on evidence only', async () => {
  const { device, send, fired } = await boot();
  assert.equal(device.hasCapability('measure_co2'), false);
  await send('daylog', daylogBody(DEVICE_ID, { endUtcSec: nowSec() - 60, cookingSeconds: 600 }));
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
  await first.send('event', eventBody(DEVICE_ID, 1, nowSec() - 2));
  const second = await boot({
    store: first.device.store,
    homeyOptions: { env: ENV, settings: first.homey.settings.store },
  });
  assert.equal(second.device.values.alarm_generic, true);
  assert.equal(second.fired('cooking_alarm_raised').length, 0);
  assert.equal(second.fired('data_became_stale').length, 0);
});

test('device: unknown leftover capabilities are removed, known ones kept', async () => {
  const { device } = await boot({ capabilities: [...manifest.drivers[0].capabilities, 'onoff', 'measure_co2'] });
  assert.equal(device.hasCapability('onoff'), false);
  assert.equal(device.hasCapability('measure_co2'), true, 'a learned capability is not removed on restart');
});

test('device: stale and recovered transitions trigger once each', async () => {
  const { device, send, fired } = await boot();
  await send('daylog', daylogBody(DEVICE_ID, { endUtcSec: nowSec() - 60 }));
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
    await send('daylog', daylogBody(DEVICE_ID, { endUtcSec: Math.floor(Date.now() / 1000) - 60 }));
    assert.equal(fired('data_recovered').length, 1);
  } finally {
    Date.now = realNow;
  }
});

test('device: timers and routing are cleaned up on delete', async () => {
  const { homey, app, device } = await boot();
  assert.equal(homey.timers.intervals.size, 1);
  await device.onDeleted();
  assert.equal(homey.timers.intervals.size, 0);
  assert.equal(app.router.getStats().pairedDevices, 0);
});

test('conditions: unknown stops the Flow instead of answering', async () => {
  const { condition, send } = await boot();
  for (const id of ['cooking_alarm_confirmed_active', 'cooking_alarm_confirmed_clear', 'cooking_is_active', 'device_error_is_active', 'battery_warning_is_present']) {
    await assert.rejects(() => condition(id), /unknown/, `${id} must throw while unknown`);
  }
  await send('event', eventBody(DEVICE_ID, 1, nowSec() - 2));
  assert.equal(await condition('cooking_alarm_confirmed_active'), true);
  assert.equal(await condition('cooking_alarm_confirmed_clear'), false);
  await send('event', eventBody(DEVICE_ID, 21, nowSec() - 1));
  assert.equal(await condition('cooking_alarm_confirmed_clear'), true);
  assert.equal(await condition('cooking_alarm_confirmed_active'), false);
});

test('conditions: freshness cards are false, never true, without data', async () => {
  const { condition, send } = await boot();
  assert.equal(await condition('last_message_within', { minutes: 60 }), false);
  assert.equal(await condition('sensor_data_within', { hours: 25 }), false);
  await send('daylog', daylogBody(DEVICE_ID, { endUtcSec: nowSec() - 2 * 3600 }));
  assert.equal(await condition('last_message_within', { minutes: 60 }), true);
  assert.equal(await condition('sensor_data_within', { hours: 25 }), true);
  assert.equal(await condition('sensor_data_within', { hours: 1 }), false);
});

test('pair: lists only devices Safera reported, hides paired ones, never invents ids', async () => {
  const { driver, send } = await boot();
  const session = createSession();
  await driver.onPair(session);
  await assert.rejects(() => session.emit('list_devices'), /not told Homey about any new devices/);

  const { url } = await session.emit('activation_link', { sid: 'AbCdEf123', token: '1111-2222-3333' });
  const rid = url.split('&rid=')[1];
  assert.equal((await session.emit('get_status')).userInfoAt, null);
  await send('user', userBody([{ deviceID: DEVICE_ID, deviceName: 'Paired already' }, { deviceID: OTHER_ID, deviceName: 'Kitchen' }], rid));

  const status = await session.emit('get_status');
  assert.equal(status.ridMatched, true);
  assert.equal(status.discovered, 1);
  assert.deepEqual(await session.emit('list_devices'), [{ name: 'Kitchen', data: { id: OTHER_ID } }]);
  await session.emit('disconnect');
});

test('pair: bad credentials give a readable error and nothing is stored', async () => {
  const { driver, homey, app } = await boot();
  const session = createSession();
  await driver.onPair(session);
  await assert.rejects(() => session.emit('activation_link', { sid: '', token: '1111-2222' }), /Account SID/);
  await assert.rejects(() => session.emit('activation_link', { sid: 'AbCdEf123', token: 'a b' }), /Auth Token/);
  await assert.rejects(() => session.emit('activation_link'), /Account SID/);
  await session.emit('activation_link', { sid: 'AbCdEf123', token: 'secret-token-value' });
  assert.equal(JSON.stringify(homey.settings.store).includes('secret-token-value'), false);
  assert.equal(JSON.stringify(app.router.getStats()).includes('secret-token-value'), false);
});

test('pair: cancelling leaves no listener behind', async () => {
  const { driver, app } = await boot();
  const session = createSession();
  await driver.onPair(session);
  assert.equal(app.router.listeners.size, 1);
  await session.emit('disconnect');
  assert.equal(app.router.listeners.size, 0);
});

test('repair: overview is masked and identity is untouched', async () => {
  const { driver, device, send } = await boot();
  await send('event', eventBody(DEVICE_ID, 24, nowSec() - 2));
  const session = createSession();
  await driver.onRepair(session, device);
  const overview = await session.emit('get_overview');
  assert.equal(overview.id, '••••ST01');
  assert.equal(overview.webhookRegistered, true);
  assert.equal(overview.lastEventName, 'connection_test_manual');
  assert.equal(JSON.stringify(overview).includes(DEVICE_ID), false);
  const setup = await session.emit('get_setup');
  assert.equal(setup.masked.event.includes(setup.urls.event.split('&k=')[1].split('&')[0]), false);
  assert.deepEqual(device.getData(), { id: DEVICE_ID });
  await session.emit('disconnect');
});

test('repair: connection test only accepts this device', async () => {
  const { driver, device, send } = await boot();
  const session = createSession();
  await driver.onRepair(session, device);
  await send('event', eventBody(OTHER_ID, 24, nowSec() - 2));
  let status = await session.emit('get_status');
  assert.equal(status.ownAt, null, 'another device answering proves nothing');
  assert.notEqual(status.otherAt, null);
  await send('event', eventBody(DEVICE_ID, 24, nowSec() - 1));
  status = await session.emit('get_status');
  assert.notEqual(status.ownAt, null);
  assert.equal(status.ownTest, true);
  await session.emit('disconnect');
});

test('repair: key rotation is transactional, cancel and repeat are safe', async () => {
  const { driver, device, app, send } = await boot();
  const oldKey = app.keys.current;
  const session = createSession();
  await driver.onRepair(session, device);

  const first = await session.emit('begin_rotation');
  const again = await session.emit('begin_rotation');
  assert.equal(first.urls.event, again.urls.event, 'repeating does not create another key');
  assert.equal(first.urls.event.includes(oldKey), false);
  assert.equal((await send('event', eventBody(DEVICE_ID, 3, nowSec() - 5), oldKey)).ok, true, 'old key still works');

  await session.emit('cancel_rotation');
  assert.equal(app.keys.pending, null);
  assert.equal(app.keys.current, oldKey);

  await session.emit('begin_rotation');
  const newKey = app.keys.pending;
  await session.emit('disconnect');
  assert.equal(app.keys.current, oldKey, 'closing repair mid-way keeps the working configuration');
  assert.equal((await send('event', eventBody(DEVICE_ID, 4, nowSec() - 4), newKey)).ok, true);
  assert.equal(app.keys.current, newKey);
  assert.equal((await send('event', eventBody(DEVICE_ID, 3, nowSec() - 3), oldKey)).category, 'unauthorized');
  assert.equal(device.values.safera_cooking, false);
  assert.deepEqual(device.getData(), { id: DEVICE_ID });
});

test('repair: failed webhook can be retried and restores availability only when it works', async () => {
  const { driver, device, app, homey } = await boot({ homeyOptions: { env: {} } });
  const session = createSession();
  await driver.onRepair(session, device);
  assert.deepEqual(await session.emit('retry_webhook'), { ok: false, problem: 'not_configured' });
  assert.equal(device.available, false);
  homey.env.WEBHOOK_ID = 'wh-id';
  homey.env.WEBHOOK_SECRET = 'wh-secret';
  assert.deepEqual(await session.emit('retry_webhook'), { ok: true, problem: null });
  assert.equal(device.available, true);
  assert.equal(app.isWebhookRegistered(), true);
});

test('repair: diagnostics are redacted', async () => {
  const { driver, device, app, send } = await boot();
  await send('daylog', daylogBody(DEVICE_ID, { endUtcSec: nowSec() - 60 }));
  const session = createSession();
  await driver.onRepair(session, device);
  const text = await session.emit('get_diagnostics');
  assert.equal(text.includes(DEVICE_ID), false);
  assert.equal(text.includes(app.keys.current), false);
  assert.equal(text.includes('wh-secret'), false);
  assert.equal(text.includes('21.97'), false);
  assert.equal(JSON.parse(text).device.dataQuality, 'fresh');
});
