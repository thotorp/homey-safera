# Safera Cloud research

Revised: 2026-12-22

This document separates what Safera has documented, what has been checked locally, what is inferred and what is still unknown. Nothing here has been verified against a live Safera account or a physical stove guard yet. The developer does not own a Safera stove guard. He is building the app for a friend, so all real verification happens with her account and with her consent.

## Decision

**Transport: push.** Safera Cloud has an official "API connection" that sends HTTP POST webhooks to three addresses chosen by the owner of the connection. There is no documented read (pull) API. The app receives the webhooks through Homey's CloudWebhook service and never calls Safera.

**One shared API connection.** The app developer creates one API connection in his own Safera Cloud account, once. Every user of the app shares it. A user creates nothing in Safera Cloud: the pairing wizard opens Safera's own consent page, the user signs in with email, Google or Facebook, presses Agree, ticks the stove guard and presses Connect.

**Routing in Homey's webhook service.** Safera sends all users' messages to the same addresses. Two Homey cloud webhooks receive them:

| Webhook | Key path | Receives | Each Homey registers |
|---|---|---|---|
| Device | `body.data.id` | Events and daily logs | The serial numbers paired on it |
| User | `body.data.rid` | User info | A one-time code, only while a sign-in is open |

The data path is Safera Cloud, then webhooks.athom.com, then the user's own Homey. The developer runs no server and receives no data, but is the "partner" named on Safera's consent page and supplies the privacy and terms links that page shows (`docs/privacy.md`, `docs/terms.md`).

**The price of this decision** is that the device serial number is the only routing key, and it is not a secret. This is stated openly in `SECURITY.md` and under "Design consequences" below.

Not used, by decision: BLE, local Wi-Fi polling, MQTT, and the portal's internal Firebase backend. The portal signs users in with Firebase Authentication (email, Google, Facebook) and reads Firestore directly from the browser. That is Safera's private application backend, not a published API. This app does not sign in to it, does not read from it and does not write to it.

## Sources

| Ref | Source | Access |
|---|---|---|
| A | Safera support article, "Safera Sense cloud connectivity use cases", https://support.safera.com/en/support/solutions/articles/13000087537-guide-safera-sense-cloud-connectivity-use-cases | Public |
| B | Documentation text of the "Docs" tab of the API connection view in Safera Cloud. The text is part of the portal's public static files under `https://cloud.safera.com/advanced/assets/js/API/` (`apiView.js`, `apiEvent.js`, `apiStoveGuardView.js`, `apiUtils.js`) | Public, read 2026-12-22 without signing in |
| C | The public consent pages `https://cloud.safera.com/advanced/partner_login.html` and `partner_share.html` | Public, read 2026-12-22 without signing in |
| D | Product pages on safera.com (Safera Cloud, Sense Wi-Fi, Sense Integral, Safera App) | Public |
| E | Android app `fi.safera.safera` 1.10.6-89, file supplied by the owner from APKPure, SHA-256 `59b921705219eb41037cfa8a48ba4b014ffd271c485a2ff2e41acff7224ae3bd`. Provenance is a third-party mirror, not Google Play, so it is treated as unverified. Static string search for host names only. The app was never executed, nothing was decompiled into this repository, and no file from it is stored here | Local |
| F | Homey Apps SDK documentation, https://apps.developer.homey.app/cloud/webhooks | Public |

No Safera source code, artwork or data is redistributed in this repository. Field names and event codes are reproduced because they are the interface contract.

## Evidence table

Status values: **Documented** (stated by Safera), **Checked** (documented and confirmed by a local calculation), **Inferred** (reasonable, not stated), **Unknown**.

