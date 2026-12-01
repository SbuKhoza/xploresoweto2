# Photograph access and public listing (final correction)

## Photograph access (Storage rules)
`poi-published/{id}/{op}/{file}` may be **read (`get`) by anyone only if** the Firestore document `poi-public/{id}` currently has `status == 'published'`, `expiresAt > request.time`, and the exact object path is in its `imagePaths`:
```
firestore.get(/databases/(default)/documents/poi-public/$(id)).data
```
* Withdrawal, resolution, expiry or removal deletes/changes the public document, so access is denied **immediately** (no sweep needed). Unpublished, abandoned and superseded `{op}` folders are never listed in `imagePaths`, so they are denied. `poi-review/**` is Super-Admin read only; `poi-pending/**` stays create-only for the owner.
* Publication is a Firestore transaction that writes `imagePaths`; removal deletes the document first and then the objects (failed deletes are queued and retried by the sweep).

### Things to verify before staging use (not testable here)
1. **Cross-service permission.** Storage rules calling `firestore.get` need the Storage service agent to hold `roles/firebaserules.firestoreServiceAgent` on the project. The Firebase CLI may prompt to grant it on rules deploy; otherwise grant it manually. `poi-scheduler.js verify` checks the role is present.
2. **Emulator.** Run `security-rules` tests with **both** the Firestore and Storage emulators (`security-rules/test/poi.rules.test.js`, new Storage block). **They were not run in the authoring sandbox.**
3. **Cost.** Each photograph `get` costs one Firestore document read (and counts towards the 10-call-per-request rules limit—one used). Published copies carry `Cache-Control: public, max-age=300` to reduce repeat reads; this also means up to 5 minutes of CDN/browser caching after withdrawal.

### Tokens and signed URLs
The server never creates signed URLs or download tokens. Published copies are stored with `firebaseStorageDownloadTokens` cleared; `purge` clears tokens if a delete fails, and the sweep clears tokens found on live published files. The CMS uses `getBlob` under moderator credentials (no tokens). Remaining limitation: a client calling `getDownloadURL` on a currently-readable photo can obtain a token URL; it dies when the object is deleted on withdrawal, and the sweep strips it in the meantime.
**Previously downloaded or cached copies cannot be recalled.**

## Public listing and expiry
Firestore list rules cannot compare a stored `expiresAt` with `request.time`, so direct client lists are no longer allowed: `poi-public` and `poi-wanted-notices` allow `get` to the public (expiry enforced), and `list` only to an active Super Admin (CMS, `limit <= 50`).
The app calls the callable **`poiListPublic`** (`{kind: "missing"|"wanted", limit<=50, after}`): one bounded query (`limit 100` reads), per-instance cache 30 s, **expiry re-checked at request time** (a missing expiry is not listed), ordered by `publishedAt` desc then id, cursor pagination, `total` returned. Search remains client-side over the page; the app still filters expiry. Worst-case staleness after withdrawal is 30 s for the list (the notice itself and photos are denied at once). Read cost: ≤100 reads per cache miss per instance. A new Cloud Function means a deploy; the mobile change is JS-only (OTA-compatible, flag still off).
