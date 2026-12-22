# Safera Cloud research

Revised: 2026-12-22

This document separates what Safera has documented, what has been checked locally, what is inferred and what is still unknown. Nothing here has been verified against a live Safera account or a physical stove guard yet. The developer does not own a Safera stove guard. He is building the app for a friend, so all real verification happens with her account and with her consent.

## Decision

**Transport: push.** Safera Cloud has an official "API connection" that sends HTTP POST webhooks to three addresses chosen by the owner of the connection. There is no documented read (pull) API. The app receives the webhooks through Homey's CloudWebhook service and never calls Safera.

**One shared API connection.** The app developer creates one API connection in his own Safera Cloud account, once. Every user of the app shares it. A user creates nothing in Safera Cloud: the pairing wizard opens Safera's own consent page, the user signs in with email, Google or Facebook, presses Agree, ticks the stove guard and presses Connect.

**Routing in Homey's webhook service.** Safera sends all users' messages to the same addresses. Two Homey cloud webhooks receive them:

| Webhook | Key path | Receives | Each Homey registers |
|---|---|---|---|
| Device | `body.data.id` | Events and daily logs | The serial numbers that are paired on it and that Safera confirmed as shared in a sign-in opened on it. At most four |
| User | `body.data.rid` | User info | A one-time code, only while a sign-in is open |

The data path is Safera Cloud, then webhooks.athom.com, then the user's own Homey. The developer runs no server and no data is sent to him, but he can look at the last request on each webhook in Homey Developer Tools (W9 below), and he is the "partner" named on Safera's consent page and supplies the privacy and terms links that page shows (`docs/privacy.md`, `docs/terms.md`).

**The price of this decision** is that a stove guard's messages are identified only by its serial number, which is not a secret, and that nothing Safera sends is signed. This is stated openly in `SECURITY.md` and under "Design consequences" below.

**Pairing depends on one unobserved detail:** that the User info Safera sends after Connect lists the shared devices as plain strings (item 30). The app treats only that form as a confirmed share. If Safera sends objects there, nobody can pair and the rule must change.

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
| G | Homey Apps SDK v3 reference and source for `ManagerCloud.createWebhook` and `CloudWebhook`, https://apps-sdk-v3.developer.homey.app/ | Public |
| H | The webhook page in Homey Developer Tools, https://tools.developer.homey.app/webhooks | Needs a developer account |
| I | Source code of published Homey apps that use cloud webhooks | Public |

No Safera source code, artwork or data is redistributed in this repository. Field names and event codes are reproduced because they are the interface contract.

## Evidence table

Status values: **Documented** (stated by Safera or Athom), **Checked** (documented and confirmed by a local calculation), **Inferred** (reasonable, not stated), **Unknown**. Nothing in the table has been observed on the wire. What has been researched about Homey's webhook service is listed separately under "Homey webhook routing".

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
| 30 | The consent page sends User info twice. After **Agree**: the account details and a listing of the registered devices on the account as objects (`deviceID`, `deviceName`), before any device is ticked. After **Connect**: the same details with the ticked devices, plus those already shared, as plain serial strings. **Cancel** sends nothing more | Documented in the page script. Not observed on the wire. Pairing depends on the string form after Connect | C |
| 31 | The User info fields are `email`, `rid`, `phone_number`, `profile_picture`, `display_name`, `city`, `country`, `created_timestamp` and `devices`. The documentation also lists `company` | Documented | B, C |
| 32 | The consent page does not POST to the partner itself. It stores the User info as a JSON string, next to the address and the `rid`, in a document in Safera's database. The step that turns that document into the POST is not visible. Whether `data` then arrives as a JSON object, as the documentation example shows, or as a string, is unknown | Unknown | B, C |
| 33 | Whether `data` arrives as a JSON object for events and daily logs | Unknown. The documentation examples show an object | B |
| 34 | Homey's webhook service forwards a request to every Homey whose registered `$key` or `$keys` contains the value at the webhook's key path. A key path may use `body`, `headers` and `query` | Documented | F |
| 35 | Whether the key paths `body.data.id` and `body.data.rid` resolve for Safera's requests. They can only do so if `data` is an object in a JSON body | Unknown | F |
| 36 | What `homey=<id>` in the query of a webhook address does on a webhook that has a key path | Unknown. Not documented for that case. Not used and not recommended | F |
| 37 | User info is sent again when the user toggles sharing for a sensor or changes account details, and is no longer sent once all devices are unshared | Documented | B |
| 38 | The consent page reads the partner's User info address in the browser and compares the token there, so the address, the SID and the token are visible to every user who signs in | Documented in the page script | C |
| 39 | The format of real serial numbers. The only example in the documentation is `Sense_` followed by six hexadecimal characters | Unknown | B |
| 40 | Whether a Safera account without a stove guard can create an API connection | Unknown. Only the verified email address is stated | B |
| 41 | The consent page offers sharing only for devices the signed-in user owns, not for devices where the user is a guest | Documented in the page script | C |

