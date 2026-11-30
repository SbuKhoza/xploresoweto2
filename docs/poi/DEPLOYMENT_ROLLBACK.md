# Deployment and rollback (instructions only; NOTHING has been deployed)

## Order for staging verification (then production)
1. Enable the Cloud Scheduler API in the project.
2. Deploy **indexes** (`firestore.indexes.json`) and wait until they are READY.
3. Deploy **functions** (`firebase deploy --only functions` with the project's usual staging flags). `check-manifest.js` expects 51 functions. The feature is still off: `poi-config/settings` does not exist.
4. Deploy **rules** (Firestore, Storage). Run `security-rules` emulator tests (`npm test` there) first: they could not be run in the authoring sandbox.
5. Deploy the **CMS** (`staging/cms-foundation` + this branch). Super Admin: open Person of Interest; the switch shows OFF.
6. Verify end-to-end on staging with fictional people only (DEVICE_CHECKLIST.md). Turn "Accepting new reports" ON in the CMS only when moderation staff are ready.
7. Mobile: ship the app with `FEATURES.personOfInterest = true` only in the release that should expose it (see OTA.md). The app flag and the server switch are independent gates; both must be on.

## Rollback
- Fastest, no deploy: CMS switch OFF (new reports refused; existing reports continue to work). Moderators can `remove_unsafe` anything.
- Hide in the app: set the flag false in the next build/OTA (the entry, route and reads disappear).
- Rules: re-deploy the previous rules file (the PoI blocks are additive; reverting makes all `poi-*` denied by the catch-all, and the legacy collection was never opened).
- Functions: redeploy the previous version; `poi-*` data stays in place (it is not read by older code). Delete the `poiSweep` schedule if retiring.
- Data: nothing is migrated, so there is nothing to undo. Public notices expire on their own.
