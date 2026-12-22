# Security

Revised: 2026-12-22

## Reporting

Please report vulnerabilities privately through GitHub: **Security**, **Report a vulnerability** on this repository. Do not open a public issue for anything that includes a webhook secret, a device serial number or a captured message.

## Status

Nothing in this document has been tested against a real Safera account or a real stove guard. It describes what the code does and what the design can and cannot promise.

## How messages reach a Homey

```
Safera Cloud --HTTP POST--> webhooks.athom.com --> the Homey that registered the matching key
```

- The app uses one API connection in Safera Cloud, created by the app developer and shared by all users. Safera sends every user's messages to the same three addresses at Athom's webhook service.
- Athom's service forwards a message to a Homey only when the value at the webhook's key path is in the list that Homey has registered. The device webhook uses `body.data.id` (the stove guard's serial number). The user webhook uses `body.data.rid` (a one-time code).
- Each Homey registers the serial numbers of the stove guards paired on it, and a one-time code only while a sign-in is open. To register, the app presents the webhook id and secret that ship inside the app.
- The app never calls Safera. It holds no Safera password and no credential that belongs to a user.

## Known weakness

**The serial number is the only routing key, and it is not a secret.** Safera does not document any signature, token or identifying header on its webhooks, and Athom's service accepts a POST from anyone. The app therefore cannot prove that a message came from Safera.

What follows from that:

1. **False messages.** Someone who knows another person's serial number and the device webhook address can POST invented events and daily logs that reach that person's Homey. That includes a false "alarm cleared", and events dated up to 26 hours ahead, which would make Homey ignore real events about the same thing, for example the stove alarm, until that time has passed. The stove guard itself is not affected in any way.
2. **Overheard messages.** Someone who extracts the device webhook secret from the app package and knows a serial number can register for that serial from their own Homey or script, and will then receive a copy of that stove guard's events and daily logs: alarms, cooking times, temperature, humidity and air quality.
3. **Shared sign-in link.** A sign-in link is tied to the Homey that created it. Anyone who signs in to Safera through a link made by someone else's Homey, and presses Agree and Connect, shares their account details and stove guard with that other Homey. Only use the sign-in window that your own Homey opens.

How hard it is to learn the pieces:

- The webhook addresses are the same for every user and must be treated as public. Safera's consent page hands the user info address to the browser of everyone who signs in, and the connection's other settings may be readable in the same way. This was not tested.
- The SID and token of the shared API connection are part of every sign-in link, so they are not secrets either. They identify the service the user consents to. They give no access to anyone's data.
- The webhook secrets ship inside the app. Treat them as extractable by a determined person.
- Serial numbers are identifiers, not secrets. The only example in Safera's documentation has the form `Sense_` followed by six hexadecimal characters. If real serial numbers look like that, they are short enough to be guessed in bulk. The real format is unknown.

This weakness cannot be closed by the app. It can only be closed fully if Safera signs its webhooks, or sends something secret that only Safera and the receiving Homey know.

## What the app does to limit it

- **Read-only.** There are no settable capabilities and no action cards, and the app sends nothing to Safera. The worst case is false, hidden or overheard notifications in Homey, never control of the stove or the stove guard.
- **Only paired serial numbers.** An event or daily log is accepted only if its serial number is paired on this Homey. Everything else is counted and discarded without storing its content. A message can never make a device appear for pairing.
- **User info only with a live one-time code.** The code is 24 random hexadecimal characters (96 bits), created on the Homey, valid for 30 minutes, and closed when pairing or repair ends. At most four are open at once. Homey listens on the user webhook only while a code is open. User info without a matching open code is rejected. User info carries the personal details, so it is the message that matters most, and it cannot be overheard or forged by knowing a serial number.
- **Only the device list is read from user info.** Email address, phone number, name, city and country are never stored or logged.
- **Rate limit.** 120 messages per minute per Homey. The rest are rejected.
- **Size and shape limits.** A body over 16 KiB is rejected. Serial numbers, event codes, timestamps and the device list are checked for type and range.
- **Checksum.** A daily log must be exactly 512 bytes, record version 4, with a valid CRC16. This catches damaged data. It does not stop a forger, who can compute the checksum.
- **Plausible time.** Events older than 14 days, daily logs older than 45 days, and anything dated more than 26 hours ahead are rejected. An event received more than one hour after it happened updates state but fires no Flow card.
- **Dedupe.** A message with the same content as one already handled is ignored, also after a restart.
- **Fail-safe state.** Unknown is never shown as clear. An active alarm is never cleared by silence, and the "confirmed" Flow conditions stop the Flow when the state is unknown.
- **Redacted diagnostics.** Diagnostics mask serial numbers and contain no secrets, no measurements and no message values. Of the last message they show only field names and value types, and for text its length.

## What the app cannot do

- Prove that a message came from Safera.
- Detect that someone else is also listening for the same serial number.
- Stop a false event for a paired serial number from changing state and firing Flow cards.
- Protect the content of messages from Athom's webhook service, which relays them.
- Stop the developer of the app, who owns the shared API connection, from changing where Safera sends. Users have to trust the developer on this point, as they do for the code itself.

For these reasons: do not let anything that matters for safety depend on this app, and do not treat a notification from it as proof of what happened in the kitchen.

## Do not commit

`env.json`, `lib/local-config.js`, captured payloads, HAR files, APKs or decompiled code. `.gitignore` covers these. Check `git status` before every commit.

The webhook ids and the SID and token are not strong secrets, as explained above, but they still do not belong in the repository. The webhook secrets must never be committed.
