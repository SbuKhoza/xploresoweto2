# Known limitations and outstanding decisions (unresolved issues are listed explicitly)

## Production-readiness blockers / decisions
1. **Emulator rules tests were not executed** (the sandbox proxy blocks the Firebase emulator download). They are written (`security-rules/test/poi.rules.test.js`), lint-clean and syntax-checked; static checks run instead. Run them before deploying rules.
2. **No device testing.** UI tests are simulated (react-native-web + jsdom). Real-device checklist provided; image picker, uploads, full-screen viewer and layout are unverified on hardware.
3. **Legal/safeguarding review needed**: privacy notice wording (POPIA), child-protection process, who may be called when a child report is made, data retention beyond the automated parts (RETENTION.md), and whether reports about minors should require a police case number before publication (currently a moderator check, not a hard rule).
4. **Moderation is Super Admin only**: single point of failure, no four-eyes approval, no on-call/SLA. Urgent removal requests are flagged but **not auto-hidden** (a Super Admin must act); a stricter option is auto-hiding on `depicted_person` requests.
5. **Emergency/contact numbers** (10111, Crime Stop 08600 10111, GBV 0800 428 428, Childline 0800 055 555) are included from general knowledge and **must be verified** before release (`utils/poi/constants.js`).
6. **Wanted-notice provenance** cannot be proven by rules on list queries; the guarantees are: no writer exists, rules require `listable == true`, and the app/CMS validate authority, source, reference, verification and expiry and fail closed. The future trusted writer must enforce provenance at write time.

## Technical limitations
- EXIF **orientation** is lost because images are validated/stripped but not re-encoded (flag shown to moderators); the picker's re-encode normally bakes it in: confirm on devices.
- Images: no content moderation/face blurring/malware scanning beyond format validation; animated WebP and GIF are refused.
- Published photos are public by path: copies already downloaded or cached cannot be revoked; deletion stops new access immediately (CDN/edge caches may linger briefly).
- Public list: pages of ≤50, server read cap 100 per refresh; if capped the count is shown as "50+".
- Search is client-side over the loaded 50 notices (name, other name, township, area).
- Counts in the CMS use server count queries; lists show the newest 50 per queue.
- A reporter cannot see their own review photos (only count); editing a published notice keeps/removes existing photos by tile.
- Expiry is enforced by rules for `get` of a notice and every photograph (Firestore lookup), and by `poiListPublic` at request time for lists. Direct client lists are denied. List staleness after withdrawal is up to 30 s per instance.
- The cleanup sweep (every 6 h via an external Scheduler job in europe-west1) only removes data; access control does not depend on it.
- Storage rules need the Storage service agent role and both emulators to test; neither was verified here. A client can mint a download token on a currently published photo (removed on delete and by the sweep). Downloaded/cached copies (up to 5 min CDN cache) cannot be recalled.
- Deleting the legacy scheduled `poiSweep` pauses cleanup until the HTTP version is deployed and the scheduler `apply` is run (SCHEDULER.md).
- No push notifications to reporters (status is visible in My Reports on refresh).
- Environment isolation relies on the existing per-project deployment; PoI collection names are identical in staging and production.
- Existing unrelated findings are unchanged and not addressed (Home/Malloya refresh deferred).
- Photographs are optimised on the device while picking (see docs/staging/MOBILE_USABILITY_23K.md); the server limit (5 MB) is unchanged. Real device verification of keyboard behaviour, orientation and compression is pending.
