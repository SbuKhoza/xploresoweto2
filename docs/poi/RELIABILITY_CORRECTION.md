# Person of Interest: reliability and safeguarding correction

Targeted correction on top of staging `2cf4a23`. No redesign; the feature stays OFF by default (client flag and `poi-config/settings`). No new function, collection, index, dependency or native change.

## What changed and why

| # | Problem | Correction |
|---|---|---|
| 1 | Concurrent or retried submit/update shared one review path (`poi-review/{id}/{hash}`), so a losing request could delete the winner's photographs. | Every request writes into its own random folder `poi-review/{id}/{opId}/...` and only ever deletes paths it created, and never a path a committed document references (checked at cleanup time). A per-report claim (`poi-limits/op_{id}`, 120 s) allows one image-processing operation at a time. Updates carry the version they were built from and are refused (`aborted: report-changed`) if the report moved on. |
| 2 | Checks were not tied to what was reviewed; approval read them outside the transaction. | Checks are stored with the `version` (and, for a published notice, the pending `revisionId`) they were recorded against. Any edit bumps `version`, creates a new `revisionId` for a published notice's edit, and resets the checks. `approve`, `approve_revision` and `record_checks` require `expectedVersion` (and `expectedRevisionId` for revisions). The approval transaction re-reads submission, checks and public notice and re-verifies status, version, revision, checks and safeguarding checks. Stale calls fail with `stale-review` / `checks-stale`, before any file is copied. |
| 3 | Photographs were copied to a fixed public path before the approval transaction; a failed transaction left public orphans. Removal swallowed Storage errors. | Copies go to `poi-published/{id}/{opId}/...` with a random 128-bit folder that is written to no client-readable document until the commit, and are stamped with `expiresAtMs`. A failed or lost approval deletes its own copies (or queues them). The public document is deleted inside the same transaction as any status change that closes a notice (withdraw, resolve, reject, safety removal, resolution request) and inside the expiry transaction, so a closed report cannot remain public. Photographs are deleted afterwards; a failed delete is queued on `poi-moderation/{id}.pendingDeletes` and retried by the sweep. Rejected or replaced revision photographs are deleted too. Approval, revision, removal and expiry are serialised by transactions on the submission and public documents; expiry re-checks the current notice. |
| 4 | Sweep was unpaginated, threw on missing files, and cleaned records could fill every batch. | Bounded (200 per page, 5 pages per prefix, 4-minute budget) and resumable: page tokens are kept in `poi-limits/sweep_state`. Stages are independent; a failure in one does not stop the others. Missing files count as deleted. New scans remove unreferenced files in `poi-review/` and `poi-published/` (after a 2 h grace period) and abandoned `poi-pending/` uploads; the retry queue is processed; closed-report image retention walks forward with a cursor. Schedule unchanged (every 6 hours). |
| 5 | Image structure checks were thin. | Added: chunk/segment caps, IHDR/colour/bit-depth validation, PLTE rules, contiguous IDAT, zlib header, plausibility of declared dimensions against compressed size (PNG, JPEG, WebP), single frame header and supported JPEG kinds, component and sampling checks, WebP canvas/image agreement, key-frame and VP8L version checks. Metadata stripping, size and pixel limits unchanged. **Still not done:** images are not fully decoded, re-encoded or malware-scanned. |
| 6 | Limits were checked inside the transaction after Storage work. | Cheap pre-checks (daily limit, open reports, duplicate) run before any Storage access; a transactional claim also caps image-processing attempts at 15 per user per day. Duplicate retries return before Storage. |

## Server-side expiry
* `poi-public/{id}` `get` requires `expiresAt > request.time`.
* Storage `poi-published` objects are readable only while their `expiresAtMs` stamp is in the future (missing stamp = denied).
* Limitation: a Firestore LIST rule cannot compare the stored time with `request.time`, so lists can include an expired notice until the next sweep (up to 6 h). Clients still hide it immediately.

## Compatibility
* Moderators must record checks again for reports created before this change (old check records carry no version binding): `checks-required`.
* The CMS sends `expectedVersion` / `expectedRevisionId`. The CMS and functions must be deployed together; an old CMS against new functions gets `invalid-argument` on approve (fail closed).
* No client (mobile) change; no OTA implication. Mobile reads are unaffected, except that photograph URLs now contain one more path segment (they are always taken from the notice document).

## Deployment (staging only, when you decide)
1. Deploy rules (`firestore.rules`, `storage.rules`), then functions, then the CMS build. Deploying rules before functions is safe: the old functions' photographs would not be readable (no stamp), which fails closed and the feature is off.
2. Do not enable Cloud Scheduler or submissions until you choose to. The sweep function is unchanged in name and schedule.

## Rollback
Redeploy the previous functions, rules and CMS build (`2cf4a23` / `16f976f`). Data written by the new code is compatible with the old code except: published photographs in `{op}` folders carry no readable stamp for old rules (re-approve to republish), and `poi-moderation` docs gain version fields and the deletion queue (ignored by old code).
