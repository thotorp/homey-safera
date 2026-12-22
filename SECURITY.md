# Security

Revised: 2026-12-22

## Reporting

Please report vulnerabilities privately through GitHub: **Security**, **Report a vulnerability** on this repository. Do not open a public issue for anything that includes a webhook address, a key or a device serial.

## Model

- The app never calls Safera and holds no Safera credentials.
- Incoming webhooks are authenticated by a 192 bit random key in the address, compared in constant time before the body is read. Safera does not document any signature on its webhooks, so the key is the only proof of origin. Treat the three addresses as passwords.
- A valid key is not enough: an event must also name a device that is paired on that Homey. Messages for other devices are discarded.
- Messages are size limited, rate limited (120 per minute), shape checked and deduplicated. Daily logs must pass their checksum.
- The key can be replaced from the Repair screen. The old key works until Safera has delivered a valid message with the new one.
- Diagnostics mask serials and addresses and contain no keys or measurements.

## Do not commit

`env.json`, `lib/local-config.js`, webhook addresses, captured payloads, HAR files, APKs or decompiled code. `.gitignore` covers these; check `git status` before every commit.
