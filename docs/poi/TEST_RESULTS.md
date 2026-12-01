# Test results (actually executed in the authoring sandbox; fictional data only; no emulators, no network to Firebase)

| Suite | Command | Result |
|---|---|---|
| Cloud Functions (node --test, in-memory fake Admin SDK) | `npm --prefix functions test` | **613 pass, 0 fail** (45 new: `poi_flow` 27, `poi_image` 7, `poi_rules_static` 7, `poi_legacy` 4; guards updated: `environment`, `staging_ops`, `malloya_conversation`) |
| Manifest guard | `node functions/scripts/check-manifest.js` | OK: 51 functions, no secrets, maxInstances 3, africa-south1 |
| Rules lint | `npm run lint` in `security-rules/` | clean |
| Rules emulator tests | `security-rules/test/poi.rules.test.js` | **NOT RUN** (the sandbox proxy blocks the emulator download). Syntax-checked only. Static equivalents run in `poi_rules_static.test.js`. |
| Mobile UI (vitest + react-native-web + jsdom) | `npx vitest run -c vitest.local.config.mjs` in `tests/ui` | **333 pass, 0 fail** (29 new in `poi-ui.test.jsx`; 304 existing unchanged). A temporary local esbuild config was used instead of the committed oxc one; it is not committed. |
| CMS unit (vitest) | `npm test` | **381 pass, 0 fail** (26 new in `poi.test.jsx`) |
| CMS lint | `npm run lint` | 0 errors (9 warnings, all react-refresh “only export components” style warnings) |
| CMS build + bundle check | `npm run build:staging && npm run verify:bundle:staging` | OK (staging identifiers only) |
| CMS browser (Playwright/Chromium, stubs) | `npm run e2e` | **41/41** (incl. 16 new PoI checks) |

Coverage map to the brief: submission and validation (`poi_flow`, `poi-ui`); wanted submissions rejected for ordinary/editor/org-owner/Super Admin (`poi_flow`); cross-user denial; unapproved never public; private-field isolation (public doc, audit); moderation authorisation (user, editor, org owner, ex-admin, claim-only); safe transitions; duplicates/idempotency/limits; withdrawal/resolution/revision; legacy (`poi_legacy`); image upload/publication security (`poi_image`, `poi_flow`); expiry/withdrawn (`poi_flow` sweep, `poi-ui`); search/filters/My Reports/Community navigation/flag-off/popup registry/offline-cache isolation (`poi-ui`); CMS moderation (`poi.test.jsx`, e2e); Malloya exclusion (`poi_flow`); environment isolation (existing `environment.test.js` guards extended + `verify-bundle`); existing regression suites above.

Not covered by any executed test: real devices, the emulator rules, a real Storage bucket (the fake bucket is used), Cloud Scheduler, real image-picker output, CORS for `getBlob` in the CMS (see `cors.json`; verify on staging).


## Reliability correction (this change)
* Functions: `npm test` in `functions/`: 644 tests, 0 failures (new `poi_reliability.test.js`: 31 tests; image checks; updated flow tests).
* Rules lint passes. The Firebase emulator rules tests (including the new expiry cases in `security-rules/test/poi.rules.test.js`) were NOT run in the sandbox (no emulator available): they must be run before deployment. Static rules tests pass.
* CMS: vitest 382/382, lint 0 errors (9 pre-existing warnings), `build:staging` and `verify:bundle:staging` pass, e2e 41/41 (one earlier run showed 40/41; three consecutive reruns 41/41; the failing check was not captured).
* Mobile app: no source change; the OTA/native guard test passes.

## Final deployment and security correction (this change) — actually executed
* Functions: `npm test` in `functions/`: **681 tests, 681 pass, 0 fail** (new: `poi_sweep_http` 9, `poi_scheduler` 11, `poi_public_access` 17; guards updated for 52 functions and the private HTTP `poiSweep`).
* `node functions/scripts/check-manifest.js`: OK, 52 functions, no secrets, maxInstances 3, africa-south1; `poiSweep` is private HTTPS, no schedule trigger, no requiredAPIs.
* Mobile UI (vitest, local esbuild config, not committed): **333/333**.
* Rules lint (`security-rules`): ran, no errors reported.
* **NOT RUN:** Firebase emulator rules tests (Firestore + Storage cross-service lookups; syntax-checked only), any real Cloud Scheduler / Cloud Run / gcloud / Firebase CLI behaviour (fake gcloud only), real Storage, devices. CMS suites not re-run: no CMS source changed (baseline `cf79b9d` unchanged).
* Scheduler, photo access and listing logic are proven only against in-memory fakes; see SCHEDULER.md and PHOTO_ACCESS_AND_LISTING.md for pre-staging verification.