| # | Claim | Status | Ref |
|---|---|---|---|
| 1 | The API connection is created in the Safera Cloud web portal under Advanced settings, Settings, "Create new API connection" / "API connection settings" | Documented | A, B |
| 2 | Creating one requires a verified email address | Documented | B |
| 3 | Delivery is HTTP POST with `Content-Type: application/json` to three separate addresses: Daylog, Event, User info | Documented | B |
| 4 | The service can only be switched on when all three addresses, a Privacy Policy URL and a Terms of Service URL are filled in | Documented | B |
| 5 | Each connection has an ACCOUNT SID and a renewable AUTH TOKEN | Documented | B |
| 6 | A device only sends data after its owner has activated it through `partner_login.html?sid=&token=&redirect=&rid=` (`rid` optional, max 50 characters, returned in User info) | Documented | B, C |
| 7 | The activation page signs the user in with Safera's own login (email, Google, Facebook), shows a consent text and lets the owner tick devices | Documented | C |
| 8 | Events are sent in real time. Payload: `data.id` plus `data.event` with `v`, `code`, `param`, `p2`, `p3`, `p4`, `timestamp` (Unix seconds), `timezone` (seconds from GMT) | Documented | B |
| 9 | Event codes 0 to 32 and 130 to 135 with the meanings listed in `lib/cloud/events.js` | Documented | B |
| 10 | Experimental air quality alarms are numbered `100 + X`; the values of X are not given | Documented (incomplete) | B |
| 11 | Daylog is sent "generally at midnight", holds 24 hours in 30 minute slots, and can arrive late or as a burst | Documented | B |
| 12 | Daylog payload: `data.id` plus `data.daylog` as a serialized byte buffer (`{"type":"Buffer","data":[...]}`) of 512 bytes, record version 4, little endian, with the field order implemented in `lib/cloud/daylog.js` | Documented | B |
| 13 | The documented field sizes add up to exactly 512 bytes without padding | Checked | B |
| 14 | The checksum is CRC16-CCITT with start value 0xFFFF over bytes 0 to 507. Safera's own example record validates with exactly this, and with no other common variant | Checked | B |
| 15 | Daylog `unix_epoch` is local time and marks the end of the record; subtract `timezone_sec` for UTC | Documented | B |
| 16 | Slot 0 is the oldest slot. In Safera's example the record ends at local midnight, CO₂ falls through the first slots (night) and cooking is flagged in slots 33 to 35 (late afternoon) | Inferred from the example | B |
| 17 | Sense Wi-Fi reports temperature and humidity; Sense Pro and Sense CR also report PM2.5, TVOC and eCO₂ | Documented | A |
| 18 | How a model without air quality sensors fills those fields | Unknown | |
| 19 | Whether the event `timestamp` is UTC or local time like the daylog | Unknown | |
| 20 | Whether the webhook requests carry any signature, token or identifying header | Unknown. Nothing is documented | B |
| 21 | Retry behaviour, timeouts, expected response codes, source addresses | Unknown | |
| 22 | Whether Safera accepts addresses with a query string | Unknown. The design does not depend on it: `?t=` is only a label | |
| 23 | Whether the JSON on the wire is strict JSON. The event and user examples in the documentation are written as JavaScript literals | Unknown | B |
| 24 | User info contains email, phone number, name, city, country and a device list. The documentation shows devices as objects (`deviceID`, `deviceName`); the consent page builds a list of plain id strings | Documented, two shapes | B, C |
| 25 | `battery_voltage_mean` is documented as millivolts, but Safera's example decodes to 24492, which cannot be a battery voltage in millivolts | Documented, contradicted by the example | B |
| 26 | The Android app contains no cloud API host names other than links to `cloud.safera.com` and the support site | Checked | E |
| 27 | Support for Sense Integral and RørosHetta through the API connection | Unknown. Marketing mentions an API for Integral | D |
| 28 | Terms of use for third parties using the API connection | Unknown. None found | |
| 29 | A subscription requirement for the API connection | Unknown. None stated | A, D |
| 30 | The consent page sends User info twice. After **Agree**: the account details and a listing of the registered devices on the account as objects (`deviceID`, `deviceName`), before any device is ticked. After **Connect**: the same details with the ticked devices, plus those already shared, as plain serial strings. **Cancel** sends nothing more | Documented in the page script. Not observed on the wire | C |
| 31 | The User info fields are `email`, `rid`, `phone_number`, `profile_picture`, `display_name`, `city`, `country`, `created_timestamp` and `devices`. The documentation also lists `company` | Documented | B, C |
| 32 | The consent page does not POST to the partner itself. It stores the User info as a JSON string, next to the address and the `rid`, in a document in Safera's database. The step that turns that document into the POST is not visible. Whether `data` then arrives as a JSON object, as the documentation example shows, or as a string, is unknown | Unknown | B, C |
| 33 | Whether `data` arrives as a JSON object for events and daily logs | Unknown. The documentation examples show an object | B |
| 34 | Homey's webhook service forwards a request to every Homey whose registered `$key` or `$keys` contains the value at the webhook's key path. A key path may use `body`, `headers` and `query` | Documented | F |
| 35 | Whether the key paths `body.data.id` and `body.data.rid` resolve for Safera's requests. They can only do so if `data` is an object in a JSON body | Unknown | F |
| 36 | Adding `homey=<cloud id>` to the query of a webhook address forwards the request straight to that one Homey | Documented | F |
| 37 | User info is sent again when the user toggles sharing for a sensor or changes account details, and is no longer sent once all devices are unshared | Documented | B |
| 38 | The consent page reads the partner's User info address in the browser and compares the token there, so the address, the SID and the token are visible to every user who signs in | Documented in the page script | C |
| 39 | The format of real serial numbers. The only example in the documentation is `Sense_` followed by six hexadecimal characters | Unknown | B |
| 40 | Whether a Safera account without a stove guard can create an API connection | Unknown. Only the verified email address is stated | B |
| 41 | The consent page offers sharing only for devices the signed-in user owns, not for devices where the user is a guest | Documented in the page script | C |

