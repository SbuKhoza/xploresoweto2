"use strict"
// Scheduled housekeeping (every 6 hours). Everything is bounded per run and idempotent.
//   * published missing-person notices past expiresAt -> expired, public copy and images deleted (clients ALSO refuse to show an expired notice)
//   * wanted notices past expiresAt -> listable=false (taking down is the only change this code ever makes to a wanted notice)
//   * abandoned uploads in poi-pending/ older than 24 h -> deleted
//   * images of closed reports older than 90 days -> deleted; safety reports (180 d), removal requests (365 d) and counters -> deleted at expireAt
const fb = require("../lib/firebase")
const clock = require("../lib/clock")
const { writeAudit } = require("../lib/audit")
const { POI, PATHS, STATUS: S, LIMITS, FINAL_STATUSES } = require("../poi/constants")
const { removePublic } = require("./poi")

const BATCH = 200
const ms = (t) => (t && typeof t.toMillis === "function" ? t.toMillis() : typeof t === "number" ? t : null)

async function runSweep() {
  const now = clock.now().getTime(), db = fb.db(), bucket = fb.bucket(), FV = fb.FieldValue(), Ts = fb.Timestamp()
  const out = { expired: 0, wantedExpired: 0, uploadsDeleted: 0, imagesPurged: 0, retentionDeleted: 0 }

  const live = await db.collection(POI.pub).where("status", "==", S.published).limit(500).get()
  for (const doc of live.docs) {
    const exp = ms(doc.data().expiresAt)
    if (exp !== null && exp > now) continue // a notice WITHOUT a usable expiry is also taken down (fail safe)
    await db.runTransaction(async (tx) => {
      const ref = db.collection(POI.submissions).doc(doc.id), s = await tx.get(ref)
      if (s.exists && s.data().status === S.published) { tx.update(ref, { status: S.expired, closedReason: "expired", statusChangedAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp() }); writeAudit(tx, { action: "poi.expire", actorUid: "system", details: { submissionId: doc.id, from: S.published, to: S.expired } }) }
    })
    await removePublic(doc.id); out.expired++
  }
  const wanted = await db.collection(POI.wanted).where("listable", "==", true).limit(500).get()
  for (const doc of wanted.docs) {
    const exp = ms(doc.data().expiresAt)
    if (exp !== null && exp > now) continue
    await doc.ref.update({ listable: false, status: "expired" }); out.wantedExpired++
  }

  const [pending] = await bucket.getFiles({ prefix: `${PATHS.pending}/` })
  for (const f of pending) {
    const [m] = await f.getMetadata()
    if (now - Date.parse(m.timeCreated) > LIMITS.PENDING_UPLOAD_TTL_HOURS * 3600000) { await f.delete(); out.uploadsDeleted++ }
  }

  const cutoff = Ts.fromMillis(now - LIMITS.FINAL_IMAGE_RETENTION_DAYS * 86400000)
  for (const st of FINAL_STATUSES) {
    const q = await db.collection(POI.submissions).where("status", "==", st).where("statusChangedAt", "<", cutoff).limit(BATCH).get()
    for (const doc of q.docs) {
      const paths = doc.data().imagePaths || []
      if (!paths.length) continue
      for (const p of paths) await bucket.file(p).delete()
      await doc.ref.update({ imagePaths: [], imagesPurgedAt: FV.serverTimestamp() }); out.imagesPurged++
    }
  }
  for (const c of [POI.safety, POI.removal, POI.limits]) {
    const q = await db.collection(c).where("expireAt", "<", Ts.fromMillis(now)).limit(BATCH).get()
    for (const doc of q.docs) { await doc.ref.delete(); out.retentionDeleted++ }
  }
  return out
}
module.exports = { runSweep }
