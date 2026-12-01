"use strict"
// Public listing (server-filtered, expiry enforced at request time), photograph authorisation inputs, publication/withdrawal races, superseded revisions, tokens,
// and the safeguarding invariants that must keep holding (no wanted-notice creation path, no public comments / sightings / live location).
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { req, rejects, T0, Ts } = require("./helpers")
const { makeJpeg, report, poiEnv, autoBind, PRIVATE_MARKERS } = require("./poi_helpers")
const poi = require("../src/handlers/poi")
const { runSweep } = require("../src/handlers/poiSweep")
const { STATUS: S, POI } = require("../src/poi/constants")
autoBind(poi)
const checksOk = { contentReviewed: true, photosReviewed: true, safeguardingReviewed: true }
const record = (sa, id) => poi.poiAdminReview(sa({ id, action: "record_checks", checks: checksOk }))
const sub = (env, id) => env.get(`poi-submissions/${id}`)
async function published(o, uid, rid) {
  const ctx = poiEnv(o), r = await ctx.env.submit(poi, uid, rid)
  await record(ctx.sa, r.id); await poi.poiAdminReview(ctx.sa({ id: r.id, action: "approve" }))
  return { ...ctx, id: r.id }
}
const list = (data) => { poi._resetListCache(); return poi.poiListPublic({ data }) }
const pubDoc = (i, o = {}) => ({ status: "published", kind: "missing", name: `Person ${i}`, township: "Orlando East", publishedAt: new Ts(T0 - i * 1000), expiresAt: new Ts(T0 + 86400000), imageUrls: [], imagePaths: [], ...o })

// ------------------------------------------------------------ listing
test("listing returns only published, unexpired notices, newest first, with timestamps as plain milliseconds", async () => {
  const { env } = poiEnv()
  env.seed("poi-public/a", pubDoc(1)); env.seed("poi-public/b", pubDoc(2)); env.seed("poi-public/old", pubDoc(3, { expiresAt: new Ts(T0 - 1) }))
  env.seed("poi-public/gone", pubDoc(4, { status: "withdrawn" })); env.seed("poi-public/noexp", pubDoc(5, { expiresAt: undefined })); delete env.db.store.get("poi-public/noexp").expiresAt
  const r = await list({})
  assert.deepEqual(r.items.map((x) => x.id), ["a", "b"]); assert.equal(r.total, 2); assert.equal(r.nextCursor, null); assert.equal(typeof r.items[0].expiresAt, "number")
})
test("expiry is enforced at REQUEST time even for cached rows, with no sweep and no scheduler involved", async () => {
  const { env } = poiEnv(); env.seed("poi-public/a", pubDoc(1, { expiresAt: new Ts(T0 + 10000) }))
  assert.equal((await list({})).items.length, 1)
  env.time.now = T0 + 20000 // cache (30 s) still warm, notice expired meanwhile
  assert.equal((await poi.poiListPublic({ data: {} })).items.length, 0)
})
test("withdrawal removes the notice from the list within the cache window; a fresh instance sees it at once", async () => {
  const { env, sa, id } = await published()
  assert.equal((await list({})).items.length, 1)
  await poi.poiMyReportAction(req("alice", { id, action: "withdraw" })); assert.equal(env.list(POI.pub).length, 0)
  assert.equal((await list({})).items.length, 0, "cache cleared = a new instance")
})
test("pagination: stable cursor order, no duplicates, no gaps; the page size is capped at 50 and bad input is refused", async () => {
  const { env } = poiEnv(); for (let i = 0; i < 7; i++) env.seed(`poi-public/n${i}`, pubDoc(i, { publishedAt: new Ts(T0 - Math.floor(i / 2) * 1000) })) // ties on publishedAt
  const seen = []; let cursor = null, pages = 0; poi._resetListCache()
  do { const r = await poi.poiListPublic({ data: { limit: 3, ...(cursor ? { after: cursor } : {}) } }); seen.push(...r.items.map((x) => x.id)); cursor = r.nextCursor; pages++; assert.equal(r.total, 7) } while (cursor && pages < 5)
  assert.equal(pages, 3); assert.deepEqual([...seen].sort(), ["n0", "n1", "n2", "n3", "n4", "n5", "n6"]); assert.equal(new Set(seen).size, 7)
  for (const bad of [{ limit: 51 }, { limit: 0 }, { kind: "other" }, { after: { p: "x", id: "a" } }, { extra: 1 }, { after: { p: 1, id: "../x" } }]) await assert.rejects(poi.poiListPublic({ data: bad }), (e) => e.code === "invalid-argument", JSON.stringify(bad))
})
test("reads stay bounded: one capped query serves every caller inside the cache window; the query never exceeds the cap", async () => {
  const { env } = poiEnv(); for (let i = 0; i < 130; i++) env.seed(`poi-public/n${i}`, pubDoc(i))
  poi._resetListCache(); let reads = 0; const col = env.db.collection.bind(env.db)
  env.db.collection = (n) => { const c = col(n); const w = c.where.bind(c); c.where = (...a) => { const q = w(...a), l = q.limit.bind(q); q.limit = (n2) => { reads += Math.min(n2, 130); return l(n2) }; return q }; return c }
  for (let i = 0; i < 20; i++) await poi.poiListPublic({ data: {} })
  assert.ok(reads <= 100, `read ${reads} docs for 20 calls`); env.db.collection = col
})
test("wanted notices are listed only when listable and unexpired, and the app payload carries no private field", async () => {
  const { env } = poiEnv(); env.seed("poi-wanted-notices/w1", { listable: true, kind: "wanted", name: "Official Notice", publishedAt: new Ts(T0), expiresAt: new Ts(T0 + 1000) }); env.seed("poi-wanted-notices/w2", { listable: false, kind: "wanted", expiresAt: new Ts(T0 + 1000) }); env.seed("poi-wanted-notices/w3", { listable: true, kind: "wanted", expiresAt: new Ts(T0 - 1) })
  assert.deepEqual((await list({ kind: "wanted" })).items.map((x) => x.id), ["w1"])
  const { env: e2, id } = await published(); const r = await list({}); const json = JSON.stringify(r)
  for (const m of PRIVATE_MARKERS) assert.ok(!json.includes(m), `public list leaks ${m}`); void e2; void id
})

