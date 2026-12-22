# Repair

Revised: 2026-12-22

Open the device in Homey, **Settings**, **Repair**.

Repair never deletes or recreates the device. Device id, name, zone, Flows, Insights and stored state are untouched by every action below.

| Action | What it does |
|---|---|
| Overview | Device name with masked serial number, delivery method, whether Homey is listening, time of the last message from Safera, last event, last measurement, sensor data quality and the category of the last rejected message |
| Start listening again | Shown only when Homey is not listening for this stove guard. Reads the app's configuration again and registers with Homey's webhook service again. Any old registration is removed first, so there is never more than one. Devices become available only if it succeeds |
| Test connection | Waits up to three minutes for a message from this stove guard. Run the Wi-Fi connection test from the Safera app while it waits. A message from another stove guard on the same Homey is reported separately and does not count |
| Sign in to Safera again | Opens Safera's own page with a new one-time code. Sign in, press Agree, tick the stove guard and press Connect. Repair reports success only when Safera's confirmed list contains this stove guard. If another stove guard was ticked, it says so and changes nothing |
| Diagnostics | A redacted summary that can be copied and pasted into a support request |

## Listening states

The overview row "Homey is listening" has four values.

| Text | Meaning |
|---|---|
| Yes | Homey's webhook service has this serial number registered for this Homey |
| Starting… | A registration is in progress |
| No, the app is not set up | The installed build lacks its configuration. Nothing a user can repair. Update the app or contact the developer |
| No, registration failed | Homey could not register. Check that Homey is online and press **Start listening again** |

Listening only says that Homey is ready to receive. It does not prove that Safera is sending. Use **Test connection** for that.

## Diagnostics

The summary contains:

- app version, time, whether the app is configured,
- for each of the two webhooks: registered or not, the number of keys, the last error,
- counts of accepted and rejected messages by category, with the time and type of the last one,
- `lastShapes`: the field names and value types of the last message on each webhook, and for text its length. No values,
- for the device: masked serial number, time of the last message, last event name, last daily log, age of the last measurement, data quality, alarm and cooking state, whether air quality sensors and a power control unit have been seen, and how often event times were read as UTC or as local time.

It contains no full serial numbers, no secrets, no one-time codes, no measurements and nothing from user info except field names.

## Not offered, and why

- **Refresh latest data.** Safera decides when data is sent. The app has no way to request it.
- **Addresses or keys.** There are none per user. All users share one API connection that the developer has set up, so there is nothing to show, copy or replace.
- **Reset.** Deleting the device in Homey is the only reset. It removes the stored state and stops Homey from listening for that serial number. It does not stop Safera from sending. See [privacy.md](privacy.md).

## Closing midway

Repair can be closed from any screen. The one-time code is then withdrawn, the temporary listener is removed, and the device keeps listening as before.
