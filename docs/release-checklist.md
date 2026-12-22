# Release checklist

Revised: 2026-12-22

## Every release

- [ ] `npm run lint`, `npm test` and `homey app validate --level publish` are clean
- [ ] `env.json` holds all six values (`WEBHOOK_DEVICE_ID`, `WEBHOOK_DEVICE_SECRET`, `WEBHOOK_USER_ID`, `WEBHOOK_USER_SECRET`, `SAFERA_SID`, `SAFERA_TOKEN`) and is not in git
- [ ] If `lib/local-config.js` or app settings were used as a fallback during development, they hold the same six values as `env.json`
- [ ] No secrets, serial numbers, email addresses or captured payloads in the repository (`git grep -nE "webhooks.athom.com/webhook/[0-9a-f]{12}"` is empty)
- [ ] Version bumped in `package.json`, `app.json` regenerated, `.homeychangelog.json` and `CHANGELOG.md` updated
- [ ] The installed build shows **Sign in to Safera** in pairing, not "The app is not ready yet"
- [ ] Guidelines re-read: https://apps.developer.homey.app/app-store/guidelines

## The shared connection

- [ ] The two webhooks in Homey Developer Tools still have the key paths `body.data.id` and `body.data.rid`
- [ ] The API connection in Safera Cloud is switched on, and its Event and Daylog addresses point at the device webhook and its User info address at the user webhook
- [ ] No address in the API connection carries a `homey=` parameter left over from testing
- [ ] The AUTH TOKEN in Safera Cloud is the one in `env.json`. It has not been renewed since the last release
- [ ] The privacy and terms links in the API connection open `docs/privacy.md` and `docs/terms.md` without a GitHub login, and so does the redirect page `docs/activated.md`. This needs a public repository
- [ ] `docs/privacy.md` and `docs/terms.md` still describe what the code does

## Before the first public (non-test) release

- [ ] Real device test from `docs/testing.md` done and recorded, with the owner's consent
- [ ] Open items in `docs/cloud-research.md` reviewed. README status note and limitations still true
- [ ] The known weakness in `SECURITY.md` is still stated in the README and the App Store description
- [ ] Safera's position on community use of the API connection is known, and Safera has been asked whether its webhooks can be signed
