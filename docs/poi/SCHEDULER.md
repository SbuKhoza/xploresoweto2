# Cleanup scheduling (`poiSweep`) — Johannesburg-compatible design

**Nothing here has been run against any cloud project.** Commands are instructions for the operator.

## Why this changed
Cloud Scheduler is not available in `africa-south1`, so a `onSchedule` function cannot be deployed there. Data, functions, Firestore and Storage stay in Johannesburg; only the *timer* lives in `europe-west1` and calls a private HTTPS function.

## Design
* `poiSweep` is now `onRequest({ invoker: "private", region: africa-south1, timeoutSeconds: 300, concurrency: 1 })`. Name and cleanup logic are unchanged. The manifest has no `scheduleTrigger` and no `requiredAPIs` (the check-manifest guard enforces this; 52 functions).
* **Authentication, two layers.** (1) Cloud Run IAM: only `poi-scheduler@<project>.iam.gserviceaccount.com` holds `roles/run.invoker`. (2) In the handler: the OIDC token is verified (RS256 against Google certificates, issuer, `email_verified`, exact service-account e-mail for *this* project, audience = this function's own origin, expiry). Failure → `403 {"error":"forbidden"}` with no detail. Only `POST` is accepted (`405` + `Allow: POST` otherwise).
* **No overlap.** A durable lease document `poi-limits/sweep_lease` (`owner`, `until`, `expireAt`) is taken in a transaction; a second run returns `{skipped:"already-running"}`. The lease self-expires after 6 minutes (budget 4 min + 2 min), so a crashed run never blocks cleanup permanently; release is owner-checked.
* **Scheduler job** `poi-sweep` (region `europe-west1`): `0 */6 * * *`, `Africa/Johannesburg`, POST, OIDC service account above, audience = function URI, 300 s attempt deadline. The URI is **resolved at run time** with `gcloud functions describe poiSweep --v2` — no endpoint is hard-coded, so production uses its own.

## Tooling (`scripts/staging/poi-scheduler.js`, wrapper `poi-scheduler.ps1`)
`plan | apply | verify | pause | remove`, `--project` mandatory, **read-only unless `--apply`**. Only `xploresoweto-staging` and `xploresoweto` are known; production additionally needs `POI_SCHEDULER_CONFIRM_PRODUCTION=xploresoweto`. `apply` is idempotent (looks the job up by name; creates / updates on drift / resumes; never duplicates). `verify` checks: Cloud Run invoker IAM not disabled; service **and inherited project** policy contain no `allUsers`/`allAuthenticatedUsers` and no extra invokers; exactly one job with the expected config and state ENABLED; an unauthenticated `POST` and `GET` are refused (401/403); **exactly five Firestore TTL policies still exist**; the Storage service agent holds the rules-lookup role (see PHOTO_ACCESS_AND_LISTING.md). `verify-staging.ps1` now calls it.

## Safe migration from the deployed scheduled function (staging)
Firebase cannot change a function's trigger type in place; do not assume `firebase deploy` will. Cleanup is **paused** between steps 2 and 4 (the sweep is idempotent and resumable; a short gap only delays deletions).
1. `poi-scheduler.ps1 -Action plan` (read-only) — review.
2. `poi-scheduler.ps1 -Action delete-legacy-function -Apply` (typed project confirmation; runs `firebase functions:delete poiSweep --region africa-south1`). This also removes the legacy scheduler job if one was created.
3. `deploy-staging.ps1` (deploys the 52-function manifest, HTTP `poiSweep`).
4. `poi-scheduler.ps1 -Action apply -Apply` — enable `cloudscheduler.googleapis.com` first. **Re-run after every delete/re-create of the function**, because deleting the function drops its Cloud Run IAM binding.
5. `poi-scheduler.ps1 -Action verify`, then force one run from the console and check the log and `poi-limits/sweep_state`.

## Rollback
* `poi-scheduler.ps1 -Action pause -Apply` stops the timer (function stays private). `-Action remove -Apply` deletes only the job `poi-sweep`.
* To return to the previous scheduled function: remove the job, delete the HTTP `poiSweep`, redeploy the previous functions build (requires a region where Scheduler exists; **not possible in `africa-south1`** — the previous design never deployed there either, which is why this change exists).
* PoI is disabled by default; cleanup pausing never exposes data: public access is denied by rules/time checks independently of the sweep.

## Not verified
Firebase CLI behaviour on the legacy deletion, the exact Cloud Run IAM behaviour in `africa-south1`, and the Google cert fetch from Cloud Run were not exercised (no cloud access). The fake-gcloud tests prove the logic, not the platform.
