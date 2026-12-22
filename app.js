'use strict';

const Homey = require('homey');
const { EventRouter, SESSION_TTL_MS } = require('./lib/services/event-router');
const { WebhookManager } = require('./lib/services/webhook-manager');
const {
  buildActivationLink, buildPartnerUrls, validCredential, looksLikeToken, MAX_DEVICES,
  PRIVACY_URL, TERMS_URL, SAFERA_CLOUD_URL, SAFERA_GUIDE_URL, CONNECTION_NAME,
} = require('./lib/cloud/setup');
const { validDeviceId } = require('./lib/cloud/push');
const { resolveAlarm, resolveCooking, resolveBattery } = require('./lib/normalized/capabilities');
const { isFresherThan, MINUTE, HOUR } = require('./lib/normalized/freshness');

const SETTING_DEDUPE = 'dedupe';
const SETTING_CONFIRMED = 'confirmed';
// En bekreftet deling som aldri ble til en enhet i Homey, ryddes bort etter så lang tid.
const UNPAIRED_CONFIRMATION_TTL_MS = 60 * 60 * 1000;
// En registrering som feiler, prøves igjen med økende ventetid.
// Så lenge etter oppstart har alle enheter rukket å melde seg. Først da kan vi se hvilke som mangler.
const RECONCILE_DELAY_MS = 10 * 60 * 1000;
const RETRY_FIRST_MS = 30 * 1000;
const RETRY_MAX_MS = 15 * 60 * 1000;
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
      onShareConfirmed: (ids) => this.confirmShare(ids),
      isAllowed: (deviceId) => this.isConfirmed(deviceId),
    });

    // Serienumrene Safera har bekreftet delt med akkurat denne Homeyen, med tidspunkt.
    // Bare disse lytter vi etter. Et serienummer som bare er tastet inn eller gjettet, kommer aldri hit.
    const savedConfirmed = this.homey.settings.get(SETTING_CONFIRMED);
    this.confirmed = new Map();
    if (savedConfirmed && typeof savedConfirmed === 'object') {
      for (const [id, entry] of Object.entries(savedConfirmed)) {
        if (this.confirmed.size >= MAX_DEVICES) break;
        if (!validDeviceId(id) || !entry || typeof entry.at !== 'number') continue;
        this.confirmed.set(id, { at: entry.at, paired: entry.paired === true });
      }
    }

    this.webhooks = new WebhookManager({
      createWebhook: (id, secret, data) => this.homey.cloud.createWebhook(id, secret, data),
      onMessage: (slot, message) => {
        this.router.handleMessage(slot, message).catch((err) => this.error('Webhook handling failed:', err.message));
      },
      logger: { log: (...args) => this.log(...args), error: (...args) => this.error(...args) },
    });

    this.syncPending = false;
    this.syncGeneration = 0;
    this.retryCount = 0;
    this.timers = new Set();
    this.loadConfig();
    this.registerFlowCards();
    await this.syncWebhooks();
    this.later(RECONCILE_DELAY_MS, () => this.reconcileConfirmed());
  }

  async onUninit() {
    if (this.syncTimer) {
      this.homey.clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    for (const timer of this.timers) this.homey.clearTimeout(timer);
    this.timers.clear();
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
    const settings = {};
    for (const key of CONFIG_KEYS) settings[key] = this.homey.settings.get(key.toLowerCase());
    const config = {};
    for (const key of CONFIG_KEYS) {
      config[key] = pick(env[key]) || pick(settings[key]) || pick(local[key]);
    }
    // Safera-tilkoblingen er to verdier som hører sammen. De tas alltid fra SAMME kilde, ellers
    // kunne en halv verdi fra bygget blande seg med det brukeren selv har lagt inn.
    const partnerFrom = (source) => (validCredential(source.SAFERA_SID) && validCredential(source.SAFERA_TOKEN)
      ? { sid: source.SAFERA_SID.trim(), token: source.SAFERA_TOKEN.trim() }
      : null);
    const builtIn = partnerFrom(env) || partnerFrom(local);
    const pair = (id, secret) => (config[id] && config[secret] ? { id: config[id], secret: config[secret] } : null);
    this.webhooks.configure({
      device: pair('WEBHOOK_DEVICE_ID', 'WEBHOOK_DEVICE_SECRET'),
      user: pair('WEBHOOK_USER_ID', 'WEBHOOK_USER_SECRET'),
    });
    // Følger en gyldig Safera-tilkobling med appen (env.json eller den lokale fila), er den felles
    // for alle og kan ikke endres herfra. Ellers settes den opp av brukeren selv, i paringen.
    this.partner = builtIn || partnerFrom(settings);
    this.partnerEditable = builtIn === null;
    if (this.partner) {
      config.SAFERA_SID = this.partner.sid;
      config.SAFERA_TOKEN = this.partner.token;
    }
    const missing = CONFIG_KEYS.filter((key) => !config[key]);
    if (missing.length > 0) this.error('Missing configuration:', missing.join(', '));
  }

  /** Er appen satt opp slik at en bruker kan logge inn hos Safera og dele en enhet? */
  isReady() {
    return this.webhooks.isConfigured() && this.partner !== null;
  }

  /** @returns {?string} en feilkode, eller null når alt er i orden */
  getProblem() {
    if (!this.webhooks.isConfigured()) return 'not_configured';
    // Appen kan motta, men vet ikke hvilken Safera-tilkobling den hører til. Det kan brukeren ordne.
    if (this.partner === null) return this.partnerEditable ? 'needs_connection' : 'not_configured';
    return this.webhooks.getStatus().problem;
  }

  /**
   * Det veiledningen i paringen trenger for å sette opp Safera-tilkoblingen. Adressene er de
   * samme for alle og inneholder ingen hemmelighet. Kodene (SID og token) gis aldri ut igjen.
   */
  getConnectionSetup() {
    const editable = this.partnerEditable && this.webhooks.isConfigured();
    const setup = { editable, configured: this.partner !== null };
    if (!editable) return setup;
    return {
      ...setup,
      name: CONNECTION_NAME,
      urls: buildPartnerUrls({
        deviceWebhookId: this.webhooks.slots.device.credentials.id,
        userWebhookId: this.webhooks.slots.user.credentials.id,
      }),
      privacyUrl: PRIVACY_URL,
      termsUrl: TERMS_URL,
      saferaUrl: SAFERA_CLOUD_URL,
      guideUrl: SAFERA_GUIDE_URL,
    };
  }

  /**
   * Lagrer kodene til Safera-tilkoblingen brukeren selv har opprettet. De ligger i appens
   * innstillinger på denne Homeyen. De er ikke brukerens passord, og de gir ikke tilgang til
   * noens data: de forteller bare Safera hvilken tjeneste brukeren samtykker til.
   */
  saveConnection({ sid, token } = {}) {
    if (!this.partnerEditable || !this.webhooks.isConfigured()) throw new Error('not_configured');
    if (!validCredential(sid)) throw new Error('invalid_sid');
    if (!validCredential(token)) throw new Error('invalid_token');
    // De to kodene ser ulike ut. Ligger token-formen i SID-feltet og ikke i token-feltet, er de byttet om.
    if (looksLikeToken(sid) && !looksLikeToken(token)) throw new Error('codes_swapped');
    this.homey.settings.set('safera_sid', sid.trim());
    this.homey.settings.set('safera_token', token.trim());
    this.loadConfig();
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

  /** Kjører `fn` én gang etter `delay`, og sørger for at tidsuret ryddes når appen stopper. */
  later(delay, fn) {
    const timer = this.homey.setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, delay);
    this.timers.add(timer);
    return timer;
  }

  /** Registrerer nøyaktig de serienumrene og engangskodene vi skal motta for akkurat nå. */
  async syncWebhooks() {
    this.syncPending = true;
    this.syncGeneration += 1;
    const generation = this.syncGeneration;
    if (this.syncTimer) {
      this.homey.clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    this.pruneConfirmed();
    this.webhooks.setKeys('device', this.router.pairedIds().filter((id) => this.isConfirmed(id)));
    this.webhooks.setKeys('user', this.router.activeRids());
    await this.webhooks.sync();
    // En nyere synkronisering er startet eller venter. Da er det den som avgjør når vi er ferdige.
    if (generation !== this.syncGeneration || this.syncTimer) return;
    this.syncPending = false;
    this.scheduleRetryIfNeeded();
    await this.updateDevices();
  }

  /**
   * Homeys webhook-tjeneste kan være utilgjengelig et øyeblikk, for eksempel rett etter omstart.
   * Uten nye forsøk ville komfyrvakten stått uten varsling til noen åpnet Reparer.
   */
  scheduleRetryIfNeeded() {
    if (this.webhooks.getStatus().problem !== 'registration_failed') {
      this.retryCount = 0;
      return;
    }
    if (this.retryTimer) return;
    const delay = Math.min(RETRY_FIRST_MS * (2 ** this.retryCount), RETRY_MAX_MS);
    this.retryCount += 1;
    this.retryTimer = this.later(delay, () => {
      this.retryTimer = null;
      this.syncWebhooks().catch((err) => this.error('Webhook retry failed:', err.message));
    });
  }

  // ------------------------------------------------------------- bekreftede delinger

  isConfirmed(deviceId) {
    return this.confirmed.has(deviceId);
  }

  /** Safera har bekreftet at disse serienumrene er delt, i en innlogging startet fra denne Homeyen. */
  confirmShare(ids) {
    const now = Date.now();
    let changed = false;
    for (const id of ids) {
      if (!validDeviceId(id)) continue;
      const existing = this.confirmed.get(id);
      if (existing) {
        existing.at = now;
        changed = true;
        continue;
      }
      // Er det fullt, må en bekreftelse som aldri ble til en enhet vike. En som er i bruk, røres ikke.
      if (this.confirmed.size >= MAX_DEVICES && !this.evictUnpaired()) continue;
      // En enhet som alt finnes i Homey og bekreftes på nytt (reparasjon), er i bruk fra første stund.
      this.confirmed.set(id, { at: now, paired: this.router.pairedIds().includes(id) });
      changed = true;
    }
    if (!changed) return;
    this.saveConfirmed();
    this.scheduleSync();
  }

  /** Fjerner den eldste bekreftelsen som ikke hører til en enhet. Gir false når alle er i bruk. */
  evictUnpaired() {
    let oldest = null;
    for (const [id, entry] of this.confirmed) {
      if (!entry.paired && (oldest === null || entry.at < this.confirmed.get(oldest).at)) oldest = id;
    }
    if (oldest === null) return false;
    this.confirmed.delete(oldest);
    return true;
  }

  /**
   * En enhet med dette serienummeret finnes i Homey. Fra nå av er bekreftelsen varig: den skal
   * overleve omstarter og ryddes bare bort når enheten slettes.
   */
  markPaired(deviceId) {
    const entry = this.confirmed.get(deviceId);
    if (!entry || entry.paired) return;
    entry.paired = true;
    this.saveConfirmed();
  }

  /**
   * En enhet kan være slettet mens appen ikke kjørte. Da fikk vi aldri beskjed, og bekreftelsen
   * ville beholdt plassen sin for alltid. Dette kjøres en god stund etter oppstart, når alle
   * enheter som finnes har meldt seg: en bekreftelse merket «i bruk» uten en enhet regnes fra nå
   * som ubrukt, og ryddes bort på vanlig måte om den ikke tas i bruk igjen innen en time.
   */
  reconcileConfirmed() {
    const paired = new Set(this.router.pairedIds());
    const now = Date.now();
    let changed = false;
    for (const [id, entry] of this.confirmed) {
      if (entry.paired && !paired.has(id)) {
        entry.paired = false;
        entry.at = now;
        changed = true;
      }
    }
    if (changed) this.saveConfirmed();
  }

  /** Enheten er slettet i Homey. Da skal vi heller ikke lytte etter den lenger. */
  forgetDevice(deviceId) {
    if (this.confirmed.delete(deviceId)) this.saveConfirmed();
    this.scheduleSync();
  }

  /**
   * Rydder bort bekreftelser som aldri ble til en enhet. Merket `paired` er lagret, så dette
   * avhenger ikke av hvilke enheter som tilfeldigvis har rukket å starte når det kjøres.
   */
  pruneConfirmed() {
    const now = Date.now();
    let changed = false;
    for (const [id, entry] of this.confirmed) {
      if (!entry.paired && now - entry.at > UNPAIRED_CONFIRMATION_TTL_MS) {
        this.confirmed.delete(id);
        changed = true;
      }
    }
    if (changed) this.saveConfirmed();
  }

  saveConfirmed() {
    this.homey.settings.set(SETTING_CONFIRMED, Object.fromEntries(this.confirmed));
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
   * @returns {'listening'|'pending'|'not_configured'|'not_confirmed'|'registration_failed'}
   */
  listeningState(deviceId) {
    if (!this.webhooks.isConfigured()) return 'not_configured';
    if (!this.isConfirmed(deviceId)) return 'not_confirmed';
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
      // Koden lever i en halvtime. Etterpå skal Homey heller ikke lytte etter den.
      this.later(SESSION_TTL_MS + 1000, () => this.router.pruneSessions(Date.now()));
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
