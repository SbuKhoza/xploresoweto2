"use strict"
// Person of Interest: missing-person reports (users), moderation (Super Admin only), private safety reports, removal requests.
// There is deliberately NO function that creates or edits a wanted notice. Wanted notices are read-only for every current role; see docs/personofinterest/.
const crypto = require("node:crypto")
const { HttpsError } = require("firebase-functions/v2/https")
const fb = require("../lib/firebase")
const V = require("../lib/validate")
const G = require("../lib/guards")
const clock = require("../lib/clock")
const { sha256hex } = require("../lib/crypto")
const { writeAudit } = require("../lib/audit")
const { POI, PATHS, STATUS: S, OPEN_STATUSES, LIMITS, SAFETY_CATEGORIES, REMOVAL_RELATIONSHIPS, REMOVAL_REASONS, CHECKS } = require("../poi/constants")
const { validateReport, validateOverrides, buildPublic } = require("../poi/validate")
const { sanitizeImage } = require("../poi/image")
const { ACTIONS, canTransition } = require("../poi/machine")

const col = (n) => fb.db().collection(n)
const submissionId = (uid, rid) => `s_${sha256hex(`${uid}:${rid}`).slice(0, 32)}`
const dayKey = () => clock.todaySAST()
const publicUrl = (bucket, path) => `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media`
const failed = (m) => new HttpsError("failed-precondition", m)
const notFound = () => new HttpsError("not-found", "report-not-found") // a foreign id looks exactly like a missing one

async function settings() {
  const s = await col(POI.config).doc("settings").get()
  return { submissionsEnabled: s.exists && s.data().submissionsEnabled === true } // absent = OFF (fail closed)
}
async function requireEnabled() { if (!(await settings()).submissionsEnabled) throw failed("reports-not-accepted") }

// Per-user daily counter, read and written inside the caller's transaction (parallel requests cannot slip past the limit).
async function readCounter(tx, kind, uid) { const ref = col(POI.limits).doc(`${kind}_${uid}_${dayKey()}`); const s = await tx.get(ref); return { ref, count: s.exists ? s.data().count || 0 : 0 } }
const writeCounter = (tx, c, expireDays = 3) => tx.set(c.ref, { count: c.count + 1, updatedAt: fb.FieldValue().serverTimestamp(), expireAt: fb.Timestamp().fromMillis(clock.now().getTime() + expireDays * 86400000) })

// ---- Storage ownership rules (reliability correction)
//  * Every request writes into its OWN operation folder (poi-review/{id}/{opId}/..., poi-published/{id}/{opId}/...) with a random opId, so
//    concurrent, duplicate or retried requests can never delete or overwrite another request's files. A request only ever deletes paths it
//    created itself, and never a path that a committed document references.
//  * Deletion is durable: a failed Storage delete is queued on poi-moderation/{id} (pendingDeletes) and retried by the scheduled sweep, which
//    also removes anything unreferenced (orphans left by a crash) after a grace period.
const opToken = () => crypto.randomBytes(16).toString("hex") // 128-bit: also what makes a freshly copied public photo path unguessable before approval commits
const ms = (t) => (t && typeof t.toMillis === "function" ? t.toMillis() : typeof t === "number" ? t : null)
const uniq = (a) => [...new Set(a)]
const isMissing = (e) => !!e && (e.code === 404 || /no such object|not found/i.test(String(e.message || "")))
async function tryDelete(bucket, p) { try { await bucket.file(p).delete(); return true } catch (e) { return isMissing(e) } } // a file that is already gone counts as deleted
// A file that could not be deleted yet must at least not stay readable through a bearer token (token URLs ignore Storage rules).
async function dropToken(bucket, p) { try { await bucket.file(p).setMetadata({ metadata: { firebaseStorageDownloadTokens: null } }) } catch { /* retried with the delete */ } }
async function queueDeletes(id, paths) {
  try {
    const ref = col(POI.moderation).doc(id), FV = fb.FieldValue()
    await fb.db().runTransaction(async (tx) => {
      const s = await tx.get(ref), prev = s.exists ? s.data() : {}
      tx.set(ref, { ...prev, pendingDeletes: uniq([...(prev.pendingDeletes || []), ...paths]), deletePending: true, deleteQueuedAt: FV.serverTimestamp() })
    })
  } catch { /* the orphan scan in the sweep still finds unreferenced files */ }
}
async function purge(id, paths) { // delete now; whatever fails is queued for the sweep (never silently forgotten)
  const bucket = fb.bucket(), left = []
  for (const p of uniq(paths || [])) if (!(await tryDelete(bucket, p))) { left.push(p); await dropToken(bucket, p) }
  if (left.length) await queueDeletes(id, left)
  return left.length === 0
}
async function discardUnlessCommitted(id, ref, paths) { // the request failed or lost a race: remove ONLY its own files, and only if no committed document points at them
  if (!paths.length) return
  let keep = []
  try { const s = await ref.get(); if (s.exists) { const d = s.data(); keep = [...(d.imagePaths || []), ...((d.pendingRevision && d.pendingRevision.imagePaths) || [])] } } catch { return } // unknown outcome: leave them to the orphan scan
  await purge(id, paths.filter((p) => !keep.includes(p)))
}
const cleanPending = async (paths) => { const b = fb.bucket(); for (const p of paths || []) await tryDelete(b, p) } // abandoned originals are also removed by the sweep after 24 h

