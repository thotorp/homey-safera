'use strict';

const Homey = require('homey');
const { reviveState, applyEvent, applyDaylog } = require('../../lib/normalized/reducer');
const { selectCapabilities, toCapabilityValues, ALL_CAPABILITIES } = require('../../lib/normalized/capabilities');
const { QUALITY, ageMinutes } = require('../../lib/normalized/freshness');

const STORE_STATE = 'state';
const STORE_QUALITY = 'quality';
const REFRESH_INTERVAL_MS = 15 * 60 * 1000;

class SaferaDevice extends Homey.Device {
  async onInit() {
    this.deviceId = this.getData().id;
    this.state = reviveState(this.getStoreValue(STORE_STATE));
    this.lastQuality = this.getStoreValue(STORE_QUALITY) || null;

    // Denne appen er skrivebeskyttet. Ingen kapabilitet får en lytter, og skulle en gammel
    // versjon ha etterlatt noe annet enn det vi kjenner, fjernes det her.
    for (const capability of this.getCapabilities()) {
      if (!ALL_CAPABILITIES.includes(capability)) {
        await this.removeCapability(capability).catch((err) => this.error('removeCapability failed:', err.message));
      }
    }

    await this.ensureCapabilities();
    this.homey.app.router.registerDevice(this.deviceId, this);
    // Homey må be webhook-tjenesten om meldinger for akkurat dette serienummeret.
    this.homey.app.scheduleSync();
    await this.refresh({ startup: true });

    // Tiden går også når ingenting kommer inn: ferske data blir forsinket, og til slutt gamle.
    this.refreshTimer = this.homey.setInterval(() => {
      this.refresh().catch((err) => this.error('Refresh failed:', err.message));
    }, REFRESH_INTERVAL_MS);
  }

  async onUninit() {
    this.stop();
  }

  async onDeleted() {
    this.stop();
  }

  stop() {
    if (this.refreshTimer) {
      this.homey.clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    const { app } = this.homey;
    if (app.router) {
      app.router.unregisterDevice(this.deviceId, this);
      // Slutt å motta for et serienummer som ikke lenger finnes her.
      app.scheduleSync();
    }
  }

  // ------------------------------------------------------------- fra ruteren

  async onSaferaEvent(event) {
    const result = applyEvent(this.state, event);
    await this.commit(result);
  }

  async onSaferaDaylog(message) {
    const result = applyDaylog(this.state, message);
    await this.commit(result);
    if (result.newer) await this.ensureCapabilities();
    await this.refresh();
  }

  async onSaferaDeviceInfo() {
    // Navnet i Homey er brukerens eget. Vi endrer det ikke etter paringen.
  }

  async commit({ state, effects }) {
    this.state = state;
    await this.setStoreValue(STORE_STATE, state).catch((err) => this.error('Could not store state:', err.message));
    await this.refresh();
    for (const effect of effects) this.fire(effect.trigger, effect.tokens);
  }

  fire(triggerId, tokens = {}) {
    const clean = {};
    for (const [key, value] of Object.entries(tokens)) {
      if (value !== null && value !== undefined) clean[key] = value;
    }
    this.driver.triggerCard(triggerId, this, clean);
  }

  // ------------------------------------------------------------- til Homey

  /** Legger til kapabiliteter når døgnloggen har bevist at sensoren finnes. Fjerner aldri noe. */
  async ensureCapabilities() {
    for (const capability of selectCapabilities(this.state)) {
      if (!this.hasCapability(capability)) {
        await this.addCapability(capability).catch((err) => this.error(`addCapability ${capability} failed:`, err.message));
      }
    }
  }

  async refresh({ startup = false } = {}) {
    const now = Date.now();
    const values = toCapabilityValues(this.state, now, {
      locale: this.homey.i18n.getLanguage() === 'no' ? 'nb-NO' : 'en-GB',
      timeZone: this.homey.clock.getTimezone(),
    });
    for (const [capability, value] of Object.entries(values)) {
      if (!this.hasCapability(capability)) continue;
      if (this.getCapabilityValue(capability) === value) continue;
      await this.setCapabilityValue(capability, value).catch((err) => this.error(`set ${capability} failed:`, err.message));
    }

    await this.updateAvailability();

    const quality = values.safera_data_quality;
    if (quality !== this.lastQuality) {
      const previous = this.lastQuality;
      this.lastQuality = quality;
      await this.setStoreValue(STORE_QUALITY, quality).catch(() => {});
      // Ved oppstart sammenligner vi med det som var lagret. Første gang noensinne utløses ingenting.
      if (previous !== null || !startup) {
        const latest = this.state.daylog && this.state.daylog.latest;
        const tokens = { age: latest ? ageMinutes(latest.observedAt, now) : null };
        if (quality === QUALITY.STALE) this.fire('data_became_stale', tokens);
        else if (previous === QUALITY.STALE) this.fire('data_recovered', tokens);
      }
    }
  }

  /**
   * Utilgjengelig betyr at Homey ikke KAN motta noe. At Safera bare sender én gang i døgnet,
   * er ikke en feil, og gamle data vises som gamle i stedet.
   */
  async updateAvailability() {
    const listening = this.homey.app.listeningState(this.deviceId);
    // Mens registreringen pågår vet vi ikke svaret ennå. Da lar vi enheten stå som den er.
    if (listening === 'pending') return;
    if (listening === 'listening') {
      if (!this.getAvailable()) await this.setAvailable().catch(() => {});
    } else {
      const key = listening === 'not_configured' ? 'errors.not_configured' : 'errors.webhook_failed';
      await this.setUnavailable(this.homey.__(key)).catch(() => {});
    }
  }
}

module.exports = SaferaDevice;
