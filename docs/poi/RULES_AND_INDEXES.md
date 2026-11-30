# Firestore and Storage rule changes, index requirements

Rules are in marked `// BEGIN poi … // END poi` blocks in `security-rules/firestore.rules` and `storage.rules`; nothing outside the blocks changed (guard: `malloya_conversation.test.js`, `poi_rules_static.test.js`).

## Firestore
- `poi-submissions`: get = owner or active Super Admin; list = Super Admin, or owner with `limit <= 20`; write = false.
- `poi-public`: get/list only `status == 'published'`, list `limit <= 50`; write = false.
- `poi-wanted-notices`: get/list only `listable == true`, list `limit <= 50`; **write = false for everyone**.
- `poi-moderation`, `poi-safety-reports`, `poi-removal-requests`, `poi-config`: active Super Admin read; write = false. `poi-limits`: no access.
- Legacy `Person-Of-Interest` is still denied by the catch-all.

## Storage
- `poi-pending/{uid}/{uploadId}/{file}`: create only if `resource == null`, verified email, `uid == auth.uid`, image/(jpeg|png|webp), < 5 MB, `uploadId ~ ^[A-Za-z0-9_-]{8,64}$`, `file ~ ^[A-Za-z0-9_-]{6,48}\.(jpg|jpeg|png|webp)$`; owner may delete; **no read/list/update**.
- `poi-review/{id}/{op}/{file}`: active Super Admin read; no client write.
- `poi-published/{id}/{op}/{file}`: `get` by path only while the object's `expiresAtMs` metadata is in the future (missing stamp = denied); no list; no client write. `{op}` is a random 128-bit folder created per approval.
- `poi-public/{id}` `get`: also requires `expiresAt > request.time`. `list` cannot compare a stored time with `request.time`, so list results are bounded by the sweep and the clients' own filtering.
- Legacy `person-of-interest/*` still denied.
Note: the content-type rule is client-declared; real content is validated server-side (pending uploads are never trusted or published directly).

## Indexes (`security-rules/firestore.indexes.json`)
`poi-submissions (ownerUid ASC, createdAt DESC)`, `(status ASC, updatedAt DESC)`, `(status ASC, statusChangedAt ASC)`; `poi-public (status ASC, publishedAt DESC)`; `poi-wanted-notices (listable ASC, publishedAt DESC)`; `poi-safety-reports (status ASC, createdAt DESC)`; `poi-removal-requests (status ASC, createdAt DESC)`. Deploy indexes **before** enabling the feature (building can take minutes). Create a TTL policy on `expireAt` for `poi-safety-reports`, `poi-removal-requests`, `poi-limits` (the sweep also deletes them).

## Other prerequisite
The scheduled `poiSweep` needs the **Cloud Scheduler API** (`cloudscheduler.googleapis.com`) enabled in each project (the manifest now lists it; guard updated in `environment.test.js`).
