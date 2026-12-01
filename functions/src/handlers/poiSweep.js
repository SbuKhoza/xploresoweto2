"use strict"
// Scheduled housekeeping (every 6 hours). Everything is bounded per run, resumable and idempotent; one failing stage never stops the others.
//   * published notices past expiresAt -> expired, public copy deleted in the same transaction, photographs deleted (retry-queued on failure)
//   * wanted notices past expiresAt -> listable=false (taking down is the only change this code ever makes to a wanted notice)
//   * retry queue: Storage deletions that failed earlier (poi-moderation/{id}.pendingDeletes) are retried
//   * Storage scans, paginated with a persisted page token so every run advances and a large bucket is covered over several runs:
//       poi-pending/   abandoned uploads older than 24 h
//       poi-review/    files no submission references (crashed or rejected operations, rejected revisions) after a grace period
//       poi-published/ files no public notice references (failed publication, failed removal) after a grace period
//   * images of closed reports older than 90 days -> deleted (cursor-based: already-cleaned records never block later ones)
//   * safety reports (180 d), removal requests (365 d), counters and operation claims -> deleted at expireAt
const fb = require("../lib/firebase")
const clock = require("../lib/clock")
const { POI, PATHS, LIMITS, FINAL_STATUSES } = require("../poi/constants")
const crypto = require("node:crypto")
const environment = require("../lib/environment")
const { verifyOidc } = require("../lib/oidc")
const { expireNotice, purge, tryDelete, ms } = require("./poi")

const BATCH = LIMITS.SWEEP_PAGE_SIZE
const STATE = "sweep_state", LEASE = "sweep_lease"

async function createdMs(f) {
  let m = f.metadata
  if (!m || !m.timeCreated) { try { [m] = await f.getMetadata() } catch { return null } }
  const t = Date.parse(m && m.timeCreated)
  return Number.isFinite(t) ? t : null
}

