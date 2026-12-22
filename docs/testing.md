# Testing

Revised: 2026-12-22

## Automated

```sh
npm run lint
npm test
homey app validate --level publish
```

No dependencies are installed. Tests use Node's built-in runner. `npm run lint` also regenerates `app.json` and fails if it was out of step with `tools/build-manifest.js`.

| File | Covers |
|---|---|
| `test/cloud.test.js` | Daily log decoding and rejection (length, checksum, bytes, version, shape), event code table, event time basis, parsing of events, daily logs and user info, both device list forms in user info, the form of the one-time code, telling events from daily logs by content, the sign-in link, the three partner addresses and the two key paths, masking |
| `test/state.test.js` | Freshness, dedupe, the unknown starting state, alarm, cooking, error, water and battery state, out-of-order and late events, notices, daily log ordering, the quiet full day rule, capability selection, data quality, restart, the event time basis counter, diagnostics redaction |
| `test/router.test.js` | Event router: routing to paired devices, rejection of unpaired serial numbers, duplicates across restart, rejection categories, rate limit, user info only with a one-time code from an open session, the two-message consent flow in either order, marking of already paired devices, session expiry and limits, listeners, failing handlers, the shape summary. Webhook manager: nothing registered without keys, registration and routing by webhook, no traffic for an unchanged key list, replacement on change, serialised syncs, unregistering on the last key, retry after failure, missing configuration, stop |
| `test/homey.test.js` | `app.js`, `driver.js` and `device.js` loaded against a stub of the `homey` module. Manifest invariants (read-only, local platform, cards match the code). App: listening for exactly the paired serial numbers, one registration for several devices, configuration fallback to app settings, missing configuration, failed registration and retry, shutdown. Device: unknown start, no capability listeners, live and old events, other serial numbers, daily log and capabilities, restart, stale and recovered, cleanup. Flow conditions: unknown stops the Flow. Pairing: sign in and share, user info for another Homey, forged user info, replacing a one-time code, error states, no credentials exposed to the view. Repair: masked overview, connection test for this device only, sharing again only when this device is included, cancelling, redacted diagnostics |

`test/helpers/homey-stub.js` is the stub. It refuses a second registration of the same webhook, so a leak would fail the tests. The test helper in `test/homey.test.js` delivers a message to the app only when its key is in the registered list, as Athom's webhook service is documented to do.

All fixtures in `test/helpers/fixtures.js` are synthetic and built from the documented format. They are not evidence of what Safera sends. Real captures belong in `private/`, which is ignored by git.

Safera's own documentation example was decoded locally to confirm the layout and checksum. It is not stored in this repository.

## What the automated tests cannot show

They prove that the code does what the documentation describes. They cannot prove that Safera and Athom's webhook service behave as documented. In particular:

- whether Safera's JSON body has `data` as an object, which key-path routing depends on,
- whether Homey's key paths `body.data.id` and `body.data.rid` match as assumed,
- whether event timestamps are UTC or local time,
- the slot order of the daily log,
- how a model without air quality sensors fills those fields.

## Manual, on a Homey Pro

**Not done yet.** To be recorded here with date, Homey firmware, app version and stove guard model.

The developer does not own a Safera stove guard. The first real test is done together with a person who owns one, using her Safera account and with her consent. Before she signs in she must know that pressing Agree sends her account details (email address, phone number, name, city, country) and device list through Athom's webhook service to the Homey under test. See [privacy.md](privacy.md).

### Preparation, by the developer

1. Do the one-time setup in the README: two webhooks in Homey Developer Tools, one API connection in Safera Cloud, six values in `env.json` (see `env.example.json`).
2. `homey app install` on the Homey under test.
3. Check the app log line "Env keys present". If it says "(none)", use one of the fallbacks described in the README.

### Steps

1. Add the device: **Safera**, **Safera stove guard**, **Sign in to Safera**. The owner signs in on Safera's page, presses Agree, ticks the stove guard and presses Connect. Expect the wizard to go from "Waiting for you to sign in at Safera…" to "You are signed in…" to the device list. This proves key-path routing for user info.
2. Open Repair. Expect "Homey is listening: Yes".
3. Open **Test connection**, then run the Wi-Fi connection test in the Safera app. Expect success within three minutes, and the "Any Safera event was received" card to fire with code 24. This proves key-path routing for events.
4. Open **Diagnostics** and save the text. `lastShapes` shows the field names and types of the last message on each webhook, and `eventTimeBasis` shows how the event time was read.
5. Cook normally. Expect "Cooking started" and "Cooking ended".
6. Wait one night. Expect temperature and humidity, sensor data fresh then delayed, and the "A daily log was received" card. Save Diagnostics again.
7. Restart the app. Expect the state to be unchanged and no cards to fire.
8. Open Repair, **Sign in to Safera again**, and close it midway. Expect nothing to change.
9. Delete the device. Expect the app to stop listening for the serial number.

Never provoke a stove alarm to test. Use the connection test and normal cooking only.

### If nothing arrives

If the wizard stays on "Waiting for you to sign in at Safera…" although the owner has pressed Agree, the most likely cause is that Athom's service cannot find the key in the body. Homey documents a second way to route a webhook: add `homey=<cloud id of the Homey>` to the query of an address, and the message goes straight to that one Homey whatever the body looks like. The developer can put that on the three addresses in the API connection for a first capture, for example `...?t=user&homey=<cloud id>`, repeat the sign-in and read `lastShapes` in Diagnostics.

This is for the first capture only. With `homey=` on the shared connection, every user's messages go to that one Homey, so it must be removed before anyone else uses the app. It has not been tried.

Two limits to know about. The app registers a webhook only when it has a key to listen for, so the sign-in must be open (user webhook) or a device must be paired (device webhook) for anything to be received. And Diagnostics are reached through Repair, which needs a paired device. If pairing cannot complete even with `homey=`, the body has a form the parser does not accept, and the shape has to be found another way. The app does not write message shapes to its log.

Diagnostics show the body only. They do not show request headers, so they cannot tell whether Safera sends a signature.

## After the first capture

Update the evidence table in [cloud-research.md](cloud-research.md), the status note in the README and this page. Turn sanitized captures into anonymized fixtures. Never commit the captures themselves.
