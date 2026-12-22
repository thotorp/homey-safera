# Safera for Homey

Revised: 2026-12-22

[![CI](https://github.com/thotorp/homey-safera/actions/workflows/ci.yml/badge.svg)](https://github.com/thotorp/homey-safera/actions/workflows/ci.yml)

An unofficial, read-only Homey Pro app for Safera Sense stove guards with Wi-Fi. It listens to Safera Cloud and shows alarms, cooking and daily measurements in Homey.

This is a community project. It is not made, endorsed or supported by Safera Oy.

> **Status: nothing has been verified against a real Safera account or a real stove guard.** The app is built from Safera's own documentation of the "API connection" in Safera Cloud and from Homey's documentation of cloud webhooks, and it passes its automated tests. No real message from Safera has reached it yet. Pairing depends on two details that only a real sign-in can settle: that Safera sends its messages with `data` as a JSON object, which Homey's routing needs, and that Safera's message after **Connect** lists the shared stove guards as plain serial numbers. If either is different, nobody can pair until the app is changed. The developer does not own a Safera stove guard, so the first real test will be done with a friend's account and with her consent. The developer setup described at the bottom of this page has not been performed yet either. See [docs/cloud-research.md](docs/cloud-research.md) for exactly what is documented and what is still unknown.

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
| Water leak under the stove (leak sensor on the power control unit) | Within seconds | Water alarm with Homey's standard cards. It appears on the device after the first water event has arrived, not before |
| Other events (button presses, stove not used, unusual use, connection tests) | Within seconds | One generic Flow trigger with code and name |
| Temperature and humidity | Once a day, shortly after midnight | Latest value with its real time of measurement |
| eCO₂, PM2.5, TVOC, air quality index | Once a day, only on models that have the sensors | Added automatically after the first daily log that contains them |
| Cooking time and alarm count | Once a day | Daily values, logged in Insights |
| Stove energy (with power control unit) | Once a day | Daily value, logged in Insights. Added after the first daily log that reports a paired power control unit |

Measurements come once a day because that is how Safera delivers them. Homey cannot ask for newer values. The 48 half-hour samples of each day are not written to Insights, since Homey cannot store them with their real timestamps. Insights gets one point per day. A daily log that reaches Homey more than 36 hours after the end of the day it covers is treated as history: it is not shown as the latest measurement and gives no Insights point.

Everything starts as unknown. The alarm status becomes known after the first alarm event, or after the first full daily log without alarms that is delivered within six hours of the end of its day. Measurements appear after the first night. An active alarm is never cleared by silence or by a daily log, only by Safera reporting that it was cleared.

When in doubt the app shows unknown, never clear. If a daily log reports more stove alarms than Homey received alarm events for, a status of "clear" becomes unknown. When Safera reports that the stove guard was reset, everything Homey remembered about alarm, cooking, error, water and battery becomes unknown. If Homey shows something you know is no longer true, **Forget remembered status** in Repair sets alarm, cooking, error, water and battery to unknown until Safera reports something new.

### Support matrix

| Model | Status |
|---|---|
| Sense Wi-Fi | Documented by Safera for the API connection. Not yet tested |
| Sense Pro, Sense CR | Documented by Safera, including air quality. Not yet tested |
| Sense Integral, RørosHetta | Unknown |
| Sense BT and other models without Wi-Fi | Not supported. They cannot reach Safera Cloud |

Homey Pro with firmware 12.0.0 or newer. Homey Cloud is not supported. One Homey follows at most four stove guards.

## Setup

You need a Safera Cloud account with the stove guard already added to it.

**The first time**, the app may ask you to connect Safera to Homey before you can sign in. It then shows a guide with seven short steps: you create an "API connection" in Safera Cloud, copy five addresses from Homey to Safera with the Copy buttons, and copy two codes from Safera back to Homey. It takes about five minutes and is done once per Homey. One thing to watch for: Safera shows the AUTH TOKEN as xxx-xxx-xxx until you press the eye next to it, and only the one on the Dashboard tab works. It is easiest on a computer: open <https://my.homey.app> and add the device there, with Safera Cloud in another tab. If the app was built with a shared connection, this step does not appear.

After that:

1. In Homey, add a device: **Safera**, **Safera stove guard**.
2. Press **Sign in to Safera**. Safera's own page opens in a new window. Sign in there with email, Google or Facebook.
3. Press **Agree**.
4. Tick your stove guard and press **Connect**.
5. Back in Homey, choose the device.

Homey never sees your Safera password. The sign-in must be completed within half an hour.

Homey offers only the stove guards that Safera confirms as shared after you press **Connect**. Signing in and pressing Agree is not enough. A Homey follows at most four stove guards. To add a fifth, delete one of the others in Homey first.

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

An event that reaches Homey more than one hour after it happened updates the state but does not fire the app's cards above. "A daily log was received" fires for every new daily log, also one that is delivered late. Its delay tag tells how late.

Standard cards for temperature, humidity, the stove alarm and the water alarm are provided by Homey. Homey's own "alarm turned on" and "alarm turned off" cards fire whenever the value in Homey changes, **also for an event that is delivered late**. The app's cards do not. Use the app's cards when it matters that something is happening now.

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
| The device is unavailable with "Homey could not start listening for messages from Safera." | Check that Homey is online. Homey tries again by itself, first after 30 seconds and then at growing intervals up to 15 minutes. To try at once, open Repair and press **Start listening again**. While this lasts, none of the stove guards on this Homey are received |
| The device is unavailable with "Safera has not confirmed that this stove guard is shared with this Homey." | Open Repair, press **Sign in to Safera again**, tick this stove guard and press Connect |
| Homey shows an alarm, cooking, an error or a battery warning that is no longer true | Open Repair and press **Forget remembered status**. The status becomes unknown until Safera reports something new. Nothing is sent to the stove guard |
| "Waiting for you to sign in at Safera…", later "Still nothing from Safera." | Complete all the steps in the Safera window. If it was closed, press **Open Safera again** |
| "You are signed in. Now tick your stove guard on Safera's page and press Connect." | Do that in the Safera window. Homey moves on only when Safera confirms the sharing. If the window was closed, press **Open Safera again** |
| "Safera reports that no stove guard was shared." | Open Safera again, tick your stove guard and press Connect |
| "The stove guards you shared are already added to Homey." | Nothing to add. Close the wizard |
| "Homey can follow at most 4 stove guards. Remove one in Homey before adding another." | Delete one of the Safera devices in Homey, then start again |
| "Homey could not start listening for the answer from Safera." | Check that Homey is online and try again |
| "This took more than half an hour, so the sign-in has expired. Start again." | Press **Sign in to Safera** again |
| "Safera did not share any new stove guard with Homey." | Go back, sign in, tick the stove guard and press Connect |
| No measurements | They come once a day. Check again the next morning |
| Sensor data "Delayed (daily delivery)" | Normal for most of the day |
| Sensor data "Stale" | No daily log for 36 hours. Check the stove guard's Wi-Fi and run a connection test from the Safera app |
| Test connection ends with "Nothing arrived from this stove guard." | Check its Wi-Fi, then use **Sign in to Safera again** to make sure it is still shared with Homey |
| A Flow stops with "The state of (device) is unknown, so the Flow was stopped." | Intended. See the conditions above |

Details: [docs/repair.md](docs/repair.md).

## Privacy and security

Data flows from Safera Cloud to Athom's webhook service (webhooks.athom.com) and from there to your own Homey. The developer runs no server and no message is sent to him, but he is the "partner" named on Safera's consent page, because the app uses one API connection in Safera Cloud that he has created for all users. As owner of the two webhooks he can look at the last request each one received in Athom's developer tools. See [docs/privacy.md](docs/privacy.md) and [docs/terms.md](docs/terms.md).

**Known weakness.** Safera does not sign its messages, so the app cannot prove where a message comes from. A stove guard's messages are identified only by its serial number.

- **Overhearing.** Someone who has this app on their own Homey and knows your serial number can receive your stove guard's events and daily logs, as long as you have shared the stove guard with this app's connection. They do it by sending a forged user info message with their own one-time code and your serial number, which makes the genuine app on their Homey confirm and pair it. This needs no secret from the app. The user webhook address can be learned, and the one-time code is visible in the sign-in link.
- **False events.** Anyone who knows your serial number and the device webhook address can send false events and daily logs to your Homey, for example a false alarm or a false "alarm cleared".

What the app does to limit both: a Homey listens only for serial numbers that were confirmed as shared in a sign-in opened on that Homey, at most four stove guards per Homey, a separate rate limit for each stove guard, a size limit, a checksum on daily logs, duplicates are ignored, nothing dated more than ten minutes ahead is accepted, and the app is read-only, so the damage is limited to false, hidden or overheard notifications. None of this prevents the two cases above. **Only signed webhooks from Safera can close them.** Keep your serial number private. Details: [SECURITY.md](SECURITY.md).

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

A webhook has one key path, which is why two webhooks are needed. Sending to a webhook needs no secret. The secret only guards registration, and it reaches every Homey that installs the app. These statements are researched from Athom's documentation and have not been tested here.

### 2. One API connection in Safera Cloud

1. Sign in at <https://cloud.safera.com/>. The account needs a verified email address.
2. Open **Advanced settings** at the bottom of the page, then **Settings**. Under the heading **API**, press **Create new API connection**. Give it a name that users will recognise, for example "Safera for Homey (community app)". Safera's consent page shows users the name of the partner they share with, and this name is most likely what it shows.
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

A build without all six values still starts, but it is limited:

| Missing | Result |
|---|---|
| Any of the four webhook values | Nothing can be received. Devices are unavailable, and pairing shows "The app is not ready yet" |
| Only `SAFERA_SID` or `SAFERA_TOKEN` | Devices that are already paired keep receiving. Pairing starts with the setup guide, where the user creates an API connection in their own Safera Cloud account and enters the two codes. "Sign in to Safera again" in Repair works once that is done |

### 4. First real test

See [docs/testing.md](docs/testing.md). It needs a person who owns a Safera stove guard and agrees to take part.

To see what Safera really sent, also when no Homey received it, use **Trigger count** and **View last request** on each webhook in Homey Developer Tools (researched, not yet used by this project). Diagnostics in the app (`lastShapes`) can only be read once a device is paired.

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