async function runSweep() {
  const t0 = Date.now(), over = () => Date.now() - t0 > LIMITS.SWEEP_BUDGET_MS
  const now = clock.now().getTime(), db = fb.db(), bucket = fb.bucket(), FV = fb.FieldValue(), Ts = fb.Timestamp()
  const out = { expired: 0, wantedExpired: 0, uploadsDeleted: 0, orphansDeleted: 0, deletionsRetried: 0, deletionsStillPending: 0, imagesPurged: 0, retentionDeleted: 0, tokensCleared: 0, stageErrors: 0, scanned: 0 }
  const stateRef = db.collection(POI.limits).doc(STATE)
  const st = (await stateRef.get()).data() || {}
  const next = { ...st, purge: { ...(st.purge || {}) } }
  const stage = async (fn) => { if (over()) return; try { await fn() } catch { out.stageErrors++ } }

  await stage(async () => { // 1. expiry (also enforced server-side by Firestore/Storage rules; this removes the data)
    const live = await db.collection(POI.pub).where("status", "==", "published").limit(500).get()
    for (const doc of live.docs) { if (over()) break; try { if (await expireNotice(doc.id, now)) out.expired++ } catch { out.stageErrors++ } }
  })
  await stage(async () => {
    const wanted = await db.collection(POI.wanted).where("listable", "==", true).limit(500).get()
    for (const doc of wanted.docs) { const exp = ms(doc.data().expiresAt); if (exp !== null && exp > now) continue; await doc.ref.update({ listable: false, status: "expired" }); out.wantedExpired++ }
  })
  await stage(async () => { // 2. retry queue
    const q = await db.collection(POI.moderation).where("deletePending", "==", true).limit(LIMITS.SWEEP_RETRY_BATCH).get()
    for (const doc of q.docs) {
      const paths = doc.data().pendingDeletes || [], left = []
      for (const p of paths) if (!(await tryDelete(bucket, p))) left.push(p)
      out.deletionsRetried += paths.length - left.length; out.deletionsStillPending += left.length
      await db.runTransaction(async (tx) => { // re-read: new entries queued meanwhile are kept
        const cur = await tx.get(doc.ref); if (!cur.exists) return
        const rest = (cur.data().pendingDeletes || []).filter((p) => !paths.includes(p) || left.includes(p))
        tx.update(doc.ref, { pendingDeletes: rest, deletePending: rest.length > 0 })
      })
    }
  })

  // 3. paginated Storage scans: one bounded slice per prefix per run, resumed from the stored page token
  const scan = async (prefix, key, handle) => {
    let token = st[key] || undefined
    try {
      for (let page = 0; page < LIMITS.SWEEP_MAX_PAGES && !over(); page++) {
        const [files, nextQuery] = await bucket.getFiles({ prefix, maxResults: BATCH, pageToken: token, autoPaginate: false })
        for (const f of files) { out.scanned++; try { await handle(f) } catch { out.stageErrors++ } }
        token = nextQuery && nextQuery.pageToken ? nextQuery.pageToken : undefined
        next[key] = token || null
        if (!token) break // reached the end: the next run starts again from the beginning
      }
    } catch { out.stageErrors++; next[key] = st[key] || null } // a listing failure keeps the old position and the run carries on
  }
  const grace = LIMITS.ORPHAN_GRACE_MINUTES * 60000
  await stage(() => scan(`${PATHS.pending}/`, "pendingToken", async (f) => {
    const t = await createdMs(f)
    if (t !== null && now - t > LIMITS.PENDING_UPLOAD_TTL_HOURS * 3600000 && (await tryDelete(bucket, f.name))) out.uploadsDeleted++
  }))
  const refs = new Map() // submission id -> set of referenced paths (one read per id per run)
  const subRefs = async (id) => {
    if (!refs.has(id)) { const s = await db.collection(POI.submissions).doc(id).get(); const d = s.exists ? s.data() : {}; refs.set(id, new Set([...(d.imagePaths || []), ...((d.pendingRevision && d.pendingRevision.imagePaths) || [])])) }
    return refs.get(id)
  }
  const pubRefs = new Map()
  const livePaths = async (id) => {
    if (!pubRefs.has(id)) { const s = await db.collection(POI.pub).doc(id).get(); pubRefs.set(id, new Set(s.exists ? s.data().imagePaths || [] : [])) }
    return pubRefs.get(id)
  }
  await stage(() => scan(`${PATHS.review}/`, "reviewToken", async (f) => {
    const id = f.name.split("/")[1], t = await createdMs(f)
    if (!id || t === null || now - t < grace) return // an operation in flight is never touched
    if (!(await subRefs(id)).has(f.name) && (await tryDelete(bucket, f.name))) out.orphansDeleted++
  }))
  await stage(() => scan(`${PATHS.published}/`, "publishedToken", async (f) => {
    const id = f.name.split("/")[1]
    if (!id) return
    if ((await livePaths(id)).has(f.name)) { // referenced by the live notice: it must never carry a bearer download token (token URLs ignore Storage rules)
      if (f.metadata && f.metadata.metadata && f.metadata.metadata.firebaseStorageDownloadTokens) { await bucket.file(f.name).setMetadata({ metadata: { firebaseStorageDownloadTokens: null } }); out.tokensCleared++ }
      return
    }
    const t = await createdMs(f)
    if (t === null || now - t < grace) return
    if (await tryDelete(bucket, f.name)) out.orphansDeleted++
  }))

  await stage(async () => { // 4. closed-report image retention, walking forward with a cursor so cleaned records are never revisited within a cycle
    const cutoff = Ts.fromMillis(now - LIMITS.FINAL_IMAGE_RETENTION_DAYS * 86400000)
    for (const status of FINAL_STATUSES) {
      if (over()) break
      const after = Number(next.purge[status] || 0)
      const q = await db.collection(POI.submissions).where("status", "==", status).where("statusChangedAt", ">", Ts.fromMillis(after)).where("statusChangedAt", "<", cutoff).orderBy("statusChangedAt").limit(BATCH).get()
      let last = after
      for (const doc of q.docs) {
        last = ms(doc.data().statusChangedAt) || last
        const paths = doc.data().imagePaths || []
        if (!paths.length) continue
        await purge(doc.id, paths) // anything that could not be deleted is queued for retry (and the orphan scan catches the rest)
        await doc.ref.update({ imagePaths: [], imagesPurgedAt: FV.serverTimestamp() }); out.imagesPurged++
      }
      next.purge[status] = q.docs.length < BATCH ? 0 : last // a short page means the end: start over next run
    }
  })
  await stage(async () => {
    for (const c of [POI.safety, POI.removal, POI.limits]) {
      const q = await db.collection(c).where("expireAt", "<", Ts.fromMillis(now)).limit(BATCH).get()
      for (const doc of q.docs) { if (c === POI.limits && (doc.id === STATE || doc.id === LEASE)) continue; await doc.ref.delete(); out.retentionDeleted++ }
    }
  })
  try { await stateRef.set({ ...next, updatedAt: FV.serverTimestamp(), expireAt: Ts.fromMillis(now + 30 * 86400000) }) } catch { out.stageErrors++ }
  return out
}

