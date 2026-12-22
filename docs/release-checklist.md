# Release checklist

Revised: 2026-12-22

## Every release

- [ ] `npm run lint`, `npm test` and `homey app validate --level publish` are clean
- [ ] `env.json` holds all six values (`WEBHOOK_DEVICE_ID`, `WEBHOOK_DEVICE_SECRET`, `WEBHOOK_USER_ID`, `WEBHOOK_USER_SECRET`, `SAFERA_SID`, `SAFERA_TOKEN`)
- [ ] `git ls-files env.json lib/local-config.js private` prints nothing
- [ ] If `lib/local-config.js` or app settings were used as a fallback during development, they hold the same six values as `env.json`
- [ ] No real webhook id, secret, serial number or captured payload in the repository (`git grep -nE "webhooks.athom.com/webhook/[0-9a-f]{12}"` is empty)
- [ ] Version bumped in `package.json`, `app.json` regenerated, `.homeychangelog.json` and `CHANGELOG.md` updated
- [ ] On the installed build, pressing **Sign in to Safera** in pairing opens Safera's page. It does not show "The app is not ready yet", which would mean that a value is missing in the build or that Homey could not register with the webhook service
- [ ] On the installed build, an existing device is available and Repair shows "Homey is listening: Yes"

## The shared connection

- [ ] The two webhooks in Homey Developer Tools still have the key paths `body.data.id` and `body.data.rid`
- [ ] The API connection in Safera Cloud is switched on, and its Event and Daylog addresses point at the device webhook and its User info address at the user webhook
- [ ] The name of the API connection is one that users recognise on Safera's consent page, for example "Safera for Homey (community app)"
- [ ] The AUTH TOKEN in Safera Cloud is the one in `env.json`. It has not been renewed since the last release
- [ ] The privacy and terms links in the API connection open `docs/privacy.md` and `docs/terms.md` without a GitHub login, and so does the redirect page `docs/activated.md`. This needs a public repository
- [ ] `docs/privacy.md`, `docs/terms.md` and `SECURITY.md` have been read against the changes in this release and corrected where the code now does something else

## Verified in Homey Developer Tools

To be done at the first real test, and again after any change to the webhooks, the API connection or the code that registers and parses. "Trigger count" and "View last request" are researched from Athom's tools and have not been used by this project yet. The person whose account is used must know that the developer looks at the last request, which on the user webhook holds her account details.

- [ ] After Agree in a real sign-in, the trigger count of the user webhook has gone up
- [ ] "View last request" on the user webhook shows a JSON body with `data` as an object that holds `rid`
- [ ] Key-path matching fires for user info: the wizard moves from waiting to "You are signed in"
- [ ] After Connect, the last request on the user webhook lists the shared devices as plain strings, and the wizard shows the device list. If Safera sends objects there, nobody can pair, and the release must wait for a changed rule
- [ ] After a connection test from the Safera app, the trigger count of the device webhook has gone up, and the last request has `data` as an object that holds `id`
- [ ] Key-path matching fires for events: **Test connection** in Repair succeeds
- [ ] A second `createWebhook` after an unregister carries the new keys: "Sign in to Safera again" in Repair succeeds after pairing, and after deleting the device and pairing it again without restarting the app, **Test connection** still succeeds
- [ ] Nothing from the last requests has been copied into the repository

## Before the first public (non-test) release

- [ ] Real device test from `docs/testing.md` done and recorded, with the owner's consent
- [ ] Open items in `docs/cloud-research.md` reviewed. README status note and limitations still true
- [ ] The known weakness in `SECURITY.md` is still stated in the README and the App Store description (`README.txt`, `README.no.txt`)
- [ ] Safera's position on community use of the API connection is known, and Safera has been asked whether its webhooks can be signed
- [ ] Homey's App Store guidelines checked against the store texts and images: https://apps.developer.homey.app/app-store/guidelines