## Homey webhook routing

Everything in this section is researched from Athom's documentation (F), the SDK reference and source (G), the webhook page in Homey Developer Tools (H) and the source of published apps that use cloud webhooks (I). **None of it has been tested by this project.** Every row is marked accordingly, and the first real test has to confirm the rows the app depends on.

| # | Fact | Status | What the app does with it |
|---|---|---|---|
| W1 | A webhook has one key path. Routing on two different values needs two webhooks | Researched, not tested | Two webhooks: `body.data.id` for events and daily logs, `body.data.rid` for user info |
| W2 | An app registers with `createWebhook(id, secret, { $keys: [...] })` | Researched, not tested | `webhook-manager.js` registers exactly the keys wanted right now |
| W3 | There is no call that updates the keys of a registration. A new `createWebhook` with the same id replaces the previous `CloudWebhook` object in the SDK | Researched, not tested | Every change is unregister, then create. There is a short gap, and if the create fails the Homey receives nothing until a retry succeeds |
| W4 | All Homeys that have registered a matching key receive the message | Researched, not tested | Nothing can be done about it in the app. It is what makes overhearing possible, see "Design consequences" |
| W5 | Sending to a webhook needs no secret | Researched, not tested | The app treats every message as unauthenticated |
| W6 | The webhook secret only guards registration, and it is delivered to every Homey that installs the app | Researched, not tested | The secret is not treated as protection |
| W7 | The app receives only the headers, the query and the body of a request | Researched, not tested | Only the body is read. Headers and query are ignored |
| W8 | GET and HEAD probes arrive with the body `{}` | Researched, not tested | An empty body is counted as a probe and is not reported as a problem |
| W9 | Homey Developer Tools shows "Trigger count" and "View last request" for each webhook | Researched, not tested | This is the way to see what Safera really sent, also when no Homey matched the key. See below |
| W10 | What `?homey=<id>` does on a webhook that has a key path is not documented | Researched, not tested | Not used. It must not be recommended, not even for a first capture |
| W11 | No limits on rate, size or number of keys are documented | Researched, not tested | The app sets its own: 16 KiB per body, 60 messages per minute per followed stove guard, 600 per minute per Homey for everything else, at most four serial numbers and four one-time codes registered |
| W12 | Registration can fail, and published apps retry it | Researched, not tested | A failed registration is retried after 30 seconds, then with a doubling delay up to 15 minutes |

## How uncertainty is handled in the code

