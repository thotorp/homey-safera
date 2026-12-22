# Testing

Revised: 2026-12-22

## Automated

```sh
npm run lint
npm test
homey app validate --level publish
```

No dependencies are installed. Tests use Node's built-in runner. `npm run lint` also regenerates `app.json` and fails if it was out of step with `tools/build-manifest.js`.

`npm test` runs 160 tests in four files. On a checkout without the optional private file described below, one of them is reported as skipped.

| File | Tests | Covers |
|---|---|---|
| `test/cloud.test.js` | 26 | Daily log decoding (time, slots, units, signed time zone, air quality unknown without eCO₂, battery flags, partial records) and rejection (length, checksum, bytes, version, shape). The checksum routine against the published CRC-16/CCITT-FALSE check value. Optionally Safera's own documentation example as a known answer, see below. Event code table, and that fire extinguishing and unknown codes never change alarm state. Event time: a single event is read as the delivery that looks on time, a decided device is read the same way for every event, and evidence must be repeated and one-sided before it decides anything. Parsing of events, daily logs and user info, JSON strings for body and data, decoder failures mapped to categories, that only devices and the one-time code are kept from user info, that plain serial strings mark the confirmed share, the form of the one-time code, telling events from daily logs by content. The sign-in link, the three partner addresses, masking |
| `test/state.test.js` | 51 | Freshness and dedupe. The unknown starting state. Alarm, cooking, error, water and battery state. An active alarm is never cleared by silence, a daily log or a lost link. Out-of-order, late and same-second events. Order follows the stove guard's own clock, also when it runs ahead of Homey's. How event times are read: evidence is counted per stove guard, a device that stamps local time is learned and its late events dated right, a queue flushed after an outage keeps its order and fires nothing as live, one event with a wrong clock or one false event changes nothing, a daylight saving change, and a clear dated ahead by a fast clock does not hide the alarm that follows. A late pair from an earlier alarm does not answer for an alarm that was missed. Alarm events close together count as one alarm, a missed alarm still triggers when its event arrives after the log, and an old log cannot say the battery is fine. Notices. Daily logs: latest sample, ordering and duplicates, the full quiet day rule and that only a log delivered on time can turn unknown into clear, a missed alarm turns clear into unknown, a log never clears or downgrades an active alarm, a log that arrives days late is history, error flags after a clear, battery flags and no announcement of an old battery warning. Total reset and "Forget remembered status" give unknown, never clear. The bounded list of alarm times. Capability selection, data quality, restart and garbage in stored state, diagnostics redaction |
| `test/router.test.js` | 27 | Event router: routing to paired devices, rejection of unpaired serial numbers and of paired serial numbers that were never confirmed, events never make a device available for pairing, duplicates across restart, rejection categories, the shared rate limit and the separate one per stove guard (a flood for one cannot starve another or a sign-in), user info only with a one-time code from an open session, a confirmed share is reported once per confirmation and a listing is not, the two-message consent flow in either order, marking of already paired devices, session expiry and limits, listeners, failing handlers, the shape summary and its safety against hostile bodies, and the limit per stove guard for bodies that arrive as JSON text. Webhook manager: nothing registered without keys, registration and routing by webhook, no traffic for an unchanged key list, replacement on change, serialised syncs, unregistering on the last key, a failed registration reported and retried on the next sync, missing configuration, stop |
| `test/homey.test.js` | 56 | `app.js`, `driver.js` and `device.js` loaded against a stub of the `homey` module. Manifest: read-only, local platform, cards match the code, and every trigger from the state machine carries exactly the declared tokens. App: listening for exactly the confirmed and paired serial numbers, never for an unconfirmed one, the limit of four, cleanup of a confirmation that never became a device, confirmations that survive a restart long after pairing, a damaged list of confirmations, a stove guard deleted while the app was not running, one registration for several devices, configuration fallback to app settings, missing configuration, a failed registration retried by itself with growing delay, a failure while adding a second device, retry by hand from repair, shutdown, the dedupe list across a restart. Device: unknown start, no capability listeners, live and old events, other serial numbers, messages arriving together applied in order, daily log and capabilities on evidence, the water alarm appearing with the first water event, no measurement and no false recovery from a late burst of old logs, restart, removal of leftover capabilities, stale and recovered, cleanup on delete. Flow conditions: unknown stops the Flow, freshness cards are false without data. Pairing: sign in and share with only the confirmed unpaired device offered, the message when four are already followed, user info for another Homey, user info with a code that is not open here, replacing a one-time code, a sign-in that expires by itself, error states, no credentials exposed to the view. Repair: masked overview, connection test for this device only, sharing again only when this device is included, signing in again bringing back a device whose confirmation was lost, forgetting remembered status, cancelling, redacted diagnostics |

