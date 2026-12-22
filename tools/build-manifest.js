'use strict';

// Skriver app.json. Manifestet er flatt (ingen .homeycompose), men Flow-kortene har så mye
// felles at de genereres herfra. Kjør `node tools/build-manifest.js` etter endringer.

const fs = require('node:fs');
const path = require('node:path');

const pkg = require('../package.json');

const REPO = 'https://github.com/thotorp/homey-safera';
const DEVICE_ARG = { type: 'device', name: 'device', filter: 'driver_id=safera-cloud' };

const t = (en, no) => ({ en, no });

const timeToken = { name: 'time', type: 'string', title: t('Time of event', 'Tidspunkt'), example: '2026-12-22T17:04:00.000Z' };
const delayToken = { name: 'delay', type: 'number', title: t('Delivery delay (s)', 'Forsinkelse (s)'), example: 3 };

function trigger(id, title, hint, tokens = [timeToken, delayToken]) {
  return { id, title, hint, tokens, args: [DEVICE_ARG] };
}

function condition(id, title, titleFormatted, hint, extraArgs = []) {
  return { id, title, titleFormatted, hint, args: [DEVICE_ARG, ...extraArgs] };
}

const unknownStops = t(
  'If the state is unknown, for example because nothing has been received for 36 hours, the Flow stops. It never continues on a guess.',
  'Er tilstanden ukjent, for eksempel fordi ingenting er mottatt på 36 timer, stopper Flowen. Den går aldri videre på en gjetning.',
);

function custom(title, extra) {
  return { title, getable: true, setable: false, uiComponent: 'sensor', ...extra };
}

