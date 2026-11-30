"use strict"
// Regression tests for the reliability/safeguarding correction: concurrent submissions and updates, image ownership, version-bound moderation,
// safe publication and removal, expiry, paginated/interrupted cleanup, and rate limits ahead of Storage work. Synthetic data only.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const zlib = require("node:zlib")
const { req, rejects, T0, Ts } = require("./helpers")
const { makeJpeg, makePng, makeWebp, report, poiEnv, autoBind, seg } = require("./poi_helpers")
const poi = require("../src/handlers/poi")
const { runSweep } = require("../src/handlers/poiSweep")
const { sanitizeImage, crc32 } = require("../src/poi/image")
const { STATUS: S, POI, LIMITS } = require("../src/poi/constants")
const rawReview = poi.poiAdminReview
autoBind(poi)

const checksOk = { contentReviewed: true, photosReviewed: true, safeguardingReviewed: true }
const files = (env, prefix) => [...env.bucket.files].filter((p) => p.startsWith(prefix)).sort()
const sub = (env, id) => env.get(`poi-submissions/${id}`)
const record = (sa, id, o = {}) => poi.poiAdminReview(sa({ id, action: "record_checks", checks: checksOk, ...o }))
async function published(o) {
  const ctx = poiEnv(o), r = await ctx.env.submit(poi)
  await record(ctx.sa, r.id); await poi.poiAdminReview(ctx.sa({ id: r.id, action: "approve" }))
  return { ...ctx, id: r.id }
}
const settle = (ps) => Promise.allSettled(ps)
const codeOf = (x) => x.reason && x.reason.code

// ============================================================ 1. concurrent submissions and image ownership
test("two concurrent submissions of the same request: one report, one set of photographs, nothing deleted from the winner", async () => {
  const { env } = poiEnv(); env.upload("alice", "request-0001", "photo_one.jpg")
  const run = () => poi.poiSubmitReport(req("alice", { requestId: "request-0001", payload: report() }))
  const res = await settle([run(), run(), run()])
  assert.ok(res.filter((x) => x.status === "fulfilled" && !x.value.duplicate).length === 1, "exactly one creates the report")
  for (const x of res.filter((y) => y.status === "rejected")) assert.equal(codeOf(x), "aborted")
  assert.equal(env.list(POI.submissions).length, 1)
  const s = env.list(POI.submissions)[0]
  assert.deepEqual(files(env, "poi-review/"), [...s.imagePaths].sort(), "the stored photographs are exactly those the report references")
  const again = await run(); assert.equal(again.duplicate, true)
  assert.ok(env.bucket.files.has(s.imagePaths[0]), "a retry never removes the existing photographs")
})
test("a request that loses the race at commit removes ONLY its own folder, never the winner's photographs", async () => {
  const { env } = poiEnv(); env.upload("alice", "request-0001", "photo_one.jpg")
  const payload = report(), id = poi.submissionId("alice", "request-0001")
  let release; const gate = new Promise((r) => { release = r }); let first = true
  env.bucket.hooks.save = async () => { if (first) { first = false; await gate } } // request A pauses while saving its review copy
  const a = poi.poiSubmitReport(req("alice", { requestId: "request-0001", payload })).catch((e) => e)
  while (first) await new Promise((r) => setImmediate(r))
  env.db.store.delete(`poi-limits/op_${id}`) // simulate the claim of A expiring (a stalled instance), so request B is allowed to run
  env.bucket.hooks.save = null
  const b = await poi.poiSubmitReport(req("alice", { requestId: "request-0001", payload }))
  assert.equal(b.duplicate, false)
  const winner = sub(env, id).imagePaths
  release(); const ra = await a
  assert.equal(ra.duplicate, true, "A finds B's committed report and reports a duplicate")
  assert.deepEqual(sub(env, id).imagePaths, winner); assert.deepEqual(files(env, "poi-review/"), [...winner].sort(), "A's own copy is gone, B's is intact")
})
test("a failed submission leaves no review image behind, and its pending upload stays so it can be retried", async () => {
  const { env } = poiEnv(); env.upload("alice", "request-0001", "photo_one.jpg")
  env.bucket.failNext("save", () => true, 1)
  await assert.rejects(poi.poiSubmitReport(req("alice", { requestId: "request-0001", payload: report() })))
  assert.deepEqual(files(env, "poi-review/"), []); assert.ok(env.bucket.files.has("poi-pending/alice/request-0001/photo_one.jpg"))
  assert.equal((await poi.poiSubmitReport(req("alice", { requestId: "request-0001", payload: report() }))).duplicate, false, "the retry succeeds")
})
test("concurrent updates of one report: one applies, the other is refused, and the applied update keeps its photographs", async () => {
  const { env, sa } = poiEnv(); const r = await env.submit(poi), id = r.id
  await poi.poiAdminReview(sa({ id, action: "request_corrections", message: "Please add the area." }))
  env.upload("alice", "upload-0001", "photo_two.jpg"); env.upload("alice", "upload-0002", "photo_three.jpg")
  const upd = (uploadId, name, file) => poi.poiUpdateReport(req("alice", { id, uploadId, payload: report({ person: { fullName: name }, imageFiles: [file] }) }))
  const res = await settle([upd("upload-0001", "First Edit", "photo_two.jpg"), upd("upload-0002", "Second Edit", "photo_three.jpg")])
  assert.equal(res.filter((x) => x.status === "fulfilled").length, 1)
  assert.ok(["aborted"].includes(codeOf(res.find((x) => x.status === "rejected"))))
  const s = sub(env, id)
  assert.equal(s.version, 2); assert.deepEqual(files(env, "poi-review/"), [...s.imagePaths].sort(), "only the applied update's photographs remain")
})
test("an update built from an old version loses to a change made in between, and removes only its own photographs", async () => {
  const { env, sa } = poiEnv(); const r = await env.submit(poi), id = r.id
  await poi.poiAdminReview(sa({ id, action: "request_corrections", message: "Please add the area." }))
  const keep = sub(env, id).imagePaths; env.upload("alice", "upload-0005", "photo_slow.jpg")
  let release; const gate = new Promise((x) => { release = x }); let paused = false
  env.bucket.hooks.save = async () => { paused = true; await gate }
  const slow = poi.poiUpdateReport(req("alice", { id, uploadId: "upload-0005", payload: report({ person: { fullName: "Slow Edit" }, imageFiles: ["photo_slow.jpg"] }), keepImages: keep })).catch((e) => e)
  while (!paused) await new Promise((x) => setImmediate(x))
  env.bucket.hooks.save = null
  await poi.poiUpdateReport(req("alice", { id, payload: report({ person: { fullName: "Fast Edit" }, imageFiles: [] }), keepImages: keep })) // lands first (version 2)
  release(); const out = await slow
  assert.equal(out.code, "aborted"); assert.equal(sub(env, id).person.fullName, "Fast Edit"); assert.equal(sub(env, id).version, 2)
  assert.deepEqual(files(env, "poi-review/"), [...sub(env, id).imagePaths].sort(), "the slow update's own copy was removed; the report's photographs are intact")
})

