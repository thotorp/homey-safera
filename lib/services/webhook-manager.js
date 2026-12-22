'use strict';

// Holder Homeys webhook-registreringer i takt med det appen trenger akkurat nå.
//
// Homeys webhook-tjeneste sender en melding til denne Homeyen bare når verdien på webhookens
// nøkkelsti finnes i listen vi har registrert. Listen kan ikke endres på en registrering som
// lever, så hver endring er: meld av den gamle, registrer den nye. Det skjer i kø, én om gangen,
// slik at det aldri står to registreringer for samme webhook.

function sameKeys(a, b) {
  if (a.length !== b.length) return false;
  return a.every((key, index) => key === b[index]);
}

class WebhookSlot {
  constructor(name) {
    this.name = name;
    this.credentials = null;
    this.desired = [];
    this.registered = null;
    this.webhook = null;
    this.error = null;
  }
}

class WebhookManager {
  /**
   * @param {object} deps
   * @param {(id: string, secret: string, data: object) => Promise<{on: Function, unregister: Function}>} deps.createWebhook
   * @param {(slot: string, message: object) => void} deps.onMessage
   * @param {{log: Function, error: Function}} [deps.logger]
   */
  constructor({ createWebhook, onMessage, logger }) {
    this.createWebhook = createWebhook;
    this.onMessage = onMessage;
    this.logger = logger || { log() {}, error() {} };
    this.slots = { device: new WebhookSlot('device'), user: new WebhookSlot('user') };
    this.queue = Promise.resolve();
    this.stopped = false;
  }

  /** @param {{device: ?{id: string, secret: string}, user: ?{id: string, secret: string}}} credentials */
  configure(credentials) {
    this.slots.device.credentials = credentials.device || null;
    this.slots.user.credentials = credentials.user || null;
  }

  isConfigured() {
    return this.slots.device.credentials !== null && this.slots.user.credentials !== null;
  }

  /** Setter listen over nøkler vi vil motta for. Rekkefølgen har ingen betydning. */
  setKeys(slotName, keys) {
    const slot = this.slots[slotName];
    slot.desired = Array.from(new Set(keys.filter((key) => typeof key === 'string' && key.length > 0))).sort();
  }

  /** Bringer registreringene i takt med ønsket tilstand. Trygt å kalle så ofte man vil. */
  sync() {
    this.queue = this.queue.then(() => this.apply()).catch((err) => {
      this.logger.error('Webhook sync failed:', err.message);
    });
    return this.queue;
  }

  async apply() {
    for (const slot of Object.values(this.slots)) await this.applySlot(slot);
  }

  async applySlot(slot) {
    const wanted = this.stopped || !slot.credentials ? [] : slot.desired;
    if (slot.webhook && slot.registered && sameKeys(slot.registered, wanted)) return;

    if (slot.webhook) {
      const old = slot.webhook;
      slot.webhook = null;
      slot.registered = null;
      try {
        await old.unregister();
      } catch (err) {
        this.logger.error(`Could not unregister ${slot.name} webhook:`, err.message);
      }
    }

    if (!slot.credentials) {
      slot.error = 'not_configured';
      return;
    }
    slot.error = null;
    // Uten nøkler er det ingenting å lytte etter, og da registrerer vi heller ingenting.
    if (wanted.length === 0) return;

    try {
      const webhook = await this.createWebhook(slot.credentials.id, slot.credentials.secret, { $keys: wanted });
      webhook.on('message', (message) => this.onMessage(slot.name, message));
      slot.webhook = webhook;
      slot.registered = wanted.slice();
      this.logger.log(`Registered ${slot.name} webhook for ${wanted.length} key(s)`);
    } catch (err) {
      slot.error = 'registration_failed';
      this.logger.error(`Could not register ${slot.name} webhook:`, err.message);
    }
  }

  /** Melder av alt. Brukes når appen stopper. */
  async stop() {
    this.stopped = true;
    await this.sync();
  }

  /**
   * @returns {{configured: boolean, problem: ?string, device: object, user: object}}
   */
  getStatus() {
    const view = (slot) => ({
      registered: slot.webhook !== null,
      keys: slot.registered ? slot.registered.length : 0,
      wanted: slot.desired.length,
      error: slot.error,
    });
    const device = view(this.slots.device);
    const user = view(this.slots.user);
    let problem = null;
    if (!this.isConfigured()) problem = 'not_configured';
    else if (device.error || user.error) problem = device.error || user.error;
    return { configured: this.isConfigured(), problem, device, user };
  }

  /** Lytter vi faktisk etter denne nøkkelen akkurat nå? */
  isRegisteredFor(slotName, key) {
    const slot = this.slots[slotName];
    return Boolean(slot && slot.webhook && slot.registered && slot.registered.includes(key));
  }

  /** Er alt vi har bedt om, faktisk registrert? */
  isHealthy() {
    if (!this.isConfigured()) return false;
    return Object.values(this.slots).every((slot) => (
      slot.error === null && (slot.desired.length === 0 || (slot.registered !== null && sameKeys(slot.registered, slot.desired)))
    ));
  }
}

module.exports = { WebhookManager };
