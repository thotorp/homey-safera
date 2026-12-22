# Changelog

Revised: 2026-12-22

## 0.1.0 (2026-12-22)

First test version. Not yet verified against a real Safera account or device.

- Receives Safera Cloud "API connection" webhooks (events, daily logs, user info) through two Homey cloud webhooks.
- Uses one shared API connection in Safera Cloud, created once by the app developer. Users create nothing and copy no addresses or keys.
- Pairing is a sign-in on Safera's own page with email, Google or Facebook: Agree, tick the stove guard, Connect, then choose the device in Homey.
- Each Homey listens only for the serial numbers paired on it, and for user info only while a sign-in is open, matched by a one-time code that lives for 30 minutes.
- Repair menu with overview, start listening again, connection test, sign in to Safera again and redacted diagnostics. The device, its Flows and its history are never replaced.
- Read-only capabilities for stove alarm, cooking, device error, battery warning, water leak, temperature, humidity, air quality and daily counters.
- 11 Flow triggers and 7 conditions in English and Norwegian. No actions.
- Known weakness, described in SECURITY.md: the serial number is the only routing key and Safera does not sign its messages.