// ============================================================ 2. version-bound moderation
test("approval needs the exact version the moderator reviewed; stale and unbound requests are refused", async () => {
  const { env, sa } = poiEnv(); const r = await env.submit(poi), id = r.id
  await record(sa, id)
  await rejects(rawReview(sa({ id, action: "approve" })), "invalid-argument") // no expectedVersion at all
  await rejects(rawReview(sa({ id, action: "approve", expectedVersion: 7 })), "failed-precondition", "stale-review")
  await rejects(rawReview(sa({ id, action: "approve", expectedVersion: 1, expectedRevisionId: "abcdefgh12345678" })), "failed-precondition", "stale-review")
  assert.equal((await rawReview(sa({ id, action: "approve", expectedVersion: 1 }))).status, S.published)
})
test("editing a report invalidates every earlier check, and the same checks cannot approve the edited version", async () => {
  const { env, sa } = poiEnv(); const r = await env.submit(poi), id = r.id
  await poi.poiAdminReview(sa({ id, action: "request_corrections", message: "Please correct the name." }))
  await poi.poiAdminReview(sa({ id, action: "record_checks", checks: checksOk })).catch(() => {}) // allowed in any state
  await poi.poiUpdateReport(req("alice", { id, payload: report({ person: { fullName: "Corrected Name" }, imageFiles: [] }), keepImages: sub(env, id).imagePaths }))
  assert.deepEqual(env.get(`poi-moderation/${id}`).checks, {}, "the update cleared the checks")
  assert.equal(env.get(`poi-moderation/${id}`).version, 2)
  await rejects(poi.poiAdminReview(sa({ id, action: "approve" })), "failed-precondition", "checks-required")
  // checks recorded against version 1 cannot be replayed on version 2
  await rejects(rawReview(sa({ id, action: "record_checks", checks: checksOk, expectedVersion: 1 })), "failed-precondition", "stale-review")
  await record(sa, id); assert.equal((await poi.poiAdminReview(sa({ id, action: "approve" }))).status, S.published)
})
test("replacing photographs also invalidates checks (photosReviewed belongs to the photographs reviewed)", async () => {
  const { env, sa } = poiEnv(); const r = await env.submit(poi), id = r.id
  await record(sa, id)
  env.upload("alice", "upload-0009", "photo_new.jpg")
  await poi.poiAdminReview(sa({ id, action: "request_corrections", message: "Photo unclear." }))
  await poi.poiUpdateReport(req("alice", { id, uploadId: "upload-0009", payload: report({ imageFiles: ["photo_new.jpg"] }) }))
  await rejects(poi.poiAdminReview(sa({ id, action: "approve" })), "failed-precondition", "checks-required")
})
test("a change made WHILE an approval is in flight is caught inside the approval transaction; the copied photographs are removed", async () => {
  const { env, sa } = poiEnv(); const r = await env.submit(poi), id = r.id
  await record(sa, id)
  // while the approval is copying photographs, the owner changes the report (version 2): the approval must not publish the old content
  env.bucket.hooks.copy = async () => {
    env.bucket.hooks.copy = null
    await poi.poiAdminReview(sa({ id, action: "request_corrections", message: "Please re-check." }))
    await poi.poiUpdateReport(req("alice", { id, payload: report({ person: { fullName: "Edited While Approving" }, imageFiles: [] }), keepImages: sub(env, id).imagePaths }))
  }
  await rejects(rawReview(sa({ id, action: "approve", expectedVersion: 1 })), "failed-precondition")
  assert.equal(env.list(POI.pub).length, 0, "nothing was published"); assert.deepEqual(files(env, "poi-published/"), [], "no public orphan photograph")
  assert.equal(sub(env, id).status, S.pending)
})
test("a published notice's pending revision is bound to its revision id: a newer revision cannot be approved with the older one's checks", async () => {
  const { env, sa, id } = await published()
  const keep = () => sub(env, id).imagePaths
  await poi.poiUpdateReport(req("alice", { id, payload: report({ person: { fullName: "Revision One" }, imageFiles: [] }), keepImages: keep() }))
  const rev1 = sub(env, id).pendingRevision.revisionId, v1 = sub(env, id).version
  await record(sa, id)
  await poi.poiUpdateReport(req("alice", { id, payload: report({ person: { fullName: "Revision Two" }, imageFiles: [] }), keepImages: keep() }))
  assert.notEqual(sub(env, id).pendingRevision.revisionId, rev1)
  await rejects(rawReview(sa({ id, action: "approve_revision", expectedVersion: v1, expectedRevisionId: rev1 })), "failed-precondition", "stale-review")
  await rejects(rawReview(sa({ id, action: "approve_revision", expectedVersion: sub(env, id).version, expectedRevisionId: sub(env, id).pendingRevision.revisionId })), "failed-precondition", "checks-required")
  assert.equal(env.get(`poi-public/${id}`).name, "Test Person One", "the live notice never changed")
  await record(sa, id); await poi.poiAdminReview(sa({ id, action: "approve_revision" }))
  assert.equal(env.get(`poi-public/${id}`).name, "Revision Two")
})