// ---- execution lease: at most one sweep runs at a time, across instances, retries and manual triggers. Durable (Firestore), self-expiring, owner-checked.
const LEASE_MS = (LIMITS.SWEEP_BUDGET_MS + 120000) // longer than the work budget, so a live run never loses its lease; a crashed run frees it on its own
async function acquireLease(nowMs = clock.now().getTime()) {
  const ref = fb.db().collection(POI.limits).doc(LEASE), owner = crypto.randomBytes(12).toString("hex"), Ts = fb.Timestamp()
  const got = await fb.db().runTransaction(async (tx) => {
    const s = await tx.get(ref)
    if (s.exists && ms(s.data().until) > nowMs) return false
    tx.set(ref, { owner, startedAt: Ts.fromMillis(nowMs), until: Ts.fromMillis(nowMs + LEASE_MS), expireAt: Ts.fromMillis(nowMs + LEASE_MS + 86400000) })
    return true
  })
  return got ? { ref, owner } : null
}
async function releaseLease(lease) { // only the owner releases: a run that outlived its lease must not free a successor's
  try { await fb.db().runTransaction(async (tx) => { const s = await tx.get(lease.ref); if (s.exists && s.data().owner === lease.owner) tx.delete(lease.ref) }) } catch { /* expires on its own */ }
}
async function runLeasedSweep(work = runSweep) {
  const lease = await acquireLease()
  if (!lease) return { skipped: "already-running" }
  try { return await work() } finally { await releaseLease(lease) }
}

// ---- the private HTTP entry point (Cloud Scheduler -> OIDC -> Cloud Run IAM -> here). POST only; the caller's identity is verified again in code.
const schedulerAccount = (env = process.env) => `poi-scheduler@${environment.projectIndicators(env)[0] || ""}.iam.gserviceaccount.com`
async function poiSweepHandler(req, res, { verify = verifyOidc, env = process.env, run = () => runLeasedSweep() } = {}) {
  res.set("Cache-Control", "no-store")
  if (req.method !== "POST") { res.set("Allow", "POST"); return res.status(405).json({ error: "method-not-allowed" }) }
  try { await verify(req.get("authorization"), { email: schedulerAccount(env), audienceOrigin: `https://${req.get("host")}` }) } catch { return res.status(403).json({ error: "forbidden" }) }
  try { return res.status(200).json(await run()) } catch { return res.status(500).json({ error: "sweep-failed" }) } // details stay in the logs, never in the response
}
module.exports = { runSweep, runLeasedSweep, acquireLease, releaseLease, poiSweepHandler, schedulerAccount, LEASE_MS }