## How uncertainty is handled in the code

| Unknown | Handling |
|---|---|
| 18 | Air quality capabilities are added only after a daily log contains a non-zero eCO₂ value. A real eCO₂ sensor never reports 0 ppm. Without that, PM2.5, TVOC and AQI are treated as unknown, not as zero |
| 19 | Both interpretations are computed and the one closest to the time of receipt, without lying in the future, is used. The choice is counted per device and shown in diagnostics (`eventTimeBasis`) so that the first real events settle the question |
| 20, 21 | There is nothing to authenticate with, so the app does not pretend to. An event or daily log is accepted only for a serial number paired on this Homey. User info is accepted only with a one-time code from a sign-in that is open right now. Messages are rate limited, size limited, checked for plausible time and deduplicated by content. What this does not prevent is listed in `SECURITY.md` |
| 22 | The app never reads the query string. `?t=event`, `?t=daylog` and `?t=user` only make the addresses readable. If Safera rejects query strings, Event and Daylog can share the bare device address, because the type is decided from the content |
| 23, 32, 33 | The parser accepts an object, a JSON string, and a `data` value that is itself a JSON string. But routing happens before the parser, in Homey's webhook service. If `data` is not an object in a JSON body, the key paths find nothing and no Homey receives the message. The symptom is a pairing wizard that keeps waiting |
| 35 | Not handled in code. It has to be settled by the first real sign-in. If it fails, the key paths must be changed in Homey Developer Tools, or the routing must move to a value Safera does send in a reachable place |
| 24, 30 | Both device list forms are accepted. The object form is treated as a listing, the string form as the confirmed share. If the confirmation never arrives, the wizard lets the user continue from the listing. Only the device list and `rid` are read. All personal fields are ignored and never stored or logged |
| 25 | The value is decoded as `batteryRaw` and is not shown anywhere. There is no battery voltage or percentage capability |
| 10 | Unknown codes become a generic notice with their number. They never change alarm state |

### The tool for settling the wire format