// ============================================================ 3. safe publication and removal
test("published photographs live in an unguessable per-approval folder and carry their expiry for Storage rules", async () => {
  const { env, id } = await published()
  const pub = env.get(`poi-public/${id}`)
  assert.match(pub.imagePaths[0], /^poi-published\/s_[0-9a-f]{32}\/[0-9a-f]{32}\/[^/]+$/)
  const [m] = await env.bucket.file(pub.imagePaths[0]).getMetadata()
  assert.equal(Number(m.metadata.expiresAtMs), pub.expiresAt.toMillis(), "object expiry equals the notice expiry")
})
test("failed publication: a copy that fails part-way leaves no public photograph and no public notice", async () => {
  const { env, sa } = poiEnv(); env.upload("alice", "request-0001", "photo_one.jpg"); env.upload("alice", "request-0001", "photo_two.jpg")
  const r = await poi.poiSubmitReport(req("alice", { requestId: "request-0001", payload: report({ imageFiles: ["photo_one.jpg", "photo_two.jpg"] }) }))
  const id = r.id; await record(sa, id)
  let n = 0; env.bucket.failNext("copy", () => ++n === 2, 1)
  await assert.rejects(poi.poiAdminReview(sa({ id, action: "approve", imageIndexes: [0, 1] })))
  assert.deepEqual(files(env, "poi-published/"), []); assert.equal(env.list(POI.pub).length, 0); assert.equal(sub(env, id).status, S.pending)
  assert.equal((await poi.poiAdminReview(sa({ id, action: "approve", imageIndexes: [0, 1] }))).status, S.published, "a retry works")
})
test("failed publication whose cleanup ALSO fails is queued, and the sweep removes the artifact", async () => {
  const { env, sa } = poiEnv(); const r = await env.submit(poi), id = r.id; await record(sa, id)
  env.bucket.hooks.copy = async () => { env.bucket.hooks.copy = null; await poi.poiAdminReview(sa({ id, action: "request_corrections", message: "x y z" })) } // approval will fail its transaction
  env.bucket.failNext("delete", (p) => p.startsWith("poi-published/"), Infinity)
  await rejects(rawReview(sa({ id, action: "approve", expectedVersion: 1 })), "failed-precondition")
  assert.equal(files(env, "poi-published/").length, 1, "artifact exists because deletion failed")
  assert.equal(env.list(POI.pub).length, 0, "but no public notice points at it")
  assert.equal(env.get(`poi-moderation/${id}`).deletePending, true, "the failed delete is queued, not forgotten")
  const stuck = await runSweep(); assert.equal(stuck.deletionsStillPending, 1)
  env.bucket.failures.length = 0
  const ok = await runSweep(); assert.equal(ok.deletionsRetried, 1); assert.deepEqual(files(env, "poi-published/"), []); assert.equal(env.get(`poi-moderation/${id}`).deletePending, false)
})
test("withdrawal fails CLOSED: the public notice is gone at once even if Storage deletion fails; the photograph is retried", async () => {
  const { env, id } = await published()
  const path = env.get(`poi-public/${id}`).imagePaths[0]
  env.bucket.failNext("delete", (p) => p === path)
  const out = await poi.poiMyReportAction(req("alice", { id, action: "withdraw" }))
  assert.equal(out.status, S.withdrawn); assert.equal(env.list(POI.pub).length, 0); assert.ok(env.bucket.files.has(path), "photograph still there")
  assert.deepEqual(env.get(`poi-moderation/${id}`).pendingDeletes, [path])
  env.bucket.failures.length = 0
  const sw = await runSweep(); assert.equal(sw.deletionsRetried, 1); assert.ok(!env.bucket.files.has(path)); assert.deepEqual(env.get(`poi-moderation/${id}`).pendingDeletes, [])
})
test("safety removal and removal requests also fail closed and queue failed deletions", async () => {
  const a = await published(); const pa = a.env.get(`poi-public/${a.id}`).imagePaths[0]
  a.env.bucket.failNext("delete", (p) => p === pa)
  await poi.poiAdminReview(a.sa({ id: a.id, action: "remove_unsafe" }))
  assert.equal(a.env.list(POI.pub).length, 0); assert.ok(a.env.bucket.files.has(pa)); assert.equal(a.env.get(`poi-moderation/${a.id}`).deletePending, true)
  const { env, sa, id } = await published(); const path = env.get(`poi-public/${id}`).imagePaths[0]
  env.addUser("carol"); const rq = await poi.poiRequestRemoval(req("carol", { requestId: "request-rem1", noticeId: id, noticeKind: "missing", relationship: "family", reason: "privacy", details: "Please remove.", contactPhone: "0820000001" }))
  env.bucket.failNext("delete", (p) => p === path)
  await poi.poiAdminHandleRemoval(sa({ id: rq.id, outcome: "removed" }))
  assert.equal(env.list(POI.pub).length, 0); assert.ok(env.bucket.files.has(path)); assert.equal(env.get(`poi-moderation/${id}`).deletePending, true)
})
test("approval racing safety removal: the removed report is never republished", async () => {
  const { env, sa } = poiEnv(); const r = await env.submit(poi), id = r.id; await record(sa, id)
  env.bucket.hooks.copy = async () => { env.bucket.hooks.copy = null; await poi.poiAdminReview(sa({ id, action: "remove_unsafe" })) }
  await rejects(rawReview(sa({ id, action: "approve", expectedVersion: 1 })), "failed-precondition", "invalid-transition")
  assert.equal(env.list(POI.pub).length, 0); assert.deepEqual(files(env, "poi-published/"), []); assert.equal(sub(env, id).status, S.rejected)
})
test("a rejected revision's new photographs are deleted, the live ones are kept", async () => {
  const { env, sa, id } = await published(); env.upload("alice", "upload-0003", "photo_rev.jpg")
  const live = sub(env, id).imagePaths
  await poi.poiUpdateReport(req("alice", { id, uploadId: "upload-0003", payload: report({ imageFiles: ["photo_rev.jpg"] }), keepImages: live }))
  const revImgs = sub(env, id).pendingRevision.imagePaths.filter((p) => !live.includes(p)); assert.equal(revImgs.length, 1); assert.ok(env.bucket.files.has(revImgs[0]))
  await poi.poiAdminReview(sa({ id, action: "reject_revision", message: "Photo not suitable." }))
  assert.ok(!env.bucket.files.has(revImgs[0])); for (const p of live) assert.ok(env.bucket.files.has(p))
})
test("approving a revision removes the photographs it replaced (public and review)", async () => {
  const { env, sa, id } = await published(); env.upload("alice", "upload-0004", "photo_rev.jpg")
  const oldPub = env.get(`poi-public/${id}`).imagePaths[0], oldReview = sub(env, id).imagePaths[0]
  await poi.poiUpdateReport(req("alice", { id, uploadId: "upload-0004", payload: report({ imageFiles: ["photo_rev.jpg"] }) }))
  await record(sa, id); await poi.poiAdminReview(sa({ id, action: "approve_revision" }))
  assert.ok(!env.bucket.files.has(oldPub) && !env.bucket.files.has(oldReview)); assert.notEqual(env.get(`poi-public/${id}`).imagePaths[0], oldPub)
})

