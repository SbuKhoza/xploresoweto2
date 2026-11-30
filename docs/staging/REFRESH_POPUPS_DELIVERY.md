# Pull-to-refresh and Dynamic Popup Management: staging delivery

Status: **implemented and tested in a simulated environment; NOT deployed.** No Firebase deploy, no rules deploy, no OTA publish, no EAS build, no Luna activation, no paid AI call, no production change was made. See `docs/POPUPS.md` for how it works.

## 1. Test results (what was actually executed)

| Suite | Command | Result |
|---|---|---|
| App UI (simulated: vitest + react-native-web + jsdom) | `npx vitest run` in `tests/ui` | **304 / 304** (206 existing + 98 new). Run with a temporary local esbuild config because only vitest 3.2.4 is installed in the sandbox while the committed `vitest.config.mjs` targets the Oxc/vitest 5 toolchain; **the committed config itself was not executed here.** |
| Cloud Functions + static rules/OTA checks | `npm test` in `functions` | **568 / 568** (incl. 10 new static popup-rules / OTA / isolation tests; the rules-change guard now allows exactly the marked popups blocks) |
| Rules lint | `npm run lint` in `security-rules` | clean |
| CMS unit | `npm test` | **355 / 355** (17 files; 41 popup tests) |
| CMS lint | `npm run lint` | 0 errors (9 warnings, pre-existing kind) |
| CMS staging build + bundle check | `npm run build:staging && npm run verify:bundle:staging` | built; "staging bundle contains only xploresoweto-staging identifiers" |
| CMS browser regression | `npm run e2e` | **25 / 25** |
| **Rules emulator tests** | `npm test` in `security-rules` | **NOT RUN.** The sandbox proxy blocks the emulator download. The tests are written (`security-rules/test/firestore.rules.test.js`, `storage.rules.test.js`) and must be run on your machine before deploying rules. |
| Real device / Hermes / NativeWind / Android back button / keyboard / low memory | manual | **NOT RUN** (see the checklist) |

Simulated-suite caveat: `tests/ui` stubs Firebase, navigation, icons and the Modal's `onShow`; it verifies logic and rendering, not native behaviour.

## 2. Deviations and decisions to review

1. **Authorised writers = Super Admin only.** The brief allows "explicitly authorised campaign-management roles", but none exists. Rather than invent a role or broaden editor permissions, only the active Super Admin can write (rules, CMS guard, Storage). Adding a role later is an explicit rules change.
2. **Emergency is not targetable** (people use it in urgent situations), so no popup can appear over its emergency actions; the 17 targetable ids are listed in `config/popupScreens.js`.
3. A campaign of "visit" frequency shows at most once per arrival on the screen, never repeatedly while the person stays.
4. 900 ms settle delay and 45 s quiet period between popups (anti-bombardment) are my choices; constants in `utils/popupController.js`.
5. Maximum 50 campaigns (CMS stops a 51st active); config cache 30 min TTL, 24 h hard stale limit.
6. The CMS popup branch is based on the earlier CMS UI-usability commit (`6d68125`, which is not on the remote `staging/cms-foundation`). Apply with `git am --3way` if your local CMS history differs.
7. `PopupHost` accepts optional `controller` / `config` props (defaults are the real singletons) purely so tests can inject them.
8. Test stubs (`tests/ui/stubs`) and `vitest.config.mjs` gained a netinfo stub and extra aliases; no runtime effect.
9. The `popups` rules, Storage block and index file: **no composite index is needed** (`firestore.indexes.json` unchanged).

## 3. Firebase cost estimate

* Popup config: ≤ 50 small documents per device per 30 minutes of foreground use (cache 30 min; pull-to-refresh forces at most once per 15 s). Typical campaigns: 1–5 documents. Example: 1,000 daily active devices × 3 syncs × 5 documents ≈ 15,000 reads/day, inside the Spark/free allowance of 50,000/day; with 50 live campaigns the same load is 150,000 reads/day, so keep the active list short.
* **No writes per impression, no analytics.** Frequency lives on the device.
* Pull-to-refresh adds one read per visible collection per explicit pull (cooldown 3 s after success; overlapping pulls share one read). `useOfflineData` now de-duplicates simultaneous reads of a collection, which **reduces** Home's reads.
* Storage: popup images ≤ 3 MB each, served from the existing bucket; no new service. Egress is the only variable; compress images.
* No paid service, no new API.

