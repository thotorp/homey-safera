# Architecture

Revised: 2026-12-22

Nothing here has been run against a real Safera account yet. See [cloud-research.md](cloud-research.md) for what is documented and what is unknown.

## Data path

```
Safera Cloud (one shared API connection, owned by the app developer)
      |
      |  HTTP POST, JSON, three fixed addresses
      v
webhooks.athom.com
      |  device webhook, key path body.data.id   (events and daily logs)
      |  user webhook,   key path body.data.rid  (user info)
      |
      |  forwards only to the Homey that registered the matching key
      v
Homey CloudWebhook  -->  app.js (wiring)
                              |
                   services/webhook-manager     keeps { $keys: [...] } in sync
                   services/event-router        rate limit, parse, paired serial
                              |                 or live one-time code, dedupe
                              v
                   drivers/safera-cloud/device.js
                   normalized/reducer --> capabilities --> Flow
```

The app never calls Safera. The developer runs no server.

## Routing

Safera sends every user's messages to the same three addresses. Athom's webhook service decides which Homey gets a message by reading one value from the body and comparing it with the keys each Homey has registered.

| Webhook | Key path | Keys a Homey registers | When |
|---|---|---|---|
| Device | `body.data.id` | The serial numbers of the stove guards paired on it | As long as at least one is paired |
| User | `body.data.rid` | The one-time codes of its open sign-ins | Only during pairing or repair |

The key list of a live registration cannot be changed, so every change is: unregister the old registration, register the new list. `webhook-manager.js` does this in a queue, one step at a time, so there are never two registrations for the same webhook. With no keys, nothing is registered. Several devices starting at once cause one registration, because `app.js` waits 500 ms before it syncs.

The router repeats the check on the Homey: a device message is accepted only for a paired serial number, and user info only for a one-time code from an open session. The serial number is not a secret, so this is routing, not authentication. See [SECURITY.md](../SECURITY.md).

## Sign-in

Used by both pairing and repair (`createSignIn` in `driver.js`).

1. The view calls `start_sign_in`. The router opens a session and creates a one-time code (`rid`): 24 random hexadecimal characters, valid for 30 minutes, at most four open at once.
2. `app.js` registers the code on the user webhook and checks that the registration succeeded. Homey must be listening before the user is sent to Safera.
3. The app builds the link to Safera's consent page with the shared connection's SID and token, the redirect address and the code, and the view opens it in a new window.
4. The user signs in at Safera and presses Agree. Safera sends user info with all devices on the account as objects (`deviceID`, `deviceName`). The session is now `listed`. This is not a share.
5. The user ticks a stove guard and presses Connect. Safera sends user info again with the shared devices as plain serial strings. The session is now `confirmed`.
6. Pairing lists the confirmed devices that are not already paired. Repair reports success only if the confirmed list contains the device being repaired.
7. When the view closes, the session is closed and the code is unregistered. Starting a new sign-in closes the previous one first.

If Safera's confirmation never arrives, the pairing view offers "I have pressed Connect" once devices have been listed. Pairing then lists the devices from step 4. A device added that way receives nothing until it is really shared at Safera.

Session states seen by the views: `idle`, `waiting`, `listed`, `confirmed`, `expired`.

## Layers

| Path | Responsibility | Knows Homey |
|---|---|---|
| `lib/cloud/daylog.js` | Decode and checksum the 512 byte daily record | No |
| `lib/cloud/events.js` | Event code table, event time resolution | No |
| `lib/cloud/push.js` | Validate a webhook body and turn it into a normalized message. Tells events from daily logs by content | No |
| `lib/cloud/setup.js` | Sign-in link, one-time code, the three partner addresses, key paths, masking | No |
| `lib/cloud/errors.js` | Rejection categories | No |
| `lib/normalized/reducer.js` | Per-device state machine. State in, new state and Flow effects out | No |
| `lib/normalized/capabilities.js` | State to capability values, tri-state resolution, capability selection | No |
| `lib/normalized/freshness.js` | Fresh, delayed, stale, unknown | No |
| `lib/services/webhook-manager.js` | Keeps the two webhook registrations in step with the wanted keys | No (the create function is injected) |
| `lib/services/event-router.js` | Rate limit, routing to devices, sign-in sessions, statistics, shape summary | No (clock and logger injected) |
| `lib/services/dedupe.js` | Bounded, serialisable memory of handled messages | No |
| `lib/services/diagnostics.js` | Redacted diagnostics | No |
| `app.js` | Configuration, wiring, webhook sync, Flow conditions | Yes |
| `drivers/safera-cloud/driver.js` | Pairing, repair, Flow triggers | Yes |
| `drivers/safera-cloud/device.js` | Capability writes, availability, timers, stored state | Yes |
| `drivers/safera-cloud/pair/setup.html`, `repair/status.html` | The two custom views | Yes |

