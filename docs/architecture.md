# Architecture

Revised: 2026-12-22

Nothing here has been run against a real Safera account yet. See [cloud-research.md](cloud-research.md) for what is documented and what is unknown. Statements about how Homey's webhook service behaves are researched, not tested by this project.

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
      |  forwards to every Homey that registered the matching key
      v
Homey CloudWebhook  -->  app.js (wiring, confirmed serial numbers, retry)
                              |
                   services/webhook-manager     keeps { $keys: [...] } in sync
                   services/event-router        rate limits, parse, paired and
                              |                 confirmed serial or live one-time
                              |                 code, dedupe
                              v
                   drivers/safera-cloud/device.js   one work queue per device
                   normalized/reducer --> capabilities --> Flow
```

The app never calls Safera. The developer runs no server.

## Routing

Safera sends every user's messages to the same three addresses. Athom's webhook service decides which Homeys get a message by reading one value from the body and comparing it with the keys each Homey has registered. A webhook has one key path, so two webhooks are needed.

| Webhook | Key path | Keys a Homey registers | When |
|---|---|---|---|
| Device | `body.data.id` | The serial numbers that are both paired on it and confirmed (see below). At most four | As long as there is at least one |
| User | `body.data.rid` | The one-time codes of its open sign-ins | Only during pairing or repair, for at most 30 minutes |

The key list of a live registration cannot be changed, so every change is: unregister the old registration, then create a new one with the new list. `webhook-manager.js` does this in a queue, one step at a time, so there are never two registrations for the same webhook. With no keys, nothing is registered. Several devices starting at once cause one registration, because `app.js` waits 500 ms before it syncs.

Two consequences of unregister-then-create:

- There is a short gap every time the key list changes, for example when a device is added or deleted. A message that arrives in the gap is not delivered to this Homey.
- If the create fails, the old registration is already gone. All stove guards on that Homey are then deaf until a later attempt succeeds, and they are shown as unavailable.

A failed registration is retried automatically: first after 30 seconds, then with the delay doubling up to 15 minutes, until it succeeds. "Start listening again" in repair tries at once.

`app.js` counts its syncs with a generation number. A sync that has been overtaken by a newer one does not report the result, so a device is not marked as failed or available on the word of an outdated attempt. While a sync is waiting or running, the listening state is `pending` and devices are left as they are.

The router repeats the check on the Homey: a device message is accepted only for a serial number that is paired and confirmed, and user info only for a one-time code from an open session. None of this is authentication. Safera signs nothing, so both the serial number and a user info message can be forged. See [SECURITY.md](../SECURITY.md).

## Confirmed serial numbers

`app.js` keeps a persisted set of confirmed serial numbers (app setting `confirmed`: serial number, time of confirmation and whether a device with that serial number exists, at most four).

- A serial number is confirmed when it arrives in user info as a confirmed share (the plain string list Safera sends after Connect) that carries the one-time code of a session opened on this Homey. The listing Safera sends after Agree confirms nothing.
- Only serial numbers that are paired **and** confirmed are registered as keys and accepted by the router.
- When a device with a confirmed serial number starts, the confirmation is marked as in use (`paired`). That mark is stored, so it does not depend on which devices have started when the app prunes.
- When four serial numbers are confirmed, a new one pushes out the oldest confirmation that is not in use. If all four are in use, the new one is not confirmed.
- A confirmation that is not in use after one hour is dropped the next time the webhooks are synced. One that is in use is kept across restarts.
- Deleting a device forgets its confirmation.
- A paired device whose serial number is not confirmed is unavailable with "Safera has not confirmed that this stove guard is shared with this Homey". It is repaired with "Sign in to Safera again", which confirms it again without touching the device.

## Sign-in

Used by both pairing and repair (`createSignIn` in `driver.js`).

1. The view calls `start_sign_in`. The router opens a session and creates a one-time code (`rid`): 24 random hexadecimal characters, valid for 30 minutes, at most four open at once.
2. `app.js` registers the code on the user webhook and checks that the registration succeeded. Homey must be listening before the user is sent to Safera. If it is not, the session is closed again and the view shows an error.
3. The app builds the link to Safera's consent page with the shared connection's SID and token, the redirect address and the code, and the view opens it in a new window.
4. The user signs in at Safera and presses Agree. Safera sends user info with all devices on the account as objects (`deviceID`, `deviceName`). The session is now `listed`. This is not a share, and nothing can be paired from it. The names are kept for step 6.
5. The user ticks a stove guard and presses Connect. Safera sends user info again with the shared devices as plain serial strings. The session is now `confirmed`, and the serial numbers are added to the confirmed set.
6. Pairing (`list_devices`) offers only devices that are in the confirmed share of this session, are confirmed in the app and are not already paired, and only when the session is `confirmed`. There is no way to continue from the listing alone. If the Homey already follows four stove guards, the view says so. Repair reports success only if the confirmed share contains the device being repaired.
7. When the view closes, the session is closed and the code is unregistered. Starting a new sign-in closes the previous one first.

A session expires after 30 minutes. A timer set when the session opens removes it and unregisters its code, and `getSession` reports an expired session as gone at once, also before the timer has run.

Session states seen by the views: `idle`, `waiting`, `listed`, `confirmed`, `expired`.

Pairing depends on step 5 being right: that the Connect message lists the shared devices as plain strings. That comes from reading Safera's consent page script and has not been observed. If Safera sends objects there too, no session ever becomes `confirmed`, nobody can pair, and the rule has to change.

## Layers

| Path | Responsibility | Knows Homey |
|---|---|---|
| `lib/cloud/daylog.js` | Decode and checksum the 512 byte daily record | No |
| `lib/cloud/events.js` | Event code table, event time resolution | No |
| `lib/cloud/push.js` | Validate a webhook body and turn it into a normalized message. Tells events from daily logs by content | No |
| `lib/cloud/setup.js` | Sign-in link, one-time code, the three partner addresses, key paths, the limit of four stove guards, masking | No |
| `lib/cloud/errors.js` | Rejection categories | No |
| `lib/normalized/reducer.js` | Per-device state machine. State in, new state and Flow effects out | No |
| `lib/normalized/capabilities.js` | State to capability values, tri-state resolution, capability selection | No |
| `lib/normalized/freshness.js` | Fresh, delayed, stale, unknown | No |
| `lib/services/webhook-manager.js` | Keeps the two webhook registrations in step with the wanted keys | No (the create function is injected) |
| `lib/services/event-router.js` | Rate limits, routing to devices, sign-in sessions, statistics, shape summary | No (clock and logger injected) |
| `lib/services/dedupe.js` | Bounded, serialisable memory of handled messages | No |
| `lib/services/diagnostics.js` | Redacted diagnostics | No |
| `app.js` | Configuration, wiring, confirmed serial numbers, webhook sync and retry, Flow conditions | Yes |
| `drivers/safera-cloud/driver.js` | Pairing, repair, Flow triggers | Yes |
| `drivers/safera-cloud/device.js` | Work queue, capability writes, availability, timers, stored state | Yes |
| `drivers/safera-cloud/pair/setup.html`, `repair/status.html` | The two custom views | Yes |

`app.json` is generated by `tools/build-manifest.js`. Edit the generator, not the manifest.

## Configuration

Six values, read at start and again when "Start listening again" in repair or "Try again" in pairing is used:

`WEBHOOK_DEVICE_ID`, `WEBHOOK_DEVICE_SECRET`, `WEBHOOK_USER_ID`, `WEBHOOK_USER_SECRET`, `SAFERA_SID`, `SAFERA_TOKEN`.

For each value the app looks in `env.json` first, then in the app setting with the same name in lower case, then in `lib/local-config.js`. The names that are present are logged, never the values. How the values are created is described in the README under "For the developer: one-time setup".

The two halves are needed for different things:

- **The four webhook values** are needed to receive anything. Without them devices are unavailable.
- **SID and token** are needed only to build the sign-in link. A build that lacks only these still receives for the devices it already has, but cannot open a sign-in, so nothing new can be paired and "Sign in to Safera again" does not work.

The app is ready for sign-in when both webhooks have an id and a secret and the SID and token have a valid form.

## Message checks

In order, for every incoming message:

1. Rate limit. A message on the device webhook whose `data.id` is a stove guard this Homey follows counts against that stove guard: 60 per minute, whether the rest of the message is valid or not. Every other message counts against a shared budget of 600 per minute per Homey. A flood addressed to one stove guard therefore cannot use up the budget of another, or of a sign-in.
2. Body: an object, or a JSON string, with a `data` object or JSON string. At most 16 KiB. An empty body counts as a probe.
3. Type: on the user webhook it is user info. On the device webhook `data.daylog` means daily log and `data.event` means event.
4. Fields: serial number form, event code, timestamp and time zone ranges. A daily log must be 512 bytes, version 4, with a valid CRC16.
5. Time: an event older than 14 days or more than 10 minutes ahead is rejected. A daily log older than 45 days or more than 2 hours ahead is rejected.
6. Destination: for an event or daily log, a serial number that is paired and confirmed. For user info, a live one-time code.
7. Dedupe, for events and daily logs: same content as an earlier message is ignored.

A rejected message is counted by category (`rate_limited`, `too_large`, `malformed`, `unsupported`, `implausible_time`, `unknown_device`, `unauthorized`, `duplicate`, `probe`). Its content is not stored. Probes and duplicates are normal and do not replace the "last rejected message" shown in repair.

An accepted event or daily log is handed to its device, which puts it in the device's work queue. Events, daily logs, "Forget remembered status" and the periodic refresh are applied one at a time, in the order they arrived, so two messages that arrive close together cannot overwrite each other. A failure in one step does not stop the next.

### Shape summary

For diagnostics the router remembers the shape of the last body on each webhook: field names and value types, and for text its length. No values. It is limited so that a hostile body cannot do harm:

- at most four levels deep, for objects and arrays alike,
- at most 24 fields per object, and of an array only its length and the shape of its first element,
- field names are cut to 32 characters, and every character other than letters, digits and underscore is replaced,
- a body over the size limit is not described at all, and neither is a probe.

The summary is kept in memory only and is lost when the app restarts.

## Event time

Safera documents the event `timestamp` as Unix time with a `timezone` next to it, but does not say whether the timestamp is UTC or local time. `resolveEventTime(timestamp, timezone, receivedAt, locked)` in `lib/cloud/events.js` returns `{ observedAt, basis, proven }`:

In this order:

1. With time zone 0 the two readings are the same. Nothing is decided and nothing is proven.
2. A reading that lies more than five minutes after the time of receipt is impossible. If exactly one reading is impossible, the other is **proven**.
3. Events are normally delivered within seconds. If exactly one reading lies within five minutes of the time of receipt, that reading is used. This comes before an earlier proof, so that one wrong or false event can never make real, on-time alarms look hours old.
4. Otherwise the event was delivered late, and the reading already proven for the device (`locked`) is used.
5. Without a proof, the reading closest to the time of receipt is used.

The reducer makes the final decision per device. When a reading is proven it is stored in the device state (`eventBasis`) and decides how late events from that stove guard are read. Without it, a late event could be read the wrong way and look fresh. A later proof replaces it, and "Forget remembered status" clears it. How often each reading was used is counted per device (`timeBasis`) and shown in diagnostics as `eventTimeBasis`.

Every time that is kept in the state is floored to a whole second, like Safera's own timestamps. Events are ordered by the stove guard's own timestamps, also when its clock runs a little ahead of Homey's, because replacing them with arrival times would let an older event that is delivered late overwrite a newer one. An event dated more than ten minutes ahead is rejected on arrival, which bounds how long a false event can shadow real ones. The end time of a daily log is never kept later than the time of receipt.

## State model

Every aspect has three values. Unknown is never shown as off, clear or zero. When in doubt, the state moves towards unknown, never towards clear.

| Aspect | Becomes active | Becomes clear | Becomes unknown |
|---|---|---|---|
| Stove alarm | Event 1 or 2 | Event 21. Or, when the state was unknown: a full daily log, delivered within 6 hours of its end, with no alarms and no power cuts | Start. Clear plus 36 hours without any message. Clear plus a daily log that reports more alarms than alarm events seen. Event 9. "Forget remembered status". An active alarm never expires and is never changed by a daily log |
| Cooking | Event 3 | Event 4 | Start. Active for 12 hours without a stop. Inactive plus 36 hours of silence. Event 9. "Forget remembered status" |
| Device error | Event 14 or 19 | Event 20. Or, when the state was unknown: a full daily log, delivered within 6 hours of its end, without error flags | Start. Clear plus 36 hours of silence. Clear plus a later daily log with error flags. Event 9. "Forget remembered status". An active error is never changed by a daily log |
| Water leak | Event 15 | Event 22 | Start. Clear plus 36 hours of silence. Event 9. "Forget remembered status" |
| Battery warning | Event 13, or a daily log with sensor unit flag bit 9 or 13 | A full daily log, delivered within 6 hours of its end, without those bits. After a warning, only a log whose period began after the warning | Start. Ok plus 36 hours of silence. Event 9. "Forget remembered status". A warning never expires by silence |

### Rules for events

- An event that is older than the current state of its aspect changes nothing.
- An event with the same time as the current state is applied. Times have whole seconds, so two events can share one, and then the one that arrived last decides. Otherwise a clearing in the same second as the alarm would be dropped.
- An event received more than one hour after it happened updates the state but fires none of the app's Flow triggers.
- Event 9 (total reset of the stove guard) sets every aspect to unknown and dates it at the reset: alarm, cooking, error, water and battery. That also holds for an aspect that was already unknown, so an event from before the reset that is delivered late cannot be applied on top of it. An aspect that is already newer than the reset is left alone. The result is unknown, never clear.
- The times of stove alarm events (codes 1 and 2) are remembered, at most the last 64, to compare with the daily log. Events within two minutes of each other count as one alarm, since Safera sends one event when the alarm starts and, with a power control unit, another when the power is cut.
- Messages for a device that is not paired and confirmed are discarded. Nothing is replayed after pairing.
- Duplicates are detected by content and remembered across restarts.

### Rules for daily logs

- **Order.** Only a daily log that ends later than the newest one seen moves anything. An older or repeated log is ignored. The newest end time is kept as a watermark.
- **Too old to show.** A daily log that is more than 36 hours old on arrival is history. It is not shown as the latest measurement, it does not change the daily counters, and so it gives no Insights point. It still advances the watermark and still fires "A daily log was received", with its delay in the tag.
- **Unknown to clear.** Only a full daily log (at least 23 hours) that is delivered within 6 hours of its end can turn the stove alarm or the device error from unknown to clear: the alarm when the log has no alarms and no power cuts, the error when it has no error flags.
- **Missed alarms.** If the log reports more alarms than the stove alarm events Homey saw in that period, something was missed. A known "clear" then becomes unknown, unless the clearing is newer than the last half hour the log marks with an alarm. The time of the clearing is kept, so that the alarm event itself still counts as new, and still fires its Flow card, if it arrives after the log.
- **Error flags after a clear.** If the log has error flags and the error was known as clear before the log ended, the error becomes unknown.
- **Active stays active.** An active alarm or an active error is never changed by a daily log.
- **Error evidence.** The sensor unit's battery flags (bits 9 and 13) are left out, because the battery has its own aspect. So are the power control unit's bits 6, 8, 9 and 11, which Safera marks as not critical or unused.
- **Battery.** Bits 9 or 13 set the warning, also from a log that arrives late. "The battery is fine" is a statement about now, so like alarm and error it needs a full daily log delivered within 6 hours of its end: such a log without the bits sets the battery to ok when there was no warning, or when the log's period began after the warning. "A battery warning was received" fires from a daily log only when the log arrives within one hour of its end.

### Forget remembered status

The repair action (`forget_state` in `driver.js`, `forgetState` in `device.js`) sets alarm, cooking, error, water and battery to unknown, locally, and clears the proven event time basis. The aspects are dated ten minutes before the action, because the stove guard's clock may run behind Homey's and a real event right afterwards must not be discarded as older. Measurements, daily counters, the last event and the stored history are kept. Nothing is sent to Safera or to the stove guard.

## Capabilities

The device starts with stove alarm, cooking, device error, battery warning, temperature, humidity, cooking time, alarm count, data quality and last measurement. The rest are added on evidence:

| Capability | Added when |
|---|---|
| `measure_co2`, `measure_pm25`, `safera_tvoc`, `safera_aqi` | A daily log has shown a real eCO₂ value |
| `safera_cooking_energy_day` | A daily log reports a paired power control unit |
| `alarm_water` | The first water event (15 or 22) has arrived. The daily log says nothing about the leak sensor, so it is never added from a daily log |

Capabilities are never removed on missing data. No capability can be set, and none has a listener.

Homey's own Flow cards for standard capabilities, for example "the alarm turned on" for `alarm_generic` and `alarm_water`, fire whenever the capability value changes. That includes a change caused by an event that was delivered late. Only the app's own trigger cards are held back for events that are more than one hour old.

## Storage

| Where | What | Secret |
|---|---|---|
| App setting `dedupe` | Content keys of the last 500 handled messages, each with the time it was received. For an event: serial number, event code, timestamp and the four event parameters. For a daily log: serial number, end time and day count | No |
| App setting `confirmed` | The confirmed serial numbers, at most four, each with the time of confirmation | No |
| Device data | Safera device serial (`id`) | No |
| Device store `state` | Aspect states with times, last event, time of the last message, the last shown daily log (latest sample, daily counters, stove type, error flags), the daily log watermark, the times of the last stove alarm events, the proven event time basis and its counters | No |
| Device store `quality` | Last data quality, so that "stale" and "recovered" fire once | No |
| Memory only | Open sign-in sessions with their one-time codes and device lists, message statistics, shape of the last message | No |
| `env.json` (not in git), built into the app package | The six configuration values | The two webhook secrets |
| App settings in lower case, `lib/local-config.js` | Optional fallbacks for the six values during development | The two webhook secrets |

There are no per-user keys and no route keys. Never stored: Safera password, email address, phone number, name, city, country, raw payloads.

## Device availability

The device is unavailable only when Homey cannot receive anything for it:

| Listening state | Device |
|---|---|
| `listening` | Available |
| `pending` | Left as it is until the registration has an answer |
| `not_configured` | Unavailable. The webhook values are missing |
| `not_confirmed` | Unavailable. The serial number is not in the confirmed set. Fixed with "Sign in to Safera again" |
| `registration_failed` | Unavailable. Retried automatically, and by hand with "Start listening again" |

A day without data is shown as data quality, not as an outage.

## Timers

- Each device refreshes its capability values every 15 minutes, through its work queue, so that fresh data becomes delayed and then stale without any message arriving.
- The dedupe list is saved 5 seconds after it changes, and at shutdown.
- A webhook sync is delayed 500 ms so that several changes become one registration.
- A failed registration is retried after 30 seconds, then with a doubling delay up to 15 minutes.
- Each sign-in session gets a timer that removes it just after its 30 minutes.
- All timers and registrations are cleaned up when the app stops or a device is deleted.