| Unknown | Handling |
|---|---|
| 18 | Air quality capabilities are added only after a daily log contains a non-zero eCO₂ value. A real eCO₂ sensor never reports 0 ppm. Without that, PM2.5, TVOC and AQI are treated as unknown, not as zero |
| 19 | The order between events never depends on it: events are ordered by the stove guard's own timestamps. For freshness, both readings are computed. An event where exactly one reading lies within five minutes of the time of receipt counts as evidence for that reading, the evidence is counted per stove guard, and a reading decides once it has at least two pieces of evidence and more than twice as many as the other. Until then the reading that looks on time is used, and otherwise the one closest to the time of receipt. The choice is counted per device and shown in diagnostics (`eventTimeBasis`) so that the first real events settle the question |
| 20, 21 | There is nothing to authenticate with, so the app does not pretend to. An event or daily log is accepted only for a serial number that is paired on this Homey and was confirmed as shared in a sign-in opened on this Homey. User info is accepted only with a one-time code from a sign-in that is open right now. Messages are rate limited (600 per minute per Homey, 60 per minute per stove guard), size limited, checked for plausible time and deduplicated by content. What this does not prevent is listed in `SECURITY.md` |
| 22 | The app never reads the query string. `?t=event`, `?t=daylog` and `?t=user` only make the addresses readable. If Safera rejects query strings, Event and Daylog can share the bare device address, because the type is decided from the content |
| 23, 32, 33 | The parser accepts an object, a JSON string, and a `data` value that is itself a JSON string. But routing happens before the parser, in Homey's webhook service. If `data` is not an object in a JSON body, the key paths find nothing and no Homey receives the message. The symptom is a pairing wizard that keeps waiting |
| 35 | Not handled in code. It has to be settled by the first real sign-in, by looking at "Trigger count" and "View last request" in Homey Developer Tools. If it fails, the key paths must be changed in Homey Developer Tools, or the routing must move to a value Safera does send in a reachable place |
| 24, 30 | Both device list forms are read. The object form is treated as a listing and confirms nothing. Only the string form is a confirmed share, and only a confirmed share lets a device be paired and listened for. There is no way to continue from the listing alone. If Safera in reality sends objects after Connect, nobody can pair and this rule must change. Only the device list and `rid` are read. All personal fields are ignored and never stored or logged |
| 25 | The value is decoded as `batteryRaw` and is not shown anywhere. There is no battery voltage or percentage capability |
| 10 | Unknown codes become a generic notice with their number. They never change alarm state |

### The tools for settling the wire format

**Homey Developer Tools comes first.** Each of the two webhooks has a "Trigger count" and a "View last request" (W9, researched, not tested). They belong to Athom's service, not to the app, so they show what Safera really sent even when no Homey matched the key and nothing reached the app:

- A trigger count that goes up when the owner presses Agree, or runs a connection test, shows that Safera's request reached the webhook at all.
- "View last request" shows the request itself: whether `data` is an object in a JSON body (items 23, 32, 33), whether `data.rid` and `data.id` are where the key paths expect them (item 35), and after Connect whether `devices` is a list of plain strings (item 30).
- If the trigger count goes up but the wizard keeps waiting, the request arrived but the key did not match. The last request then shows why.

Whether "View last request" also shows the request headers has not been checked. If it does, it answers item 20 as well.

The last request on the user webhook is a User info message with the account details of the person who signed in. During the first test that is the stove guard's owner, who must be told beforehand that the developer will look at it. Nothing from it may be copied into the repository.

**Diagnostics in the app come second.** Diagnostics (device, Settings, Repair, Diagnostics) contain `lastShapes`: the field names and value types of the last message received on each webhook, and for text values their length. No values are kept. A message that was rejected as malformed is described too. Two limits:

- Diagnostics are reached through Repair, so `lastShapes` **needs a paired device**. It cannot help when the first sign-in fails, which is exactly the case where the format is in doubt.
- It shows the body only, and only what reached this Homey. It does not show request headers, so it cannot answer item 20.

## Design consequences

