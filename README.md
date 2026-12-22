# Safera for Homey

[![CI](https://github.com/thotorp/homey-safera/actions/workflows/ci.yml/badge.svg)](https://github.com/thotorp/homey-safera/actions/workflows/ci.yml)

Revised: 2026-12-22

An unofficial, read-only Homey Pro app for Safera Sense stove guards with Wi-Fi. It listens to Safera Cloud and shows alarms, cooking and daily measurements in Homey.

This is a community project. It is not made, endorsed or supported by Safera Oy.

> **Status: not yet verified against a real Safera account.** The app is built from Safera's own documentation of the "API connection" in Safera Cloud and passes its automated tests, but no real message from Safera has been received by it yet. See [docs/cloud-research.md](docs/cloud-research.md) for exactly what is documented and what is still unknown.

## Safety

Homey is an extra notification channel. It is **not a fire alarm** and does not replace the stove guard or a smoke detector. Messages depend on Wi-Fi, the internet, Safera Cloud and Homey, and can be delayed or lost.

The app only reads. It cannot switch the stove, silence or acknowledge an alarm, or change any setting. There are no Then cards.

## What you get

| Data | When it arrives | In Homey |
|---|---|---|
| Stove alarm raised and cleared | Within seconds | Alarm, Flow triggers, conditions |
| Cooking started and ended | Within seconds (Safera reports cooking after a few minutes on the hob) | Status, Flow triggers, condition |
| Device error, battery warning, water leak | Within seconds | Alarms, Flow triggers, conditions |
| Other events (button presses, stove unused, unusual use, connection tests) | Within seconds | One generic Flow trigger with code and name |
| Temperature and humidity | Once a day, shortly after midnight | Latest value with its real time of measurement |
| eCO₂, PM2.5, TVOC, air quality index | Once a day, only on models that have the sensors | Added automatically after the first daily log that contains them |
| Cooking time, alarm count, stove energy (with power control unit) | Once a day | Daily values, logged in Insights |

Measurements come once a day because that is how Safera delivers them. Homey cannot ask for newer values. The 48 half-hour samples of each day are not written to Insights, since Homey cannot store them with their real timestamps; Insights gets one point per day.

### Support matrix

| Model | Status |
|---|---|
| Sense Wi-Fi | Documented by Safera for the API connection. Not yet tested |
| Sense Pro, Sense CR | Documented by Safera, including air quality. Not yet tested |
| Sense Integral, RørosHetta | Unknown |
| Sense BT and other models without Wi-Fi | Not supported. They cannot reach Safera Cloud |

## Setup

You need a Safera Cloud account with a verified email address, with the stove guard already added to it.

1. Add a device in Homey: **Safera**, **Safera stove guard**. The wizard shows three personal addresses.
2. Open <https://cloud.safera.com/> and sign in with email, Google or Facebook.
3. Go to **Advanced settings**, **Settings**, **Create new API connection**. Name it Homey.
4. In the connection's **Settings** tab, paste the three addresses into Daylog, Event and User info, and the two links from the wizard into Privacy Policy URL and Terms of Service URL. Save both sections.
5. In the **Dashboard** tab, switch the service on.
6. Copy **Account SID** and **Auth Token** into the wizard and press **Sign in to Safera**. Safera's own sign-in page opens. Sign in, agree, tick the stove guard, press Connect.
7. Back in Homey, choose the device.

Homey never sees your Safera password. Account SID and Auth Token are used once to build the sign-in link and are not stored. The three addresses contain a secret key; do not share them.

Everything starts as unknown. The alarm status becomes known after the first alarm event or the first full daily log, and measurements appear after the first night.

## Flow

**When:** the stove alarm was raised, the stove alarm was cleared, cooking started, cooking ended, a device error was reported, the device error was resolved, a battery warning was received, a daily log was received, sensor data became stale, sensor data is arriving again, any Safera event was received. Standard cards for temperature, humidity and the alarms are provided by Homey.

**And:** the stove alarm is confirmed active, the stove alarm is confirmed clear, cooking is in progress, a device error is active, a battery warning is present, something was received recently, the last measurement is recent.

The first five conditions **stop the Flow** when the state is unknown, for example when nothing has been received for 36 hours. This also holds when the card is inverted, so "is not confirmed active" never passes on a guess. To act on missing data, use the two freshness cards.

Homey's own "alarm is on/off" cards for the stove alarm cannot tell off from unknown. Prefer the "confirmed" cards for anything that matters.

### Examples

- **Alarm to phone.** When *the stove alarm was raised*, then send a push notification "Stove alarm in the kitchen".
- **Nobody home.** When *cooking started*, and nobody is home, then send a push notification.
- **Lost contact.** Every day at 09:00, and *something was received recently* (1500 minutes) is **not** true, then notify "No contact with the stove guard since yesterday".

## Troubleshooting

Open the device, **Settings**, **Repair**.

| Symptom | Check |
|---|---|
| Device unavailable, "missing its Homey webhook" | The app build has no webhook id. See Development |
| Wizard keeps waiting | The three addresses are saved, the service is switched on, and the device is ticked on Safera's page |
| "A message arrived with the wrong address" | Copy the three addresses again; one of them is incomplete |
| No measurements | They come once a day. Check again the next morning |
| Sensor data "Delayed" | Normal for most of the day |
| Sensor data "Stale" | No daily log for 36 hours. Check the stove guard's Wi-Fi and run a connection test from the Safera app |

Details: [docs/repair.md](docs/repair.md).

## Privacy

Data flows from your Safera account to your own Homey through Athom's webhook relay. The developer receives nothing. See [docs/privacy.md](docs/privacy.md) and [docs/terms.md](docs/terms.md).

## Development

Requires Node.js 18 or newer and the Homey CLI. The app has no runtime dependencies.

```sh
npm run build      # regenerate app.json from tools/build-manifest.js
npm run lint
npm test
homey app validate --level publish
homey app install  # needs env.json, see below
```

Create a webhook at <https://tools.developer.homey.app/webhooks> and put its id and secret in `env.json`, following `env.example.json`. `env.json` is ignored by git. If your Homey does not deliver `env.json` with `homey app run --remote`, the app also reads the app settings `webhook_id` and `webhook_secret`, and an optional ignored file `lib/local-config.js` exporting the same two names.

More: [docs/architecture.md](docs/architecture.md), [docs/testing.md](docs/testing.md), [docs/release-checklist.md](docs/release-checklist.md).

## Licence

MIT, see [LICENSE](LICENSE). Safera is a trademark of Safera Oy. The icons and images in this repository are original.
