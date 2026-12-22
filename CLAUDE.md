# Safera for Homey — Claude Code project instructions

**Product owner:** Thomas Torp  
**Target:** Homey Pro (Early 2023), Homey Apps SDK v3  
**App:** Safera (unofficial, community-developed integration)  
**Default app ID:** `com.thomastorp.safera` (proposal only; check uniqueness and the owner's established app naming convention before committing)  
**Suggested GitHub repository:** `homey-safera`  
**Specification date:** 2026-12-22

## 1. Mission

You are the lead developer. Build, test and document a production-quality, **read-only Safera Cloud integration** for Homey. Work iteratively and independently. Create the Git repository, set up GitHub, implement the app, and leave a maintainable project ready for real-device testing and eventual Homey App Store review.

The owner already develops Homey apps; reuse conventions from their existing repositories if available and authorized. Deliver working code, not just an architecture proposal. Do not claim the app is working with Safera until real cloud requests or authentic webhook events have been verified.

Priorities, in order:

1. Establish a supported, secure, reliable cloud data path.
2. Excellent pairing and repair experiences.
3. Read-only device state, useful Flow cards and truthful Insights.
4. Robust recovery, maintainability, tests, translations and release readiness.
5. Optional support for additional verified Safera Cloud products.

**Do not implement BLE, local Wi-Fi polling, MQTT bridges or cloud-write control as a substitute for the requested cloud integration.** A standalone bridge may be proposed only if direct cloud integration is demonstrably impossible and the owner approves it.

## 2. Non-negotiable safety, privacy and scope

Safera is a safety-critical stove guard. This project is a secondary monitoring and automation interface, not a fire alarm, safety controller or replacement for the certified device.

- No remote power cut/restore, stove control, alarm dismissal, sensitivity changes, installation changes, firmware updates, safety overrides or reset of safety settings.
- No capability listeners that write commands to the Safera device. Permitted writes are limited to local Homey state, user-approved cloud integration registration, and authentication operations needed for read-only access.
- Do not attempt to defeat authentication, access other accounts or devices, extract or reuse third-party secrets, bypass certificate checks, or modify the original app.
- Use the owner's own account and devices only. Never require the owner's private credentials in chat, source, CI, fixtures, screenshots or documentation.
- Prefer official supported API access. Review Safera's developer access and service conditions before using or publishing any undocumented interface. Use original independently written code; do not redistribute decompiled vendor code, APKs or proprietary artwork.
- Use verified TLS; validate webhook provenance and bind each event to an authorized account/device. A random event ID or device serial alone is not authentication. Rate-limit, deduplicate, validate and reject malformed events.
- Keep unknown state distinct from false/zero. Stale data cannot be presented as a live, safe stove state. Never clear an alarm simply because the cloud is offline or a request fails.
- Homey notifications may be delayed or lost. Explain these limitations in pairing, README and App Store copy without cluttering the interface.

## 3. What is known, and what is NOT known

### Confirmed public information

Safera Cloud portal: <https://cloud.safera.com/>. It presents email, Google and Facebook login options. The concrete underlying auth protocol has not been established.

Official Safera documentation describes an integration configured through **Advanced settings → Settings → API connection settings**. It sends cooking alarms, errors and device information to external services. Sensor packages may arrive daily at 00:00, with 30-minute measurements for the preceding 24 hours.

| Model | Documented cloud data |
|---|---|
| Sense Wi-Fi | Temperature and humidity sensor packages; remote alarms/notifications |
| Sense Pro | Temperature, humidity, PM2.5, TVOC, estimated CO₂; remote alarms/notifications |
| Sense CR | Temperature, humidity, PM2.5, TVOC, estimated CO₂; remote alarms/notifications |
| Sense Integral / RørosHetta | Cloud portal offers history and maintenance information; actual API coverage must be verified per model |
| Sense BT and older non-Wi-Fi guards | Do not advertise cloud support without evidence |

The web portal advertises cooking events, alarms, hob power consumption, history, Wi-Fi status and battery/maintenance information depending on product. This is **not proof that each field is exposed via the official integration API or in real time**.

Android app: `fi.safera.safera`, [Google Play](https://play.google.com/store/apps/details?id=fi.safera.safera). An indexed third-party listing reported version 1.10.6-89; verify the current installed version before analysis. It is predominantly a BLE setup/control companion with cloud setup functionality. No vetted stand-alone APK or actual APK analysis was obtained during initial research.

Existing reverse-engineering projects (BLE only; not proof of cloud support):

- <https://github.com/magicus/safera-ble>
- <https://github.com/havardgulldahl/rorossense-ble>
- <https://github.com/CrilleBaba/safera-sense-ble>
- <https://pypi.org/project/safera-sense-ble/>
- <https://github.com/1technophile/OpenMQTTGateway/issues/1995>

### Unresolved research

- Official push mechanism (HTTP webhook vs other delivery protocol), URL registration, authentication/signature, event names, JSON schema, device identity, retry semantics, and test event support.
- Whether an official consumer read/polling API exists; its base URL, paths, version, authorization, scope, account/device listing, history, rate limits and data refresh schedule.
- Whether the portal's authenticated calls use REST, GraphQL, Firebase or another service. **Do not presume OAuth2, Firebase or JWT.**
- Whether Safera offers a supported third-party app credential or consent mechanism for community integrations.
- Exact support per model/firmware and subscription.

Do not invent endpoints, login flows, payload fields, tokens, API status codes or data cadence. Keep research separate from implementation contracts. In particular, a cloud hostname is not an API base endpoint.

## 4. Phase 0 — research and feasibility gate

1. Read official documentation and the current Homey SDK docs (links below).
2. Inspect Safera Cloud's API connection settings using an authorized test account. Ask Thomas to perform account login securely if necessary. Record the options, allowed destination URLs, test mechanism and supported auth without retaining secrets.
3. Prefer the official integration. If it is push-only, capture a genuine sanitized sample of each supported event type using an owner-controlled HTTPS test receiver or registered Homey webhook. Never send private telemetry to public request-bin services. Verify webhook routing, auth, retry behavior, event identity and timestamp. Do not deliberately create a hazardous cooking event; use official test events or normal historical records.
4. If official pull access exists, obtain docs and scope. If necessary and permitted, use Chrome DevTools → Network → Fetch/XHR on the owner's normal authenticated web portal session to identify legitimate read requests, and sanitize all captured data. No password/token exports or access-control workarounds.
5. If relevant, analyze a legitimate APK obtained from Google Play on an authorized Android device or emulator. Record version, hash, provenance, public hostnames and relevant API call structure without copying vendor implementation or secrets. Use JADX locally; do not commit APK or decompiled output. Example:

   ```powershell
   adb shell pm path fi.safera.safera
   # Use adb pull for each listed APK path, including split APKs if present.
   jadx -d safera-local-analysis base.apk
   ```

6. Produce `docs/cloud-research.md` with a dated evidence table: confirmed vs inferred vs unknown, transport, endpoints/methods if verified, safe auth requirements, sample schema (sanitized), limitations, source links and test coverage.
7. Decide:
   - **Push:** use Homey's documented CloudWebhook forwarding if compatible with Safera's verified protocol. Create a webhook through Homey Developer Tools when needed; configure exact URL/routing per current docs. Verify that end-user setup and per-device routing are feasible without exposing confidential identifiers or secrets.
   - **Pull:** only implement if verified and permitted. Use approved auth and read endpoints; use Homey OAuth2 facilities if the true protocol and provider registration support them.
   - **Hybrid:** official alarms via push plus verified read polling for initial state and data history, if both are supported.
   - **Blocked:** document the missing proof/access, implement the architecture and tests with explicit simulated fixtures, and ask Thomas for the minimum missing evidence. Do not ship a fake connector, claim production compatibility or fall back to undocumented guesswork.

A push-only integration may require the user to manually associate a device identity from real events (or verified cloud settings) because cloud discovery may not exist. Do not invent account-wide discovery from push data.

## 5. GitHub and development workflow

### Repository bootstrap (perform, not merely suggest)

Inspect the current working tree and available tools before changing anything:

```sh
git status --short
git remote -v
gh auth status
node --version
npm --version
homey --version
```

If no existing Safera app repo is present, initialize a new dedicated project directory and create a private GitHub repository under the authenticated owner's account (never overwrite an unrelated repo). Prefer `homey-safera`; verify ownership, naming and conflicts. If GitHub auth is missing, request that the owner run `gh auth login` securely, then continue.

Example for a genuinely new repository only:

```sh
git init -b main
# After creating files, running checks and excluding private data:
git add .
git commit -m "chore: bootstrap Safera Homey SDK v3 app"
gh repo create homey-safera --private --source=. --remote=origin --push
```

Private initially; make public only after owner approval, review of vendor/API terms and secret scan. Do not publish to Homey App Store without explicit approval. If a matching repository already exists, preserve history, inspect changes, and use a feature branch/PR instead.

- Keep this project charter as root `CLAUDE.md`.
- Add `README.md`, `CHANGELOG.md`, `LICENSE` (choose MIT for original code only if owner agrees), `SECURITY.md`, privacy and support notes, issue templates, PR template, documented configuration and test instructions.
- Create `docs/cloud-research.md`, `docs/architecture.md`, `docs/testing.md`, `docs/repair.md` and release checklist. Track outstanding access/validation blockers in GitHub issues if authenticated.
- Add `.gitignore`, `.homeyignore`, `package-lock.json` when using npm, and `env.example.json` with placeholders only. Exclude real `env.json`, credentials, tokens, APKs, decompiled code, HAR files, raw logs, build caches, and test data containing private telemetry.
- GitHub Actions: PR/push lint, tests, optional type checking, manifest composition and Homey validation using supported CLI/official action; verify runner/runtime compatibility. Keep deployment/publishing manual; no secret-dependent jobs on forks/untrusted PRs. Pin dependencies/actions appropriately. Scan for secrets.
- Use small meaningful commits, semver and changelog. Do not tag a production release before real end-to-end verification.

## 6. Homey SDK design

- SDK v3, Node.js with modern JavaScript or TypeScript (prefer the owner's established style; default to TypeScript if tooling supports it). Use current Homey CLI scaffolding and Compose conventions, not guessed manifest fields.
- Target `platforms: ["local"]` for community Homey Pro app, and cloud connectivity for the driver. **Safera Cloud connectivity does not mean targeting the Homey Cloud platform.** The latter has separate verified/official integration requirements. Confirm SDK/runtime compatibility and minimum Homey version using official docs.
- One Homey device per stable verified Safera device ID, never use display name, IP, account email or rotating token as identity.
- Default to a single cloud driver with conditional model capabilities. Use distinct drivers only if real API/model differences justify them. Resolve existing app ID conventions before first publication; app, driver, flow and capability IDs should remain stable.
- Homey system views where sufficient; polished custom pairing/repair views with Homey style and localization where helpful.
- Localized English and Norwegian (`en`, `no`, or correct SDK locale convention verified against docs); clear fallback strings. No hard-coded English UI errors.
- Use original icons and images or properly authorized brand assets. App name Safera, transparent community/non-affiliation disclaimer.

Suggested project tree (adapt to scaffold):

```text
CLAUDE.md
README.md
CHANGELOG.md
SECURITY.md
package.json
.homeycompose/
  app.json
  capabilities/
  flow/{triggers,conditions,actions}/
app.js or app.ts
drivers/
  safera-cloud/
    driver.compose.json
    driver.js or driver.ts
    device.js or device.ts
    pair/
    repair/
    assets/
lib/
  cloud/
    adapter.*
    auth.*
    push.*
    pull.*
    errors.*
  normalized/
    schema.*
    reducer.*
    capabilities.*
    freshness.*
  services/
    connection-manager.*
    event-router.*
    diagnostics.*
    insights.*
locales/
assets/
docs/
tests/
  fixtures/
  unit/
  integration/
.github/workflows/
```

Keep cloud API logic independent of Homey runtime. Use an injectable clock, HTTP client, storage and logger so transport and normalization can be unit tested. Implement account/session manager, device registry, event router, normalization, capability updates and Flow dispatch as separate responsibilities. Avoid one polling loop per device if an account-level fetch works. On startup/stop, register/unregister listeners and timers; no listener leaks, duplicate subscriptions or concurrent polling.

Define your own internal normalized schema (not the wire schema) with stable device id, source (`push`/`pull`), observed timestamp, received timestamp, event id if present, data freshness, optional typed sensor measurements, explicit alarm state and connection status. Use nullable/missing fields; retain original observation times. Preserve distinguishable states `unknown`, `stale`, `verified`. Never expose raw secrets or payloads.

## 7. Pairing experience — mandatory

Build a responsive, localized guided wizard:

1. **Welcome:** model and cloud requirements; explain read-only scope and what data may be delayed. Give a link to Safera Cloud setup.
2. **Connect:** use confirmed authentication/registration path only. For a push-only connector, generate and display the required endpoint/routing instructions and a safe Copy control. Do not show secret tokens unnecessarily; avoid secret-bearing URLs in logs.
3. **Verify connection:** test only valid/authorized calls or await an official test/real event. Show waiting, success, invalid configuration, missing authorization, timeout, rate limit, and provider failure with actionable text. Do not label connectivity as successful until proven.
4. **Select device(s):** list verified discovered devices with model and friendly name; if unsupported by the API, provide a manual association wizard with proof of ownership/authorized event routing. Hide existing devices. No fabricated IDs.
5. **Finish:** show available capabilities, data delivery limitations, and first known observation. Wait for the first sample when necessary; display unknown instead of made-up zeros.

Pairing success should survive app restart. No passwords in Homey device data or UI state. Store minimum required account/session material using supported Homey SDK storage and document the storage model, with appropriate handling of credentials.

## 8. Repair menu — first-class requirement

Implement native SDK v3 repair support in the driver manifest and `onRepair(session, device)`. Use current official custom repair view locations and SDK session APIs. **Repair must preserve the existing device ID, name, zone, Flow references and Insights history. Never delete/recreate the device.**

Repair entry view: present friendly device name, product/model (if known), source/transport, last successful communication, last actual sensor observation, last failure category and connection status. Mask identifiers and secrets. Clearly distinguish delayed batch data from actual errors.

Offer meaningful actions as supported:

| Menu action | Behavior |
|---|---|
| Test connection | Validate current authentication and transport with a safe, limited request or wait for legitimate webhook test evidence. Show results and timestamps. |
| Reconnect / sign in again | Renew or replace expired/revoked credentials through verified auth; preserve identity. For push-only, guide user through re-registering the verified integration where needed. |
| Verify webhook / update connection | Show masked current configuration and copy safe routing details; allow owner to correct registration with explicit confirmation. Test new route before committing when possible. Never establish duplicate subscriptions. |
| Refresh device information | Fetch verified read-only metadata or wait for next upstream event; update model capabilities only from authoritative evidence. |
| Refresh latest data | Trigger supported pull refresh with cooldown; in push-only mode explain that the next update is provider-controlled; never claim to force a sensor report. |
| Diagnostics | Show concise status, last event/sync, transport, sanitized error category/count, current sample age. Offer copyable redacted diagnostics; no passwords, full serials, bearer tokens, cookies, API keys or personal telemetry. |
| Reset connection configuration | Only after explicit confirmation. Reset this integration's local connection settings, not device data, not safety settings, not history. Prefer repair without reset; do not destroy previous configuration before new connection succeeds. |

Repair can be canceled from any screen. Clean up temporary state/listeners on disconnect. Re-pair/re-auth transactionally: verify selected identity matches the existing device, reject a different device, do not replace ID, and leave old configuration intact on failure where possible. Shared account sessions must be coordinated so repairing one device does not inadvertently invalidate others. Recreate verified subscriptions idempotently and remove obsolete subscriptions only when safe and authorized.

Return concrete human-readable error messages instead of raw exceptions. Restore availability only when validated. Add localized success/failure confirmations and tests for cancel, timeout, wrong identity, repeated repairs, expired credentials, failed reconnection and preserved historical device identity.

## 9. Capabilities and device UI

Use native Homey capabilities where supported; verify exact names, units and options against current SDK. Only add a capability after confirming corresponding data in the actual integration for that model; do not expose unsupported values.

| Data | Suggested capability | Notes |
|---|---|---|
| Ambient temperature | `measure_temperature` | °C, observation time retained |
| Relative humidity | `measure_humidity` | % |
| Estimated CO₂ | `measure_co2` | ppm, label eCO₂ if estimated |
| PM2.5 | Native if present, otherwise custom | µg/m³ |
| TVOC | Native or custom | Verify unit/index; never convert without evidence |
| Hob power | `measure_power` | W only if real power reading |
| Cumulative energy | `meter_power` if genuinely available | kWh, never fabricate cumulative energy |
| Cooking alarm | `alarm_generic` or specific read-only alarm | Clear only on authentic confirmed clear/current-state data |
| Battery warning | `alarm_battery` | Do not infer battery % |
| Battery level | `measure_battery` | Only real percentage |
| Connectivity | Custom boolean/enum | Provider device status; separate app connection status |
| Cooking activity | Custom boolean/enum | Only explicit observed activity/state |
| Maintenance/filter | Custom alarm/percentage | Only supported cloud metadata |
| Last observation | Custom string/time display | Date/time, timezone-aware, no unnecessary Insights logging |
| Data quality | Custom enum | Fresh / delayed / stale / unknown |

Do not combine offline status, cloud authorization and cooking safety into a single misleading "OK". Use `setAvailable` / `setUnavailable` for actual integration accessibility, with meaningful error texts. A legitimate once-daily cadence is not itself an outage. Keep last known data readable with explicit age/quality as SDK allows. Prefer unknown over false or zero on startup; never clear a safety alarm on missing data.

Do not expose switch, dim, thermostat, fan, control or reset capabilities. If the SDK supports a maintenance button for a local refresh, label it clearly as data refresh and implement it only with verified read path.

## 10. Flow cards (When / And / Then)

Reuse native automatic Flow cards for standard capabilities; avoid creating duplicates. For custom card IDs, use stable snake_case English IDs and localized titles, proper device filters, and typed tokens. Check manifest syntax and actual capabilities. Use current SDK `getDeviceTriggerCard` + `trigger` for explicit device events, and register condition/action listeners. Avoid duplicates with SDK automatic capability triggers.

### WHEN — triggers

Enable only when real source data permits:

| Proposed ID | Trigger | Tokens / rules |
|---|---|---|
| `cooking_alarm_raised` | Cooking alarm raised | event time, model, alarm code/message if safe |
| `cooking_alarm_cleared` | Cooking alarm cleared | Explicit confirmed clear only |
| `device_error_received` | Device error reported | Error category/code, timestamp |
| `device_error_cleared` | Device error resolved | Explicit resolution or verified state |
| `battery_warning_received` | Battery replacement warning | No fake battery percentage |
| `device_went_offline` / `device_came_online` | Verified device status changed | Separate from integration outages |
| `cloud_disconnected` / `cloud_recovered` | Integration connectivity changed | Deduplicated transitions |
| `data_became_stale` / `data_recovered` | Data freshness changed | Age, timestamp, transport |
| `cooking_started` / `cooking_ended` | Cooking activity event | Observation time, optional verified duration |
| `sensor_batch_received` | New daily sensor batch arrived | Count, batch range, receipt time |
| `maintenance_required` | Maintenance warning | Only genuine supported event |

Standard temperature, humidity, CO₂, power changes should use native cards whenever available. Add custom PM2.5/TVOC change and threshold cards only where suitable and not already offered by Homey. History/backfill must not simulate live alarm or cooking events. Initial state hydration should not trigger historical safety transitions; actual new incoming authenticated event should trigger once. Support duplicate detection even across restarts.

### AND — conditions

- Cooking alarm is active / inactive: unknown and stale must fail safely, including inverted card semantics. Never interpret "not known active" as safe/inactive.
- Device is online / offline (only verified provider state).
- Cloud connection is available.
- Latest observation is fresher than X minutes/hours (per source cadence).
- Cooking is active (only trusted current state).
- Battery warning is present.
- Device requires maintenance.
- Model-specific sensor threshold only where sample is valid, sufficiently recent and unit is confirmed; use native cards if appropriate. Explicitly document native condition behavior if it cannot reject stale values.
- For safety-relevant conditions consider positive explicit-state cards instead of ambiguous invertible toggles; a rejected/unknown evaluation should stop the Flow, not pass an inverted "safe" check.

### THEN — actions

- Refresh cloud data (only where verified pull exists, throttled).
- Test/recheck integration connection if useful and supported, without changing any stove guard state.
- No control, fault clearing, acknowledgement, resetting or toggling of the stove guard. If no meaningful read-only actions exist, ship **no Then cards** rather than artificial ones.

Flow UX: succinct labels, good argument descriptions, sensible translations, tokens with correct units, and example Flows in README (e.g. receive a Homey push notification on a verified alarm; distinguish offline/stale data alerts). Homey Flow notifications are supplemental, not a safety assurance.

## 11. Insights and historical data

- Prefer native numeric/boolean capability Insights logging, check `preventInsights` and other capability options in current SDK. Avoid duplicate custom logs.
- Log confirmed temperature, humidity, eCO₂, PM2.5, TVOC, power and battery % when available; also meaningful boolean alarm transitions, cooking activity, connectivity and data freshness if measured/verified.
- Do not log identifiers, text timestamps, account details, auth, transient errors, or invented sensor values. Avoid logging each duplicate sample or unchanged repeated observation. Handle numerical precision and valid ranges according to actual sensor schema; distinguish missing from 0.
- Use custom ManagerInsights logs only for genuinely useful derived metrics supported by evidence (e.g. cooking duration/count aggregated from complete events). Ensure stable per-device log IDs, proper units, and avoid duplicate history on restart/repair.
- **Important SDK limitation:** public SDK v3 `InsightsLog.createEntry(value)` documents a value only, not a historical timestamp parameter. Do not import a whole daily batch into Insights as if all readings were observed at midnight/now, or use undocumented timestamp arguments.
- For delayed daily batches, preserve observation timestamps in a bounded local history/cache, and expose the latest measurement clearly marked with its true date/time and receipt time. If only receipt-time Insights is possible, disclose this clearly and choose whether to omit misleading logs or log a properly labeled batch-received metric, rather than creating a false 30-minute timeline.
- If an officially supported historical backfill API is found, document and test it before use; persist dedupe watermark and handle pagination/timezones/daylight saving. No repeated imports.
- Do not reset or delete Insights during reconnect, capability migration or repair. Document migration/removal behavior.

Reference: <https://apps-sdk-v3.developer.homey.app/InsightsLog.html> and <https://apps-sdk-v3.developer.homey.app/ManagerInsights.html>.

## 12. Reliability and operations

- Use conservative confirmed poll intervals; configurable only within provider limits. No constant/reckless polling or tight retry loops.
- Request timeouts, one in-flight request per account, transient error classification, exponential backoff + jitter, honor Retry-After where present, bounded queues and caches.
- Auth expiration: supported refresh once, then prompt for repair only if user involvement is required. Do not repeatedly prompt on transient outages.
- Push: validate request size, shape, origin/auth, authorized device association and timestamps; deduplicate events and reject unauthorized replay. Out-of-order events must not overwrite newer state. Handle provider retry contract once verified.
- First boot: restore last known non-secret state with freshness metadata, then hydrate only via verified mechanisms. No alarm-clear synthesis.
- Clean up on app/device deletion/unload; avoid orphan timers and subscriptions. Delete locally stored credentials on account disconnect where appropriate, without breaking other devices under the same account.
- Use sanitized structured logging, diagnostics with status categories, no raw telemetry/credentials by default, no analytics collection. Document optional manual log exports and redact before copying.
- Bound persistent history storage and retention; honor data deletion and account disconnect. Support multiple devices/accounts only if authorization isolation is verified.
- Explicitly document actual device and cloud data delivery frequencies, support matrix and dependency on the vendor/cloud and internet.

## 13. Tests and acceptance

Use real sanitized fixtures in a private/local test location when sensitive; public test fixtures must be synthetic and clearly labeled or safely anonymized. Do not fabricate fixtures as evidence of upstream API.

Required automated tests:

- Auth success, expiration, revoke, refresh and permission failure (as supported).
- Correct authorized device routing; reject wrong-device/wrong-account and malformed events.
- Data normalization: type, units, missing fields, unknown values, timezones, out-of-order records, duplicate batch/event, timestamp freshness.
- Alarm raise/clear, dedupe, offline behavior, startup hydration, historical events not triggering live actions.
- Poll backoff/timeouts/429, webhook replay, restart reconnect and subscription cleanup.
- Pair success/cancel/failure/duplicate device; repair success/cancel/rollback/wrong-device/identity retained.
- Model capability selection, no write controls, Flow conditions and tokens, fail-safe unknown state, Insights logging without artificial timestamps.
- Lint, type-check if applicable, unit + integration tests with mocked transport, manifest compose and validation.
- Real Homey Pro 2023 test: install, pair own real cloud device, restart Homey/app, verify authenticated events, meaningful repair, Flow triggers and Insights. Test only normal non-hazardous use and safe provider test events; do not intentionally create a cooking hazard. Record known limitations.

Commands (use actual scripts and installed CLI; verify current flags):

```sh
npm ci
npm run lint
npm test
# npm run typecheck  # if applicable
homey app compose
homey app validate
homey app validate --level publish
homey select
homey app run
# For longer testing after authorization: homey app install
```

Do not run `homey app publish` unless Thomas explicitly authorizes publication. Do not silently skip failed tests. Fix issues or document blockers precisely. Add a CI status indicator once the actual repository/workflow exists.

Definition of done:
- GitHub repository created, clean history, remote and CI verified (or precise account/access blocker).
- Evidence-backed cloud transport and at least one real supported device validated, with documented auth/limitations.
- No placeholder endpoint and no hidden mock mode in production.
- Pairing and repair journey functional; repair preserves existing device and history.
- Relevant real capabilities, Flow cards and Insights verified; no fake values or unsafe controls.
- English/Norwegian UI and setup guide, original/authorized assets, privacy/disclaimer, changelog.
- App passes local and publish-level validation or explicit documented blockers.
- README includes exact setup and run commands, support matrix, troubleshooting, data latency and test instructions.
- Provide owner the repo URL, commit, test results, install/run command, known limitations and next steps. Keep release private/unpublished until requested.

## 14. Sources to verify against current versions

- Safera official cloud use cases: <https://support.safera.com/en/support/solutions/articles/13000087537-guide-safera-sense-cloud-connectivity-use-cases>
- Safera Cloud product information: <https://www.safera.com/safera-cloud/>
- Safera Sense Wi-Fi: <https://www.safera.com/safera-sense-wi-fi/>
- Safera mobile app: <https://www.safera.com/safera-app/>
- Safera Integral: <https://www.safera.com/sense-integral/>
- Homey Apps SDK: <https://apps.developer.homey.app/>
- SDK v3 reference: <https://apps-sdk-v3.developer.homey.app/>
- Homey pairing/repair: <https://apps.developer.homey.app/the-basics/devices/pairing>
- Custom views: <https://apps.developer.homey.app/advanced/custom-views/custom-pairing-views>
- Homey capabilities: <https://apps.developer.homey.app/the-basics/devices/capabilities>
- Flows: <https://apps.developer.homey.app/the-basics/flow>
- Webhooks: <https://apps.developer.homey.app/cloud/webhooks>
- Webhook developer tools: <https://tools.developer.homey.app/webhooks>
- Homey Cloud platform rules: <https://apps.developer.homey.app/guides/homey-cloud>
- Publishing: <https://apps.developer.homey.app/app-store/publishing>
- Homey CLI: <https://apps.developer.homey.app/the-basics/getting-started/homey-cli>
- JADX: <https://github.com/skylot/jadx>

## 15. Start now

Start by inspecting the workspace and GitHub authentication. Create the project/repository if safe and possible. Immediately create the research evidence document, check the official cloud integration path, then implement the project skeleton, testable adapter boundary, normalized event/state handling, Homey device/Flow plumbing, and UX based on verified contracts.

Work through the phases and commit tested increments. Ask the product owner only when access, model details, a safety/security decision, commercial publication or an unverified API contract genuinely blocks progress. Do not stall on decisions that can be safely made and revised locally. If waiting on cloud access, make useful progress on the skeleton and tests, but label all simulated data and do not claim a functioning cloud integration.
