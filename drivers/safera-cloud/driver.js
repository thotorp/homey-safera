'use strict';

const Homey = require('homey');
const { maskId } = require('../../lib/cloud/setup');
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

  /**
   * Felles for paring og reparasjon: én innlogging hos Safera om gangen per økt.
   * Starter man på nytt, lukkes den forrige, slik at gamle engangskoder ikke blir liggende.
   */
  createSignIn() {
    const { app } = this.homey;
    let rid = null;
    return {
      start: async () => {
        app.endActivation(rid);
        rid = null;
        let result;
        try {
          result = await app.startActivation();
        } catch (err) {
          // Samme feil, men teksten kan ikke vise til Reparer: under paring finnes det ingen enhet ennå.
          if (err.message === 'webhook_failed') throw this.userError('sign_in_failed');
          // Mangler bare Safera-tilkoblingen, er det veiledningen som hjelper, ikke utvikleren.
          if (err.message === 'not_configured' && app.getProblem() === 'needs_connection') throw this.userError('needs_connection');
          throw this.userError(err.message);
        }
        rid = result.rid;
        return { url: result.url };
      },
      /** @returns {{state: 'idle'|'waiting'|'listed'|'confirmed'|'expired', devices: Array}} */
      status: () => {
        if (rid === null) return { state: 'idle', devices: [] };
        const session = app.router.getSession(rid);
        if (!session) return { state: 'expired', devices: [] };
        if (session.lastAt === null) return { state: 'waiting', devices: [] };
        return { state: session.confirmed ? 'confirmed' : 'listed', devices: session.devices };
      },
      close: () => {
        app.endActivation(rid);
        rid = null;
      },
    };
  }

  // ------------------------------------------------------------- paring

  async onPair(session) {
    const { app } = this.homey;
    const signIn = this.createSignIn();

    const setup = () => ({ ready: app.isReady(), problem: app.getProblem(), connection: app.getConnectionSetup() });
    session.setHandler('get_setup', async () => setup());
    session.setHandler('retry', async () => {
      await app.retry();
      return setup();
    });
    // Brukeren har opprettet Safera-tilkoblingen selv og limer inn de to kodene fra den.
    session.setHandler('save_connection', async (data) => {
      try {
        app.saveConnection(data || {});
      } catch (err) {
        throw this.userError(err.message);
      }
      return setup();
    });
    session.setHandler('start_sign_in', async () => signIn.start());
    session.setHandler('get_status', async () => {
      const status = signIn.status();
      const offered = status.state === 'confirmed' ? status.devices.filter((device) => !device.paired && app.isConfirmed(device.id)) : [];
      return {
        state: status.state,
        available: offered.length,
        total: status.devices.length,
        // Homey lytter etter et begrenset antall komfyrvakter. Er det fullt, sier vi det rett ut.
        full: status.state === 'confirmed' && status.devices.some((device) => !device.paired && !app.isConfirmed(device.id)),
      };
    });
    // Må registreres uttrykkelig når paringen starter i en egen visning.
    session.setHandler('list_devices', async () => {
      const status = signIn.status();
      // Bare enheter Safera har BEKREFTET delt i denne innloggingen. En ren opplisting av kontoen
      // er ikke nok, og ingen id-er tastes inn eller gjettes.
      if (status.state !== 'confirmed') throw this.userError('no_devices_found');
      const devices = status.devices
        .filter((device) => !device.paired && app.isConfirmed(device.id))
        .map((device) => ({ name: device.name || `Safera ${maskId(device.id)}`, data: { id: device.id } }));
      if (devices.length === 0) throw this.userError('no_devices_found');
      return devices;
    });
    session.setHandler('disconnect', async () => signIn.close());
  }

  // ------------------------------------------------------------- reparasjon

  async onRepair(session, device) {
    const { app } = this.homey;
    const deviceId = device.getData().id;
    // Alt her er midlertidig og hører til denne ene reparasjonsøkten.
    const seen = { ownAt: null, ownType: null, ownTest: false, otherAt: null };
    const signIn = this.createSignIn();

    const unsubscribe = app.router.subscribe((summary) => {
      if (summary.type === 'user') return;
      if (summary.deviceId === deviceId) {
        seen.ownAt = summary.at;
        seen.ownType = summary.type;
        seen.ownTest = Boolean(summary.test);
      } else {
        // En annen komfyrvakt på samme Homey. Det beviser ikke at DENNE virker.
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
        listening: app.listeningState(deviceId),
        linkHealthy: isLinkHealthy(state, now),
        lastReceivedAt: state.lastReceivedAt,
        lastEventAt: state.lastEvent ? state.lastEvent.observedAt : null,
        lastEventName: state.lastEvent ? state.lastEvent.name : null,
        lastEventCode: state.lastEvent ? state.lastEvent.code : null,
        lastSampleAt: latest ? latest.observedAt : null,
        quality: dataQuality(state, now),
        lastRejectedCategory: stats.lastRejectedCategory,
        lastRejectedAt: stats.lastRejectedAt,
        // Er Safera-tilkoblingen satt opp av brukeren selv, kan en feil kode rettes fra paringen.
        connectionEditable: app.getConnectionSetup().editable,
        now,
      };
    });

    session.setHandler('get_status', async () => {
      const status = signIn.status();
      return {
        ...seen,
        signIn: status.state,
        // Delingen gjelder bare som reparert når DENNE enheten er med. En annen komfyrvakt teller ikke.
        // Og Homey må faktisk ha tatt den imot: er det fullt, hjelper ikke Saferas bekreftelse.
        includesThisDevice: status.devices.some((entry) => entry.id === deviceId) && app.isConfirmed(deviceId),
        now: Date.now(),
      };
    });

    session.setHandler('retry', async () => app.retry());
    session.setHandler('start_sign_in', async () => signIn.start());

    // Setter Homeys egen oppfatning tilbake til «ukjent». Komfyrvakten får ingen beskjed om noe.
    session.setHandler('forget_state', async () => {
      await device.forgetState();
      return true;
    });

    session.setHandler('get_diagnostics', async () => JSON.stringify(buildDiagnostics({
      appVersion: this.homey.manifest.version,
      ready: app.isReady(),
      webhooks: app.webhooks.getStatus(),
      listening: app.listeningState(deviceId),
      stats: app.router.getStats(),
      deviceId,
      state: device.state,
      now: Date.now(),
    }), null, 2));

    session.setHandler('disconnect', async () => {
      unsubscribe();
      signIn.close();
    });
  }
}

module.exports = SaferaDriver;
module.exports.TRIGGERS = TRIGGERS;
