'use strict';

// Alt som har med oppsettet mot Safera Cloud å gjøre: aktiveringslenke, adresser og maskering.
//
// Appen bruker ÉN felles API-tilkobling i Safera Cloud, eid av appens utvikler. Brukeren
// logger inn hos Safera og huker av komfyrvakten sin. Safera sender deretter til to faste
// adresser hos Homeys webhook-tjeneste, som ruter hver melding til riktig Homey:
//   hendelser og døgnlogger rutes på enhetens serienummer (body.data.id)
//   brukerinfo rutes på en engangskode vi selv lager (body.data.rid)

const crypto = require('node:crypto');

const WEBHOOK_BASE = 'https://webhooks.athom.com/webhook/';
const ACTIVATION_URL = 'https://cloud.safera.com/advanced/partner_login.html';
const SAFERA_CLOUD_URL = 'https://cloud.safera.com/';
// Saferas egen artikkel om API-tilkoblingen. Vises som hjelp i oppsettsveiledningen.
const SAFERA_GUIDE_URL = 'https://support.safera.com/en/support/solutions/articles/13000087537-guide-safera-sense-cloud-connectivity-use-cases';
// Navnet brukeren bes gi tilkoblingen. Safera viser det på samtykkesiden.
const CONNECTION_NAME = 'Safera for Homey';
const REPO_URL = 'https://github.com/thotorp/homey-safera';
const PRIVACY_URL = `${REPO_URL}/blob/main/docs/privacy.md`;
const TERMS_URL = `${REPO_URL}/blob/main/docs/terms.md`;
// Safera-portalen setter lenken sammen uten koding, så adressen kan ikke inneholde ? eller &.
const REDIRECT_URL = `${REPO_URL}/blob/main/docs/activated.md`;

// Nøkkelstiene som må stå på de to webhookene i Homey Developer Tools.
const DEVICE_KEY_PATH = 'body.data.id';
const USER_KEY_PATH = 'body.data.rid';

/** Engangskoden som binder Saferas svar til akkurat denne paringen. 24 heksadesimale tegn. */
function generateRid() {
  return crypto.randomBytes(12).toString('hex');
}

const CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{6,100}$/;
const RID_PATTERN = /^[a-f0-9]{24}$/;
// Så mange komfyrvakter kan én Homey lytte etter. Grensen begrenser skaden hvis noen
// lurer appen til å godta serienumre som ikke er deres egne.
const MAX_DEVICES = 4;

function validCredential(value) {
  if (typeof value !== 'string' || !CREDENTIAL_PATTERN.test(value.trim())) return false;
  // Safera viser tokenet som «xxx-xxx-xxx-xxx-xxx-xxx» til man trykker på øyet. Det er ikke en kode.
  return !/^[xX*•-]+$/.test(value.trim());
}

/** Ser det ut som en UUID, slik Saferas AUTH TOKEN gjør? */
function looksLikeToken(value) {
  return typeof value === 'string' && /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(value.trim());
}

/**
 * Aktiveringslenken er Saferas dokumenterte samtykkeflyt. `sid` og `token` hører til den felles
 * API-tilkoblingen og ligger i appens konfigurasjon. De er ikke brukerens, og de gir ikke tilgang
 * til noens data: de forteller bare Safera hvilken tjeneste brukeren samtykker til.
 */
function buildActivationLink({ sid, token, rid }) {
  if (!validCredential(sid)) throw new Error('invalid_sid');
  if (!validCredential(token)) throw new Error('invalid_token');
  if (typeof rid !== 'string' || !RID_PATTERN.test(rid)) throw new Error('invalid_rid');
  // `redirect` og `rid` må stå ukodet: portalen leser dem og limer dem rett inn i neste adresse.
  return `${ACTIVATION_URL}?sid=${encodeURIComponent(sid.trim())}&token=${encodeURIComponent(token.trim())}&redirect=${REDIRECT_URL}&rid=${rid}`;
}

/**
 * Adressene utvikleren limer inn i sin egen API-tilkobling i Safera Cloud. De er like for alle
 * brukere. `t` er bare et hint til appen om hva slags melding det er.
 */
function buildPartnerUrls({ deviceWebhookId, userWebhookId }) {
  if (!deviceWebhookId || !userWebhookId) return null;
  const device = `${WEBHOOK_BASE}${encodeURIComponent(deviceWebhookId)}`;
  const user = `${WEBHOOK_BASE}${encodeURIComponent(userWebhookId)}`;
  return {
    event: `${device}?t=event`,
    daylog: `${device}?t=daylog`,
    user: `${user}?t=user`,
  };
}

/**
 * Viser bare de to siste tegnene: Sense_4DB009 blir ••••09. Serienummeret er eneste nøkkel til
 * enhetens meldinger, så en diagnostikk som limes inn offentlig skal ikke røpe mer enn det som
 * trengs for å skille to enheter fra hverandre.
 */
function maskId(id) {
  if (typeof id !== 'string' || id.length === 0) return '';
  return `••••${id.length > 4 ? id.slice(-2) : ''}`;
}

module.exports = {
  WEBHOOK_BASE,
  ACTIVATION_URL,
  SAFERA_CLOUD_URL,
  SAFERA_GUIDE_URL,
  CONNECTION_NAME,
  REPO_URL,
  PRIVACY_URL,
  TERMS_URL,
  REDIRECT_URL,
  DEVICE_KEY_PATH,
  USER_KEY_PATH,
  RID_PATTERN,
  MAX_DEVICES,
  generateRid,
  validCredential,
  looksLikeToken,
  buildActivationLink,
  buildPartnerUrls,
  maskId,
};