`test/helpers/homey-stub.js` is the stub. It refuses a second registration of the same webhook, so a leak would fail the tests. The test helper in `test/homey.test.js` delivers a message to the app only when its key is in the registered list, as Athom's webhook service is documented to do.

All fixtures in `test/helpers/fixtures.js` are synthetic and built from the documented format. They are not evidence of what Safera sends. Real captures belong in `private/`, which is ignored by git.

### Optional known-answer test

`test/cloud.test.js` has one test that decodes the example daily log from Safera's own documentation and compares the result with known values (checksum, day count, time zone, end time, slot count, first sample, cooking slots). The example is Safera's and is not stored in this repository. The test reads it from `private/safera-doc-example.json`, a JSON file with the record at `data.daylog`. When that file is absent, as it is on a fresh checkout and in CI, the test is skipped and says so.

### The setup guide and the views

`test/homey.test.js` also covers the setup guide in pairing: what it offers to copy, that the two codes are checked and stored, that the connection survives a restart and can be replaced, that a connection that ships with the app cannot be changed, and that every text and element the two views use exists.

To look at the views without a Homey:

```sh
node tools/preview-views.js
```

and open <http://127.0.0.1:4173/>. The views are loaded unchanged, `Homey` is a stand-in that answers with made-up data, and the button styles only approximate Homey's own. It is for reading text and flow, in Norwegian and English.

## What the automated tests cannot show

They prove that the code does what the documentation describes. They cannot prove that Safera and Athom's webhook service behave as documented. In particular:

- whether Safera's JSON body has `data` as an object, which key-path routing depends on,
- whether Homey's key paths `body.data.id` and `body.data.rid` match as assumed,
- whether the message Safera sends after Connect lists the shared devices as plain strings. Pairing depends on it. If Safera sends objects there, nobody can pair,
- whether a second `createWebhook` after an unregister carries the new keys,
- whether event timestamps are UTC or local time,
- the slot order of the daily log,
- how a model without air quality sensors fills those fields.

The tests also cannot make the app tell a genuine message from a forged one. A user info message that carries a one-time code which is open on this Homey is accepted whoever sent it. See [SECURITY.md](../SECURITY.md).

## Manual, on a Homey Pro

**Not done yet.** To be recorded here with date, Homey firmware, app version and stove guard model.

The developer does not own a Safera stove guard. The first real test is done together with a person who owns one, using her Safera account and with her consent. Before she signs in she must know two things:

- pressing Agree sends her account details (email address, phone number, name, city, country) and device list through Athom's webhook service to the Homey under test, see [privacy.md](privacy.md),
- the developer will look at "View last request" in Homey Developer Tools during the test, and the last request on the user webhook is that same message with her account details. Nothing from it is copied or kept.

### Preparation, by the developer

1. Do the one-time setup in the README: two webhooks in Homey Developer Tools, one API connection in Safera Cloud, six values in `env.json` (see `env.example.json`).
2. Run `homey app run --remote` once and read the log line "Env keys present". If it says "(none)", use one of the fallbacks described in the README. Stop it again.
3. `homey app install` on the Homey under test. An installed app has no log stream, which is why the check is done first.
4. Open the two webhooks in Homey Developer Tools and note the "Trigger count" of each.

### Steps

"Trigger count" and "View last request" in Developer Tools are researched from Athom's tools and have not been used by this project yet. If they are not there, or look different, record that here.

