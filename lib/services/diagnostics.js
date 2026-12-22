'use strict';

// Bygger en diagnostikk som trygt kan kopieres inn i en feilrapport.
// Ingen fulle serienumre, ingen nøkler, ingen måleverdier.

const { maskId } = require('../cloud/setup');
const { ageMinutes } = require('../normalized/freshness');
const { dataQuality, isLinkHealthy, resolveAlarm, resolveCooking } = require('../normalized/capabilities');

function iso(time) {
  return typeof time === 'number' && time > 0 ? new Date(time).toISOString() : null;
}

/**
 * @param {object} input
 * @param {string} input.appVersion
 * @param {boolean} input.ready er appen konfigurert
 * @param {object} input.webhooks fra WebhookManager.getStatus()
 * @param {string} [input.listening] fra app.listeningState()
 * @param {object} input.stats fra EventRouter.getStats()
 * @param {string} [input.deviceId]
 * @param {object} [input.state] enhetens tilstand
 * @param {number} input.now
 */
function buildDiagnostics({ appVersion, ready, webhooks, listening, stats, deviceId, state, now }) {
  const report = {
    app: appVersion,
    generatedAt: iso(now),
    transport: 'push (Safera Cloud API connection via Homey webhook)',
    configured: Boolean(ready),
    webhooks,
    listeningForThisDevice: listening || null,
    messages: {
      accepted: stats.accepted,
      lastAcceptedAt: iso(stats.lastAcceptedAt),
      lastAcceptedType: stats.lastAcceptedType,
      lastUserInfoAt: iso(stats.lastUserInfoAt),
      rejected: stats.rejected,
      lastRejectedAt: iso(stats.lastRejectedAt),
      lastRejectedCategory: stats.lastRejectedCategory,
      // Bare feltnavn og typer fra siste melding. Ingen verdier.
      lastShapes: stats.shapes,
    },
    pairedDevices: stats.pairedDevices,
  };
  if (deviceId && state) {
    const latest = state.daylog && state.daylog.latest;
    report.device = {
      id: maskId(deviceId),
      linkHealthy: isLinkHealthy(state, now),
      lastReceivedAt: iso(state.lastReceivedAt),
      lastEvent: state.lastEvent
        ? { name: state.lastEvent.name, observedAt: iso(state.lastEvent.observedAt), receivedAt: iso(state.lastEvent.receivedAt) }
        : null,
      lastDaylog: state.daylog
        ? { endAt: iso(state.daylog.endAt), receivedAt: iso(state.daylog.receivedAt), slots: state.daylog.slotCount }
        : null,
      sampleAgeMinutes: latest ? ageMinutes(latest.observedAt, now) : null,
      dataQuality: dataQuality(state, now),
      alarm: resolveAlarm(state.alarm, state, now),
      alarmBasis: state.alarm.basis,
      cooking: resolveCooking(state, now),
      airQualitySensors: Boolean(state.daylog && state.daylog.hasAirQuality),
      powerUnitPaired: state.daylog ? Boolean(state.daylog.pcuPaired) : null,
      eventTimeBasis: state.timeBasis,
      // Hvor mange hendelser som talte for hver tolkning av tidsstemplene.
      eventTimeEvidence: state.evidence,
    };
  }
  return report;
}

module.exports = { buildDiagnostics };