// One image-processing operation per report at a time, and a daily cap on how many times a user may start one, both taken in a small
// transaction BEFORE any Storage read or write. Duplicate/rejected/concurrent requests therefore cost Firestore reads, not Storage work.
async function claimOperation(uid, id) {
  const ref = col(POI.limits).doc(`op_${id}`), now = clock.now().getTime(), Ts = fb.Timestamp()
  await fb.db().runTransaction(async (tx) => {
    const s = await tx.get(ref)
    if (s.exists && ms(s.data().until) > now) throw new HttpsError("aborted", "request-in-progress")
    const c = await readCounter(tx, "img", uid)
    if (c.count >= LIMITS.MAX_IMAGE_PROCESSINGS_PER_DAY) throw new HttpsError("resource-exhausted", "daily-limit")
    writeCounter(tx, c)
    tx.set(ref, { ownerUid: uid, until: Ts.fromMillis(now + LIMITS.OPERATION_CLAIM_SECONDS * 1000), expireAt: Ts.fromMillis(now + 86400000) })
  })
  return ref
}
const releaseClaim = async (ref) => { try { await ref.delete() } catch { /* expires on its own */ } }

// ---- images: pending upload -> validated, metadata-stripped copy in this operation's own folder of poi-review/. Throws {invalid-image:<n>}.
async function processUploads({ uid, uploadId, files, id, opId }) {
  const bucket = fb.bucket(), out = [], pending = []
  try {
    for (const name of uniq(files)) {
      const src = `${PATHS.pending}/${uid}/${uploadId}/${name}`, f = bucket.file(src)
      const [exists] = await f.exists()
      if (!exists) throw V.bad(`image-missing:${name}`)
      const [meta] = await f.getMetadata()
      if (Number(meta.size) > LIMITS.MAX_IMAGE_BYTES) throw V.bad(`image-too-large:${name}`)
      const [buf] = await f.download()
      let img
      try { img = sanitizeImage(buf) } catch (e) { throw V.bad(`${e.code || "invalid-image"}:${name}`) }
      const dest = `${PATHS.review}/${id}/${opId}/${sha256hex(`${uploadId}:${name}`).slice(0, 16)}.${img.ext}`
      out.push({ path: dest, orientationDropped: img.orientationDropped }) // recorded first so a failed save is cleaned up too
      await bucket.file(dest).save(img.data, { contentType: img.contentType, resumable: false, metadata: { cacheControl: "private, max-age=0" } })
      pending.push(src)
    }
  } catch (e) { await purge(id, out.map((o) => o.path)); throw e }
  return { images: out, pending }
}

async function openCount(tx, uid) {
  const g = (q) => (tx ? tx.get(q) : q.get())
  let n = 0
  for (const st of OPEN_STATUSES) n += (await g(col(POI.submissions).where("ownerUid", "==", uid).where("status", "==", st))).size
  return n
}
async function duplicateOf(tx, uid, fp, exceptId) {
  const q = await (tx ? tx.get(col(POI.submissions).where("ownerUid", "==", uid).where("fingerprint", "==", fp)) : col(POI.submissions).where("ownerUid", "==", uid).where("fingerprint", "==", fp).get())
  return q.docs.some((d) => d.id !== exceptId && [S.pending, S.corrections, S.published, S.resolutionRequested].includes(d.data().status))
}
// Cheap, non-transactional version of the limits that the transaction re-checks authoritatively. Runs before any image work.
async function preflight(uid, fp, id) {
  const c = await col(POI.limits).doc(`sub_${uid}_${dayKey()}`).get()
  if ((c.exists ? c.data().count || 0 : 0) >= LIMITS.MAX_SUBMISSIONS_PER_DAY) throw new HttpsError("resource-exhausted", "daily-limit")
  if ((await openCount(null, uid)) >= LIMITS.MAX_OPEN_REPORTS_PER_USER) throw new HttpsError("resource-exhausted", "too-many-open-reports")
  if (await duplicateOf(null, uid, fp, id)) throw new HttpsError("already-exists", "duplicate-report")
}

// =============================================================== USER: submit
async function poiSubmitReport(request) {
  const ctx = G.requireVerified(await G.requireAuth(request))
  const d = V.object(request.data)
  V.onlyKeys(d, ["requestId", "uploadId", "payload"]) // no "type", "kind" or "status": the report type is server-controlled (always missing)
  const rid = V.requestId(d.requestId), uploadId = V.requestId(d.uploadId === undefined ? d.requestId : d.uploadId)
  const rec = validateReport(d.payload)
  const id = submissionId(ctx.uid, rid), ref = col(POI.submissions).doc(id)
  const pre = await ref.get()
  if (pre.exists) return { id, status: pre.data().status, duplicate: true } // safe retry
  await requireEnabled()
  if (rec.files.length < 1) throw V.bad("photo-required")
  await preflight(ctx.uid, rec.fingerprint, id)
  const claim = await claimOperation(ctx.uid, id), opId = opToken(), FV = fb.FieldValue()
  let images = [], pending = [], committed = false
  try {
    ;({ images, pending } = await processUploads({ uid: ctx.uid, uploadId, files: rec.files, id, opId }))
    const result = await fb.db().runTransaction(async (tx) => {
      const snap = await tx.get(ref)
      if (snap.exists) return { id, status: snap.data().status, duplicate: true }
      const counter = await readCounter(tx, "sub", ctx.uid)
      const open = await openCount(tx, ctx.uid)
      const dup = await duplicateOf(tx, ctx.uid, rec.fingerprint, id)
      if (counter.count >= LIMITS.MAX_SUBMISSIONS_PER_DAY) throw new HttpsError("resource-exhausted", "daily-limit")
      if (open >= LIMITS.MAX_OPEN_REPORTS_PER_USER) throw new HttpsError("resource-exhausted", "too-many-open-reports")
      if (dup) throw new HttpsError("already-exists", "duplicate-report")
      const ts = FV.serverTimestamp()
      const flags = [...rec.flags, ...(images.some((i) => i.orientationDropped) ? ["image-orientation-dropped"] : [])]
      tx.set(ref, {
        ownerUid: ctx.uid, requestId: rid, type: "missing", status: S.pending, version: 1,
        person: rec.person, physical: rec.physical, disappearance: rec.disappearance, reporter: rec.reporter, safeguarding: rec.safeguarding, riskFlags: rec.riskFlags, flags,
        fingerprint: rec.fingerprint, imagePaths: images.map((i) => i.path), declarations: { authority: true, accuracy: true, privacyNotice: true, noticeVersion: rec.noticeVersion, at: ts },
        publicNoticeId: null, correction: null, rejection: null, pendingRevision: null, resolutionRequestedAt: null, closedReason: null,
        createdAt: ts, updatedAt: ts, statusChangedAt: ts,
      })
      writeCounter(tx, counter)
      return { id, status: S.pending, duplicate: false }
    })
    committed = !result.duplicate
    if (committed) await cleanPending(pending)
    else await discardUnlessCommitted(id, ref, images.map((i) => i.path)) // lost the race: remove only this request's own folder; the winner's files are untouched
    return result
  } catch (e) { if (!committed) await discardUnlessCommitted(id, ref, images.map((i) => i.path)); throw e } finally { await releaseClaim(claim) }
}

