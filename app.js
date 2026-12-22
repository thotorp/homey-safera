'use strict';

const Homey = require('homey');
const { EventRouter } = require('./lib/services/event-router');
const { WebhookManager } = require('./lib/services/webhook-manager');
const { buildActivationLink, validCredential } = require('./lib/cloud/setup');
const { resolveAlarm, resolveCooking, resolveBattery } = require('./lib/normalized/capabilities');
const { isFresherThan, MINUTE, HOUR } = require('./lib/normalized/freshness');

const SETTING_DEDUPE = 'dedupe';
const DEDUPE_SAVE_DELAY_MS = 5000;
// Ved oppstart melder alle enhetene seg nesten samtidig. Vi venter et øyeblikk og registrerer én gang.
const SYNC_DELAY_MS = 500;
const DRIVER_ID = 'safera-cloud';

// Navnene appen leter etter, i env.json, i appinnstillingene (med små bokstaver) og i lib/local-config.js.
const CONFIG_KEYS = [
  'WEBHOOK_DEVICE_ID', 'WEBHOOK_DEVICE_SECRET',
  'WEBHOOK_USER_ID', 'WEBHOOK_USER_SECRET',
  'SAFERA_SID', 'SAFERA_TOKEN',
];

class SaferaApp extends Homey.App {
  async onInit() {
    // Navnene logges, aldri verdiene. En tom env er da synlig med en gang.
    this.log('Env keys present:', Object.keys(this.homey.env || {}).join(', ') || '(none)');

    this.router = new EventRouter({
      clock: () => Date.now(),
      logger: { log: (...args) => this.log(...args), error: (...args) => this.error(...args) },
      dedupeEntries: this.homey.settings.get(SETTING_DEDUPE) || [],
      onDedupeChanged: () => this.scheduleDedupeSave(),
      onSessionsChanged: () => this.scheduleSync(),
    });

    this.webhooks = new WebhookManager({
      createWebhook: (id, secret, data) => this.homey.cloud.createWebhook(id, secret, data),
      onMessage: (slot, message) => {
        this.router.handleMessage(slot, message).catch((err) => this.error('Webhook handling failed:', err.message));
      },
      logger: { log: (...args) => this.log(...args), error: (...args) => this.error(...args) },
    });

    this.syncPending = false;
    this.loadConfig();
    this.registerFlowCards();
    await this.syncWebhooks();
  }

  async onUninit() {
    if (this.syncTimer) {
      this.homey.clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.dedupeTimer) {
      this.homey.clearTimeout(this.dedupeTimer);
      this.dedupeTimer = null;
      this.homey.settings.set(SETTING_DEDUPE, this.router.dedupe.toJSON());
    }
    await this.webhooks.stop();
  }

  // ------------------------------------------------------------- oppsett

  /**
   * Konfigurasjonen kommer fra env.json. På noen fastvarer leveres ikke env ved
   * `homey app run --remote`, så appinnstillingene og en lokal fil er reserver.
   */
  loadConfig() {
    const pick = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
    let local = {};
    try {
      local = require('./lib/local-config');
    } catch (err) {
      local = {};
    }
    const env = this.homey.env || {};
    const config = {};
    for (const key of CONFIG_KEYS) {
      config[key] = pick(env[key]) || pick(this.homey.settings.get(key.toLowerCase())) || pick(local[key]);
    }
    const pair = (id, secret) => (config[id] && config[secret] ? { id: config[id], secret: config[secret] } : null);
    this.webhooks.configure({
      device: pair('WEBHOOK_DEVICE_ID', 'WEBHOOK_DEVICE_SECRET'),
      user: pair('WEBHOOK_USER_ID', 'WEBHOOK_USER_SECRET'),
    });
    this.partner = validCredential(config.SAFERA_SID) && validCredential(config.SAFERA_TOKEN)
      ? { sid: config.SAFERA_SID, token: config.SAFERA_TOKEN }
      : null;
    const missing = CONFIG_KEYS.filter((key) => !config[key]);
    if (missing.length > 0) this.error('Missing configuration:', missing.join(', '));
  }

  /** Er appen satt opp slik at en bruker kan logge inn hos Safera og dele en enhet? */
  isReady() {
    return this.webhooks.isConfigured() && this.partner !== null;
  }

  /** @returns {?string} en feilkode, eller null når alt er i orden */
  getProblem() {
    if (!this.isReady()) return 'not_configured';
    return this.webhooks.getStatus().problem;
  }

  // ------------------------------------------------------------- webhook

  scheduleSync() {
    this.syncPending = true;
    if (this.syncTimer) return;
    this.syncTimer = this.homey.setTimeout(() => {
      this.syncTimer = null;
      this.syncWebhooks().catch((err) => this.error('Webhook sync failed:', err.message));
    }, SYNC_DELAY_MS);
  }

  /** Registrerer nøyaktig de serienumrene og engangskodene vi skal motta for akkurat nå. */
  async syncWebhooks() {
    this.syncPending = true;
    if (this.syncTimer) {
      this.homey.clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    this.webhooks.setKeys('device', this.router.pairedIds());
    this.webhooks.setKeys('user', this.router.activeRids());
    await this.webhooks.sync();
    // En ny endring kan ha kommet mens vi ventet. Da er vi ikke ferdige ennå.
    if (this.syncTimer) return;
    this.syncPending = false;
    await this.updateDevices();
  }

  async updateDevices() {
    let devices = [];
    try {
      devices = this.homey.drivers.getDriver(DRIVER_ID).getDevices();
    } catch (err) {
      return; // Driveren er ikke klar ennå. Enhetene oppdaterer seg selv når de starter.
    }
    for (const device of devices) {
      if (typeof device.updateAvailability === 'function') await device.updateAvailability();
    }
  }

  /**
   * @returns {'listening'|'pending'|'not_configured'|'registration_failed'}
   */
  listeningState(deviceId) {
    if (!this.webhooks.isConfigured()) return 'not_configured';
    if (this.webhooks.isRegisteredFor('device', deviceId)) return 'listening';
    if (this.syncPending) return 'pending';
    return 'registration_failed';
  }

  /** Leser konfigurasjonen på nytt og prøver å registrere. Brukes fra reparasjon. */
  async retry() {
    this.loadConfig();
    await this.syncWebhooks();
    return { ok: this.getProblem() === null, problem: this.getProblem() };
  }

  scheduleDedupeSave() {
    if (this.dedupeTimer) return;
    this.dedupeTimer = this.homey.setTimeout(() => {
      this.dedupeTimer = null;
      this.homey.settings.set(SETTING_DEDUPE, this.router.dedupe.toJSON());
    }, DEDUPE_SAVE_DELAY_MS);
  }

  // ------------------------------------------------------------- innlogging hos Safera

  /**
   * Åpner en økt og lager lenken til Saferas innloggings- og samtykkeside.
   * Homey må lytte etter engangskoden FØR brukeren sendes dit, ellers går Saferas svar tapt.
   * @returns {Promise<{rid: string, url: string}>}
   */
  async startActivation() {
    if (!this.isReady()) throw new Error('not_configured');
    const rid = this.router.openSession();
    try {
      await this.syncWebhooks();
      if (!this.webhooks.isRegisteredFor('user', rid)) throw new Error('webhook_failed');
      return { rid, url: buildActivationLink({ sid: this.partner.sid, token: this.partner.token, rid }) };
    } catch (err) {
      this.router.closeSession(rid);
      throw err;
    }
  }

  endActivation(rid) {
    if (rid) this.router.closeSession(rid);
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
module.exports.CONFIG_KEYS = CONFIG_KEYS;
