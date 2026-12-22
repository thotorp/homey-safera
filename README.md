# Safera for Homey

Revised: 2026-12-22

[![CI](https://github.com/thotorp/homey-safera/actions/workflows/ci.yml/badge.svg)](https://github.com/thotorp/homey-safera/actions/workflows/ci.yml)

An unofficial, read-only Homey Pro app for Safera Sense stove guards with Wi-Fi. It listens to Safera Cloud and shows alarms, cooking and daily measurements in Homey.

This is a community project. It is not made, endorsed or supported by Safera Oy.

> **Status: nothing has been verified against a real Safera account or a real stove guard.** The app is built from Safera's own documentation of the "API connection" in Safera Cloud and from Homey's documentation of cloud webhooks, and it passes its automated tests. No real message from Safera has reached it yet. The developer does not own a Safera stove guard, so the first real test will be done with a friend's account and with her consent. The developer setup described at the bottom of this page has not been performed yet either. See [docs/cloud-research.md](docs/cloud-research.md) for exactly what is documented and what is still unknown.

## Safety

Homey is an extra notification channel. It is **not a fire alarm** and does not replace the stove guard or a smoke detector. Messages depend on Wi-Fi, the internet, Safera Cloud, Athom's webhook service and Homey, and can be delayed or lost.

The app only reads. It cannot switch the stove, silence or acknowledge an alarm, or change any setting. There are no Then cards.

## What you get

| Data | When it arrives | In Homey |
|---|---|---|
| Stove alarm raised and cleared | Within seconds | Stove alarm, Flow triggers, conditions |
| Cooking started and ended | Within seconds (Safera reports cooking after a few minutes on the hob) | Cooking in progress, Flow triggers, condition |
| Device error raised and resolved | Within seconds | Device error, Flow triggers, condition |
| Battery warning | Within seconds, or with the daily log | Battery warning, Flow trigger, condition |
| Water leak under the stove (with power control unit) | Within seconds | Water alarm with Homey's standard cards |
| Other events (button presses, stove not used, unusual use, connection tests) | Within seconds | One generic Flow trigger with code and name |
| Temperature and humidity | Once a day, shortly after midnight | Latest value with its real time of measurement |
| eCO₂, PM2.5, TVOC, air quality index | Once a day, only on models that have the sensors | Added automatically after the first daily log that contains them |
| Cooking time, alarm count, stove energy (with power control unit) | Once a day | Daily values, logged in Insights |

Measurements come once a day because that is how Safera delivers them. Homey cannot ask for newer values. The 48 half-hour samples of each day are not written to Insights, since Homey cannot store them with their real timestamps. Insights gets one point per day.

Everything starts as unknown. The alarm status becomes known after the first alarm event or the first full daily log without alarms, and measurements appear after the first night. An active alarm is never cleared by silence, only by Safera reporting that it was cleared.

### Support matrix

| Model | Status |
|---|---|
| Sense Wi-Fi | Documented by Safera for the API connection. Not yet tested |
| Sense Pro, Sense CR | Documented by Safera, including air quality. Not yet tested |
| Sense Integral, RørosHetta | Unknown |
| Sense BT and other models without Wi-Fi | Not supported. They cannot reach Safera Cloud |

Homey Pro with firmware 12.0.0 or newer. Homey Cloud is not supported.

## Setup

You need a Safera Cloud account with the stove guard already added to it. You create nothing in Safera Cloud yourself and you copy no addresses or keys.

1. In Homey, add a device: **Safera**, **Safera stove guard**.
2. Press **Sign in to Safera**. Safera's own page opens in a new window. Sign in there with email, Google or Facebook.
3. Press **Agree**.
4. Tick your stove guard and press **Connect**.
5. Back in Homey, choose the device.

Homey never sees your Safera password. The sign-in must be completed within half an hour.

When you press Agree, Safera sends a "User info" message with your account details (email address, phone number, name, city, country) and the list of your stove guards. The app reads only the device ids and names and discards the rest. See [docs/privacy.md](docs/privacy.md).

## Flow cards

### When

| Card | Tags |
|---|---|
| The stove alarm was raised | Time of event, Delivery delay (s), Alarm type |
| The stove alarm was cleared | Time of event, Delivery delay (s) |
| Cooking started | Time of event, Delivery delay (s) |
| Cooking ended | Time of event, Delivery delay (s) |
| A device error was reported | Time of event, Delivery delay (s), Error type, Sensor unit error flags, Power unit error flags |
| The device error was resolved | Time of event, Delivery delay (s) |
| A battery warning was received | Time of event, Delivery delay (s) |
| A daily log was received | Number of measurements, Period start, Period end, Delivery delay (min) |
| Sensor data became stale | Age of last measurement (min) |
| Sensor data is arriving again | Age of last measurement (min) |
| Any Safera event was received | Time of event, Delivery delay (s), Event code, Event name, Parameter |

Standard cards for temperature, humidity and the alarms are provided by Homey. An event that reaches Homey more than one hour after it happened updates the state but fires no card.

### And

| Card | Behaviour when the state is unknown |
|---|---|
| The stove alarm is confirmed active | The Flow stops |
| The stove alarm is confirmed clear | The Flow stops |
| Cooking is in progress | The Flow stops |
| A device error is active | The Flow stops |
| A battery warning is present | The Flow stops |
| Something was received recently (minutes) | False |
| The last measurement is recent (hours) | False |

The first five conditions **stop the Flow** when the state is unknown, for example when nothing has been received for 36 hours. This also holds when the card is inverted, so "is not confirmed active" never passes on a guess. To act on missing data, use the two freshness cards.

Homey's own "alarm is on/off" cards for the stove alarm cannot tell off from unknown. Prefer the "confirmed" cards for anything that matters.

### Then

None. The app is read-only.

### Examples

- **Alarm to phone.** When *The stove alarm was raised*, then send a push notification "Stove alarm in the kitchen".
- **Nobody home.** When *Cooking started*, and nobody is home, then send a push notification.
- **Lost contact.** Every day at 09:00, and *Something was received recently* (1500 minutes) is **not** true, then notify "No contact with the stove guard since yesterday".

## Troubleshooting

Open the device, **Settings**, **Repair**. The texts below are the ones the app shows.

| What you see | What to do |
|---|---|
| "The app is not ready yet", or the device is unavailable with "This version of the app is not fully set up, so nothing from Safera can be received." | The installed build lacks its configuration. Update the app. If it continues, contact the developer |
| The device is unavailable with "Homey could not start listening for messages from Safera." | Check that Homey is online, then open Repair and press **Start listening again** |
| "Waiting for you to sign in at Safera…", later "Still nothing from Safera." | Complete all the steps in the Safera window. If it was closed, press **Open Safera again** |
| "You are signed in. Now tick your stove guard on Safera's page and press Connect." | Do that in the Safera window. If Homey never moves on, press **I have pressed Connect** |
| "Safera reports that no stove guard was shared." | Open Safera again, tick your stove guard and press Connect |
| "The stove guards you shared are already added to Homey." | Nothing to add. Close the wizard |
| "This took more than half an hour, so the sign-in has expired. Start again." | Press **Sign in to Safera** again |
| "Safera did not share any new stove guard with Homey." | Go back, sign in, tick the stove guard and press Connect |
| No measurements | They come once a day. Check again the next morning |
| Sensor data "Delayed (daily delivery)" | Normal for most of the day |
| Sensor data "Stale" | No daily log for 36 hours. Check the stove guard's Wi-Fi and run a connection test from the Safera app |
| Test connection ends with "Nothing arrived from this stove guard." | Check its Wi-Fi, then use **Sign in to Safera again** to make sure it is still shared with Homey |
| A Flow stops with "The state of (device) is unknown, so the Flow was stopped." | Intended. See the conditions above |

Details: [docs/repair.md](docs/repair.md).

## Privacy and security

Data flows from Safera Cloud to Athom's webhook service (webhooks.athom.com) and from there to your own Homey. The developer runs no server and receives nothing, but is the "partner" named on Safera's consent page, because the app uses one API connection in Safera Cloud that the developer has created for all users. See [docs/privacy.md](docs/privacy.md) and [docs/terms.md](docs/terms.md).

**Known weakness.** The serial number of the stove guard is the only thing that ties a message to your Homey, and Safera does not sign its messages. Someone who knows your serial number and the app's webhook address can send false events to your Homey. Someone who also extracts the webhook secret from the app can receive your stove guard's events. The app cannot control the stove guard, so the damage is limited to false, hidden or overheard notifications. This cannot be closed fully unless Safera starts signing its messages. Details: [SECURITY.md](SECURITY.md).

---

## For the developer: one-time setup

This section is for the person who publishes the app, not for users. It is done once, and every installed copy of the app then uses the same result.

**These steps follow Safera's and Homey's documentation. They have not been performed yet**, so names of buttons and fields may differ slightly from what is written here.

### 1. Two webhooks in Homey Developer Tools

Create two webhooks at <https://tools.developer.homey.app/webhooks>:

| Webhook | Key path | Receives |
|---|---|---|
| Device webhook | `body.data.id` | Events and daily logs, routed on the stove guard's serial number |
| User webhook | `body.data.rid` | User info, routed on a one-time code created during sign-in |

Note the id and the secret of each.

### 2. One API connection in Safera Cloud

1. Sign in at <https://cloud.safera.com/>. The account needs a verified email address.
2. Open **Advanced settings** at the bottom of the page, then **Settings**. Under the heading **API**, press **Create new API connection**. Safera's consent page shows users the name of the partner they share with, most likely this name, so call it Homey or similar.
3. In the connection's **Settings** tab, fill in the three addresses and save:

   | Field | Address |
   |---|---|
   | Event | `https://webhooks.athom.com/webhook/<device webhook id>?t=event` |
   | Daylog | `https://webhooks.athom.com/webhook/<device webhook id>?t=daylog` |
   | User info | `https://webhooks.athom.com/webhook/<user webhook id>?t=user` |

4. Fill in the two links and save:

   | Field | Link |
   |---|---|
   | Privacy Policy URL | `https://github.com/thotorp/homey-safera/blob/main/docs/privacy.md` |
   | Terms of Service URL | `https://github.com/thotorp/homey-safera/blob/main/docs/terms.md` |

5. In the **Dashboard** tab, switch the service on. Safera only allows this when all five fields are filled in.
6. Copy **ACCOUNT SID** and **AUTH TOKEN** from the Dashboard tab.

The `?t=` part is only a label. The app decides what a message is from the webhook it arrived on and from its content. Do not press **Renew** on the token later: the token is built into the app, so a new token stops sign-in for every installed copy until a new version is published.

### 3. The six values in `env.json`

Copy `env.example.json` to `env.json` and fill in:

| Name | Value |
|---|---|
| `WEBHOOK_DEVICE_ID`, `WEBHOOK_DEVICE_SECRET` | The device webhook |
| `WEBHOOK_USER_ID`, `WEBHOOK_USER_SECRET` | The user webhook |
| `SAFERA_SID`, `SAFERA_TOKEN` | ACCOUNT SID and AUTH TOKEN of the API connection |

`env.json` is ignored by git and must never be committed. If your Homey does not deliver `env.json` with `homey app run --remote`, the app also reads app settings with the same names in lower case (`webhook_device_id` and so on), and an optional ignored file `lib/local-config.js` that exports the same six names.

A build without all six values still starts, but pairing shows "The app is not ready yet" and devices become unavailable.

### 4. First real test

See [docs/testing.md](docs/testing.md). It needs a person who owns a Safera stove guard and agrees to take part.

## Development

Requires Node.js 18 or newer and the Homey CLI. The app has no runtime dependencies.

```sh
npm run build      # regenerate app.json from tools/build-manifest.js
npm run lint
npm test
homey app validate --level publish
homey app install  # needs env.json, see above
```

`app.json` is generated. Edit `tools/build-manifest.js`, never the manifest.

More: [docs/architecture.md](docs/architecture.md), [docs/testing.md](docs/testing.md), [docs/release-checklist.md](docs/release-checklist.md), [docs/cloud-research.md](docs/cloud-research.md).

## Licence

MIT, see [LICENSE](LICENSE). Safera is a trademark of Safera Oy. The icons and images in this repository are original.