// =============================================================== USER: update (respond to corrections / change a published report)
async function poiUpdateReport(request) {
  const ctx = G.requireVerified(await G.requireAuth(request))
  const d = V.object(request.data)
  V.onlyKeys(d, ["id", "uploadId", "payload", "keepImages"])
  const id = V.docId(d.id, "id"), ref = col(POI.submissions).doc(id), modRef = col(POI.moderation).doc(id)
  const rec = validateReport(d.payload)
  const keep = Array.isArray(d.keepImages) ? d.keepImages.map((p) => V.str(p, "keepImages", { max: 200 })) : []
  const uploadId = rec.files.length ? V.requestId(d.uploadId) : null
  const pre = await ref.get()
  if (!pre.exists || pre.data().ownerUid !== ctx.uid) throw notFound()
  const cur = pre.data()
  if (![...OPEN_STATUSES, S.published].includes(cur.status)) throw failed(`report-${cur.status}`)
  const known = cur.status === S.published ? [...(cur.imagePaths || []), ...((cur.pendingRevision && cur.pendingRevision.imagePaths) || [])] : cur.imagePaths || []
  if (keep.some((p) => !known.includes(p))) throw V.bad("keepImages contains an unknown image")
  if (keep.length + rec.files.length < 1 || keep.length + rec.files.length > LIMITS.MAX_IMAGES) throw V.bad("photo-count")
  const preVersion = cur.version || 1, preRev = (cur.pendingRevision && cur.pendingRevision.revisionId) || null // the state this update was built from
  const opId = opToken(), FV = fb.FieldValue()
  const claim = rec.files.length ? await claimOperation(ctx.uid, id) : null
  let images = [], pending = [], committed = false
  try {
    if (rec.files.length) ({ images, pending } = await processUploads({ uid: ctx.uid, uploadId, files: rec.files, id, opId }))
    const out = await fb.db().runTransaction(async (tx) => {
      const snap = await tx.get(ref), mod = await tx.get(modRef)
      if (!snap.exists || snap.data().ownerUid !== ctx.uid) throw notFound()
      const c = snap.data()
      if (![...OPEN_STATUSES, S.published].includes(c.status)) throw failed(`report-${c.status}`)
      if ((c.version || 1) !== preVersion || ((c.pendingRevision && c.pendingRevision.revisionId) || null) !== preRev) throw new HttpsError("aborted", "report-changed") // a concurrent update or moderation step got there first
      const ts = FV.serverTimestamp(), paths = [...keep, ...images.map((i) => i.path)], nv = (c.version || 1) + 1
      const flags = [...rec.flags, ...(images.some((i) => i.orientationDropped) ? ["image-orientation-dropped"] : [])]
      const body = { person: rec.person, physical: rec.physical, disappearance: rec.disappearance, reporter: rec.reporter, safeguarding: rec.safeguarding, riskFlags: rec.riskFlags, flags, fingerprint: rec.fingerprint }
      const published = c.status === S.published
      // Any change to identifying information or photographs makes every earlier moderation check void (checks are bound to version + revision).
      tx.set(modRef, { ...(mod.exists ? mod.data() : {}), checks: {}, version: nv, revisionId: published ? opId : null, invalidatedAt: ts })
      if (published) { // identifying information on a published notice changes ONLY after moderation: the live notice stays as approved until then
        tx.update(ref, { pendingRevision: { ...body, imagePaths: paths, requestedAt: ts, revisionId: opId }, version: nv, updatedAt: ts })
        return { id, status: S.published, revisionPending: true, drop: (c.pendingRevision?.imagePaths || []).filter((p) => !paths.includes(p) && !(c.imagePaths || []).includes(p)) }
      }
      tx.update(ref, { ...body, imagePaths: paths, status: S.pending, version: nv, correction: null, updatedAt: ts, statusChangedAt: ts, closedReason: null })
      return { id, status: S.pending, revisionPending: false, drop: (c.imagePaths || []).filter((p) => !paths.includes(p)) }
    })
    committed = true
    await purge(id, out.drop); await cleanPending(pending)
    return { id: out.id, status: out.status, revisionPending: out.revisionPending }
  } catch (e) { if (!committed) await discardUnlessCommitted(id, ref, images.map((i) => i.path)); throw e } finally { if (claim) await releaseClaim(claim) }
}

