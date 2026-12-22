'use strict';

// Forhåndsvisning av parings- og reparasjonsvisningene uten en Homey.
//
//   node tools/preview-views.js        og åpne http://127.0.0.1:4173/
//
// Visningene lastes uendret fra drivers/safera-cloud/. `Homey` er en erstatning som svarer slik
// driveren ville gjort, med oppdiktede data. Knappestilene er en tilnærming til Homeys egne,
// så avstander og farger er ikke helt like det appen viser. Brukes til å lese tekst og flyt.

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.join(__dirname, '..');
const PORT = Number(process.env.PORT) || 4173;

const VIEWS = {
  pair: 'drivers/safera-cloud/pair/setup.html',
  repair: 'drivers/safera-cloud/repair/status.html',
};

// Oppdiktede svar. Ingenting her kommer fra en ekte konto eller enhet.
const CONNECTION = {
  editable: true,
  configured: false,
  name: 'Safera for Homey',
  urls: {
    event: 'https://webhooks.athom.com/webhook/0123456789abcdef01234567?t=event',
    daylog: 'https://webhooks.athom.com/webhook/0123456789abcdef01234567?t=daylog',
    user: 'https://webhooks.athom.com/webhook/89abcdef0123456789abcdef?t=user',
  },
  privacyUrl: 'https://github.com/thotorp/homey-safera/blob/main/docs/privacy.md',
  termsUrl: 'https://github.com/thotorp/homey-safera/blob/main/docs/terms.md',
  saferaUrl: 'https://cloud.safera.com/',
  guideUrl: 'https://support.safera.com/',
};

