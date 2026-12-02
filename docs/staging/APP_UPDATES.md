# Staging OTA management (App Updates in Profile) and Person of Interest activation

Scope: staging only (`EXPO_PUBLIC_APP_ENV === "staging"` **and** `EXPO_PUBLIC_FIREBASE_PROJECT_ID === "xploresoweto-staging"`, read as direct `process.env.EXPO_PUBLIC_*` references in `utils/features.js`). Production, missing or mismatched values leave both Person of Interest and App Updates OFF. No native change, no new dependency, no new APK needed: it uses the installed `expo-updates ~58.0.23`, `react-native-device-info` and existing Ionicons. `app.json` (runtime `staging-1`, `checkAutomatically: ON_LOAD`, `fallbackToCacheTimeout: 0`, update URL) is untouched.

## What the person sees (Profile → between Password & Security and Log Out)
Real runtime values: app version and build number, validated environment, runtime version, channel, current update ID, embedded vs downloaded. States: ready to check · checking · up to date · update available (Update now / Later) · downloading (indeterminate indicator) · downloaded, restart required (Restart now / Later) · check failed · download failed (Try again) · unavailable in this environment (Expo Go, development, web, updates disabled, API missing).

* **Progress:** `useUpdates().downloadProgress` exists in expo-updates 58.0.23 but "updates more continuously only if the server sends Content-Length", so it is not reliable; an indeterminate indicator is used and no percentage is shown.
* **Rollback-to-embedded:** a check that returns `isRollBackToEmbedded` is shown as "an earlier, original version is available" (button "Restore original version"); fetching it counts as downloaded; it is applied only on Restart.
* **Launch-time update:** `useUpdates().isUpdatePending` is adopted as "downloaded, restart required" without another check or download.
* **Duplicates:** concurrent checks/downloads/restarts share one in-flight call.
* **Notification:** one silent check per session when Profile opens (never downloads or restarts). A dismissible banner at the top of Profile appears for an available or downloaded update. "Later" hides it for the rest of the session. It is hidden while unsaved profile edits, a typed password, a profile save, a photo upload, the full-screen photo, or any registered popup blocker (booking/service forms, PoI report forms, Malloya answering, global loader) is active. It is not shown on other screens (authentication, enrolment, emergency and Malloya screens are never touched).
* **Restart safety:** the app never restarts by itself. "Restart now" re-checks the same blocker registry at tap time; if work is active it explains why and does nothing (no queued restart).
* **Privacy:** no user data is added to update checks, nothing is logged, errors are reduced to a short code.

## Person of Interest in staging
The app entry, Community card and count appear in staging builds. The **server switch stays OFF** until a Super Admin turns on "Accepting new reports" in the CMS (calls `poiAdminSetConfig({submissionsEnabled})`). The CMS source was not changed; its switch code path and the callable contract were re-verified by tests (CMS 382/382). Use **fictional people and synthetic or non-identifying photographs only**.

## Publishing (owner)
This is a JS-only change; the owner publishes it to the `staging` channel with the existing guarded script (`scripts/staging/publish-update.js`, unchanged). Never to production.

## Rollback
Publish the previous staging update (or `git revert` the commit and republish). The APK cannot be bricked by this change: the native configuration is untouched, and with `FEATURES.appUpdates` off the card, banner and checks vanish. Setting `EXPO_PUBLIC_APP_ENV`/project to production values (a production build) turns both features off.

## Staging device checklist (real Android staging APK, runtime staging-1, channel staging)
1. Profile shows App Updates between Password & Security and Log Out; values match the build (version/build, staging, staging-1, staging, update ID, embedded on a fresh install).
2. Community shows Person of Interest; with the server switch OFF a report is refused with the "not accepting" message. After the Super Admin turns it ON, a fictional report submits.
3. Publish a harmless staging update. Open Profile: the banner "A new version…" appears; "Later" hides it until the app is restarted. "Check for updates" shows available.
4. Update now → indeterminate progress → "Update downloaded. Restart required". Restart now → app restarts; Update ID changed; Running shows "Downloaded update".
5. Type in the name field (unsaved) → banner hides; Restart now is refused with a message; save or clear → works.
6. Type a password, start a photo upload, open a booking form: confirm no banner appears and restart is refused.
7. Airplane mode → Check shows "Update check failed"; Try again works online. Kill the app mid-download and reopen: no crash.
8. Publish a rollback-to-embedded directive on staging: the card says an earlier version is available; after Restart the Update ID is the embedded one.
9. Launch with an update already downloaded by Expo: Profile shows "restart required" without downloading again.
10. Confirm a production build shows no App Updates card and no Person of Interest.

## Known limitations
* Real native `expo-updates` behaviour (check/fetch/reload, rollback directive, `useUpdates`) is exercised only through a mock in the automated tests; verify on device (checklist above).
* The notice appears only inside Profile (a verified safe screen); a person who never opens Profile will not see it, but Expo's own ON_LOAD download still applies at next launch.
* A restart still loses state held only in memory on other screens, which is why it is blocked while forms/edits/uploads are active; screens that do not register a popup blocker are not detected.
* "Later" is per session (memory only); a new session can prompt again.
* Update ID is shown in full (public identifier, not personal).
