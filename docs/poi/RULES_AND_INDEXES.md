# Firestore and Storage rule changes, index requirements

Rules are in marked `// BEGIN poi … // END poi` blocks in `security-rules/firestore.rules` and `storage.rules`; nothing outside the blocks changed (guard: `malloya_conversation.test.js`, `poi_rules_static.test.js`).

## Firestore
- `poi-submissions`: get = owner or active Super Admin; list = Super Admin, or owner with `limit <= 20`; write = false.
- `poi-public`: public `get` only while `status == 'published'` and `expiresAt > request.time`; `list` = active Super Admin only, `limit <= 50` (public lists go through `poiListPublic`); write = false.
- `poi-wanted-notices`: public `get` only while `listable == true` and not expired; `list` = active Super Admin only, `limit <= 50`; **write = false for everyone**.
- `poi-moderation`, `poi-safety-reports`, `poi-removal-requests`, `poi-config`: active Super Admin read; write = false. `poi-limits`: no access.
- Legacy `Person-Of-Interest` is still denied by the catch-all.

## Storage
- `poi-pending/{uid}/{uploadId}/{file}`: create only if `resource == null`, verified email, `uid == auth.uid`, image/(jpeg|png|webp), < 5 MB, `uploadId ~ ^[A-Za-z0-9_-]{8,64}$`, `file ~ ^[A-Za-z0-9_-]{6,48}\.(jpg|jpeg|png|webp)$`; owner may delete; **no read/list/update**.
- `poi-review/{id}/{op}/{file}`: active Super Admin read; no client write.
- `poi-published/{id}/{op}/{file}`: `get` only if `poi-public/{id}` is published, unexpired and lists this exact path in `imagePaths` (Firestore lookup from Storage rules; see PHOTO_ACCESS_AND_LISTING.md); no list; no client write.
- Legacy `person-of-interest/*` still denied.
Note: the content-type rule is client-declared; real content is validated server-side (pending uploads are never trusted or published directly).

## Indexes (`security-rules/firestore.indexes.json`)
`poi-submissions (ownerUid ASC, createdAt DESC)`, `(status ASC, updatedAt DESC)`, `(status ASC, statusChangedAt ASC)`; `poi-public (status ASC, publishedAt DESC)`; `poi-wanted-notices (listable ASC, publishedAt DESC)`; `poi-safety-reports (status ASC, createdAt DESC)`; `poi-removal-requests (status ASC, createdAt DESC)`. Deploy indexes **before** enabling the feature (building can take minutes). Create a TTL policy on `expireAt` for `poi-safety-reports`, `poi-removal-requests`, `poi-limits` (the sweep also deletes them).

## Other prerequisite
`poiSweep` is a private HTTP function; the Cloud Scheduler job lives in europe-west1 and is managed by `poi-scheduler.*` (SCHEDULER.md). The manifest lists no scheduler API.
