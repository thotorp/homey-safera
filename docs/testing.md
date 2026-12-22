# Testing

Revised: 2026-12-22

## Automated

```sh
npm run lint
npm test
homey app validate --level publish
```

No dependencies are installed. Tests use Node's built-in runner.

| File | Covers |
|---|---|
| `test/cloud.test.js` | Daylog decoding and rejection, event table, time basis, body parsing, key ring, addresses, masking |
| `test/state.test.js` | Freshness, dedupe, alarm, cooking, error, water and battery state, out-of-order and late events, daylog ordering, capability selection, restart, diagnostics |
| `test/router.test.js` | Authentication, wrong device, duplicates across restart, rate limit, discovery, key rotation, handler failures |
| `test/homey.test.js` | `app.js`, `driver.js` and `device.js` loaded against a stub of the `homey` module: manifest invariants, webhook lifecycle, pairing, repair, Flow conditions, cleanup |

All fixtures in `test/helpers/fixtures.js` are synthetic and built from the documented format. They are not evidence of what Safera sends. Real captures belong in `private/`, which is ignored by git.

Safera's own documentation example was decoded locally to confirm the layout and checksum. It is not stored in this repository.

## Manual, on a Homey Pro

Not done yet. To be recorded here with date and firmware.

1. Put `WEBHOOK_ID` and `WEBHOOK_SECRET` in `env.json` (see `env.example.json`).
2. `homey app install`
3. Add the device and follow the wizard.
4. In the Safera app, run the Wi-Fi connection test. Expect the repair screen's "Test connection" to report success, and the "Any Safera event was received" trigger to fire with code 24.
5. Cook normally. Expect "Cooking started" and "Cooking ended".
6. Wait one night. Expect temperature and humidity, data quality fresh then delayed, and the "A daily log was received" trigger.
7. Restart the app. Expect state to be unchanged and no triggers.
8. Open Repair, create new addresses, cancel. Expect nothing to change.

Never provoke a stove alarm to test. Use the connection test and normal cooking only.