1. Add the device: **Safera**, **Safera stove guard**, **Sign in to Safera**. The owner signs in on Safera's page and presses Agree. Expect the wizard to go from "Waiting for you to sign in at Safera…" to "You are signed in. Now tick your stove guard on Safera's page and press Connect."
2. In Developer Tools, user webhook: the trigger count has gone up, and "View last request" shows a JSON body where `data` is an object with `rid`. Together with step 1 this proves key-path routing for user info.
3. The owner ticks the stove guard and presses Connect. Expect the wizard to show the device list. In Developer Tools the trigger count has gone up again, and the last request has `devices` as a list of plain strings. This is the message pairing depends on.
4. Choose the device. Open Repair. Expect "Homey is listening: Yes".
5. Open **Test connection**, then run the Wi-Fi connection test in the Safera app. Expect success within three minutes, and the "Any Safera event was received" card to fire with the code of a connection test (24 for a manual test, according to Safera's documentation). In Developer Tools the trigger count of the device webhook has gone up, and the last request has `data` as an object with `id`. This proves key-path routing for events.
6. Open **Diagnostics** and save the text. `lastShapes` shows the field names and types of the last message on each webhook, and `eventTimeBasis` shows how the event time was read.
7. Open Repair, **Sign in to Safera again**, and complete it. Expect "Safera confirms that this stove guard is shared with Homey." This is a second registration on the user webhook with a new key, so it shows that a `createWebhook` after an unregister carries the new keys.
8. Cook normally. Expect "Cooking started" and "Cooking ended".
9. Wait one night. Expect temperature and humidity, sensor data fresh then delayed, and the "A daily log was received" card. Save Diagnostics again.
10. Restart the app. Expect the state to be unchanged, the device to be available, and no cards to fire.
11. Open Repair, **Sign in to Safera again**, and close it midway. Expect nothing to change.
12. Open Repair, **Forget remembered status**, and confirm. Expect alarm, cooking, error and battery to show as unknown, with measurements kept, until Safera reports something new.
13. Delete the device. Expect the app to stop listening for the serial number. Then pair it again without restarting the app and repeat the connection test. This is the same check as step 7 for the device webhook.

Never provoke a stove alarm to test. Use the connection test and normal cooking only.

### If nothing arrives

Start in Homey Developer Tools, not in the app. The trigger count and the last request tell what Safera really sent, also when no Homey matched the key and nothing reached the app.

| What you see | What it means | Next |
|---|---|---|
| The trigger count of the user webhook did not go up after Agree | Safera did not send to that address | Check that the API connection is switched on and that the User info address is right. Safera may not accept an address with a query string. If so, remove `?t=user` |
| The count went up, but the wizard still says "Waiting for you to sign in at Safera…" | The request arrived, but the key did not match | Look at the last request. If the body is not JSON, or `data` is a string and not an object, the key path `body.data.rid` cannot find the code. The key path or the design has to change |
| The wizard says "You are signed in…" but never shows the device list after Connect | Either Safera sent nothing on Connect (the count did not go up), or it sent the devices in a form the app does not count as a confirmed share | Look at the last request. If `devices` holds objects and not plain strings, nobody can pair, and the rule in `lib/cloud/push.js` has to change |
| The wizard says "Safera reports that no stove guard was shared." | The confirmed share arrived, but with no serial number the app accepts | Look at the form of the serial numbers in the last request |
| The trigger count of the device webhook does not go up during the connection test | Safera is not sending events for this stove guard | Check the Event address, and that the stove guard is shared |
| The device count goes up, but **Test connection** times out | The key did not match, or the app rejected the message | Compare `data.id` in the last request with the serial number in the Connect message. Repair's overview shows the category of the last rejected message |

Do not add `homey=<id>` to the addresses to force delivery. What it does on a webhook with a key path is not documented, and the addresses are shared by every user.

Two limits of the app's own tools. The app registers a webhook only when it has a key to listen for, so the sign-in must be open (user webhook) or a confirmed device must be paired (device webhook) for anything to be received. And Diagnostics are reached through Repair, so `lastShapes` needs a paired device and cannot help when the first sign-in fails. The app does not write message shapes to its log.

Diagnostics show the body only. They do not show request headers, so they cannot tell whether Safera sends a signature. Whether "View last request" shows headers has not been checked.

## After the first capture

Update the evidence table and the "Homey webhook routing" table in [cloud-research.md](cloud-research.md), the status note in the README and this page. Turn sanitized captures into anonymized fixtures. Never commit the captures themselves.
