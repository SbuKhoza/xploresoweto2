# Person of Interest: architecture

Status: implemented on branch `feature/person-of-interest`, **on in staging builds only** (`FEATURES.personOfInterest` is derived from the build environment and project id; OFF in production); backend switch `poi-config/settings.submissionsEnabled` absent = off). Nothing here has been deployed.

## Principles
1. Ordinary users may **report missing people**. Nobody (user, org staff, platform editor, CMS admin, Super Admin) can **create or edit a wanted notice** in this release. There is no function, rule, or CMS control that writes one.
2. Rules cannot redact fields, so **private and public data live in different collections**. A public document is assembled from an explicit allow-list by one server function (`buildPublic`).
3. **All state changes are Cloud Functions** (state machine, idempotent, audited with identifiers only). Clients have no Firestore write access to any PoI collection.
4. Nothing is public until a Super Admin approves it; anything that stops being valid (withdrawn, resolved, rejected, removed, expired) is **deleted from the public collection and its public photos are deleted**.

## Collections
| Collection | Visibility | Written by | Content |
|---|---|---|---|
| `poi-submissions/{s_<hash>}` | owner (get, list ≤20) + active Super Admin | functions | private report: public draft + reporter contact + safeguarding + state |
| `poi-public/{id}` (id = submission id) | anyone via `get` while published and unexpired; list = Super Admin only (public list via `poiListPublic`) | functions | sanitised notice; exists only while published |
| `poi-wanted-notices/{id}` | anyone via `get` while `listable == true` and unexpired; list = Super Admin only | **nobody** (future trusted integration) | official notice with authority, source, reference, verification |
| `poi-moderation/{id}` | Super Admin read | functions | reserved for moderator records |
| `poi-safety-reports/{r_…}` | Super Admin read | functions | private tips/sightings (never shown to the poster) |
| `poi-removal-requests/{q_…}` | Super Admin read | functions | "remove this" requests; `urgent` for the depicted person / safety / privacy |
| `poi-limits/{kind_uid_day}` | none | functions | per-user daily counters (TTL via `expireAt`) |
| `poi-config/settings` | Super Admin read | `poiAdminSetConfig` | `submissionsEnabled` |
| `Person-Of-Interest` (legacy) | **denied, untouched** | – | see LEGACY.md |

Submission id = `s_` + hash(uid, requestId): idempotent, and the public id does not embed the uid.

## Storage
`poi-pending/{uid}/{uploadId}/{file}` (owner create-only, never readable) → server validates real content, strips metadata, writes `poi-review/{id}/{opId}/{hash}.{ext}` (a private folder per request) (Super Admin read) and deletes the pending original → on approval the chosen photos are copied to `poi-published/{id}/…` (public `get` by path, no listing). Legacy `person-of-interest/*` stays denied.

## Lifecycle (server state machine, `functions/src/poi/machine.js`)
pending_review → corrections_requested ↔ pending_review → **published** → resolution_requested / resolved / withdrawn / expired; rejected; archive (resolved|withdrawn|rejected → expired).
Owner actions: submit, update (while open; on a *published* report an edit is held as `pendingRevision` and the live notice does not change until a moderator approves), withdraw, request_resolution. Moderator actions: record_checks, request_corrections, approve (+overrides, photo selection, expiry 7–90 days), approve/reject revision, reject, remove_unsafe, resolve, decline_resolution, archive, handle removal request, take down a wanted notice. System: expire (6-hourly sweep).

## Callables (region africa-south1, verified email required for users, active Super Admin for admin)
`poiSubmitReport`, `poiUpdateReport`, `poiMyReportAction`, `poiSubmitSafetyReport`, `poiRequestRemoval`, `poiAdminReview`, `poiAdminHandleRemoval`, `poiAdminRemoveWanted`, `poiAdminSetConfig`, plus scheduled `poiSweep` (every 6 h). The payload is `onlyKeys`-checked at every level; there is **no `type`/`kind`/`status` input**: the type is always `missing`.

## Limits
5 photos (5 MB each), 3 open reports per user, 3 submissions/day, 5 safety reports/day, 3 removal requests/day, 100 public notices max, expiry default 30 days, last-seen date ≤ 5 years old.

## Mobile
`PoIst` route unchanged (single header from `PoIstWithHeader`). Tabs: Missing, Wanted (read-only), My Reports. 5-step form; private safety report and removal request replace public comments. Public notices are cached **in memory only** (5 min fresh, 1 h hard stale limit, re-filtered for expiry every render); nothing PoI is written to AsyncStorage or `useOfflineData`. Community card count uses the same capped public query (`N+` when capped). The popup registry is unchanged and every PoI form/safety sheet holds a popup blocker.

## Malloya
All `poi-*` collections and the legacy collection are in `PRIVATE_COLLECTIONS` and in none of the public/listing allow-lists (test: `poi_flow.test.js`). PoI never reaches the knowledge base, learning collection, provider payloads, or tourism search.

## Image pipeline (`functions/src/poi/image.js`, dependency-free)
Type decided from content (JPEG/PNG/still WebP only; GIF/SVG/PDF/HTML/polyglots/animated refused); dimensions, size, CRC checks; JPEG keeps only DQT/DHT/DRI/SOF/SOS (+bare JFIF/Adobe), drops all APPn/COM (EXIF incl. GPS, XMP, IPTC) and trailing data; PNG keeps only IHDR/PLTE/tRNS/IDAT/IEND; WebP clears ICC/EXIF/XMP flags. The image is **not re-encoded** (no new native/server dependency), so EXIF *orientation* is dropped (flagged `image-orientation-dropped` for the moderator; the app re-encodes picked photos at quality 0.8, which normally applies orientation, but this must be confirmed on real devices).
