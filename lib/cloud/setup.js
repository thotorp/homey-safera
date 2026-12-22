'use strict';

// Alt som har med oppsettet mot Safera Cloud å gjøre: nøkler, adresser og aktiveringslenke.

const crypto = require('node:crypto');

const WEBHOOK_BASE = 'https://webhooks.athom.com/webhook/';
const ACTIVATION_URL = 'https://cloud.safera.com/advanced/partner_login.html';
const SAFERA_CLOUD_URL = 'https://cloud.safera.com/';
const REPO_URL = 'https://github.com/thotorp/homey-safera';
const PRIVACY_URL = `${REPO_URL}/blob/main/docs/privacy.md`;
const TERMS_URL = `${REPO_URL}/blob/main/docs/terms.md`;
// Safera-portalen setter lenken sammen uten koding, så adressen kan ikke inneholde ? eller &.
const REDIRECT_URL = `${REPO_URL}/blob/main/docs/activated.md`;

function generateKey() {
  return crypto.randomBytes(24).toString('base64url');
}

function generateRid() {
  return crypto.randomBytes(12).toString('hex');
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || b.length === 0) return false;
  const da = crypto.createHash('sha256').update(a).digest();
  const db = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(da, db);
}

/**
 * Holder gjeldende rutenøkkel og eventuelt en ny som venter på å bli bekreftet.
 * Den gamle nøkkelen gjelder helt til Safera faktisk har levert noe med den nye,
 * slik at et halvferdig bytte aldri kutter en forbindelse som virker.
 */
class KeyRing {
  constructor({ current = null, pending = null } = {}) {
    this.current = typeof current === 'string' && current ? current : generateKey();
    this.pending = typeof pending === 'string' && pending ? pending : null;
  }

  /** @returns {'current'|'pending'|null} */
  match(candidate) {
    if (safeEqual(candidate, this.current)) return 'current';
    if (this.pending && safeEqual(candidate, this.pending)) return 'pending';
    return null;
  }

  /** Lager en ny nøkkel som venter. Kalles flere ganger gir den samme nøkkel tilbake. */
  beginRotation() {
    if (!this.pending) this.pending = generateKey();
    return this.pending;
  }

  cancelRotation() {
    const had = this.pending !== null;
    this.pending = null;
    return had;
  }

  /** Den ventende nøkkelen er bevist i bruk. Den gamle slutter å gjelde. */
  promote() {
    if (!this.pending) return false;
    this.current = this.pending;
    this.pending = null;
    return true;
  }

  toJSON() {
    return { current: this.current, pending: this.pending };
  }
}

function buildWebhookUrls({ webhookId, homeyId, key }) {
  if (!webhookId || !homeyId || !key) return null;
  const base = `${WEBHOOK_BASE}${encodeURIComponent(webhookId)}?homey=${encodeURIComponent(homeyId)}&k=${encodeURIComponent(key)}`;
  return {
    event: `${base}&t=event`,
    daylog: `${base}&t=daylog`,
    user: `${base}&t=user`,
  };
}

const CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{6,100}$/;

/**
 * Aktiveringslenken er Saferas dokumenterte samtykkeflyt. SID og token kommer fra brukerens
 * egen API-tilkobling, brukes bare til å sette sammen lenken og lagres ikke.
 */
function buildActivationLink({ sid, token, rid }) {
  const cleanSid = typeof sid === 'string' ? sid.trim() : '';
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!CREDENTIAL_PATTERN.test(cleanSid)) throw new Error('invalid_sid');
  if (!CREDENTIAL_PATTERN.test(cleanToken)) throw new Error('invalid_token');
  // `redirect` og `rid` må stå ukodet: portalen leser dem og limer dem rett inn i neste adresse.
  return `${ACTIVATION_URL}?sid=${encodeURIComponent(cleanSid)}&token=${encodeURIComponent(cleanToken)}&redirect=${REDIRECT_URL}&rid=${rid}`;
}

/** Viser bare slutten av en identifikator: Sense_4DB009 blir ••••B009. */
function maskId(id) {
  if (typeof id !== 'string' || id.length === 0) return '';
  const tail = id.slice(-4);
  return `••••${id.length > 4 ? tail : ''}`;
}

/** Skjuler rutenøkkelen i en webhook-adresse før den vises i diagnostikk. */
function maskUrl(url) {
  if (typeof url !== 'string') return '';
  return url
    .replace(/([?&]k=)[^&]+/, '$1••••')
    .replace(/([?&]homey=)([^&]{0,4})[^&]*/, '$1$2••••')
    .replace(/(\/webhook\/)([^?]{0,4})[^?]*/, '$1$2••••');
}

module.exports = {
  WEBHOOK_BASE,
  ACTIVATION_URL,
  SAFERA_CLOUD_URL,
  REPO_URL,
  PRIVACY_URL,
  TERMS_URL,
  REDIRECT_URL,
  KeyRing,
  generateKey,
  generateRid,
  safeEqual,
  buildWebhookUrls,
  buildActivationLink,
  maskId,
  maskUrl,
};