// =============================================================== shared transition core
// Fail closed: the public document (what clients list and read) is deleted INSIDE the same transaction that changes the report's status, so a
// closed report can never still be public. The photographs are removed afterwards; a failed delete is queued and retried (see purge).
async function removePublic(id) { // idempotent
  const ref = col(POI.pub).doc(id)
  const paths = await fb.db().runTransaction(async (tx) => { const s = await tx.get(ref); if (!s.exists) return null; tx.delete(ref); return s.data().imagePaths || [] })
  if (paths) await purge(id, paths)
}
// Expiry decided against the CURRENT public document inside the transaction: a notice that was renewed (revision approved) a moment ago is not expired.
async function expireNotice(id, nowMs) {
  const subRef = col(POI.submissions).doc(id), pubRef = col(POI.pub).doc(id), FV = fb.FieldValue()
  const r = await fb.db().runTransaction(async (tx) => {
    const p = await tx.get(pubRef), s = await tx.get(subRef)
    if (!p.exists) return { expired: false, paths: [] }
    const exp = ms(p.data().expiresAt)
    if (exp !== null && exp > nowMs) return { expired: false, paths: [] } // a notice WITHOUT a usable expiry is taken down (fail safe)
    let rev = []
    if (s.exists && s.data().status === S.published) {
      const sd = s.data(); rev = ((sd.pendingRevision && sd.pendingRevision.imagePaths) || []).filter((x) => !(sd.imagePaths || []).includes(x))
      tx.update(subRef, { status: S.expired, closedReason: "expired", pendingRevision: null, statusChangedAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp() })
      writeAudit(tx, { action: "poi.expire", actorUid: "system", details: { submissionId: id, from: S.published, to: S.expired } })
    }
    tx.delete(pubRef)
    return { expired: true, paths: [...(p.data().imagePaths || []), ...rev] }
  })
  if (r.paths.length) await purge(id, r.paths)
  return r.expired
}
async function transition({ id, action, actor, owner = false, patch = {}, ctxCheck, audit = true, expectOwner }) {
  const t = ACTIONS[action], ref = col(POI.submissions).doc(id), pubRef = col(POI.pub).doc(id), FV = fb.FieldValue()
  const result = await fb.db().runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists || (owner && snap.data().ownerUid !== expectOwner)) throw notFound()
    const s = snap.data()
    const closes = t.to !== S.published, live = s.status === S.published || s.status === S.resolutionRequested
    const pub = closes && (live || s.status === t.to) ? await tx.get(pubRef) : null // reads first; a retried removal also clears a public copy left by an earlier failure
    const pubPaths = pub && pub.exists ? pub.data().imagePaths || [] : []
    if (s.status === t.to && !patch.__force) { if (pub && pub.exists) tx.delete(pubRef); return { id, status: s.status, changed: false, pubPaths, revImages: [] } }
    if (!canTransition(s.status, action)) throw failed("invalid-transition")
    if (ctxCheck) await ctxCheck(tx, s)
    const revImages = closes && s.pendingRevision ? (s.pendingRevision.imagePaths || []).filter((p) => !(s.imagePaths || []).includes(p)) : []
    const ts = FV.serverTimestamp()
    const { __force, ...rest } = patch
    tx.update(ref, { status: t.to, statusChangedAt: ts, updatedAt: ts, ...(closes && s.pendingRevision ? { pendingRevision: null } : {}), ...rest })
    if (pub && pub.exists) tx.delete(pubRef)
    if (audit) writeAudit(tx, { action: `poi.${action}`, actorUid: actor, details: { submissionId: id, from: s.status, to: t.to } })
    return { id, status: t.to, changed: true, from: s.status, pubPaths, revImages }
  })
  const rm = [...result.pubPaths, ...result.revImages]
  if (rm.length) await purge(id, rm)
  return result
}

// =============================================================== USER: withdraw / request resolution
async function poiMyReportAction(request) {
  const ctx = G.requireVerified(await G.requireAuth(request))
  const d = V.object(request.data); V.onlyKeys(d, ["id", "action"])
  const id = V.docId(d.id, "id"), action = V.oneOf(d.action, "action", ["withdraw", "request_resolution"])
  const patch = action === "request_resolution" ? { resolutionRequestedAt: fb.FieldValue().serverTimestamp() } : { closedReason: "withdrawn" }
  const r = await transition({ id, action, actor: ctx.uid, owner: true, expectOwner: ctx.uid, patch })
  return { id: r.id, status: r.status }
}