// ------------------------------------------------------------ photograph authorisation inputs (the Storage rule reads the current poi-public document)
test("before approval commits, no client-readable document names the photograph path; after approval exactly the public document does", async () => {
  const { env, sa } = poiEnv(); const r = await env.submit(poi), id = r.id; await record(sa, id)
  let seen = null
  env.bucket.hooks.copy = async (dest) => { env.bucket.hooks.copy = null; seen = dest; const dump = JSON.stringify([...env.db.store.entries()]); assert.ok(!dump.includes(dest), "the path exists in no document yet") }
  await poi.poiAdminReview(sa({ id, action: "approve" }))
  assert.ok(seen); assert.deepEqual(env.get(`poi-public/${id}`).imagePaths, [seen])
  const holders = [...env.db.store.entries()].filter(([, v]) => JSON.stringify(v).includes(seen)).map(([k]) => k); assert.deepEqual(holders, [`poi-public/${id}`])
})
test("a path whose approval failed or was abandoned is never listed and is removed", async () => {
  const { env, sa } = poiEnv(); const r = await env.submit(poi), id = r.id; await record(sa, id)
  env.bucket.hooks.copy = async () => { env.bucket.hooks.copy = null; await poi.poiAdminReview(sa({ id, action: "remove_unsafe" })) }
  await assert.rejects(poi.poiAdminReview(sa({ id, action: "approve" })))
  assert.equal(env.list(POI.pub).length, 0); assert.deepEqual([...env.bucket.files].filter((p) => p.startsWith("poi-published/")), [])
})
test("after withdrawal, resolution, removal and expiry the public document (the rule's only source of truth) is gone, even if photograph deletion keeps failing", async () => {
  for (const how of ["withdraw", "resolve", "remove_unsafe", "expire"]) {
    const { env, sa, id } = await published(); const path = env.get(`poi-public/${id}`).imagePaths[0]
    env.bucket.failNext("delete", (p) => p === path)
    if (how === "withdraw") await poi.poiMyReportAction(req("alice", { id, action: "withdraw" }))
    if (how === "resolve") { await poi.poiMyReportAction(req("alice", { id, action: "request_resolution" })); await poi.poiAdminReview(sa({ id, action: "resolve" })) }
    if (how === "remove_unsafe") await poi.poiAdminReview(sa({ id, action: "remove_unsafe" }))
    if (how === "expire") { env.time.now = T0 + 31 * 86400000; await runSweep() }
    assert.equal(env.get(`poi-public/${id}`), undefined, how); assert.ok(env.bucket.files.has(path), `${how}: the file still exists (delete failed) but is no longer authorised`)
    assert.equal(env.get(`poi-moderation/${id}`).deletePending, true, how)
  }
})
test("superseded photographs: approving a revision swaps the authorised paths in one transaction and deletes the old ones", async () => {
  const { env, sa, id } = await published(); env.upload("alice", "upload-0007", "photo_rev.jpg")
  const oldPaths = env.get(`poi-public/${id}`).imagePaths
  await poi.poiUpdateReport(req("alice", { id, uploadId: "upload-0007", payload: report({ imageFiles: ["photo_rev.jpg"] }) })); await record(sa, id)
  assert.deepEqual(env.get(`poi-public/${id}`).imagePaths, oldPaths, "until approval the live notice authorises only the old photographs")
  await poi.poiAdminReview(sa({ id, action: "approve_revision" }))
  const now = env.get(`poi-public/${id}`).imagePaths; assert.ok(now.every((p) => !oldPaths.includes(p))); for (const p of oldPaths) assert.ok(!env.bucket.files.has(p))
})
test("publication and withdrawal race: whatever the order, a withdrawn report is never left public", async () => {
  for (const order of ["approve-first", "withdraw-first", "interleaved"]) {
    const { env, sa } = poiEnv(); const r = await env.submit(poi), id = r.id; await record(sa, id)
    const approve = () => poi.poiAdminReview(sa({ id, action: "approve" })).catch((e) => e), withdraw = () => poi.poiMyReportAction(req("alice", { id, action: "withdraw" })).catch((e) => e)
    if (order === "approve-first") { await approve(); await withdraw() } else if (order === "withdraw-first") { await withdraw(); await approve() } else { env.bucket.hooks.copy = async () => { env.bucket.hooks.copy = null; await withdraw() }; await approve() }
    const st = sub(env, id).status
    if (st === S.withdrawn) { assert.equal(env.get(`poi-public/${id}`), undefined, order); assert.deepEqual([...env.bucket.files].filter((p) => p.startsWith("poi-published/")), [], order) }
    else assert.equal(st, S.published)
  }
})
test("approval, revision approval and scheduled expiry racing on one notice end in a consistent state", async () => {
  const { env, sa, id } = await published(); env.upload("alice", "upload-0008", "photo_rev.jpg")
  await poi.poiUpdateReport(req("alice", { id, uploadId: "upload-0008", payload: report({ imageFiles: ["photo_rev.jpg"] }) })); await record(sa, id)
  env.time.now = T0 + 31 * 86400000 // the live notice is now past expiry
  env.bucket.hooks.copy = async () => { env.bucket.hooks.copy = null; await runSweep() } // expiry runs in the middle of the revision approval
  await poi.poiAdminReview(sa({ id, action: "approve_revision" })).catch(() => {})
  const st = sub(env, id).status, pub = env.get(`poi-public/${id}`)
  if (st === S.published) { assert.ok(pub && pub.expiresAt.toMillis() > env.time.now, "a renewed notice is live with a future expiry") } else { assert.equal(pub, undefined); assert.equal(st, S.expired) }
  for (const p of env.bucket.files) if (p.startsWith("poi-published/")) assert.ok(pub && pub.imagePaths.includes(p), `orphan public photograph ${p}`)
})

