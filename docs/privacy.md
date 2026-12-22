# Privacy

Revised: 2026-12-22

This applies to the unofficial Safera app for Homey. It is a community project and is not affiliated with Safera Oy.

**Who receives your data.** You create the API connection in your own Safera Cloud account. Safera then sends data for the devices you share to your own Homey, through Athom's webhook relay (webhooks.athom.com). The developer of this app receives nothing and runs no server.

**What is sent.** Safera sends events (for example alarms and cooking), one daily log per device, and a "User info" message when sharing changes. User info contains your email address, phone number, name, city and country.

**What the app keeps.** From User info the app reads only the list of device ids and names, in memory, to let you choose which device to add. Everything else in that message is ignored and is never stored or logged. On your Homey the app stores the device serial, the latest state, the latest measurement and daily counters. It does not store your Safera password, Account SID or Auth Token.

**What the app sends.** Nothing. The app never contacts Safera and has no analytics.

**Removing your data.** Delete the device in Homey to remove its stored state. Uninstall the app to remove the route key. In Safera Cloud, switch off sharing per device or switch off the API connection to stop Safera from sending.
