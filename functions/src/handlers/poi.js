"use strict"
// Person of Interest: missing-person reports (users), moderation (Super Admin only), private safety reports, removal requests.
// There is deliberately NO function that creates or edits a wanted notice. Wanted notices are read-only for every current role; see docs/personofinterest/.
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

const del = async (bucket, paths) => { for (const p of paths || []) { try { await bucket.file(p).delete() } catch { /* already gone */ } } }

// ---- images: pending upload -> validated, metadata-stripped copy in poi-review/. Throws {invalid-image:<n>} naming the offending file.
async function processUploads({ uid, uploadId, files, id }) {
  const bucket = fb.bucket(), out = [], pending = []
  try {
    for (const name of files) {
      const src = `${PATHS.pending}/${uid}/${uploadId}/${name}`, f = bucket.file(src)
      const [exists] = await f.exists()
      if (!exists) throw V.bad(`image-missing:${name}`)
      const [meta] = await f.getMetadata()
      if (Number(meta.size) > LIMITS.MAX_IMAGE_BYTES) throw V.bad(`image-too-large:${name}`)
      const [buf] = await f.download()
      let img
      try { img = sanitizeImage(buf) } catch (e) { throw V.bad(`${e.code || "invalid-image"}:${name}`) }
      const dest = `${PATHS.review}/${id}/${sha256hex(`${uploadId}:${name}`).slice(0, 16)}.${img.ext}`
      await bucket.file(dest).save(img.data, { contentType: img.contentType, resumable: false, metadata: { cacheControl: "private, max-age=0" } })
      out.push({ path: dest, orientationDropped: img.orientationDropped }); pending.push(src)
    }
  } catch (e) { await del(bucket, out.map((o) => o.path)); throw e }
  return { images: out, pending }
}

async function openCount(tx, uid) {
  let n = 0
  for (const st of OPEN_STATUSES) n += (await tx.get(col(POI.submissions).where("ownerUid", "==", uid).where("status", "==", st))).size
  return n
}
async function duplicateOf(tx, uid, fp, exceptId) {
  const q = await tx.get(col(POI.submissions).where("ownerUid", "==", uid).where("fingerprint", "==", fp))
  return q.docs.some((d) => d.id !== exceptId && [S.pending, S.corrections, S.published, S.resolutionRequested].includes(d.data().status))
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
  const { images, pending } = await processUploads({ uid: ctx.uid, uploadId, files: rec.files, id })
  const FV = fb.FieldValue()
  try {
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
    if (result.duplicate) await del(fb.bucket(), images.map((i) => i.path))
    await del(fb.bucket(), pending)
    return result
  } catch (e) { await del(fb.bucket(), images.map((i) => i.path)); throw e }
}

// =============================================================== USER: update (respond to corrections / change a published report)
async function poiUpdateReport(request) {
  const ctx = G.requireVerified(await G.requireAuth(request))
  const d = V.object(request.data)
  V.onlyKeys(d, ["id", "uploadId", "payload", "keepImages"])
  const id = V.docId(d.id, "id"), ref = col(POI.submissions).doc(id)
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
  const { images, pending } = rec.files.length ? await processUploads({ uid: ctx.uid, uploadId, files: rec.files, id }) : { images: [], pending: [] }
  const FV = fb.FieldValue(), bucket = fb.bucket()
  try {
    const out = await fb.db().runTransaction(async (tx) => {
      const snap = await tx.get(ref)
      if (!snap.exists || snap.data().ownerUid !== ctx.uid) throw notFound()
      const c = snap.data()
      if (![...OPEN_STATUSES, S.published].includes(c.status)) throw failed(`report-${c.status}`)
      const ts = FV.serverTimestamp(), paths = [...keep, ...images.map((i) => i.path)]
      const flags = [...rec.flags, ...(images.some((i) => i.orientationDropped) ? ["image-orientation-dropped"] : [])]
      const body = { person: rec.person, physical: rec.physical, disappearance: rec.disappearance, reporter: rec.reporter, safeguarding: rec.safeguarding, riskFlags: rec.riskFlags, flags, fingerprint: rec.fingerprint }
      if (c.status === S.published) { // identifying information on a published notice changes ONLY after moderation: the live notice stays as approved until then
        tx.update(ref, { pendingRevision: { ...body, imagePaths: paths, requestedAt: ts }, updatedAt: ts })
        return { id, status: S.published, revisionPending: true, drop: (c.pendingRevision?.imagePaths || []).filter((p) => !paths.includes(p) && !(c.imagePaths || []).includes(p)) }
      }
      tx.update(ref, { ...body, imagePaths: paths, status: S.pending, version: (c.version || 1) + 1, correction: null, updatedAt: ts, statusChangedAt: ts, closedReason: null })
      return { id, status: S.pending, revisionPending: false, drop: (c.imagePaths || []).filter((p) => !paths.includes(p)) }
    })
    await del(bucket, out.drop); await del(bucket, pending)
    return { id: out.id, status: out.status, revisionPending: out.revisionPending }
  } catch (e) { await del(bucket, images.map((i) => i.path)); throw e }
}

