# Security

Revised: 2026-12-22

## Reporting

Please report vulnerabilities privately through GitHub: **Security**, **Report a vulnerability** on this repository. Do not open a public issue for anything that includes a webhook secret, a device serial number or a captured message.

## Status

Nothing in this document has been tested against a real Safera account or a real stove guard. It describes what the code does and what the design can and cannot promise.

Statements about Homey's webhook service are researched from Athom's documentation, the SDK source and published apps. They have not been tested by this project. See "Homey webhook routing" in [docs/cloud-research.md](docs/cloud-research.md).

## How messages reach a Homey

```
Safera Cloud --HTTP POST--> webhooks.athom.com --> every Homey that registered the matching key
```

- The app uses one API connection in Safera Cloud, created by the app developer and shared by all users. Safera sends every user's messages to the same three addresses at Athom's webhook service.
- Athom's service forwards a message to every Homey that has registered the value found at the webhook's key path. The device webhook uses `body.data.id` (the stove guard's serial number). The user webhook uses `body.data.rid` (a one-time code).
- Sending to a webhook needs no secret. The webhook secret only guards registration, and it ships inside the app to every Homey that installs it.
- A Homey registers a serial number only when the stove guard is paired on it **and** the serial number is confirmed. A serial number is confirmed when it arrives in a user info message as a confirmed share (the plain list Safera sends after **Connect**), carrying the one-time code of a sign-in that was opened on this Homey. At most four serial numbers are confirmed per Homey.
- A Homey registers a one-time code only while a sign-in is open, for at most 30 minutes.
- The app never calls Safera. It holds no Safera password and no credential that belongs to a user.

## Known weakness

**Safera does not sign its messages.** Safera documents no signature, token or identifying header on its webhooks, for events, daily logs or user info, and Athom's service accepts a POST from anyone. The app therefore cannot prove that any message came from Safera. A stove guard's messages are identified only by its serial number, and a serial number is not a secret.

What follows from that:

1. **Overheard messages.** Someone who has the app on their own Homey can receive another person's events and daily logs. It needs no secret from the app. It needs two things: the other person's serial number, and that the other person has shared that stove guard with the same connection, which every user of this app has. The attacker starts a sign-in on their own Homey, reads the one-time code from the sign-in link, and POSTs a forged user info message to the user webhook address with that code and the other person's serial number as a confirmed share. The genuine app on the attacker's Homey then confirms and pairs that serial number and registers it, and from then on Athom's service delivers that stove guard's events and daily logs to the attacker's Homey as well: alarms, cooking times, temperature, humidity and air quality. The owner is not told and sees no difference. The app limits this to four serial numbers per Homey. It cannot prevent it.
2. **False messages.** Anyone who knows a serial number and the device webhook address can POST invented events and daily logs that reach the Homey that follows that stove guard. A false event changes the state in Homey and fires Flow cards. That includes a false alarm, a false "alarm cleared" that hides a real alarm, a false "stove guard reset" that turns the remembered state into unknown, and a false daily log with invented measurements. False events can also mislead how the app reads that stove guard's event times (UTC or local time). The app counts evidence from every event that arrives on time, and one reading must have at least two pieces of evidence and more than twice as many as the other before it decides anything, so a single false event changes nothing. A forger who sends many can still tip it, and events would then be dated wrong by the time zone offset. The order between events is not affected, because it follows the stove guard's own timestamps. "Forget remembered status" in Repair clears the evidence. The stove guard itself is not affected in any way.
3. **Shared sign-in link.** A sign-in link is tied to the Homey that created it. Anyone who signs in to Safera through a link made by someone else's Homey, and presses Agree and Connect, shares their account details and stove guard with that other Homey. Only use the sign-in window that your own Homey opens.

How hard it is to learn the pieces:

- The webhook addresses are the same for every user and must be treated as public. Safera's consent page hands the user info address to the browser of everyone who signs in, and the connection's other settings may be readable in the same way. This was not tested.
- The one-time code is part of the sign-in link, so the person who starts a sign-in can always read their own code. Nobody else's code is needed for the first case above.
- The SID and token of the shared API connection are part of every sign-in link, so they are not secrets either. They identify the service the user consents to. They give no access to anyone's data.
- The webhook secrets ship inside the app and reach every Homey that installs it. Someone who extracts the device webhook secret could register for a serial number from a script instead of through the app. That is a second route to the first case above, not a requirement for it.
- Serial numbers are identifiers, not secrets. The only example in Safera's documentation has the form `Sense_` followed by six hexadecimal characters. If real serial numbers look like that, they are short enough to be guessed in bulk. The real format is unknown. Keep your serial number private, and never post it in an issue or a forum.

**Only signed webhooks from Safera can close this.** The app cannot. It would take Safera signing its messages, or sending something secret that only Safera and the receiving Homey know.

## What the app does to limit it

- **Confirmed-share binding.** A Homey listens only for serial numbers that are paired on it and that arrived as a confirmed share in a sign-in opened on that same Homey. A serial number that was only listed on the account, or only guessed, is never registered and never accepted. Pairing offers only confirmed, not yet paired stove guards. A paired device whose serial number is not confirmed is unavailable and receives nothing until the user signs in to Safera again from Repair. A confirmation that does not become a device within one hour is dropped. One that belongs to a device is kept across restarts until the device is deleted. This stops accidents and casual attempts. It does not stop a forged user info message, as described above.
- **Four stove guards per Homey.** One Homey confirms and follows at most four serial numbers. This bounds how many stove guards one Homey can overhear.
- **Rate limits.** Everything that names a stove guard this Homey follows, genuine or not, counts against that stove guard only: 60 messages per minute. Everything else shares 600 per minute per Homey. The rest are rejected. A flood addressed to one stove guard therefore cannot shut out a real alarm from another, or a sign-in. It can still drown the real messages of the stove guard it is addressed to.
- **Size and shape limits.** A body over 16 KiB is rejected and is not examined further. Serial numbers, event codes, timestamps, time zones and the device list are checked for type and range.
- **Checksum.** A daily log must be exactly 512 bytes, record version 4, with a valid CRC16. This catches damaged data. It does not stop a forger, who can compute the checksum.
- **Dedupe.** A message with the same content as one already handled is ignored, also after a restart.
- **Future-date limit.** An event dated more than 10 minutes ahead and a daily log dated more than 2 hours ahead are rejected. Events are ordered by the stove guard's own timestamps, so a false event can shadow real ones for at most those ten minutes, and a later alarm is let through even then. The end time of a daily log is never kept later than the time of receipt. Events older than 14 days and daily logs older than 45 days are rejected too. An event received more than one hour after it happened updates state but does not fire the app's own Flow cards.
- **Read-only.** There are no settable capabilities and no action cards, and the app sends nothing to Safera. The worst case is false, hidden or overheard notifications in Homey, never control of the stove or the stove guard.
- **User info only with a live one-time code.** The code is 24 random hexadecimal characters (96 bits), created on the Homey, valid for 30 minutes, and withdrawn when pairing or repair ends. At most four are open at once. Homey listens on the user webhook only while a code is open. User info without a matching open code is rejected. A genuine user info message carries the user's account details, and it is delivered only to the Homey that holds the code, so it cannot be overheard by knowing a serial number.
- **Only the device list is read from user info.** Email address, phone number, name, city and country are never stored or logged.
- **Fail-safe state.** Unknown is never shown as clear. An active alarm is never cleared by silence or by a daily log, and the "confirmed" Flow conditions stop the Flow when the state is unknown.
- **Redacted diagnostics.** Diagnostics show only the last two characters of a serial number and contain no secrets, no measurements and no message values. Of the last message they show only field names and value types, and for text its length. Field names are cut and cleaned before they are shown, and bodies that are too large are not described at all.

## What the app cannot do

- Prove that a message came from Safera, whether it is an event, a daily log or user info.
- Stop someone with the app, a serial number and a forged user info message from pairing and overhearing a stove guard that is shared with the same connection.
- Detect that another Homey is also listening for the same serial number.
- Stop a false event for a followed serial number from changing state and firing Flow cards.
- Protect the content of messages from Athom's webhook service, which relays them.
- Stop the developer of the app, who owns the shared API connection and the two webhooks, from changing where Safera sends, or from looking at the last request each webhook received in Homey Developer Tools ("View last request", researched and not tested). Users have to trust the developer on this point, as they do for the code itself.

For these reasons: do not let anything that matters for safety depend on this app, and do not treat a notification from it as proof of what happened in the kitchen.

## Do not commit

`env.json`, `lib/local-config.js`, captured payloads, HAR files, APKs or decompiled code. `.gitignore` covers these. Check `git status` before every commit.

The webhook ids and the SID and token are not strong secrets, as explained above, but they still do not belong in the repository. The webhook secrets must never be committed.
