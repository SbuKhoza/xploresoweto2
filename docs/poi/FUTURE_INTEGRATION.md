# Future law-enforcement integration boundary (not implemented)

This release deliberately contains no officer role, no onboarding, no wanted publishing form, and no temporary publishing path.

The only contract that exists is the **read model**: `poi-wanted-notices/{id}` with `listable`, `kind: "wanted"`, `name`, `authority`, `officialSource`, `reference`, `verification.status == "verified"`, `publishedAt`, `expiresAt` (+ optional `summary`, `imageUrls`). The app shows a notice only if all of these are present and valid and it has not expired; the CMS shows incomplete ones flagged and hidden.

A future project must supply a **separate trusted writer** (its own service identity, not a user role) that: authenticates the issuing authority, verifies provenance (signed feed or officer-authenticated submission with second-person verification), validates the schema, sets `listable` only when verified, sets a mandatory `expiresAt`, and writes an audit record. Rules will keep `write: false` for clients; the writer uses the Admin SDK. Until then `poi-wanted-notices` is empty and the Wanted tab shows its empty state. Moderators' only power is `poiAdminRemoveWanted` (sets `listable:false`).