// ------------------------------------------------------------ download tokens
test("a download token on the source object never reaches the public copy, and cache headers are set", async () => {
  const { env, sa } = poiEnv(); const r = await env.submit(poi), id = r.id; await record(sa, id)
  const src = sub(env, id).imagePaths[0]; await env.bucket.file(src).setMetadata({ metadata: { firebaseStorageDownloadTokens: "tok-123" } })
  await poi.poiAdminReview(sa({ id, action: "approve" }))
  const dest = env.get(`poi-public/${id}`).imagePaths[0], [m] = await env.bucket.file(dest).getMetadata()
  assert.equal(m.metadata.firebaseStorageDownloadTokens, undefined); assert.equal(env.bucket.meta.get(dest).cacheControl, "public, max-age=300")
})
test("a token minted on a live published photograph is removed by the sweep; a photograph that cannot be deleted loses its token at once", async () => {
  const { env, id } = await published(); const p = env.get(`poi-public/${id}`).imagePaths[0]
  await env.bucket.file(p).setMetadata({ metadata: { firebaseStorageDownloadTokens: "minted" } })
  const out = await runSweep(); assert.equal(out.tokensCleared, 1); assert.equal(env.bucket.meta.get(p).custom.firebaseStorageDownloadTokens, undefined)
  await env.bucket.file(p).setMetadata({ metadata: { firebaseStorageDownloadTokens: "minted2" } }); env.bucket.failNext("delete", (x) => x === p)
  await poi.poiMyReportAction(req("alice", { id, action: "withdraw" }))
  assert.ok(env.bucket.files.has(p)); assert.equal(env.bucket.meta.get(p).custom.firebaseStorageDownloadTokens, undefined, "bearer token gone although the file could not be deleted yet")
})
test("the backend never issues signed or download URLs", () => {
  const dir = path.join(__dirname, "..", "src"); const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]))
  for (const f of walk(dir).filter((x) => x.endsWith(".js"))) { const t = fs.readFileSync(f, "utf8"); assert.ok(!/getSignedUrl|getDownloadURL|makePublic|generateSignedPostPolicy/.test(t), f) }
})