`app.json` is generated by `tools/build-manifest.js`. Edit the generator, not the manifest.

## Configuration

Six values, read at start and again when "Start listening again" in repair or "Try again" in pairing is used:

`WEBHOOK_DEVICE_ID`, `WEBHOOK_DEVICE_SECRET`, `WEBHOOK_USER_ID`, `WEBHOOK_USER_SECRET`, `SAFERA_SID`, `SAFERA_TOKEN`.

For each value the app looks in `env.json` first, then in the app setting with the same name in lower case, then in `lib/local-config.js`. The names that are present are logged, never the values. The app is ready when both webhooks have an id and a secret and the SID and token have a valid form. How the values are created is described in the README under "For the developer: one-time setup".

## Message checks

In order, for every incoming message:

1. Rate limit: 120 per minute per Homey.
2. Body: an object, or a JSON string, with a `data` object or JSON string. At most 16 KiB. An empty body counts as a probe.
3. Type: on the user webhook it is user info. On the device webhook `data.daylog` means daily log and `data.event` means event.
4. Fields: serial number form, event code, timestamp and timezone ranges. A daily log must be 512 bytes, version 4, with a valid CRC16.
5. Time: events older than 14 days, daily logs older than 45 days, and anything more than 26 hours ahead are rejected.
6. Destination: a paired serial number, or a live one-time code.
7. Dedupe, for events and daily logs: same content as an earlier message is ignored.

A rejected message is counted by category (`rate_limited`, `too_large`, `malformed`, `unsupported`, `implausible_time`, `unknown_device`, `unauthorized`, `duplicate`, `probe`). Its content is not stored.

## State model

Every aspect has three values. Unknown is never shown as off, clear or zero.

| Aspect | Becomes active | Becomes clear | Becomes unknown |
|---|---|---|---|
| Stove alarm | Event 1 or 2 | Event 21, or a full daily log with no alarms and no power cuts when the state was unknown | Clear state plus 36 hours without any message. An active alarm never expires |
| Cooking | Event 3 | Event 4 | Active for 12 hours without a stop, or 36 hours of silence when inactive |
| Device error | Event 14 or 19 | Event 20 | 36 hours of silence when clear |
| Water leak | Event 15 | Event 22 | 36 hours of silence when clear |
| Battery warning | Event 13, or daily log failure bits 9 or 13 | A later daily log without those bits | 36 hours of silence when ok |

Rules that hold everywhere:

- An event older than the current state of its aspect changes nothing.
- An event received more than one hour after it happened updates state but fires no Flow trigger.
- Messages for a device that is not paired are discarded. Nothing is replayed after pairing.
- Duplicates are detected by content and remembered across restarts.
- Air quality capabilities are added only after a daily log has shown a real eCO₂ value. Water leak and stove energy are added only when a daily log reports a power control unit, or a water event has arrived. Capabilities are never removed on missing data.

## Storage

| Where | What | Secret |
|---|---|---|
| App settings `dedupe` | Content keys of the last 500 messages (serial number, event code or day count, time) | No |
| Device data | Safera device serial (`id`) | No |
| Device store `state` | Aspect states, last event, last sample, daily counters | No |
| Device store `quality` | Last data quality, so that "stale" and "recovered" fire once | No |
| Memory only | Open sign-in sessions with their one-time codes and device lists, message statistics, shape of the last message | No |
| `env.json` (not in git), built into the app package | The six configuration values | The two webhook secrets |
| App settings in lower case, `lib/local-config.js` | Optional fallbacks for the six values during development | The two webhook secrets |

There are no per-user keys and no route keys. Never stored: Safera password, email address, phone number, name, city, country, raw payloads.

## Device availability

The device is unavailable only when Homey cannot receive anything: the app is not configured, or the registration for this serial number failed. While a registration is in progress the device is left as it is. A day without data is shown as data quality, not as an outage.

## Timers

- Each device refreshes its capability values every 15 minutes, so that fresh data becomes delayed and then stale without any message arriving.
- The dedupe list is saved 5 seconds after it changes, and at shutdown.
- All timers and registrations are cleaned up when the app stops or a device is deleted.