// ============================================================ 4. expiry and scheduled cleanup
test("expiry is decided inside a transaction against the CURRENT notice: a notice renewed a moment ago is not expired", async () => {
  const { env, id } = await published()
  env.time.now = T0 + 31 * 86400000
  const pub = env.get(`poi-public/${id}`)
  env.seed(`poi-public/${id}`, { ...pub, expiresAt: new Ts(env.time.now + 5 * 86400000) }) // renewed
  assert.equal(await poi.expireNotice(id, env.time.now), false); assert.equal(env.list(POI.pub).length, 1)
  env.seed(`poi-public/${id}`, { ...pub, expiresAt: new Ts(env.time.now - 1) })
  assert.equal(await poi.expireNotice(id, env.time.now), true); assert.equal(env.list(POI.pub).length, 0); assert.equal(sub(env, id).status, S.expired); assert.ok(!env.bucket.files.has(pub.imagePaths[0]))
  assert.equal(await poi.expireNotice(id, env.time.now), false, "idempotent")
})
test("a notice with no usable expiry is taken down (fail safe), and expiry with a failing photograph delete is queued", async () => {
  const { env, id } = await published(); const pub = env.get(`poi-public/${id}`)
  const { expiresAt, ...noExp } = pub; env.seed(`poi-public/${id}`, noExp)
  env.bucket.failNext("delete", (p) => p === pub.imagePaths[0])
  const out = await runSweep(); assert.equal(out.expired, 1); assert.equal(env.list(POI.pub).length, 0); assert.equal(env.get(`poi-moderation/${id}`).deletePending, true)
})
test("scheduled cleanup removes review images no report references, rejected-revision leftovers and failed-publication artifacts, but never recent or referenced files", async () => {
  const { env, id } = await published(); const s = sub(env, id), pub = env.get(`poi-public/${id}`)
  const old = (p) => { env.bucket.put(p, makeJpeg()); env.bucket.age(p, 3 * 3600000) }
  old("poi-review/s_gone/op1/a.jpg"); old(`poi-review/${id}/opX/leftover.jpg`); old(`poi-published/${id}/opY/artifact.jpg`)
  env.bucket.put(`poi-review/${id}/opZ/recent.jpg`, makeJpeg()) // in flight: younger than the grace period
  const out = await runSweep()
  assert.equal(out.orphansDeleted, 3)
  assert.ok(env.bucket.files.has(`poi-review/${id}/opZ/recent.jpg`)); assert.ok(env.bucket.files.has(s.imagePaths[0])); assert.ok(env.bucket.files.has(pub.imagePaths[0]))
  assert.ok(!env.bucket.files.has("poi-review/s_gone/op1/a.jpg") && !env.bucket.files.has(`poi-published/${id}/opY/artifact.jpg`))
})
test("cleanup is paginated and resumable: each run is bounded, the position is stored, and later runs finish the work", async () => {
  const { env } = poiEnv(); const per = LIMITS.SWEEP_PAGE_SIZE * LIMITS.SWEEP_MAX_PAGES
  for (let i = 0; i < per + 120; i++) { const p = `poi-pending/u/up/${String(i).padStart(5, "0")}.jpg`; env.bucket.put(p, null); env.bucket.age(p, 30 * 3600000) }
  const first = await runSweep(); assert.equal(first.uploadsDeleted, per, "bounded per run")
  assert.ok(env.get("poi-limits/sweep_state").pendingToken, "position stored")
  const second = await runSweep(); assert.equal(second.uploadsDeleted, 120); assert.deepEqual(files(env, "poi-pending/"), [])
  assert.equal(env.get("poi-limits/sweep_state").pendingToken, null, "reached the end; next run starts over")
})
test("interrupted cleanup: a failing delete, a missing file and a failing listing do not stop the run or lose progress", async () => {
  const { env } = poiEnv()
  for (const n of ["a", "b", "c", "d"]) { const p = `poi-pending/u/up/${n}.jpg`; env.bucket.put(p, null); env.bucket.age(p, 30 * 3600000) }
  env.bucket.failNext("delete", (p) => p.endsWith("b.jpg"))
  env.bucket.failNext("list", (p) => p.startsWith("poi-review/")) // a temporary listing failure on another prefix
  const real = env.bucket.file.bind(env.bucket)
  env.bucket.file = (p) => { const f = real(p); if (p.endsWith("c.jpg")) { const del = f.delete; f.delete = async () => { env.bucket.files.delete(p); return del.call(f) } } return f } // c vanishes between listing and delete
  const out = await runSweep()
  assert.equal(out.stageErrors >= 1, true); assert.ok(env.bucket.files.has("poi-pending/u/up/b.jpg"), "the failing file is left for the next run")
  assert.ok(!env.bucket.files.has("poi-pending/u/up/a.jpg") && !env.bucket.files.has("poi-pending/u/up/d.jpg") && !env.bucket.files.has("poi-pending/u/up/c.jpg"))
  env.bucket.failures.length = 0; const next = await runSweep(); assert.ok(!env.bucket.files.has("poi-pending/u/up/b.jpg"))
})
test("closed reports whose images are already cleaned never block later batches", async () => {
  const { env } = poiEnv(); const cutoff = T0 - (LIMITS.FINAL_IMAGE_RETENTION_DAYS + 5) * 86400000
  for (let i = 0; i < LIMITS.SWEEP_PAGE_SIZE + 30; i++) env.seed(`poi-submissions/done${i}`, { ownerUid: "x", status: S.withdrawn, imagePaths: [], statusChangedAt: new Ts(cutoff + i) })
  const p = "poi-review/late/op/a.jpg"; env.bucket.put(p, makeJpeg())
  env.seed("poi-submissions/late", { ownerUid: "x", status: S.withdrawn, imagePaths: [p], statusChangedAt: new Ts(cutoff + 100000) })
  const a = await runSweep(); assert.equal(a.imagesPurged, 0, "first page holds only already-cleaned records")
  const b = await runSweep(); assert.equal(b.imagesPurged, 1); assert.deepEqual(env.get("poi-submissions/late").imagePaths, []); assert.ok(!env.bucket.files.has(p))
})
test("a purge whose Storage delete fails still clears the record's paths and queues the file for retry", async () => {
  const { env } = poiEnv(); const cutoff = T0 - 100 * 86400000, p = "poi-review/z/op/a.jpg"
  env.bucket.put(p, makeJpeg()); env.seed("poi-submissions/z", { ownerUid: "x", status: S.rejected, imagePaths: [p], statusChangedAt: new Ts(cutoff) })
  env.bucket.failNext("delete", () => true, 1)
  const out = await runSweep(); assert.equal(out.imagesPurged, 1); assert.deepEqual(env.get("poi-moderation/z").pendingDeletes, [p])
  await runSweep(); assert.ok(!env.bucket.files.has(p))
})

