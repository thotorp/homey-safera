# Changelog

Revised: 2026-12-22

## 0.1.0 (2026-12-22)

First test version. Not yet verified against a real Safera account or device.

- A setup guide in pairing for builds without a shared Safera connection: seven steps with Copy buttons, in English and Norwegian.
- Receives Safera Cloud "API connection" webhooks (events, daily logs, user info) through two Homey cloud webhooks.
- Uses one shared API connection in Safera Cloud, created once by the app developer. Users create nothing and copy no addresses or keys.
- Pairing is a sign-in on Safera's own page with email, Google or Facebook: Agree, tick the stove guard, Connect, then choose the device in Homey.
- Confirmed-share binding: each Homey listens only for stove guards that are paired on it and that Safera confirmed as shared in a sign-in opened on that Homey, at most four. User info is received only while a sign-in is open, matched by a one-time code that lives for 30 minutes.
- A failed registration with Homey's webhook service is retried automatically, from 30 seconds up to every 15 minutes.
- Repair menu with overview, start listening again, connection test, sign in to Safera again, redacted diagnostics and forget remembered status. The device, its Flows and its history are never replaced.
- Read-only capabilities for stove alarm, cooking, device error, battery warning, water leak, temperature, humidity, air quality and daily counters. Air quality, stove energy and the water alarm are added only when the stove guard has reported them.
- 11 Flow triggers and 7 conditions in English and Norwegian. No actions.
- Known weakness, described in SECURITY.md: Safera does not sign its messages and a stove guard is identified only by its serial number. Someone who knows a serial number can send false events, and someone who also has the app can make their own Homey follow that stove guard and receive its events. Only signed webhooks from Safera can close this.