## 4. OTA compatibility assessment

Compatible with the staging APK and runtime `staging-1`, by construction and by check:

* `git diff` against `staging/env-foundation` touches **no** `package.json`, `package-lock.json`, `app.json`, `eas.json`, `android/`, `scripts/`, `Firebase/` or the OTA publish script. A runnable test (`functions/test/popups_rules_static.test.js`) fails if any of these change.
* Only React, React Native core (`Modal`, `Image.prefetch`, `AppState`, `RefreshControl`, `Animated`, `ScrollView`) and dependencies already in `package.json` (AsyncStorage, NetInfo, Firebase, safe-area-context, vector icons) are imported. The same test fails on any import that is not an existing dependency.
* No native module, permission or config plugin is added. Expo SDK 58, runtime version, channel configuration, OTA signing/baseline checks and Firebase environment selection are untouched.
* Not verified: the existing OTA publish script's baseline checks were **not executed** here (they need your EAS/Expo session). They are unmodified. Device behaviour of the new JS on the installed APK must be confirmed with the manual checklist before wider use.

## 5. Staging deployment (you run these; nothing was run for you)

Order matters: rules first, so the CMS can write and the app can read.

1. **Review and merge** the app patch onto `staging/env-foundation` and the CMS patches onto the staging CMS branch (`git am --3way`, or fetch the bundles).
2. **Run the rules emulator tests**: `cd security-rules && npm install && npm test` (needs the Firebase CLI/emulators).
3. **Deploy rules to STAGING only**: `firebase deploy --only firestore:rules,storage --project xploresoweto-staging` (your usual staging deploy script is equivalent). Confirm the project id before pressing Enter. Do not deploy to `xploresoweto`.
4. Deploy the CMS staging build (`npm run build:staging`, your usual staging hosting step). The `popups` collection is created by the first save.
5. In the CMS (Super Admin) create a test campaign (e.g. Home, 5 s, countdown on, daily). Create a second with a link.
6. Publish the OTA: `npm run update:staging -- "Pull-to-refresh and campaign popups"` (existing safeguards apply).
7. On the staging APK: fully close and reopen the app twice (first launch downloads the update), then run the checklist.

Before step 3 the app is safe: without the rules the `popups` read is denied, the config refresh returns `{ok:false}` quietly and no popup appears.

## 6. Rollback

* **Switch off a campaign instantly:** CMS → Popups → toggle off (phones stop showing it after their next config refresh, ≤ 30 min, or on pull-to-refresh) or delete it.
* **App:** publish the previous OTA (the `staging-ota-runtime-1` baseline) with your normal command, or `git revert` the app commit and publish. The popup code is additive: no data migration.
* **Rules:** redeploy the previous `firestore.rules` / `storage.rules` to staging; the popups blocks are delimited by `// BEGIN popups` / `// END popups`, so removing them restores default-deny.
* **CMS:** redeploy the previous build.
* Local data written by the app (`popup_freq_v1:*`, `popups_config_v1`) is inert if the code is rolled back.

## 7. Known limitations

* Scheduling is client-side and not a confidentiality control (see `docs/POPUPS.md`). A phone with a wrong clock shows campaigns on its own clock.
* Campaign changes reach phones on the next config refresh (≤ 30 min or on pull-to-refresh), not instantly. No push, no realtime listener (by design, for cost).
* `session` means the JS process; on Android the OS can kill the process while the app is in the background, which starts a new session.
* A campaign that fails to report `onShow` within 3 s is dropped for that arrival and nothing is recorded.
* If history storage is unreadable, a daily/install campaign can repeat (it never blocks the app).
* Image-only campaigns whose image fails are skipped silently. Image deletion in the CMS happens only when no other campaign references the file.
* No popup analytics (impression/click counts) by design.
* Web: the refresh hook and popups run through react-native-web in tests; pull-to-refresh gestures on desktop web are not provided by `RefreshControl` (content still refreshes through normal navigation).
* Not tested on a device; the rules emulator tests have not been executed.
* Pre-existing items left alone as instructed: production manifest issue, Expo channel protection, OTA code signing, dependency audit findings.
