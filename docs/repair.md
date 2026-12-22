# Repair

Revised: 2026-12-22

Repair never deletes or recreates the device. Device id, name, zone, Flows and Insights are untouched by every action below.

| Action | What it does |
|---|---|
| Overview | Device name with masked serial, webhook status, time of last message, last event, last measurement, data quality, last rejected message category |
| Register webhook again | Shown only when the Homey webhook is not registered. Unregisters any old registration first, so there is never more than one. Devices become available only if it succeeds |
| Test connection | Waits up to three minutes for a message from this device. A message from another device with the correct key is reported separately and does not count |
| Show connection addresses | The three addresses to save in Safera Cloud, with copy buttons |
| Sign in to Safera again | Rebuilds the activation link from Account SID and Auth Token and waits for Safera's confirmation. The credentials are not stored |
| Diagnostics | A redacted JSON summary that is safe to paste into an issue |
| Replace connection addresses | After confirmation, creates a new route key next to the old one. The old addresses keep working until Safera has delivered a valid message with the new ones. Cancel restores the previous state. Closing the screen midway leaves the old key working and the new one pending |

"Refresh latest data" is deliberately not offered. Safera decides when data is sent and the app has no way to request it.

The route key is shared by all Safera devices on the same Homey, because Safera sends all devices of one API connection to the same three addresses. Replacing it therefore affects all of them at once, and the staged switch is what keeps the others working during the change.
