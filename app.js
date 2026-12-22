'use strict';

const Homey = require('homey');
const { EventRouter } = require('./lib/services/event-router');
const { KeyRing, buildWebhookUrls, PRIVACY_URL, TERMS_URL, SAFERA_CLOUD_URL } = require('./lib/cloud/setup');
const { resolveAlarm, resolveCooking, resolveBattery } = require('./lib/normalized/capabilities');
const { isFresherThan, MINUTE, HOUR } = require('./lib/normalized/freshness');

const SETTING_KEYS = 'route_keys';
const SETTING_DEDUPE = 'dedupe';
const DEDUPE_SAVE_DELAY_MS = 5000;

class SaferaApp extends Homey.App {
  async onInit() {
    // Navnene logges, aldri verdiene. En tom env er da synlig med en gang.
    this.log('Env keys present:', Object.keys(this.homey.env || {}).join(', ') || '(none)');

    this.keys = new KeyRing(this.homey.settings.get(SETTING_KEYS) || {});
    this.saveKeys();

    this.router = new EventRouter({
      clock: () => Date.now(),
      keys: this.keys,
      logger: { log: (...args) => this.log(...args), error: (...args) => this.error(...args) },
      dedupeEntries: this.homey.settings.get(SETTING_DEDUPE) || [],
      onDedupeChanged: () => this.scheduleDedupeSave(),
      onKeyPromoted: () => {
        this.saveKeys();
        this.log('New route key confirmed by an incoming message; the old key is retired');
      },
    });

    this.webhook = null;
    this.webhookError = null;
    this.homeyId = null;
    await this.registerWebhook();
    this.registerFlowCards();
  }

  async onUninit() {
    if (this.dedupeTimer) {
      this.homey.clearTimeout(this.dedupeTimer);
      this.dedupeTimer = null;
      this.homey.settings.set(SETTING_DEDUPE, this.router.dedupe.toJSON());
    }
    await this.unregisterWebhook();
  }

  // ------------------------------------------------------------- oppsett

  /**
   * Webhook-id og hemmelighet kommer fra env.json. På noen fastvarer leveres ikke env ved
   * `homey app run --remote`, så appinnstillingene og en lokal fil er reserver.
   */
  getWebhookCredentials() {
    const pick = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
    let local = {};
    try {
      local = require('./lib/local-config');
    } catch (err) {
      local = {};
    }
    const env = this.homey.env || {};
    const id = pick(env.WEBHOOK_ID) || pick(this.homey.settings.get('webhook_id')) || pick(local.WEBHOOK_ID);
    const secret = pick(env.WEBHOOK_SECRET) || pick(this.homey.settings.get('webhook_secret')) || pick(local.WEBHOOK_SECRET);
    return id && secret ? { id, secret } : null;
  }

  async registerWebhook() {
    await this.unregisterWebhook();
    const credentials = this.getWebhookCredentials();
    if (!credentials) {
      this.webhookError = 'not_configured';
      this.error('No Homey webhook id/secret available; incoming Safera messages cannot be received');
      return false;
    }
    try {
      this.homeyId = await this.homey.cloud.getHomeyId();
      // Rutingen skjer med ?homey=<id> i adressen, så data-objektet er tomt.
      this.webhook = await this.homey.cloud.createWebhook(credentials.id, credentials.secret, {});
      this.webhookId = credentials.id;
      this.webhook.on('message', (args) => {
        this.router.handleMessage(args).catch((err) => this.error('Webhook handling failed:', err.message));
      });
      this.webhookError = null;
      this.log('Webhook registered');
      return true;
    } catch (err) {
      this.webhook = null;
      this.webhookError = 'registration_failed';
      this.error('Webhook registration failed:', err.message);
      return false;
    }
  }

  async unregisterWebhook() {
    if (!this.webhook) return;
    const webhook = this.webhook;
    this.webhook = null;
    try {
      await webhook.unregister();
    } catch (err) {
      this.error('Webhook unregister failed:', err.message);
    }
  }

  isWebhookRegistered() {
    return this.webhook !== null;
  }

  saveKeys() {
    this.homey.settings.set(SETTING_KEYS, this.keys.toJSON());
  }

  scheduleDedupeSave() {
    if (this.dedupeTimer) return;
    this.dedupeTimer = this.homey.setTimeout(() => {
      this.dedupeTimer = null;
      this.homey.settings.set(SETTING_DEDUPE, this.router.dedupe.toJSON());
    }, DEDUPE_SAVE_DELAY_MS);
  }

  /**
   * Det paring og reparasjon trenger for å vise oppsettet.
   * @param {{pending?: boolean}} [options] pending gir adressene for en ny, ubekreftet nøkkel
   */
  getSetupInfo({ pending = false } = {}) {
    const key = pending && this.keys.pending ? this.keys.pending : this.keys.current;
    const urls = this.isWebhookRegistered()
      ? buildWebhookUrls({ webhookId: this.webhookId, homeyId: this.homeyId, key })
      : null;
    return {
      configured: urls !== null,
      problem: this.webhookError,
      urls,
      rotationPending: this.keys.pending !== null,
      privacyUrl: PRIVACY_URL,
      termsUrl: TERMS_URL,
      saferaCloudUrl: SAFERA_CLOUD_URL,
    };
  }

  beginKeyRotation() {
    this.keys.beginRotation();
    this.saveKeys();
    return this.getSetupInfo({ pending: true });
  }

  cancelKeyRotation() {
    if (this.keys.cancelRotation()) this.saveKeys();
  }

  // ------------------------------------------------------------- Flow

  registerFlowCards() {
    // Sikkerhetsvilkårene kaster en feil når svaret er ukjent. Da stopper Flowen,
    // også når brukeren har snudd kortet. «Ukjent» blir aldri til «trygt».
    const requireKnown = (resolved, device) => {
      if (resolved === 'unknown') throw new Error(this.homey.__('errors.state_unknown', { name: device.getName() }));
      return resolved;
    };
    const now = () => Date.now();
    const condition = (id, listener) => this.homey.flow.getConditionCard(id).registerRunListener(listener);

    condition('cooking_alarm_confirmed_active', async ({ device }) => (
      requireKnown(resolveAlarm(device.state.alarm, device.state, now()), device) === 'active'
    ));
    condition('cooking_alarm_confirmed_clear', async ({ device }) => (
      requireKnown(resolveAlarm(device.state.alarm, device.state, now()), device) === 'clear'
    ));
    condition('cooking_is_active', async ({ device }) => (
      requireKnown(resolveCooking(device.state, now()), device) === 'active'
    ));
    condition('device_error_is_active', async ({ device }) => (
      requireKnown(resolveAlarm(device.state.error, device.state, now()), device) === 'active'
    ));
    condition('battery_warning_is_present', async ({ device }) => (
      requireKnown(resolveBattery(device.state, now()), device) === 'low'
    ));
    condition('last_message_within', async ({ device, minutes }) => (
      isFresherThan(device.state.lastReceivedAt, now(), Number(minutes) * MINUTE)
    ));
    condition('sensor_data_within', async ({ device, hours }) => {
      const latest = device.state.daylog && device.state.daylog.latest;
      return isFresherThan(latest ? latest.observedAt : null, now(), Number(hours) * HOUR);
    });
  }
}

module.exports = SaferaApp;