// =============================================================== shared transition core
async function removePublic(id) { // idempotent: public document first (so nothing lists it), then its images
  const ref = col(POI.pub).doc(id), s = await ref.get()
  if (!s.exists) return
  const paths = s.data().imagePaths || []
  await ref.delete(); await del(fb.bucket(), paths)
}
async function transition({ id, action, actor, owner = false, patch = {}, ctxCheck, audit = true, expectOwner }) {
  const t = ACTIONS[action], ref = col(POI.submissions).doc(id), FV = fb.FieldValue()
  const result = await fb.db().runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    if (!snap.exists || (owner && snap.data().ownerUid !== expectOwner)) throw notFound()
    const s = snap.data()
    if (s.status === t.to && !patch.__force) return { id, status: s.status, changed: false }
    if (!canTransition(s.status, action)) throw failed("invalid-transition")
    if (ctxCheck) await ctxCheck(tx, s)
    const ts = FV.serverTimestamp()
    const { __force, ...rest } = patch
    tx.update(ref, { status: t.to, statusChangedAt: ts, updatedAt: ts, ...rest })
    if (audit) writeAudit(tx, { action: `poi.${action}`, actorUid: actor, details: { submissionId: id, from: s.status, to: t.to } })
    return { id, status: t.to, changed: true, from: s.status }
  })
  if (result.changed && result.from === S.published || result.changed && result.from === S.resolutionRequested) await removePublic(id)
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

async function approve(admin, id, d, { revision }) {
  const pre = await col(POI.submissions).doc(id).get()
  if (!pre.exists) throw notFound()
  const s0 = pre.data()
  const source = revision ? { ...s0, ...(s0.pendingRevision || {}) } : s0
  if (revision ? !(s0.status === S.published && s0.pendingRevision) : s0.status !== S.pending) { if (!revision && s0.status === S.published) return { id, status: S.published, changed: false }; throw failed("invalid-transition") }
  const checks = (await loadModeration(id)).checks || {}
  for (const k of ["contentReviewed", "photosReviewed", "safeguardingReviewed"]) if (checks[k] !== true) throw failed("checks-required")
  if (source.safeguarding.requiresSafeguarding && (checks.guardianOrPoliceConfirmed !== true || checks.noSafetyConcern !== true)) throw failed("safeguarding-checks-required")
  const imageIndexes = Array.isArray(d.imageIndexes) ? d.imageIndexes : [0]
  const paths = [...new Set(imageIndexes.map((i) => { if (!Number.isInteger(i) || i < 0 || i >= source.imagePaths.length) throw V.bad("Invalid imageIndexes"); return source.imagePaths[i] }))]
  if (!paths.length) throw V.bad("photo-required")
  const days = d.expiresInDays === undefined ? LIMITS.DEFAULT_EXPIRY_DAYS : V.intRange(d.expiresInDays, "expiresInDays", LIMITS.MIN_EXPIRY_DAYS, LIMITS.MAX_EXPIRY_DAYS)
  const overrides = validateOverrides(d.overrides), show = d.showPoliceReference === true
  const now = clock.now().getTime(), bucket = fb.bucket(), FV = fb.FieldValue(), Ts = fb.Timestamp()
  const existing = await col(POI.pub).doc(id).get()
  if (!existing.exists) { const live = await col(POI.pub).where("status", "==", S.published).limit(LIMITS.MAX_PUBLIC_NOTICES).get(); if (live.size >= LIMITS.MAX_PUBLIC_NOTICES) throw failed("public-capacity-reached") }
  const publicShell = buildPublic(source, { overrides, showPoliceReference: show, imageUrls: [], imagePaths: [], expiresAtMs: now + days * 86400000, nowMs: now, Timestamp: Ts, serverTs: FV.serverTimestamp() }) // throws on any flagged public text BEFORE files move
  const dests = []
  for (const p of paths) { const dest = `${PATHS.published}/${id}/${p.split("/").pop()}`; await bucket.file(p).copy(bucket.file(dest)); dests.push(dest) }
  const oldPublished = existing.exists ? existing.data().imagePaths || [] : []
  const urls = dests.map((p) => publicUrl(bucket, p))
  return fb.db().runTransaction(async (tx) => {
    const snap = await tx.get(col(POI.submissions).doc(id))
    const s = snap.data()
    if (revision ? !(s.status === S.published && s.pendingRevision) : s.status !== S.pending) { if (s.status === S.published && !revision) return { id, status: S.published, changed: false }; throw failed("invalid-transition") }
    const ts = FV.serverTimestamp()
    tx.set(col(POI.pub).doc(id), { ...publicShell, imageUrls: urls, imagePaths: dests })
    const base = { status: S.published, publicNoticeId: id, approvedBy: admin.uid, approvedAt: ts, updatedAt: ts, pendingRevision: null, correction: null, closedReason: null }
    tx.update(col(POI.submissions).doc(id), revision ? { ...base, ...(({ requestedAt, ...rest }) => rest)(s.pendingRevision), status: S.published } : { ...base, statusChangedAt: ts })
    writeAudit(tx, { action: revision ? "poi.approve_revision" : "poi.approve", actorUid: admin.uid, details: { submissionId: id, from: s.status, to: S.published, images: dests.length, expiresInDays: days } })
    return { id, status: S.published, changed: true, drop: oldPublished.filter((p) => !dests.includes(p)) }
  }).then(async (r) => { if (r.drop) await del(bucket, r.drop); return { id: r.id, status: r.status, changed: r.changed } })
}

