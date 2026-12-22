# Release checklist

Revised: 2026-12-22

- [ ] `npm run lint`, `npm test` and `homey app validate --level publish` are clean
- [ ] `env.json` holds the webhook id and secret and is not in git
- [ ] No keys, serials, emails or captured payloads in the repository (`git grep -nE "webhooks.athom.com/webhook/[0-9a-f]{12}"` is empty)
- [ ] Version bumped in `package.json`, `app.json` regenerated, `.homeychangelog.json` and `CHANGELOG.md` updated
- [ ] Guidelines re-read: https://apps.developer.homey.app/app-store/guidelines
- [ ] Real device test from `docs/testing.md` repeated on the release build
- [ ] Open items in `docs/cloud-research.md` reviewed; README limitations still true
- [ ] Safera's position on community use of the API connection known before a public (non-test) release
