'use strict';

const Homey = require('homey');
const { reviveState, applyEvent, applyDaylog, forgetAspects } = require('../../lib/normalized/reducer');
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
    // Alt som endrer tilstanden går i kø, én om gangen. To meldinger tett på hverandre
    // ville ellers flette seg i hverandre og la den eldste skrive over den nyeste.
    this.work = Promise.resolve();

    // Denne appen er skrivebeskyttet. Ingen kapabilitet får en lytter, og skulle en gammel
    // versjon ha etterlatt noe annet enn det vi kjenner, fjernes det her.
    for (const capability of this.getCapabilities()) {
      if (!ALL_CAPABILITIES.includes(capability)) {
        await this.removeCapability(capability).catch((err) => this.error('removeCapability failed:', err.message));
      }
    }

    await this.ensureCapabilities();
    this.homey.app.router.registerDevice(this.deviceId, this);
    // Enheten finnes. Bekreftelsen fra Safera er dermed i bruk og skal ikke ryddes bort.
    this.homey.app.markPaired(this.deviceId);
    // Homey må be webhook-tjenesten om meldinger for akkurat dette serienummeret.
    this.homey.app.scheduleSync();
    await this.enqueue(() => this.refresh({ startup: true }));

    // Tiden går også når ingenting kommer inn: ferske data blir forsinket, og til slutt gamle.
    this.refreshTimer = this.homey.setInterval(() => {
      this.enqueue(() => this.refresh());
    }, REFRESH_INTERVAL_MS);
  }

  /** Legger arbeid i enhetens kø. En feil i ett steg stopper ikke de neste. */
  enqueue(task) {
    const run = this.work.then(task);
    this.work = run.catch((err) => this.error('Device task failed:', err.message));
    return run;
  }

  async onUninit() {
    this.stop();
  }

  async onDeleted() {
    this.stop();
    // Slettet for godt: Homey skal ikke lenger be om meldinger for dette serienummeret.
    if (this.homey.app.forgetDevice) this.homey.app.forgetDevice(this.deviceId);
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

  onSaferaEvent(event) {
    return this.enqueue(() => this.commit(applyEvent(this.state, event)));
  }

  onSaferaDaylog(message) {
    return this.enqueue(() => this.commit(applyDaylog(this.state, message)));
  }

  /**
   * Fra reparasjon: glem det appen tror om alarm, matlaging, feil og batteri. Alt blir «ukjent»
   * til Safera melder noe nytt. Målinger og historikk røres ikke, og komfyrvakten får ingen beskjed.
   */
  forgetState() {
    return this.enqueue(() => this.commit({ state: forgetAspects(this.state, Date.now()), effects: [] }));
  }

  async commit({ state, effects }) {
    this.state = state;
    await this.setStoreValue(STORE_STATE, state).catch((err) => this.error('Could not store state:', err.message));
    // Nye kapabiliteter må finnes før verdiene skrives, ellers vises første verdi aldri.
    await this.ensureCapabilities();
    await this.refresh();
    for (const effect of effects) this.fire(effect.trigger, effect.tokens);
  }

  fire(triggerId, tokens = {}) {
    this.driver.triggerCard(triggerId, this, tokens);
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
        const age = latest ? ageMinutes(latest.observedAt, now) : null;
        // Kortene lover en alder. Uten en måling finnes det ingen, og da er det heller ingenting å melde.
        if (age !== null) {
          if (quality === QUALITY.STALE) this.fire('data_became_stale', { age });
          else if (previous === QUALITY.STALE) this.fire('data_recovered', { age });
        }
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
      const keys = { not_configured: 'errors.not_configured', not_confirmed: 'errors.not_confirmed' };
      await this.setUnavailable(this.homey.__(keys[listening] || 'errors.webhook_failed')).catch(() => {});
    }
  }
}

module.exports = SaferaDevice;