function page(view, lang, scenario) {
  const html = fs.readFileSync(path.join(root, VIEWS[view]), 'utf8');
  const locale = fs.readFileSync(path.join(root, 'locales', `${lang}.json`), 'utf8');
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Safera preview: ${view}</title>
<style>
  body { font-family: -apple-system, 'Segoe UI', Roboto, sans-serif; font-size: 15px; color: #1c1c1e; background: #f2f2f5; margin: 0; }
  .frame { max-width: 400px; margin: 0 auto; background: #fff; min-height: 100vh; padding: 20px 18px 40px; box-sizing: border-box; }
  .bar { max-width: 400px; margin: 0 auto; padding: 8px 18px; font-size: 12px; background: #1c1c1e; color: #fff; box-sizing: border-box; }
  .bar a { color: #8ec5ff; margin-right: 10px; }
  .homey-title { font-size: 22px; font-weight: 700; margin: 0 0 14px; }
  .homey-form-input { border: 1px solid #c7c7cc; border-radius: 8px; padding: 9px 10px; font-size: 14px; width: 100%; box-sizing: border-box; background: #fafafa; }
  button { font: inherit; cursor: pointer; border-radius: 10px; border: 0; padding: 11px 14px; }
  .homey-button-primary-full { width: 100%; background: #0082fa; color: #fff; font-weight: 600; }
  .homey-button-secondary-shadow { background: #fff; color: #1c1c1e; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.22); font-weight: 600; }
  .homey-button-small { background: #e9e9ee; color: #1c1c1e; padding: 8px 12px; font-size: 13px; font-weight: 600; }
  .homey-button-transparent { background: transparent; color: #0082fa; width: 100%; }
  #log { max-width: 400px; margin: 0 auto; padding: 10px 18px; font: 12px monospace; white-space: pre-wrap; color: #555; box-sizing: border-box; }
</style>
</head>
<body>
<div class="bar">
  <a href="/?view=pair&scenario=needs&lang=${lang}">paring: veiledning</a>
  <a href="/?view=pair&scenario=ready&lang=${lang}">paring: klar</a>
  <a href="/?view=repair&lang=${lang}">reparasjon</a>
  <a href="/?view=${view}&scenario=${scenario}&lang=${lang === 'no' ? 'en' : 'no'}">${lang === 'no' ? 'English' : 'norsk'}</a>
</div>
<script>
  (function () {
    var locale = ${locale};
    var scenario = ${JSON.stringify(scenario)};
    var connection = ${JSON.stringify(CONNECTION)};
    var configured = scenario !== 'needs';
    var signInAt = null;
    function log(text) { var el = document.getElementById('log'); if (el) el.textContent += text + '\\n'; }
    function setup() {
      return {
        ready: configured,
        problem: configured ? null : 'needs_connection',
        connection: Object.assign({}, connection, { configured: configured }),
      };
    }
    var handlers = {
      get_setup: setup,
      retry: setup,
      save_connection: function (data) {
        if (!data || !/^[A-Za-z0-9_-]{6,100}$/.test(String(data.sid || '').trim())) throw new Error(locale.errors.invalid_sid);
        if (!/^[A-Za-z0-9_-]{6,100}$/.test(String(data.token || '').trim())) throw new Error(locale.errors.invalid_token);
        configured = true;
        return setup();
      },
      start_sign_in: function () { signInAt = Date.now(); return { url: 'https://cloud.safera.com/advanced/partner_login.html?sid=...' }; },
      get_status: function () {
        if (${JSON.stringify(view)} === 'repair') return { ownAt: null, otherAt: null, signIn: signInAt ? 'waiting' : 'idle', includesThisDevice: false, now: Date.now() };
        if (!signInAt) return { state: 'idle', available: 0, total: 0, full: false };
        var age = Date.now() - signInAt;
        if (age < 5000) return { state: 'waiting', available: 0, total: 0, full: false };
        return { state: 'listed', available: 0, total: 2, full: false };
      },
      get_overview: function () {
        var now = Date.now();
        return {
          name: 'Komfyrvakt kjøkken', id: '••••09', listening: 'listening', linkHealthy: true,
          lastReceivedAt: now - 3 * 3600e3, lastEventAt: now - 3 * 3600e3, lastEventName: 'cooking_stop', lastEventCode: 4,
          lastSampleAt: now - 9 * 3600e3, quality: 'delayed', lastRejectedCategory: 'unknown_device', lastRejectedAt: now - 26 * 3600e3, now: now,
        };
      },
      get_diagnostics: function () { return JSON.stringify({ app: '0.1.0', configured: true, device: { id: '••••09', dataQuality: 'delayed' } }, null, 2); },
      forget_state: function () { return true; },
    };
    window.Homey = {
      __: function (key, tokens) {
        var value = key.split('.').reduce(function (node, part) { return node && node[part] !== undefined ? node[part] : undefined; }, locale);
        if (typeof value !== 'string') return key;
        Object.keys(tokens || {}).forEach(function (name) { value = value.replace('__' + name + '__', tokens[name]); });
        return value;
      },
      emit: function (event, data, callback) {
        log('emit ' + event);
        return new Promise(function (resolve, reject) {
          setTimeout(function () {
            try {
              if (!handlers[event]) throw new Error('No handler: ' + event);
              var value = handlers[event](data);
              if (callback) callback(null, value);
              resolve(value);
            } catch (err) { if (callback) callback(err); reject(err); }
          }, 150);
        });
      },
      popup: function (url) { log('popup ' + url); },
      showView: function (id) { log('showView ' + id); },
      alert: function (text) { log('alert ' + text); window.alert(text); },
      confirm: function (text, icon, callback) { callback(null, window.confirm(text)); },
      showLoadingOverlay: function () {},
      hideLoadingOverlay: function () {},
      done: function () { log('done'); },
    };
  })();
</script>
<div class="frame">
${html}
</div>
<div id="log"></div>
</body>
</html>`;
}

http.createServer((request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  if (url.pathname !== '/') {
    response.writeHead(404).end('Not found');
    return;
  }
  const view = VIEWS[url.searchParams.get('view')] ? url.searchParams.get('view') : 'pair';
  const lang = url.searchParams.get('lang') === 'en' ? 'en' : 'no';
  const scenario = url.searchParams.get('scenario') === 'ready' ? 'ready' : 'needs';
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(page(view, lang, scenario));
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Preview on http://127.0.0.1:${PORT}/`);
});
