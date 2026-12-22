# Privacy

Revised: 2026-12-22

This page applies to the unofficial Safera app for Homey. Safera Cloud shows it as the partner's privacy policy when you connect a stove guard to Homey. The app is a community project and is not affiliated with Safera Oy or with Athom B.V.

It is a plain description of what happens to your data. It is not legal advice.

## Who the partner is

The "partner" that Safera's page asks you to share with is the developer of this app, Thomas Torp. He is a private individual, not a company. You can reach him through the project's GitHub repository: <https://github.com/thotorp/homey-safera>.

The developer is named as partner because the app uses one API connection in Safera Cloud that he created for all users of the app. He runs no server for the app, none of the messages described below are sent to him, and he stores nothing about you.

One thing you should know: the two webhooks at Athom's service belong to the developer's account, and Athom's developer tools let the owner of a webhook look at the last request it received. This is researched from Athom's tools and has not been tried by this project. If it works as described, the developer is technically able to see the most recent message on each webhook, whoever it came from, and that can be a User info message. The app has no part in this and cannot prevent it. The developer uses it to check the message format during testing, with the consent of the person whose account is used.

## What Safera sends, and when

1. **When you press Agree** on Safera's page, Safera sends a "User info" message. According to Safera's documentation and consent page it contains your email address, phone number, name, the link to your profile picture, city, country, company, the time your Safera account was created, and the list of stove guards on your account with their ids and names. This happens before you have ticked any stove guard.
2. **When you press Connect**, Safera sends User info once more, now with the serial numbers of the stove guards you shared.
3. **From then on**, for each shared stove guard, Safera sends events as they happen (for example alarms, cooking, errors and button presses) and one daily log shortly after midnight with temperature, humidity, air quality where the model has those sensors, cooking time and alarm counts.

Safera's documentation says that User info is also sent later, when you change the sharing of a stove guard or change your account details.

## Where it goes

Safera sends every message to Athom's webhook service (webhooks.athom.com). Athom B.V. is the company behind Homey. That service forwards each message to the Homey that has registered for it:

- events and daily logs go to every Homey that has registered your stove guard's serial number. Normally that is only your own Homey, see "Known limitation" below,
- User info goes to the Homey that opened your sign-in, matched by a random one-time code that lives for 30 minutes.

Athom's service handles the messages in transit, including the User info message. How Athom treats them is described in Athom's own terms and privacy policy.

After you press Connect or Cancel, Safera sends your browser to a page in this project's GitHub repository that tells you to return to Homey. GitHub sees that as an ordinary page visit.

## What the app reads and keeps

From User info the app reads only the device ids, the device names and the one-time code. It holds the names and the one-time code in memory so that you can choose which stove guard to add, and discards them when pairing or repair closes. The serial numbers that Safera confirms as shared after you press Connect are stored, as described below. A sign-in that is left open stops being accepted after 30 minutes. The app does not read, store or log your email address, phone number, name, profile picture, city, country or any other field in that message.

User info that arrives later, without a one-time code from a sign-in that is open at that moment, is refused by the app.

On your own Homey the app stores:

- the serial number of each stove guard you add. Its name in Homey starts as the name it has in Safera Cloud,
- the list of confirmed serial numbers: the stove guards, at most four, that Safera has confirmed as shared in a sign-in opened on this Homey, each with the time of the confirmation. A confirmed stove guard that you do not add to Homey is removed from the list once an hour has passed, the next time the app updates what it listens for,
- its latest state (alarm, cooking, error, water leak, battery warning) with times, the latest measurement, the daily counters, the stove type and error flags from the daily log, the name and time of the last event, the times of the most recent stove alarms (at most 20), and whether the stove guard's event times are read as UTC or as local time,
- a list of fingerprints of the last 500 messages, used to recognise duplicates. For an event the fingerprint holds the serial number, the event code, the time and the four event parameters. For a daily log it holds the serial number, the end time and the day count. With each fingerprint the app keeps the time it was received.

For troubleshooting the app also remembers, in memory only, the field names and value types of the most recent message on each of the two webhooks, and for text values their length. It keeps no values. This summary is shown in Diagnostics, which nobody sees unless you copy it and send it to someone.

The app never stores your Safera password, and it never sees it. You type it on Safera's page.

## What the app sends

To receive anything, your Homey tells Athom's webhook service which serial numbers it listens for, and during sign-in which one-time code. Apart from that the app sends nothing. It does not contact Safera, it does not contact the developer and it has no analytics.

## Known limitation

Safera does not sign its messages, and a stove guard's messages are identified only by its serial number.

- Someone who knows your serial number and the address Safera sends to could send false events and daily logs to your Homey.
- Someone who has this app on their own Homey and knows your serial number could, with a forged message, make their Homey follow your stove guard too. They would then receive a copy of its events and daily logs: alarms, cooking times, temperature, humidity and air quality. This needs no secret from the app. It works because you have shared the stove guard with the connection that all users of this app share.

Your User info, which holds your personal details, is not exposed this way. It is delivered only to the Homey that holds the one-time code of your sign-in.

The app limits this, but cannot prevent it. Only Safera signing its messages can. Keep your serial number private. The full description is in [SECURITY.md](../SECURITY.md).

## How to stop sharing

- **In Safera Cloud:** switch off the sharing for the stove guard. Safera's documentation describes a switch per device for this, and says that User info is no longer sent once all your devices are unshared. This is what makes Safera stop sending. This project has not yet confirmed with a real account where that switch is. If you cannot find it, ask Safera.
- **In Homey:** delete the device. Your Homey then stops listening for that serial number, removes the stored state and removes the serial number from the list of confirmed stove guards. Fingerprints of recent messages can remain until newer messages push them out. Uninstalling the app removes everything it stored.

Deleting the device in Homey does not by itself make Safera stop sending to Athom's webhook service. Do both if you want the sharing to end completely.

For data that Safera or Athom hold about you, contact them.