// =============================================================== USER: private safety report and removal request
async function noticeExists(noticeId, kind) {
  const s = await col(kind === "wanted" ? POI.wanted : POI.pub).doc(noticeId).get()
  if (!s.exists) return false
  return kind === "wanted" ? s.data().listable === true : s.data().status === S.published
}
async function poiSubmitSafetyReport(request) {
  const ctx = G.requireVerified(await G.requireAuth(request))
  const d = V.object(request.data); V.onlyKeys(d, ["requestId", "noticeId", "noticeKind", "category", "message", "contactPhone"])
  const rid = V.requestId(d.requestId), noticeId = V.docId(d.noticeId, "noticeId"), kind = V.oneOf(d.noticeKind, "noticeKind", ["missing", "wanted"])
  const category = V.oneOf(d.category, "category", SAFETY_CATEGORIES), message = V.str(d.message, "message", { min: 10, max: 1000 }), phone = V.optPhone(d.contactPhone, "contactPhone") || null
  const id = `r_${sha256hex(`${ctx.uid}:${rid}`).slice(0, 32)}`, ref = col(POI.safety).doc(id), FV = fb.FieldValue()
  if (!(await noticeExists(noticeId, kind))) throw new HttpsError("not-found", "notice-not-found")
  return fb.db().runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (snap.exists) return { id, received: true, duplicate: true }
    const c = await readCounter(tx, "saf", ctx.uid)
    if (c.count >= LIMITS.MAX_SAFETY_REPORTS_PER_DAY) throw new HttpsError("resource-exhausted", "daily-limit")
    const now = clock.now().getTime()
    tx.set(ref, { noticeId, noticeKind: kind, category, message, contactPhone: phone, reporterUid: ctx.uid, status: "new", createdAt: FV.serverTimestamp(), expireAt: fb.Timestamp().fromMillis(now + LIMITS.SAFETY_REPORT_RETENTION_DAYS * 86400000) })
    writeCounter(tx, c)
    return { id, received: true, duplicate: false } // never reveals who else reported, and never reaches the person who filed the report
  })
}
async function poiRequestRemoval(request) {
  const ctx = G.requireVerified(await G.requireAuth(request))
  const d = V.object(request.data); V.onlyKeys(d, ["requestId", "noticeId", "noticeKind", "relationship", "reason", "details", "contactPhone", "contactEmail"])
  const rid = V.requestId(d.requestId), noticeId = V.docId(d.noticeId, "noticeId"), kind = V.oneOf(d.noticeKind, "noticeKind", ["missing", "wanted"])
  const relationship = V.oneOf(d.relationship, "relationship", REMOVAL_RELATIONSHIPS), reason = V.oneOf(d.reason, "reason", REMOVAL_REASONS)
  const details = V.str(d.details, "details", { min: 5, max: 1000 }), phone = V.optPhone(d.contactPhone, "contactPhone") || null, email = d.contactEmail ? V.email(d.contactEmail, "contactEmail") : null
  if (!phone && !email) throw V.bad("contact-required")
  const id = `q_${sha256hex(`${ctx.uid}:${rid}`).slice(0, 32)}`, ref = col(POI.removal).doc(id), FV = fb.FieldValue()
  if (!(await noticeExists(noticeId, kind))) throw new HttpsError("not-found", "notice-not-found")
  return fb.db().runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (snap.exists) return { id, received: true, duplicate: true }
    const c = await readCounter(tx, "rem", ctx.uid)
    if (c.count >= LIMITS.MAX_REMOVAL_REQUESTS_PER_DAY) throw new HttpsError("resource-exhausted", "daily-limit")
    const urgent = relationship === "depicted_person" || reason === "unsafe_to_publish" || reason === "privacy"
    const now = clock.now().getTime()
    tx.set(ref, { noticeId, noticeKind: kind, relationship, reason, details, contactPhone: phone, contactEmail: email, requesterUid: ctx.uid, urgent, status: "open", createdAt: FV.serverTimestamp(), expireAt: fb.Timestamp().fromMillis(now + LIMITS.REMOVAL_REQUEST_RETENTION_DAYS * 86400000) })
    writeCounter(tx, c)
    return { id, received: true, duplicate: false, urgent }
  })
}

// =============================================================== SUPER ADMIN: moderation
async function loadModeration(id) { const s = await col(POI.moderation).doc(id).get(); return s.exists ? s.data() : {} }

// Moderation checks are bound to the exact report version and pending revision they were recorded against. Any edit bumps the version (and a
// published report's edit creates a new revisionId), so older checks simply stop matching. Verified again INSIDE the approval transaction.
const subjectRevisionId = (s) => (s.status === S.published && s.pendingRevision ? s.pendingRevision.revisionId || null : null)
function requireFresh(s, mod, { revision, expectedVersion, expectedRevisionId }, source) {
  if ((s.version || 1) !== expectedVersion) throw failed("stale-review")
  if (revision && (!expectedRevisionId || subjectRevisionId(s) !== expectedRevisionId)) throw failed("stale-review")
  if (!revision && expectedRevisionId) throw failed("stale-review")
  const bound = mod && mod.version === (s.version || 1) && (mod.revisionId || null) === (revision ? subjectRevisionId(s) : null)
  if (!bound) throw failed(mod && mod.checks && Object.keys(mod.checks).length ? "checks-stale" : "checks-required")
  const checks = mod.checks || {}
  for (const k of ["contentReviewed", "photosReviewed", "safeguardingReviewed"]) if (checks[k] !== true) throw failed("checks-required")
  if (source.safeguarding.requiresSafeguarding && (checks.guardianOrPoliceConfirmed !== true || checks.noSafetyConcern !== true)) throw failed("safeguarding-checks-required")
}
const reviewTarget = (d) => ({ expectedVersion: V.intRange(d.expectedVersion, "expectedVersion", 1, 1000000), expectedRevisionId: d.expectedRevisionId === undefined || d.expectedRevisionId === null ? null : V.str(d.expectedRevisionId, "expectedRevisionId", { min: 8, max: 64 }) })

