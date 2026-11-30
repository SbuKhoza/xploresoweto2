# Legacy `Person-Of-Interest` compatibility and migration proposal

Original fields: `type, name, age, height, description, mentalStatus, lastSeenLocation, images, postedBy, postedAt, updatedAt, comments`. Original images: `person-of-interest/*` with download-token URLs.

## What the new feature does with legacy data: nothing
Rules deny the legacy collection and folder; no app/CMS/function code reads or writes them. Legacy records **never** appear in any public query. A record labelled `wanted` is never trusted.

## Read-only assessment
`functions/src/poi/legacy.js` classifies a record (codes only, no personal content) and `functions/scripts/poi-legacy-assessment.js` runs it read-only: `--project xploresoweto-staging` or `--input records.json` (an export prepared by an authorised person). It **refuses production**. It understands both `postedBy` shapes (id string; object with `id|uid|userId`), malformed/missing fields, `mentalStatus` present, comments present, images with public URLs, free-text locations that may be addresses, 13-digit numbers in descriptions. `publicEligible` is always false.

## Proposed migration (NOT executed; needs an owner decision)
1. Run the assessment against an authorised export; review counts.
2. Do **not** bulk-convert. Legacy data contains mental-health text, public comments, public photo URLs and unverified "wanted" labels.
3. For each record a Super Admin still considers current: contact the original poster (if `postedBy` resolves) and ask them to re-submit through the new flow (consent, safeguarding, photo validation). Optionally pre-fill name/age/height only.
4. Never migrate `comments`, `mentalStatus`, or photo URLs. Legacy photos remain publicly reachable by their old tokens until someone with authority deletes them: **recommend** a separate, approved clean-up (delete objects/rotate tokens, then archive the collection).
5. Keep the legacy collection and folder read-restricted (current state) until step 4 is done; then archive/export and delete under a retention decision.