const manifest = {
  id: 'com.thomastorp.safera',
  version: pkg.version,
  compatibility: '>=12.0.0',
  sdk: 3,
  platforms: ['local'],
  brandColor: '#1E6FB8',
  name: t('Safera', 'Safera'),
  description: t(
    'Follow your stove guard in Homey with alarms, cooking and air quality',
    'Følg komfyrvakten i Homey med alarmer, matlaging og luftkvalitet',
  ),
  category: ['security'],
  permissions: [],
  images: {
    small: '/assets/images/small.png',
    large: '/assets/images/large.png',
    xlarge: '/assets/images/xlarge.png',
  },
  author: { name: 'Thomas Torp', email: 'thotorp@gmail.com' },
  contributing: { donate: { paypal: { username: 'torpthomas' }, githubSponsors: { username: 'thotorp' } } },
  homepage: REPO,
  source: REPO,
  support: `${REPO}/issues`,
  bugs: { url: `${REPO}/issues` },
  capabilities: {
    safera_cooking: custom(t('Cooking in progress', 'Matlaging pågår'), {
      type: 'boolean', insights: true, icon: '/assets/cooking.svg',
      insightsTitleTrue: t('Cooking started', 'Matlaging startet'),
      insightsTitleFalse: t('Cooking ended', 'Matlaging avsluttet'),
    }),
    safera_alarm_error: custom(t('Device error', 'Enhetsfeil'), {
      type: 'boolean', insights: true, icon: '/assets/error.svg',
      insightsTitleTrue: t('Device error reported', 'Enhetsfeil meldt'),
      insightsTitleFalse: t('Device error resolved', 'Enhetsfeil rettet'),
    }),
    safera_alarm_battery: custom(t('Battery warning', 'Batterivarsel'), {
      type: 'boolean', insights: true, icon: '/assets/battery.svg',
      insightsTitleTrue: t('Battery warning received', 'Batterivarsel mottatt'),
      insightsTitleFalse: t('Battery warning gone', 'Batterivarsel borte'),
    }),
    safera_tvoc: custom(t('TVOC', 'TVOC'), {
      type: 'number', units: t('µg/m³', 'µg/m³'), decimals: 0, insights: true, icon: '/assets/tvoc.svg',
    }),
    safera_aqi: custom(t('Air quality index', 'Luftkvalitetsindeks'), {
      type: 'number', decimals: 0, insights: true, icon: '/assets/aqi.svg',
    }),
    safera_cooking_minutes_day: custom(t('Cooking time, last day', 'Matlagingstid, siste døgn'), {
      type: 'number', units: t('min', 'min'), decimals: 0, insights: true, icon: '/assets/cooking-time.svg',
    }),
    safera_cooking_energy_day: custom(t('Stove energy, last day', 'Komfyrenergi, siste døgn'), {
      type: 'number', units: t('kWh', 'kWh'), decimals: 2, insights: true, icon: '/assets/energy.svg',
    }),
    safera_alarm_count_day: custom(t('Alarms, last day', 'Alarmer, siste døgn'), {
      type: 'number', decimals: 0, insights: true, icon: '/assets/alarm-count.svg',
    }),
    safera_data_quality: custom(t('Sensor data', 'Sensordata'), {
      type: 'enum', insights: false, icon: '/assets/quality.svg',
      values: [
        { id: 'fresh', title: t('Fresh', 'Ferske') },
        { id: 'delayed', title: t('Delayed (daily delivery)', 'Forsinket (daglig levering)') },
        { id: 'stale', title: t('Stale', 'Utdaterte') },
        { id: 'unknown', title: t('Unknown', 'Ukjent') },
      ],
    }),
    safera_last_observation: custom(t('Last measurement', 'Siste måling'), {
      type: 'string', insights: false, icon: '/assets/clock.svg',
    }),
  },
  flow: {
    triggers: [
      trigger('cooking_alarm_raised', t('The stove alarm was raised', 'Komfyralarmen ble utløst'),
        t('Fires when Safera reports a stove alarm. Delivery depends on Safera Cloud and the internet and can be delayed or lost. This is not a fire alarm.',
          'Utløses når Safera melder en komfyralarm. Leveringen avhenger av Safera Cloud og internett og kan bli forsinket eller utebli. Dette er ikke en brannalarm.'),
        [timeToken, delayToken, { name: 'type', type: 'string', title: t('Alarm type', 'Alarmtype'), example: 'stove_alarm' }]),
      trigger('cooking_alarm_cleared', t('The stove alarm was cleared', 'Komfyralarmen ble kvittert'),
        t('Fires only when Safera reports that the alarm was acknowledged on the stove guard itself.',
          'Utløses bare når Safera melder at alarmen ble kvittert på selve komfyrvakten.')),
      trigger('cooking_started', t('Cooking started', 'Matlaging startet'),
        t('Safera reports cooking a few minutes after the stove was turned on.', 'Safera melder matlaging noen minutter etter at komfyren ble slått på.')),
      trigger('cooking_ended', t('Cooking ended', 'Matlaging avsluttet'),
        t('Fires when Safera reports that cooking has stopped.', 'Utløses når Safera melder at matlagingen er over.')),
      trigger('device_error_received', t('A device error was reported', 'En enhetsfeil ble meldt'),
        t('A critical error in the sensor unit or the power control unit.', 'En kritisk feil i sensorenheten eller strømstyringsenheten.'),
        [timeToken, delayToken,
          { name: 'type', type: 'string', title: t('Error type', 'Feiltype'), example: 'critical_error' },
          { name: 'sensor_flags', type: 'number', title: t('Sensor unit error flags', 'Feilflagg sensorenhet'), example: 512 },
          { name: 'power_flags', type: 'number', title: t('Power unit error flags', 'Feilflagg strømstyring'), example: 0 }]),
      trigger('device_error_cleared', t('The device error was resolved', 'Enhetsfeilen ble rettet'),
        t('Fires only when Safera reports that the error has ended.', 'Utløses bare når Safera melder at feilen er over.')),
      trigger('battery_warning_received', t('A battery warning was received', 'Et batterivarsel ble mottatt'),
        t('Safera does not report a battery percentage, only that the battery is low.', 'Safera oppgir ingen batteriprosent, bare at batteriet er svakt.')),
      trigger('sensor_batch_received', t('A daily log was received', 'En døgnlogg ble mottatt'),
        t('Safera normally sends one log shortly after midnight with the last 24 hours in 30 minute steps.',
          'Safera sender normalt én logg like etter midnatt med de siste 24 timene i trinn på 30 minutter.'),
        [{ name: 'samples', type: 'number', title: t('Number of measurements', 'Antall målinger'), example: 48 },
          { name: 'from', type: 'string', title: t('Period start', 'Periodens start'), example: '2026-12-21T23:00:00.000Z' },
          { name: 'to', type: 'string', title: t('Period end', 'Periodens slutt'), example: '2026-12-22T23:00:00.000Z' },
          { name: 'delay', type: 'number', title: t('Delivery delay (min)', 'Forsinkelse (min)'), example: 2 }]),
      trigger('data_became_stale', t('Sensor data became stale', 'Sensordataene ble utdaterte'),
        t('No daily log for more than 36 hours.', 'Ingen døgnlogg på over 36 timer.'),
        [{ name: 'age', type: 'number', title: t('Age of last measurement (min)', 'Alder på siste måling (min)'), example: 2200 }]),
      trigger('data_recovered', t('Sensor data is arriving again', 'Sensordataene kommer igjen'),
        t('A new daily log arrived after the data had become stale.', 'En ny døgnlogg kom etter at dataene var blitt utdaterte.'),
        [{ name: 'age', type: 'number', title: t('Age of last measurement (min)', 'Alder på siste måling (min)'), example: 5 }]),
      trigger('safera_event_received', t('Any Safera event was received', 'En hvilken som helst Safera-hendelse ble mottatt'),
        t('Covers events without their own card, such as button presses, stove not used, unusual use and connection tests.',
          'Dekker hendelser uten eget kort, som knappetrykk, komfyr ikke brukt, uvanlig bruk og forbindelsestester.'),
        [timeToken, delayToken,
          { name: 'code', type: 'number', title: t('Event code', 'Hendelseskode'), example: 24 },
          { name: 'name', type: 'string', title: t('Event name', 'Hendelsesnavn'), example: 'connection_test_manual' },
          { name: 'param', type: 'number', title: t('Parameter', 'Parameter'), example: 0 }]),
    ],
    conditions: [
      condition('cooking_alarm_confirmed_active', t('The stove alarm is confirmed active', 'Komfyralarmen er bekreftet aktiv'),
        t('The stove alarm !{{is|is not}} confirmed active', 'Komfyralarmen !{{er|er ikke}} bekreftet aktiv'), unknownStops),
      condition('cooking_alarm_confirmed_clear', t('The stove alarm is confirmed clear', 'Komfyralarmen er bekreftet inaktiv'),
        t('The stove alarm !{{is|is not}} confirmed clear', 'Komfyralarmen !{{er|er ikke}} bekreftet inaktiv'), unknownStops),
      condition('cooking_is_active', t('Cooking is in progress', 'Matlaging pågår'),
        t('Cooking !{{is|is not}} in progress', 'Matlaging !{{pågår|pågår ikke}}'), unknownStops),
      condition('device_error_is_active', t('A device error is active', 'En enhetsfeil er aktiv'),
        t('A device error !{{is|is not}} active', 'En enhetsfeil !{{er|er ikke}} aktiv'), unknownStops),
      condition('battery_warning_is_present', t('A battery warning is present', 'Et batterivarsel er aktivt'),
        t('A battery warning !{{is|is not}} present', 'Et batterivarsel !{{er|er ikke}} aktivt'), unknownStops),
      condition('last_message_within', t('Something was received recently', 'Noe er mottatt nylig'),
        t('Safera !{{has|has not}} sent anything in the last [[minutes]] minutes',
          'Safera !{{har|har ikke}} sendt noe de siste [[minutes]] minuttene'),
        t('Counts events and daily logs. Safera normally sends at least one log per day.', 'Teller hendelser og døgnlogger. Safera sender normalt minst én logg i døgnet.'),
        [{ type: 'number', name: 'minutes', min: 1, max: 20160, step: 1, placeholder: t('1500', '1500'), title: t('Minutes', 'Minutter') }]),
      condition('sensor_data_within', t('The last measurement is recent', 'Siste måling er ny'),
        t('The last measurement !{{is|is not}} newer than [[hours]] hours',
          'Siste måling !{{er|er ikke}} nyere enn [[hours]] timer'),
        t('Measurements arrive once a day, so use at least 25 hours for a daily check.', 'Målingene kommer én gang i døgnet, så bruk minst 25 timer for en daglig sjekk.'),
        [{ type: 'number', name: 'hours', min: 1, max: 336, step: 1, placeholder: t('25', '25'), title: t('Hours', 'Timer') }]),
    ],
  },
  drivers: [
    {
      id: 'safera-cloud',
      name: t('Safera stove guard', 'Safera komfyrvakt'),
      class: 'sensor',
      connectivity: ['cloud'],
      capabilities: [
        'alarm_generic', 'safera_cooking', 'safera_alarm_error', 'safera_alarm_battery',
        'measure_temperature', 'measure_humidity',
        'safera_cooking_minutes_day', 'safera_alarm_count_day',
        'safera_data_quality', 'safera_last_observation',
      ],
      capabilitiesOptions: {
        alarm_generic: { title: t('Stove alarm', 'Komfyralarm') },
        alarm_water: { title: t('Water leak under stove', 'Vannlekkasje ved komfyr') },
        measure_co2: { title: t('eCO₂ (estimated)', 'eCO₂ (estimert)') },
        measure_temperature: { title: t('Temperature, last measurement', 'Temperatur, siste måling') },
        measure_humidity: { title: t('Humidity, last measurement', 'Luftfuktighet, siste måling') },
      },
      images: {
        small: '/drivers/safera-cloud/assets/images/small.png',
        large: '/drivers/safera-cloud/assets/images/large.png',
        xlarge: '/drivers/safera-cloud/assets/images/xlarge.png',
      },
      pair: [
        { id: 'setup' },
        { id: 'list_devices', template: 'list_devices', navigation: { next: 'add_devices', prev: 'setup' } },
        { id: 'add_devices', template: 'add_devices' },
      ],
      repair: [{ id: 'status' }],
    },
  ],
};

fs.writeFileSync(path.join(__dirname, '..', 'app.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`app.json written (${manifest.flow.triggers.length} triggers, ${manifest.flow.conditions.length} conditions)`);
