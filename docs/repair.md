# Repair

Revised: 2026-12-22

Open the device in Homey, **Settings**, **Repair**.

Repair never deletes or recreates the device. Device id, name, zone, Flows and Insights are untouched by every action below. Only **Forget remembered status** changes what Homey remembers about the stove guard, and only the five statuses it names.

| Action | What it does |
|---|---|
| Overview | Device name with the last two characters of the serial number, delivery method, whether Homey is listening, time of the last message from Safera, last event, last measurement, sensor data quality and the category of the last rejected message |
| Start listening again | Shown only when the registration has failed or the app is not set up. It is not shown when the sharing is not confirmed, because it cannot help there. Reads the app's configuration again and registers with Homey's webhook service again. Any old registration is removed first, so there is never more than one. Devices become available only if it succeeds. Homey also retries a failed registration by itself, first after 30 seconds and then at growing intervals up to 15 minutes, so this button only saves the wait |
| Test connection | Waits up to three minutes for a message from this stove guard. Run the Wi-Fi connection test from the Safera app while it waits. A message from another stove guard on the same Homey is reported separately and does not count |
| Sign in to Safera again | Opens Safera's own page with a new one-time code. Sign in, press Agree, tick the stove guard and press Connect. Repair reports success only when Safera's confirmed list contains this stove guard and Homey has taken it back. If four other stove guards are already in use on this Homey, it cannot. If another stove guard was ticked, it says so and changes nothing for this device. This is also the fix for "the sharing is not confirmed" |
| Diagnostics | A redacted summary that can be copied and pasted into a support request |
| Forget remembered status | After a confirmation, sets alarm, cooking, error, water leak and battery status in Homey to unknown, until Safera reports something new. It also clears the evidence the app has collected about how this stove guard's event times are to be read. Use it when Homey shows something that is no longer true. Measurements, daily counters and history are kept. Nothing is sent to Safera or to the stove guard, so it does not acknowledge or reset anything there |

## Listening states

The overview row "Homey is listening" has five values.

| Text | Meaning |
|---|---|
| Yes | Homey's webhook service has this serial number registered for this Homey |
| Starting… | A registration is in progress |
| No, the app is not set up | The installed build lacks its webhook configuration. Nothing a user can repair. Update the app or contact the developer |
| No, registration failed | Homey could not register. Homey keeps retrying by itself. Check that Homey is online, or press **Start listening again** to try at once. While this lasts, no stove guard on this Homey is received |
| No, the sharing is not confirmed | Safera has not confirmed, in a sign-in opened on this Homey, that this stove guard is shared with it. Homey does not listen for a stove guard without that confirmation. Press **Sign in to Safera again**, tick this stove guard and press Connect. **Start listening again** is shown too, but does not help here |

Listening only says that Homey is ready to receive. It does not prove that Safera is sending. Use **Test connection** for that.

## Sharing not confirmed

A Homey listens only for stove guards that Safera has confirmed as shared in a sign-in that this Homey opened, at most four. A device without that confirmation is shown as unavailable with "Safera has not confirmed that this stove guard is shared with this Homey. Open Repair and sign in to Safera again."

**Sign in to Safera again** restores the confirmation. The device, its Flows and its history stay as they are, and Homey starts listening for it again when Safera's confirmation arrives.

## Diagnostics

The summary contains:

- app version, time, whether the app is configured,
- for each of the two webhooks: registered or not, the number of keys registered and wanted, the last error,
- the listening state for this device,
- counts of accepted and rejected messages by category, with the time and type of the last one, and the time of the last user info,
- `lastShapes`: the field names and value types of the last message on each webhook, and for text its length. No values,
- for the device: the last two characters of the serial number, time of the last message, last event name, last daily log, age of the last measurement, data quality, alarm and cooking state, whether air quality sensors and a power control unit have been seen, and how often event times were read as UTC or as local time.

It contains no full serial numbers, no secrets, no one-time codes, no measurements and no values from user info. From the last message on each webhook, user info included, it shows field names, value types, the length of text values and the length of lists. Of a serial number only the last two characters are shown, for example `••••09`, which is enough to tell two stove guards apart.

Two limits:

- Diagnostics are reached through Repair, so they exist only once a device is paired. `lastShapes` cannot help when the very first sign-in fails. For that case the developer uses "Trigger count" and "View last request" in Homey Developer Tools, see [testing.md](testing.md).
- `lastShapes` and the message counts are kept in memory and start empty after the app restarts.

## Not offered, and why

- **Refresh latest data.** Safera decides when data is sent. The app has no way to request it.
- **Addresses or keys.** There are none per user. All users share one API connection that the developer has set up, so there is nothing to show, copy or replace.
- **Reset.** Deleting the device in Homey is the only full reset. It removes the stored state, forgets the confirmation and stops Homey from listening for that serial number. It does not stop Safera from sending. See [privacy.md](privacy.md).

## Closing midway

Repair can be closed from any screen. The one-time code is then withdrawn, the temporary listener is removed, and the device keeps listening as before. A confirmation that Safera has already sent is kept.
