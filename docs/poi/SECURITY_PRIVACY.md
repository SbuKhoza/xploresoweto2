# Security and privacy assessment

## Authorisation matrix (enforced in functions AND rules; tested)
| Actor | Submit missing report | Read own reports | Read public notices | Moderate | Create/edit wanted | Take wanted down |
|---|---|---|---|---|---|---|
| Anonymous | no | no | yes | no | **no** | no |
| Verified user | yes | own only | yes | no | **no** | no |
| Org owner/staff | as user | own only | yes | no | **no** | no |
| Platform editor | as user | own only | yes | no | **no** | no |
| Super Admin (active) | as user | all (moderation) | yes | yes | **no** | yes |
A Super Admin custom claim alone grants nothing: verified email + claim + active `super-admin/{uid}` record are all required (existing convention).

## Privacy controls
- Private data (reporter name/phone/email, safeguarding answers, moderation state) is only in `poi-submissions` (owner/Super Admin). The public document never includes reporter UID, contact, notes, checks, flags, fingerprint, declarations or private image paths (tested by scanning public docs for private markers).
- Public text is scanned: SA ID numbers, emails, links, 9+ digit numbers are **refused**; street addresses and health words are **flagged** and cannot be published unless a moderator rewrites the text (`public-text-*` refusal).
- Police case number is private unless the moderator ticks "show".
- Extra safeguarding: under-18/unknown age, vulnerable, or safety concern ⇒ approval additionally requires `guardianOrPoliceConfirmed` and `noSafetyConcern` recorded by a moderator. A reporter's declaration never suffices.
- Private sightings/tips go to `poi-safety-reports` (Super Admin only), are never echoed to the poster, and the app tells people to call SAPS instead of approaching anyone.
- No public comments, likes, counters, rankings. Legacy comments are never read.
- Audit entries hold actor uid, ids, from/to status, counts only (tested: no names, phone, email, case numbers).
- Rate limits and idempotency (request-id → deterministic doc id), duplicate detection by content fingerprint.

## Image/URL exposure
Private photos never get download-token URLs: the app never calls `getDownloadURL`; server-written objects carry no token; `poi-pending` and `poi-review` are unreadable by clients (moderators read through authenticated `getBlob`). Published photos are public by path (`alt=media` URL without token), so **withdrawal deletes the object and access ends immediately**. Limits: copies already downloaded, cached by devices/CDN briefly, screenshotted or shared cannot be revoked.

## Unresolved issues (must be decided before activation)
See KNOWN_LIMITATIONS.md: (1) wanted provenance can't be proven by rules for list queries; (2) EXIF orientation dropped; (3) urgent removal requests are not auto-hidden; (4) moderation is Super Admin only (single-point, no 4-eyes); (5) contact numbers need verification; (6) legal review (POPIA, child-protection) of the privacy notice; (7) emulator rules tests not executed here.