async function poiAdminReview(request) {
  const admin = await G.requireActiveSuperAdmin(request)
  const d = V.object(request.data)
  V.onlyKeys(d, ["id", "action", "checks", "notes", "message", "reason", "imageIndexes", "expiresInDays", "overrides", "showPoliceReference"])
  const id = V.docId(d.id, "id")
  const action = V.oneOf(d.action, "action", ["record_checks", "request_corrections", "approve", "approve_revision", "reject_revision", "reject", "remove_unsafe", "resolve", "decline_resolution", "archive"])
  const FV = fb.FieldValue()
  if (action === "record_checks") {
    const pre = await col(POI.submissions).doc(id).get(); if (!pre.exists) throw notFound()
    const c = V.object(d.checks, "checks"); V.onlyKeys(c, CHECKS, "checks")
    const checks = {}; for (const k of Object.keys(c)) { if (typeof c[k] !== "boolean") throw V.bad(`${k} must be true or false`); checks[k] = c[k] }
    const notes = d.notes === undefined ? undefined : V.str(d.notes, "notes", { min: 0, max: 2000 })
    const ref = col(POI.moderation).doc(id)
    await fb.db().runTransaction(async (tx) => {
      const s = await tx.get(ref), prev = s.exists ? s.data() : {}
      tx.set(ref, { checks: { ...(prev.checks || {}), ...checks }, notes: notes === undefined ? prev.notes || "" : notes, updatedBy: admin.uid, updatedAt: FV.serverTimestamp() })
      writeAudit(tx, { action: "poi.record_checks", actorUid: admin.uid, details: { submissionId: id, checks: Object.keys(checks) } })
    })
    return { id, recorded: true }
  }
  if (action === "approve") return approve(admin, id, d, { revision: false })
  if (action === "approve_revision") return approve(admin, id, d, { revision: true })
  if (action === "reject_revision") {
    return fb.db().runTransaction(async (tx) => {
      const snap = await tx.get(col(POI.submissions).doc(id)); if (!snap.exists) throw notFound()
      const s = snap.data(); if (s.status !== S.published || !s.pendingRevision) return { id, status: s.status, changed: false }
      tx.update(col(POI.submissions).doc(id), { pendingRevision: null, correction: { message: V.optStr(d.message, "message", { max: 1000 }) || "Your requested change was not approved.", requestedAt: FV.serverTimestamp() }, updatedAt: FV.serverTimestamp() })
      writeAudit(tx, { action: "poi.reject_revision", actorUid: admin.uid, details: { submissionId: id } })
      return { id, status: s.status, changed: true }
    })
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

module.exports = { poiSubmitReport, poiUpdateReport, poiMyReportAction, poiSubmitSafetyReport, poiRequestRemoval, poiAdminReview, poiAdminHandleRemoval, poiAdminRemoveWanted, poiAdminSetConfig, submissionId, removePublic, settings }