async function approve(admin, id, d, { revision }) {
  const target = { revision, ...reviewTarget(d) }
  const subRef = col(POI.submissions).doc(id), modRef = col(POI.moderation).doc(id), pubRef = col(POI.pub).doc(id)
  const pre = await subRef.get()
  if (!pre.exists) throw notFound()
  const s0 = pre.data()
  const source = revision ? { ...s0, ...(s0.pendingRevision || {}) } : s0
  if (revision ? !(s0.status === S.published && s0.pendingRevision) : s0.status !== S.pending) { if (!revision && s0.status === S.published) return { id, status: S.published, changed: false }; throw failed("invalid-transition") }
  requireFresh(s0, await loadModeration(id), target, source) // stale requests are refused BEFORE any file is copied
  const imageIndexes = Array.isArray(d.imageIndexes) ? d.imageIndexes : [0]
  const paths = [...new Set(imageIndexes.map((i) => { if (!Number.isInteger(i) || i < 0 || i >= source.imagePaths.length) throw V.bad("Invalid imageIndexes"); return source.imagePaths[i] }))]
  if (!paths.length) throw V.bad("photo-required")
  const days = d.expiresInDays === undefined ? LIMITS.DEFAULT_EXPIRY_DAYS : V.intRange(d.expiresInDays, "expiresInDays", LIMITS.MIN_EXPIRY_DAYS, LIMITS.MAX_EXPIRY_DAYS)
  const overrides = validateOverrides(d.overrides), show = d.showPoliceReference === true
  const now = clock.now().getTime(), bucket = fb.bucket(), FV = fb.FieldValue(), Ts = fb.Timestamp(), expMs = now + days * 86400000
  const existing = await pubRef.get()
  if (!existing.exists) { const live = await col(POI.pub).where("status", "==", S.published).limit(LIMITS.MAX_PUBLIC_NOTICES).get(); if (live.size >= LIMITS.MAX_PUBLIC_NOTICES) throw failed("public-capacity-reached") }
  const publicShell = buildPublic(source, { overrides, showPoliceReference: show, imageUrls: [], imagePaths: [], expiresAtMs: expMs, nowMs: now, Timestamp: Ts, serverTs: FV.serverTimestamp() }) // throws on any flagged public text BEFORE files move
  // Publication copies go to a random operation folder that no client-readable document names before the commit, and Storage rules additionally require the
  // path to be listed in the CURRENT published, unexpired public document. If anything below fails, the copies are deleted (or queued for deletion).
  const opId = opToken(), dests = []
  try {
    for (const p of paths) {
      const dest = `${PATHS.published}/${id}/${opId}/${p.split("/").pop()}`
      dests.push(dest)
      await bucket.file(p).copy(bucket.file(dest))
      // No persistent download token may ever exist on a public photograph (a token URL works regardless of Storage rules). Storage rules authorise reads
      // against the CURRENT public document, so the copy needs no expiry stamp.
      await bucket.file(dest).setMetadata({ cacheControl: "public, max-age=300", metadata: { firebaseStorageDownloadTokens: null } })
    }
    const urls = dests.map((p) => publicUrl(bucket, p))
    const r = await fb.db().runTransaction(async (tx) => {
      const snap = await tx.get(subRef), mod = await tx.get(modRef), live = await tx.get(pubRef)
      if (!snap.exists) throw notFound()
      const s = snap.data()
      if (revision ? !(s.status === S.published && s.pendingRevision) : s.status !== S.pending) { if (s.status === S.published && !revision) return { id, status: S.published, changed: false, drop: [] }; throw failed("invalid-transition") }
      const src = revision ? { ...s, ...(s.pendingRevision || {}) } : s
      requireFresh(s, mod.exists ? mod.data() : {}, target, src) // version, revision and checks re-verified against the CURRENT documents
      const ts = FV.serverTimestamp()
      tx.set(pubRef, { ...publicShell, imageUrls: urls, imagePaths: dests })
      const base = { status: S.published, publicNoticeId: id, approvedBy: admin.uid, approvedAt: ts, updatedAt: ts, pendingRevision: null, correction: null, closedReason: null }
      const newImages = revision ? s.pendingRevision.imagePaths || [] : s.imagePaths || []
      tx.update(subRef, revision ? { ...base, ...(({ requestedAt, revisionId, ...rest }) => rest)(s.pendingRevision), status: S.published } : { ...base, statusChangedAt: ts })
      writeAudit(tx, { action: revision ? "poi.approve_revision" : "poi.approve", actorUid: admin.uid, details: { submissionId: id, from: s.status, to: S.published, version: s.version || 1, images: dests.length, expiresInDays: days } })
      const oldPublished = live.exists ? live.data().imagePaths || [] : []
      const oldReview = revision ? (s.imagePaths || []).filter((p) => !newImages.includes(p)) : []
      return { id, status: S.published, changed: true, drop: [...oldPublished.filter((p) => !dests.includes(p)), ...oldReview] }
    })
    if (!r.changed) await purge(id, dests) // the report was already published: the copies made for this request are not needed
    else if (r.drop.length) await purge(id, r.drop)
    return { id: r.id, status: r.status, changed: r.changed }
  } catch (e) { await purge(id, dests); throw e }
}