Diagnostics (device, Settings, Repair, Diagnostics) contain `lastShapes`: the field names and value types of the last message received on each webhook, and for text values their length. No values are kept. A message that was rejected as malformed is described too, so a body in an unexpected form still shows up. One look at `lastShapes` after the first real event and the first real User info answers items 23, 32 and 33.

It shows the body only. It does not show request headers, so it cannot answer item 20.

If key-path routing does not work at all, nothing reaches the app and `lastShapes` stays empty. For that case Homey documents a second way to route (item 36): add `homey=<cloud id>` to the query of an address and the request goes straight to that Homey, whatever the body looks like. The developer can put that on the addresses of the API connection for a first capture. It must be removed again before anyone else uses the app, because it sends every user's messages to that one Homey. Diagnostics are reached through Repair, so a device must be paired before `lastShapes` can be read.

## Design consequences

- **One shared connection, routed on serial number.** Users create nothing and paste nothing, which is what makes setup short. In return the serial number is the only routing key. Safera does not sign its webhooks (item 20), and the addresses, the SID and the token are visible to users (item 38). Someone who knows another person's serial number and the device webhook address can POST false events to that person's Homey. Someone who extracts the app's webhook secret and knows a serial number can register for that device and receive its events. The app cannot control the stove guard, so the worst case is false, hidden or overheard notifications. It cannot be closed fully unless Safera signs its messages. If serial numbers are as short as the documentation example (item 39), they can be guessed.
- **User info is better protected than events.** It is routed on a random one-time code (96 bits, 30 minutes) that only the Homey and the user's browser know. Homey listens on the user webhook only while a sign-in is open.
- **The developer is a named party but not a recipient.** The addresses of the shared connection point at Athom's webhook service, not at a server of the developer. Whoever owns the connection can change those addresses, so users have to trust the developer on this.
- **Athom's webhook service sees every message,** including User info with the account details.
- **User info is sent on Agree, before a device is ticked** (item 30), and again later when sharing or account details change (item 37). Later messages carry no code that any Homey listens for, so the app does not receive them.
- **No account-wide discovery outside sign-in.** Devices become visible to Homey only through the User info of a sign-in that this Homey opened. An event never makes a device available for pairing.
- **No current-state query.** There is no way to ask Safera whether an alarm is active right now. State starts as unknown, and an active alarm is never cleared by silence.
- **Measurements arrive once a day.** Alarms and cooking arrive in real time. Homey's Insights API cannot record historical timestamps, so the 48 daily samples are not written to Insights. The latest sample is shown with its real observation time.
- **Renewing the token breaks sign-in.** The token is part of the app's configuration. If it is renewed in Safera Cloud, no installed copy can open the consent page until a new version is published. Whether already shared devices keep sending is unknown.

## What is needed to finish verification

None of this has been done yet.

1. Two webhooks in Homey Developer Tools with the key paths `body.data.id` and `body.data.rid`.
2. One API connection in the developer's Safera Cloud account, with the Event and Daylog addresses on the device webhook, the User info address on the user webhook, and the privacy and terms links. This also answers item 40.
3. The six values in `env.json`, and the app installed on the Homey under test.
4. A person who owns a stove guard, and who has been told what is sent when she presses Agree, signs in from the pairing wizard and shares it. If the wizard reaches the device list, items 32 and 35 are settled for User info.
5. A manual connection test from the Safera app (event 24). If it reaches the device, items 33 and 35 are settled for events. Diagnostics then answer items 19 and 23.
6. One night's daily log: settles items 16 and 18 for that model.
7. A look at the request headers of one real message, to settle item 20. The app does not record headers, so this needs a separate capture.
8. If step 4 or 5 fails: a first capture with `homey=<cloud id>` on the addresses, as described above.
9. Sanitized copies of the real payloads stored outside the repository, then turned into anonymized fixtures.
10. Safera's answer on two questions: whether community use of the API connection is acceptable (item 28), and whether its webhooks can be signed.