// ------------------------------------------------------------ safeguarding invariants
test("nobody can create a wanted notice: no function, no rule, no CMS control; the only code touching the collection takes notices down", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "handlers", "poi.js"), "utf8") + fs.readFileSync(path.join(__dirname, "..", "src", "handlers", "poiSweep.js"), "utf8")
  const uses = [...src.matchAll(/POI\.wanted[^;\n]*/g)].map((m) => m[0])
  assert.ok(uses.length > 0); for (const u of uses) assert.ok(!/\.(set|add|create)\(/.test(u), `wanted write: ${u}`)
  assert.ok(!/(wanted)[^\n]*\.(add|create)\(/.test(src)); const rules = fs.readFileSync(path.join(__dirname, "..", "..", "security-rules", "firestore.rules"), "utf8")
  assert.match(rules, /poi-wanted-notices\/\{id\}[\s\S]*?allow write: if false;/)
  const idx = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8"); assert.ok(!/poi\w*(Create|Add|Publish)Wanted|createWanted/i.test(idx))
})
test("no public comments, public sightings or live-location collections exist; reports from the public are private to moderators", () => {
  const c = fs.readFileSync(path.join(__dirname, "..", "src", "poi", "constants.js"), "utf8"); const rules = fs.readFileSync(path.join(__dirname, "..", "..", "security-rules", "firestore.rules"), "utf8")
  for (const name of Object.values(POI)) assert.match(name, /^poi-(submissions|public|wanted-notices|moderation|safety-reports|removal-requests|config|limits)$/, "the PoI collections are exactly the reviewed set: no comments, sightings feed or location tracking"); void c
  assert.match(rules, /match \/poi-safety-reports\/\{id\}\s*\{ allow read: if isActiveSuperAdmin\(\); allow write: if false; \}/)
  const pub = fs.readFileSync(path.join(__dirname, "..", "src", "poi", "validate.js"), "utf8"); assert.ok(!/geopoint|latitude|longitude|gps/i.test(pub), "no location capture in the report schema")
})