- **One shared connection, nothing signed.** Users create nothing and paste nothing, which is what makes setup short. In return a stove guard's messages are identified only by its serial number. Safera does not sign its webhooks (item 20), the addresses, the SID and the token are visible to users (item 38), and sending to a webhook needs no secret (W5).
- **False events.** Anyone who knows a serial number and the device webhook address can POST false events and daily logs to the Homey that follows that stove guard.
- **Overhearing.** User info is unsigned too. Someone who has the app on their own Homey and knows another person's serial number can forge a User info POST that carries their own one-time code and that serial number as a confirmed share. The code is visible in their own sign-in link, and the user webhook address can be learned. The genuine app then confirms and pairs that serial number, and because every Homey with a matching key receives the message (W4), that Homey receives the other person's events and daily logs from then on. It requires that the other person has shared the stove guard with the same connection. It requires no secret from the app. The app limits it to four serial numbers per Homey and cannot prevent it.
- **Only Safera can close it.** The app cannot control the stove guard, so the worst case is false, hidden or overheard notifications. Only signed webhooks from Safera can close the two cases above. If serial numbers are as short as the documentation example (item 39), they can be guessed.
- **Genuine User info is not overheard.** It is routed on a random one-time code (96 bits, 30 minutes) that only the Homey and the user's browser know, and Homey listens on the user webhook only while a sign-in is open. That protects the account details in a genuine message. It does not make User info trustworthy, as the overhearing case shows.
- **The developer is a named party but not a recipient.** The addresses of the shared connection point at Athom's webhook service, not at a server of the developer. Whoever owns the connection can change those addresses, and whoever owns the webhooks can look at the last request each one received (W9), so users have to trust the developer on this.
- **Athom's webhook service sees every message,** including User info with the account details.
- **User info is sent on Agree, before a device is ticked** (item 30), and again later when sharing or account details change (item 37). Later messages carry no code that any Homey listens for, so the app does not receive them.
- **No account-wide discovery outside sign-in.** Devices can be paired only from the confirmed share in the User info of a sign-in that this Homey opened. The listing sent on Agree is not enough, and an event never makes a device available for pairing.
- **A Homey follows at most four stove guards.** The limit bounds the overhearing case. It is also a real limit for a user with more than four.
- **No current-state query.** There is no way to ask Safera whether an alarm is active right now. State starts as unknown, and an active alarm is never cleared by silence.
- **Measurements arrive once a day.** Alarms and cooking arrive in real time. Homey's Insights API cannot record historical timestamps, so the 48 daily samples are not written to Insights. The latest sample is shown with its real observation time.
- **Renewing the token breaks sign-in.** The token is part of the app's configuration. If it is renewed in Safera Cloud, no installed copy can open the consent page until a new version is published. Whether already shared devices keep sending is unknown.

## What is needed to finish verification

None of this has been done yet.

1. Two webhooks in Homey Developer Tools with the key paths `body.data.id` and `body.data.rid`.
2. One API connection in the developer's Safera Cloud account, with a name users will recognise, the Event and Daylog addresses on the device webhook, the User info address on the user webhook, and the privacy and terms links. This also answers item 40.
3. The six values in `env.json`, and the app installed on the Homey under test.
4. A person who owns a stove guard, and who has been told what is sent when she presses Agree and that the developer will look at the last request in Developer Tools, signs in from the pairing wizard and shares it.
5. In Homey Developer Tools, after Agree: the trigger count of the user webhook has gone up, and "View last request" shows a JSON body with `data` as an object (items 32, 35).
6. Key-path matching fires: the trigger count goes up **and** the wizard moves from waiting to "You are signed in". Either one alone is not enough.
7. In Developer Tools, after Connect: the last request lists the shared devices as plain strings (item 30). **Pairing depends on it.** If Safera sends objects there, the wizard never reaches the device list, nobody can pair, and the rule for what counts as a confirmed share must change.
8. A manual connection test from the Safera app (event 24). In Developer Tools the trigger count of the device webhook goes up and the last request has `data` as an object with `id` (item 33). If the event also reaches the device, key-path matching works for events (item 35). Diagnostics then answer item 19 and show the body shape.
9. A second `createWebhook` after an unregister carries the new keys (W3). For the user webhook: "Sign in to Safera again" in Repair, after pairing, must reach "Safera confirms that this stove guard is shared with Homey". For the device webhook: delete the device, pair it again without restarting the app, and run the connection test again.
10. One night's daily log: settles items 16 and 18 for that model.
11. A look at the request headers of one real message, to settle item 20. The app does not record headers. If "View last request" does not show them, this needs a separate capture.
12. Sanitized copies of the real payloads stored outside the repository, then turned into anonymized fixtures.
13. Safera's answer on two questions: whether community use of the API connection is acceptable (item 28), and whether its webhooks can be signed.