// ============================================================ 5. resource protection: limits are checked before Storage work
const storageOps = (env) => env.bucket.ops.length
test("rejected requests cost no Storage work: daily limit, open-report limit, duplicate report, claim in progress", async () => {
  const { env } = poiEnv()
  for (let i = 1; i <= 3; i++) await env.submit(poi, "alice", `request-000${i}`, { person: { fullName: `Person Number${i}` } })
  const before = storageOps(env)
  env.upload("alice", "request-0004", "photo_one.jpg"); const mark = storageOps(env)
  await rejects(poi.poiSubmitReport(req("alice", { requestId: "request-0004", payload: report({ person: { fullName: "Person Four" } }) })), "resource-exhausted")
  assert.equal(storageOps(env), mark, "no download, save, copy or delete for a request the limits already refuse"); void before
  const { env: e2 } = poiEnv(); await e2.submit(poi, "alice", "request-0001")
  e2.upload("alice", "request-0002", "photo_one.jpg"); const m2 = storageOps(e2)
  await rejects(poi.poiSubmitReport(req("alice", { requestId: "request-0002", payload: report() })), "already-exists")
  assert.equal(storageOps(e2), m2, "duplicate report refused before any Storage read")
  const m3 = storageOps(e2); assert.equal((await poi.poiSubmitReport(req("alice", { requestId: "request-0001", payload: report() }))).duplicate, true); assert.equal(storageOps(e2), m3, "an exact retry does nothing in Storage")
  const { env: e3 } = poiEnv(); e3.upload("alice", "request-0001", "photo_one.jpg")
  e3.seed(`poi-limits/op_${poi.submissionId("alice", "request-0001")}`, { until: new Ts(T0 + 60000) }); const m4 = storageOps(e3)
  await rejects(poi.poiSubmitReport(req("alice", { requestId: "request-0001", payload: report() })), "aborted"); assert.equal(storageOps(e3), m4)
})
test("a user cannot start unlimited image processing: invalid uploads are capped per day, with no Storage work once capped", async () => {
  const { env } = poiEnv()
  for (let i = 0; i < LIMITS.MAX_IMAGE_PROCESSINGS_PER_DAY; i++) {
    const rid = `request-${String(i).padStart(4, "0")}`; env.bucket.put(`poi-pending/alice/${rid}/photo_one.jpg`, Buffer.from("this is not an image at all, just text"))
    await assert.rejects(poi.poiSubmitReport(req("alice", { requestId: rid, payload: report() })), /not-an-image/)
  }
  env.bucket.put("poi-pending/alice/request-9999/photo_one.jpg", Buffer.from("x".repeat(40))); const m = storageOps(env)
  await rejects(poi.poiSubmitReport(req("alice", { requestId: "request-9999", payload: report() })), "resource-exhausted", "daily-limit")
  assert.equal(storageOps(env), m); assert.deepEqual(files(env, "poi-review/"), [])
})