async function poiAdminReview(request) {
  const admin = await G.requireActiveSuperAdmin(request)
  const d = V.object(request.data)
  V.onlyKeys(d, ["id", "action", "checks", "notes", "message", "reason", "imageIndexes", "expiresInDays", "overrides", "showPoliceReference", "expectedVersion", "expectedRevisionId"])
  const id = V.docId(d.id, "id")
  const action = V.oneOf(d.action, "action", ["record_checks", "request_corrections", "approve", "approve_revision", "reject_revision", "reject", "remove_unsafe", "resolve", "decline_resolution", "archive"])
  const FV = fb.FieldValue()
  if (action === "record_checks") {
    const c = V.object(d.checks, "checks"); V.onlyKeys(c, CHECKS, "checks")
    const checks = {}; for (const k of Object.keys(c)) { if (typeof c[k] !== "boolean") throw V.bad(`${k} must be true or false`); checks[k] = c[k] }
    const notes = d.notes === undefined ? undefined : V.str(d.notes, "notes", { min: 0, max: 2000 })
    const target = reviewTarget(d), subRef = col(POI.submissions).doc(id), ref = col(POI.moderation).doc(id)
    await fb.db().runTransaction(async (tx) => {
      const sub = await tx.get(subRef), s = await tx.get(ref)
      if (!sub.exists) throw notFound()
      const sd = sub.data(), rev = subjectRevisionId(sd)
      if ((sd.version || 1) !== target.expectedVersion || rev !== target.expectedRevisionId) throw failed("stale-review") // the reviewer looked at a different version
      const prev = s.exists ? s.data() : {}, same = prev.version === (sd.version || 1) && (prev.revisionId || null) === rev // checks of another version never carry over
      tx.set(ref, { ...prev, checks: { ...(same ? prev.checks || {} : {}), ...checks }, version: sd.version || 1, revisionId: rev, notes: notes === undefined ? prev.notes || "" : notes, updatedBy: admin.uid, updatedAt: FV.serverTimestamp() })
      writeAudit(tx, { action: "poi.record_checks", actorUid: admin.uid, details: { submissionId: id, version: sd.version || 1, checks: Object.keys(checks) } })
    })
    return { id, recorded: true }
  }
  if (action === "approve") return approve(admin, id, d, { revision: false })
  if (action === "approve_revision") return approve(admin, id, d, { revision: true })
  if (action === "reject_revision") {
    const expectedRev = d.expectedRevisionId === undefined || d.expectedRevisionId === null ? null : V.str(d.expectedRevisionId, "expectedRevisionId", { min: 8, max: 64 })
    const r = await fb.db().runTransaction(async (tx) => {
      const snap = await tx.get(col(POI.submissions).doc(id)); if (!snap.exists) throw notFound()
      const s = snap.data(); if (s.status !== S.published || !s.pendingRevision) return { id, status: s.status, changed: false, drop: [] }
      if (expectedRev && s.pendingRevision.revisionId !== expectedRev) throw failed("stale-review") // a newer revision replaced the one the moderator looked at
      tx.update(col(POI.submissions).doc(id), { pendingRevision: null, correction: { message: V.optStr(d.message, "message", { max: 1000 }) || "Your requested change was not approved.", requestedAt: FV.serverTimestamp() }, updatedAt: FV.serverTimestamp() })
      writeAudit(tx, { action: "poi.reject_revision", actorUid: admin.uid, details: { submissionId: id } })
      return { id, status: s.status, changed: true, drop: (s.pendingRevision.imagePaths || []).filter((p) => !(s.imagePaths || []).includes(p)) }
    })
    if (r.drop.length) await purge(id, r.drop) // rejected revision photographs are deleted, not left in review storage
    return { id: r.id, status: r.status, changed: r.changed }
  }
  const text = (k, req) => { const v = k === "message" ? d.message : d.reason; return req ? V.str(v, k, { min: 3, max: k === "message" ? 1000 : 500 }) : V.optStr(v, k, { max: 500 }) }
  if (action === "request_corrections") {
    const r = await transition({ id, action, actor: admin.uid, patch: { correction: { message: text("message", true), requestedAt: FV.serverTimestamp(), by: admin.uid } } })
    return { id: r.id, status: r.status, changed: r.changed }
  }
  if (action === "reject") {
    const r = await transition({ id, action, actor: admin.uid, patch: { rejection: { reason: text("reason", true), at: FV.serverTimestamp(), by: admin.uid }, closedReason: "rejected" } })
    return { id: r.id, status: r.status, changed: r.changed }
  }
  if (action === "remove_unsafe") { // the rapid removal path: public document and images are deleted in the same call
    const r = await transition({ id, action, actor: admin.uid, patch: { rejection: { reason: "Removed for safety review.", at: FV.serverTimestamp(), by: admin.uid }, closedReason: "removed_for_safety" } })
    await removePublic(id)
    return { id: r.id, status: r.status, changed: r.changed }
  }
  if (action === "resolve") { const r = await transition({ id, action, actor: admin.uid, patch: { closedReason: "resolved" } }); await removePublic(id); return { id: r.id, status: r.status, changed: r.changed } }
  if (action === "decline_resolution") { const r = await transition({ id, action, actor: admin.uid, patch: { resolutionRequestedAt: null } }); return { id: r.id, status: r.status, changed: r.changed } }
  const r = await transition({ id, action: "archive", actor: admin.uid, patch: { closedReason: "archived" } })
  return { id: r.id, status: r.status, changed: r.changed }
}

async function poiAdminHandleRemoval(request) {
  const admin = await G.requireActiveSuperAdmin(request)
  const d = V.object(request.data); V.onlyKeys(d, ["id", "outcome", "note"])
  const id = V.docId(d.id, "id"), outcome = V.oneOf(d.outcome, "outcome", ["removed", "declined"]), note = V.optStr(d.note, "note", { max: 500 }) || null
  const ref = col(POI.removal).doc(id), snap = await ref.get()
  if (!snap.exists) throw new HttpsError("not-found", "request-not-found")
  const r = snap.data()
  if (r.status !== "open") return { id, status: r.status, changed: false }
  if (outcome === "removed") {
    if (r.noticeKind === "wanted") await setWantedStatus(admin, r.noticeId, "removed", "removal-request")
    else { // the public notice id IS the submission id
      const sub = await col(POI.submissions).doc(r.noticeId).get()
      if (sub.exists) {
        try { await transition({ id: r.noticeId, action: "remove_unsafe", actor: admin.uid, patch: { rejection: { reason: "Removed for safety review.", at: fb.FieldValue().serverTimestamp(), by: admin.uid }, closedReason: "removed_for_safety" } }) }
        catch (e) { if (e.message !== "invalid-transition") throw e } // already closed: only the public copy needs removing
      }
      await removePublic(r.noticeId)
    }
  }
  await ref.update({ status: outcome, handledBy: admin.uid, handledAt: fb.FieldValue().serverTimestamp(), handlerNote: note })
  await fb.db().runTransaction(async (tx) => { writeAudit(tx, { action: "poi.removal_request", actorUid: admin.uid, details: { requestId: id, outcome } }) })
  return { id, status: outcome, changed: true }
}

