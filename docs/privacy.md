# Privacy

Revised: 2026-12-22

This page applies to the unofficial Safera app for Homey. Safera Cloud shows it as the partner's privacy policy when you connect a stove guard to Homey. The app is a community project and is not affiliated with Safera Oy or with Athom B.V.

It is a plain description of what happens to your data. It is not legal advice.

## Who the partner is

The "partner" that Safera's page asks you to share with is the developer of this app, Thomas Torp. He is a private individual, not a company. You can reach him through the project's GitHub repository: <https://github.com/thotorp/homey-safera>.

The developer is named as partner because the app uses one API connection in Safera Cloud that he created for all users of the app. He runs no server for the app, receives none of the messages described below and stores nothing about you.

## What Safera sends, and when

1. **When you press Agree** on Safera's page, Safera sends a "User info" message. According to Safera's documentation and consent page it contains your email address, phone number, name, the link to your profile picture, city, country, company, the time your Safera account was created, and the list of stove guards on your account with their ids and names. This happens before you have ticked any stove guard.
2. **When you press Connect**, Safera sends User info once more, now with the serial numbers of the stove guards you shared.
3. **From then on**, for each shared stove guard, Safera sends events as they happen (for example alarms, cooking, errors and button presses) and one daily log shortly after midnight with temperature, humidity, air quality where the model has those sensors, cooking time and alarm counts.

Safera's documentation says that User info is also sent later, when you change the sharing of a stove guard or change your account details.

## Where it goes

Safera sends every message to Athom's webhook service (webhooks.athom.com). Athom B.V. is the company behind Homey. That service forwards each message to the Homey that has registered for it:

- events and daily logs go to the Homey that has your stove guard's serial number paired,
- User info goes to the Homey that opened your sign-in, matched by a random one-time code that lives for 30 minutes.

Athom's service handles the messages in transit, including the User info message. How Athom treats them is described in Athom's own terms and privacy policy.

After you press Connect or Cancel, Safera sends your browser to a page in this project's GitHub repository that tells you to return to Homey. GitHub sees that as an ordinary page visit.

## What the app reads and keeps

From User info the app reads only the device ids, the device names and the one-time code. It holds them in memory so that you can choose which stove guard to add, and discards them when pairing or repair closes. A sign-in that is left open stops being accepted after 30 minutes. The app does not read, store or log your email address, phone number, name, profile picture, city, country or any other field in that message.

User info that arrives later, without a one-time code from a sign-in that is open at that moment, is refused by the app.

On your own Homey the app stores:

- the serial number of each stove guard you add. Its name in Homey starts as the name it has in Safera Cloud,
- its latest state (alarm, cooking, error, water leak, battery warning) with times, the latest measurement, the daily counters, the stove type and error flags from the daily log, and the name and time of the last event,
- a list of fingerprints of the last 500 messages, used to recognise duplicates. A fingerprint contains the serial number, the event code and the time.

For troubleshooting the app also remembers, in memory only, the field names and value types of the most recent message of each kind, and for text values their length. It keeps no values. This summary is shown in Diagnostics, which nobody sees unless you copy it and send it to someone.

The app never stores your Safera password, and it never sees it. You type it on Safera's page.

## What the app sends

To receive anything, your Homey tells Athom's webhook service which serial numbers it listens for, and during sign-in which one-time code. Apart from that the app sends nothing. It does not contact Safera, it does not contact the developer and it has no analytics.

## Known limitation

The serial number is the only thing that ties a stove guard's messages to your Homey, and Safera does not sign its messages. Someone who knows your serial number could send false messages to your Homey. Someone who also extracts a secret from the app could receive a copy of your stove guard's events and daily logs. User info, which holds your personal details, is protected by the one-time code and not by the serial number. The full description is in [SECURITY.md](../SECURITY.md).

## How to stop sharing

- **In Safera Cloud:** switch off the sharing for the stove guard. Safera's documentation describes a switch per device for this, and says that User info is no longer sent once all your devices are unshared. This is what makes Safera stop sending. This project has not yet confirmed with a real account where that switch is. If you cannot find it, ask Safera.
- **In Homey:** delete the device. Your Homey then stops listening for that serial number and removes the stored state. Fingerprints of recent messages can remain until newer messages push them out. Uninstalling the app removes everything it stored.

Deleting the device in Homey does not by itself make Safera stop sending to Athom's webhook service. Do both if you want the sharing to end completely.

For data that Safera or Athom hold about you, contact them.