// ============================================================ 6. image structure checks
const png = (o) => makePng(o)
function pngWith({ w = 100, h = 100, depth = 8, ct = 2, idat, extra = [], interlace = 0 } = {}) {
  const chunk = (t, b) => { const l = Buffer.alloc(4); l.writeUInt32BE(b.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([Buffer.from(t, "latin1"), b]))); return Buffer.concat([l, Buffer.from(t, "latin1"), b, c]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = depth; ihdr[9] = ct; ihdr[12] = interlace
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), ...extra.map(([t, b]) => chunk(t, b)), chunk("IDAT", idat || zlib.deflateSync(Buffer.alloc((w * 3 + 1) * h))), chunk("IEND", Buffer.alloc(0))])
}
const code = (buf) => { try { sanitizeImage(buf); return "ok" } catch (e) { return e.code } }
test("PNG: dimensions that cannot match the data, impossible headers and odd structure are refused", () => {
  assert.equal(code(pngWith({ w: 100, h: 100 })), "ok")
  assert.equal(code(pngWith({ w: 6000, h: 6000, idat: zlib.deflateSync(Buffer.alloc(2000)) })), "corrupt-image", "36 megapixels declared, a few bytes of data")
  assert.equal(code(pngWith({ w: 20000, h: 20000, idat: zlib.deflateSync(Buffer.alloc(100)) })), "image-too-large")
  assert.equal(code(pngWith({ ct: 5 })), "corrupt-image"); assert.equal(code(pngWith({ ct: 2, depth: 4 })), "corrupt-image"); assert.equal(code(pngWith({ ct: 3 })), "corrupt-image", "palette image without PLTE")
  assert.equal(code(pngWith({ idat: Buffer.from("not a zlib stream at all") })), "corrupt-image")
  assert.equal(code(pngWith({ extra: [["PLTE", Buffer.alloc(4)]] })), "corrupt-image", "palette length must be a multiple of 3")
  assert.equal(code(pngWith({ interlace: 2 })), "corrupt-image")
  const many = pngWith({ extra: Array.from({ length: LIMITS.MAX_IMAGE_CHUNKS + 5 }, () => ["tEXt", Buffer.from("a\0b")]) }); assert.ok(many.length < LIMITS.MAX_IMAGE_BYTES); assert.equal(code(many), "corrupt-image", "a flood of tiny chunks is refused")
})
test("JPEG: duplicate or unsupported frame headers, bad component data, no image data and implausible dimensions are refused", () => {
  const ok = makeJpeg({ metadata: false, trailing: false }); assert.equal(code(ok), "ok")
  const sofAt = ok.indexOf(Buffer.from([0xff, 0xc0]))
  const patch = (fn) => { const b = Buffer.from(ok); fn(b); return b }
  assert.equal(code(patch((b) => { b[sofAt + 1] = 0xc3 })), "corrupt-image", "lossless JPEG is not accepted")
  assert.equal(code(patch((b) => { b[sofAt + 4] = 0 })), "corrupt-image", "precision")
  assert.equal(code(patch((b) => { b[sofAt + 9] = 7 })), "corrupt-image", "component count")
  assert.equal(code(patch((b) => { b[sofAt + 11] = 0 })), "corrupt-image", "sampling factors")
  const sof = ok.subarray(sofAt, sofAt + 2 + 17); const dup = Buffer.concat([ok.subarray(0, sofAt), sof, ok.subarray(sofAt)]); assert.equal(code(dup), "corrupt-image", "two frame headers")
  const big = patch((b) => { b.writeUInt16BE(7000, sofAt + 5); b.writeUInt16BE(7000, sofAt + 7) }); assert.equal(code(big), "corrupt-image", "49 MP declared with a few hundred bytes of data")
  const noData = Buffer.concat([ok.subarray(0, ok.indexOf(Buffer.from([0xff, 0xda])) + 2 + 12), Buffer.from([0xff, 0xd9])]); assert.equal(code(noData), "corrupt-image", "scan without entropy-coded data")
  const flood = Buffer.concat([Buffer.from([0xff, 0xd8]), ...Array.from({ length: LIMITS.MAX_IMAGE_CHUNKS + 5 }, () => seg(0xfe, Buffer.from("x"))), ok.subarray(2)]); assert.equal(code(flood), "corrupt-image", "segment flood")
})
test("WebP: canvas that disagrees with the image, duplicate image chunks, bad bitstream headers and implausible sizes are refused", () => {
  const w = makeWebp({ metadata: false }); assert.equal(code(w), "ok")
  const chunk = (t, b) => { const hd = Buffer.alloc(8); hd.write(t, 0, "latin1"); hd.writeUInt32LE(b.length, 4); return Buffer.concat([hd, b, b.length & 1 ? Buffer.from([0]) : Buffer.alloc(0)]) }
  const riff = (...cs) => { const body = Buffer.concat([Buffer.from("WEBP"), ...cs]); const hd = Buffer.alloc(8); hd.write("RIFF", 0, "latin1"); hd.writeUInt32LE(body.length, 4); return Buffer.concat([hd, body]) }
  const vp8x = (cw, ch) => { const b = Buffer.alloc(10); b.writeUIntLE(cw - 1, 4, 3); b.writeUIntLE(ch - 1, 7, 3); return chunk("VP8X", b) }
  const vp8 = (iw, ih, len = 20) => { const b = Buffer.alloc(len); b[3] = 0x9d; b[4] = 0x01; b[5] = 0x2a; b.writeUInt16LE(iw, 6); b.writeUInt16LE(ih, 8); return chunk("VP8 ", b) }
  assert.equal(code(riff(vp8x(120, 90), vp8(120, 90))), "ok"); assert.equal(code(riff(vp8x(4000, 3000), vp8(120, 90))), "corrupt-image", "canvas mismatch")
  assert.equal(code(riff(vp8(120, 90), vp8(120, 90))), "corrupt-image", "two image chunks")
  assert.equal(code(riff(chunk("VP8 ", Buffer.from([1, 0, 0, 0x9d, 0x01, 0x2a, 120, 0, 90, 0, 0, 0])))), "corrupt-image", "inter-frame, not a still image")
  const vp8l = (v) => { const b = Buffer.alloc(8); b[0] = 0x2f; b.writeUInt32LE(((v << 29) | (89 << 14) | 119) >>> 0, 1); return chunk("VP8L", b) }
  assert.equal(code(riff(vp8l(0))), "ok"); assert.equal(code(riff(vp8l(1))), "corrupt-image", "unknown VP8L version")
  assert.equal(code(riff(vp8(7000, 7000, 20))), "corrupt-image", "49 MP declared with 20 bytes of data")
  assert.equal(code(riff(...Array.from({ length: LIMITS.MAX_IMAGE_CHUNKS + 5 }, () => chunk("JUNK", Buffer.alloc(0))), vp8(120, 90))), "corrupt-image", "chunk flood")
})
test("metadata is still stripped and valid images still pass after the stricter checks", () => {
  for (const [buf, secret] of [[makeJpeg(), "GPS-SECRET"], [png(), "PNG-AUTHOR-SECRET"], [makeWebp(), "WEBP-EXIF-GPS-SECRET"]]) { const r = sanitizeImage(buf); assert.ok(!r.data.includes(Buffer.from(secret))) }
})