// Moderation of a wanted notice is limited to taking it DOWN. Nothing here (or anywhere) can create or edit one.
async function setWantedStatus(admin, noticeId, status, why) {
  const ref = col(POI.wanted).doc(noticeId)
  await fb.db().runTransaction(async (tx) => {
    const s = await tx.get(ref); if (!s.exists) throw new HttpsError("not-found", "notice-not-found")
    if (s.data().listable !== true && s.data().status === status) return
    tx.update(ref, { listable: false, status, removedBy: admin.uid, removedAt: fb.FieldValue().serverTimestamp(), removalReason: why })
    writeAudit(tx, { action: "poi.wanted_remove", actorUid: admin.uid, details: { noticeId, status } })
  })
}
async function poiAdminRemoveWanted(request) {
  const admin = await G.requireActiveSuperAdmin(request)
  const d = V.object(request.data); V.onlyKeys(d, ["noticeId", "reason"])
  const id = V.docId(d.noticeId, "noticeId"); const reason = V.oneOf(d.reason, "reason", ["unsafe", "expired", "incorrect", "withdrawn_by_authority"])
  await setWantedStatus(admin, id, "removed", reason)
  return { id, status: "removed" }
}
async function poiAdminSetConfig(request) {
  const admin = await G.requireActiveSuperAdmin(request)
  const d = V.object(request.data); V.onlyKeys(d, ["submissionsEnabled"])
  if (typeof d.submissionsEnabled !== "boolean") throw V.bad("submissionsEnabled must be true or false")
  await fb.db().runTransaction(async (tx) => {
    tx.set(col(POI.config).doc("settings"), { submissionsEnabled: d.submissionsEnabled, updatedBy: admin.uid, updatedAt: fb.FieldValue().serverTimestamp() })
    writeAudit(tx, { action: "poi.set_config", actorUid: admin.uid, details: { submissionsEnabled: d.submissionsEnabled } })
  })
  return { submissionsEnabled: d.submissionsEnabled }
}

// =============================================================== PUBLIC: bounded, server-filtered listing (direct client list access is denied by rules)
// A Firestore list rule cannot compare a stored expiry with the request time, so listing is served here: the server filters out anything unpublished or past
// its expiry at request time, sorts newest first and pages with a cursor. At most MAX rows are read per refresh (the collections are capped far below it) and
// results are shared by every caller on an instance for a short time, so reads stay low and bounded however many people open the screen.
const LIST_CACHE_MS = 30000, LIST_READ_CAP = 100
const listCache = new Map()
const plain = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : Array.isArray(v) ? v.map(plain) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v)
async function poiListPublic(request) {
  const d = V.object(request.data || {})
  V.onlyKeys(d, ["kind", "limit", "after"])
  const kind = d.kind === "wanted" ? "wanted" : d.kind === undefined || d.kind === "missing" ? "missing" : (() => { throw V.bad("kind") })()
  const limit = d.limit === undefined ? 50 : V.intRange(d.limit, "limit", 1, 50)
  let after = null
  if (d.after !== undefined && d.after !== null) { const a = V.object(d.after, "after"); V.onlyKeys(a, ["p", "id"], "after"); after = { p: V.intRange(a.p, "after.p", 0, 4102444800000), id: V.docId(a.id, "after.id") } }
  const now = clock.now().getTime(), key = kind
  let hit = listCache.get(key)
  if (!hit || now - hit.at > LIST_CACHE_MS) {
    const q = kind === "wanted" ? col(POI.wanted).where("listable", "==", true) : col(POI.pub).where("status", "==", "published")
    const snap = await q.limit(LIST_READ_CAP).get()
    hit = { at: now, rows: snap.docs.map((x) => ({ id: x.id, ...plain(x.data()) })) }
    listCache.set(key, hit)
  }
  // expiry is evaluated against the CURRENT time on every call, also for cached rows; a missing or unusable expiry means "not listed"
  const live = hit.rows.filter((r) => typeof r.expiresAt === "number" && r.expiresAt > now).sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0) || (a.id < b.id ? -1 : 1))
  const start = after ? live.findIndex((r) => (r.publishedAt || 0) < after.p || ((r.publishedAt || 0) === after.p && r.id > after.id)) : 0
  const page = start < 0 ? [] : live.slice(start, start + limit), more = start >= 0 && start + limit < live.length
  const last = page[page.length - 1]
  return { items: page, total: live.length, nextCursor: more && last ? { p: last.publishedAt || 0, id: last.id } : null }
}
const _resetListCache = () => listCache.clear()

module.exports = { poiListPublic, _resetListCache, poiSubmitReport, poiUpdateReport, poiMyReportAction, poiSubmitSafetyReport, poiRequestRemoval, poiAdminReview, poiAdminHandleRemoval, poiAdminRemoveWanted, poiAdminSetConfig, submissionId, removePublic, expireNotice, purge, tryDelete, isMissing, ms, settings }
