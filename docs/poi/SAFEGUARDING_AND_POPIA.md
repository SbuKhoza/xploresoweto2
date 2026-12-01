# Safeguarding and privacy — technical safeguards vs owner decisions

**Technical safeguards do not make the feature legally compliant.** This list says what the code enforces and what a person with authority must still decide.

## Technical safeguards in place (tested where noted)
* Feature disabled by default (app flag and server switch, both off).
* Missing children / vulnerable persons: reports flagged for moderator attention; publication only by an active Super Admin through a revision-bound approval; no auto-publish; emergency numbers shown (verify them).
* Domestic abuse / stalking / custody: safety-report path; private markers (reporter contact, safeguarding notes, location detail) never appear in public documents or lists (tested via `PRIVATE_MARKERS`); moderators can remove without notice.
* Reporter authority and identity: reporter identity and contact are only in `poi-submissions` (owner + Super Admin); public document is built from an explicit allow-list.
* Urgent removal / abuse reporting: any signed-in user can request removal; moderators handle it; immediate unpublish deletes the public doc and photos (fail-closed, retried).
* Moderation and publication authorization: Super Admin only, version/revision bound; edits invalidate approval; superseded photograph paths are never readable.
* Retention and deletion: expiry, 6-hourly cleanup (HTTP, leased, authenticated), closed-report purge; five Firestore TTL policies unchanged.
* Wanted notices: **no creation path** for ordinary users or CMS Super Admins (rules `write: false`; no function writes them; tested). A future verified law-enforcement writer is a separate feature (FUTURE_INTEGRATION.md).
* No public comments, public sightings or live-location tracking exist (tested: no such collections or callables).
* Photographs: public only while published and unexpired (see PHOTO_ACCESS_AND_LISTING.md). Copies already downloaded cannot be recalled.

## Needs owner approval before any real use (not done by this change)
Operational: moderator rota, response time for urgent removals, who contacts SAPS/Childline, escalation when a Super Admin is unavailable, four-eyes approval for minors, verification of emergency numbers, incident process for wrongly published notices.
Legal / POPIA (to be reviewed by qualified counsel / the Information Officer): lawful basis and purpose, privacy notice and consent wording, processing of children's and special personal information, retention periods beyond the automated ones, operator/cross-border agreements (cloud and the europe-west1 scheduler region), data-subject access/deletion procedure, breach notification procedure, whether police case numbers are required, defamation risk for published names, whether Information Regulator prior authorisation applies.
