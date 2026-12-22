'use strict';

const Homey = require('homey');
const { buildActivationLink, generateRid, maskId, maskUrl } = require('../../lib/cloud/setup');
const { buildDiagnostics } = require('../../lib/services/diagnostics');
const { dataQuality, isLinkHealthy } = require('../../lib/normalized/capabilities');

const TRIGGERS = [
  'cooking_alarm_raised',
  'cooking_alarm_cleared',
  'cooking_started',
  'cooking_ended',
  'device_error_received',
  'device_error_cleared',
  'battery_warning_received',
  'sensor_batch_received',
  'data_became_stale',
  'data_recovered',
  'safera_event_received',
];

class SaferaDriver extends Homey.Driver {
  async onInit() {
    this.triggers = new Map();
    for (const id of TRIGGERS) this.triggers.set(id, this.homey.flow.getDeviceTriggerCard(id));
  }

  triggerCard(id, device, tokens) {
    const card = this.triggers.get(id);
    if (!card) return;
    card.trigger(device, tokens).catch((err) => this.error(`Trigger ${id} failed:`, err.message));
  }

  /** Oversetter interne feilkoder til tekst brukeren kan gjøre noe med. */
  userError(code) {
    const key = `errors.${code}`;
    const text = this.homey.__(key);
    return new Error(text && text !== key ? text : this.homey.__('errors.unexpected'));
  }

  activationLink({ sid, token }) {
    const rid = generateRid();
    let url;
    try {
      url = buildActivationLink({ sid, token, rid });
    } catch (err) {
      throw this.userError(err.message === 'invalid_sid' || err.message === 'invalid_token' ? err.message : 'unexpected');
    }
    this.homey.app.router.expectRid(rid);
    // SID og token brukes bare til lenken. De lagres ikke og logges ikke.
    return { url };
  }

  // ------------------------------------------------------------- paring

  async onPair(session) {
    const { app } = this.homey;
    const seen = { lastAt: null, lastType: null, userInfoAt: null, ridMatched: false };
    const unsubscribe = app.router.subscribe((summary) => {
      seen.lastAt = summary.at;
      seen.lastType = summary.type;
      if (summary.type === 'user') {
        seen.userInfoAt = summary.at;
        seen.ridMatched = seen.ridMatched || Boolean(summary.ridMatched);
      }
    });

    session.setHandler('get_setup', async () => app.getSetupInfo());
    session.setHandler('retry_webhook', async () => {
      await app.registerWebhook();
      return app.getSetupInfo();
    });
    session.setHandler('activation_link', async (data) => this.activationLink(data || {}));
    session.setHandler('get_status', async () => {
      const stats = app.router.getStats();
      return {
        messageAt: seen.lastAt,
        messageType: seen.lastType,
        userInfoAt: seen.userInfoAt,
        ridMatched: seen.ridMatched,
        discovered: stats.discoveredDevices,
        lastRejectedCategory: stats.lastRejectedCategory,
        lastRejectedAt: stats.lastRejectedAt,
      };
    });
    // Må registreres uttrykkelig når paringen starter i en egen visning.
    session.setHandler('list_devices', async () => {
      const devices = app.router.listDiscovered().map((found) => ({
        name: found.name || `Safera ${maskId(found.id)}`,
        data: { id: found.id },
      }));
      if (devices.length === 0) throw this.userError('no_devices_found');
      return devices;
    });
    session.setHandler('disconnect', async () => unsubscribe());
  }

  // ------------------------------------------------------------- reparasjon

  async onRepair(session, device) {
    const { app } = this.homey;
    const deviceId = device.getData().id;
    // Alt her er midlertidig og hører til denne ene reparasjonsøkten.
    const seen = { ownAt: null, ownType: null, ownTest: false, otherAt: null, userInfoAt: null };
    let rotationStartedHere = false;

    const unsubscribe = app.router.subscribe((summary) => {
      if (summary.type === 'user') {
        seen.userInfoAt = summary.at;
      } else if (summary.deviceId === deviceId) {
        seen.ownAt = summary.at;
        seen.ownType = summary.type;
        seen.ownTest = Boolean(summary.test);
      } else {
        // Riktig nøkkel, men en annen enhet. Det beviser ikke at DENNE enheten virker.
        seen.otherAt = summary.at;
      }
    });

    session.setHandler('get_overview', async () => {
      const now = Date.now();
      const { state } = device;
      const latest = state.daylog && state.daylog.latest;
      const stats = app.router.getStats();
      return {
        name: device.getName(),
        id: maskId(deviceId),
        webhookRegistered: app.isWebhookRegistered(),
        problem: app.webhookError,
        linkHealthy: isLinkHealthy(state, now),
        lastReceivedAt: state.lastReceivedAt,
        lastEventAt: state.lastEvent ? state.lastEvent.observedAt : null,
        lastEventName: state.lastEvent ? state.lastEvent.name : null,
        lastSampleAt: latest ? latest.observedAt : null,
        quality: dataQuality(state, now),
        airQuality: Boolean(state.daylog && state.daylog.hasAirQuality),
        powerUnit: state.daylog ? Boolean(state.daylog.pcuPaired) : null,
        lastRejectedCategory: stats.lastRejectedCategory,
        lastRejectedAt: stats.lastRejectedAt,
        rotationPending: app.keys.pending !== null,
        now,
      };
    });

    session.setHandler('get_status', async () => ({ ...seen, rotationPending: app.keys.pending !== null, now: Date.now() }));

    session.setHandler('get_setup', async ({ pending } = {}) => {
      const info = app.getSetupInfo({ pending: Boolean(pending) });
      return { ...info, masked: info.urls ? { event: maskUrl(info.urls.event) } : null };
    });

    session.setHandler('retry_webhook', async () => {
      const ok = await app.registerWebhook();
      for (const other of this.getDevices()) await other.updateAvailability();
      return { ok, problem: app.webhookError };
    });

    session.setHandler('activation_link', async (data) => this.activationLink(data || {}));

    // Ny nøkkel lages ved siden av den gamle. Den gamle virker til Safera har levert med den nye.
    session.setHandler('begin_rotation', async () => {
      if (app.keys.pending === null) rotationStartedHere = true;
      return app.beginKeyRotation();
    });
    session.setHandler('cancel_rotation', async () => {
      app.cancelKeyRotation();
      rotationStartedHere = false;
      return true;
    });

    session.setHandler('get_diagnostics', async () => JSON.stringify(buildDiagnostics({
      appVersion: this.homey.manifest.version,
      webhookRegistered: app.isWebhookRegistered(),
      keyRotationPending: app.keys.pending !== null,
      stats: app.router.getStats(),
      deviceId,
      state: device.state,
      now: Date.now(),
    }), null, 2));

    session.setHandler('disconnect', async () => {
      unsubscribe();
      // Et nøkkelbytte som ble startet her og aldri bekreftet, blir stående som ventende.
      // Den gamle nøkkelen gjelder fortsatt, så ingenting er ødelagt.
      if (rotationStartedHere) this.log('Repair closed with a key rotation still pending');
    });
  }
}

module.exports = SaferaDriver;
module.exports.TRIGGERS = TRIGGERS;
