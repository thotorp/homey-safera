# Safera Cloud research

Revised: 2026-12-22

This document separates what Safera has documented, what has been checked locally, what is inferred and what is still unknown. The implementation only relies on the first two groups. Nothing here has been verified against a live Safera account or a physical stove guard yet.

## Decision

**Transport: push.** Safera Cloud has an official "API connection" that sends HTTP POST webhooks to addresses chosen by the account owner. There is no documented read (pull) API. The app receives the webhooks through Homey's CloudWebhook service and never calls Safera.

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
| 22 | Whether Safera accepts addresses with a query string | Unknown, required by the current design | |
| 23 | Whether the JSON on the wire is strict JSON. The event and user examples in the documentation are written as JavaScript literals | Unknown | B |
| 24 | User info contains email, phone number, name, city, country and a device list. The documentation shows devices as objects (`deviceID`, `deviceName`); the consent page builds a list of plain id strings | Documented, two shapes | B, C |
| 25 | `battery_voltage_mean` is documented as millivolts, but Safera's example decodes to 24492, which cannot be a battery voltage in millivolts | Documented, contradicted by the example | B |
| 26 | The Android app contains no cloud API host names other than links to `cloud.safera.com` and the support site | Checked | E |
| 27 | Support for Sense Integral and RørosHetta through the API connection | Unknown. Marketing mentions an API for Integral | D |
| 28 | Terms of use for third parties using the API connection | Unknown. None found | |
| 29 | A subscription requirement for the API connection | Unknown. None stated | A, D |

## How uncertainty is handled in the code

| Unknown | Handling |
|---|---|
| 18 | Air quality capabilities are added only after a daylog contains a non-zero eCO₂ value. A real eCO₂ sensor never reports 0 ppm. Without that, PM2.5, TVOC and AQI are treated as unknown, not as zero |
| 19 | Both interpretations are computed and the one closest to the time of receipt, without lying in the future, is used. The choice is counted per device and shown in diagnostics (`eventTimeBasis`) so that the first real events settle the question |
| 20, 21 | A long random key in the address is the authentication, compared in constant time before the body is read. Messages are also bound to a paired device id, rate limited, size limited and deduplicated by content |
| 22 | To be verified in the first real setup. If Safera rejects query strings, the routing must move to Homey's key path matching on `body.data.id` |
| 23 | The parser accepts an object, a JSON string, and a `data` value that is itself a JSON string. Anything else is rejected and counted by category |
| 24 | Both device list shapes are accepted. Only the device list and `rid` are read; all personal fields are ignored and never stored or logged |
| 25 | The value is decoded as `batteryRaw` and is not shown anywhere. There is no battery voltage or percentage capability |
| 10 | Unknown codes become a generic notice with their number. They never change alarm state |

## Design consequences

- **One API connection per user.** Each Homey owner creates their own connection in their own Safera account, so data flows from Safera to Athom's webhook relay to that user's Homey and nowhere else. A shared connection owned by the app developer would make the developer a data recipient for every user and would route on device serial alone, which is not authentication. It was rejected.
- **No account-wide discovery.** Devices become visible to Homey only when Safera sends User info after the owner shares them, or when an event arrives with the correct key.
- **No current-state query.** There is no way to ask Safera whether an alarm is active right now. State starts as unknown.
- **Measurements arrive once a day.** Homey's Insights API cannot record historical timestamps, so the 48 daily samples are not written to Insights. The latest sample is shown with its real observation time.
- **Observation on the portal's data model.** The consent page compares the token in the browser, which means connection documents may be readable by any signed-in Safera user who knows the SID. This was not tested. The SID should be treated as confidential.

## What is needed to finish verification

1. A Homey webhook id and secret for this app (Homey Developer Tools).
2. The owner creates an API connection in Safera Cloud and saves the three addresses.
3. A manual connection test from the Safera app (event 24) to capture the first real event: confirms items 19, 20, 22 and 23.
4. One night's daylog: confirms items 16 and 18 for the owner's model.
5. Sanitized copies of those two payloads stored outside the repository, then turned into anonymized fixtures.
