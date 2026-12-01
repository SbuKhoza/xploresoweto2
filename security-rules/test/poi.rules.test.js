"use strict"
// Person of Interest rules. NOT EXECUTED in the delivery sandbox (no emulator): run `npm test` in security-rules/ with the Firebase emulators.
// Fictional data only. The same properties are also checked statically (no emulator) by functions/test/poi_rules_static.test.js.
const { assertFails, assertSucceeds } = require("@firebase/rules-unit-testing")
const { doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, collection, query, where, limit } = require("firebase/firestore")
const { ref, uploadBytes, deleteObject, getDownloadURL, listAll, getBytes } = require("firebase/storage")
const { makeEnv, seed, as } = require("./helpers")

describe("Person of Interest rules", () => {
  let env
  before(async () => { env = await makeEnv() })
  after(async () => { await env.cleanup() })
  beforeEach(async () => {
    await env.clearFirestore(); await env.clearStorage(); await seed(env)
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore(), put = (p, d) => setDoc(doc(db, p), d)
      await put("poi-submissions/s_a", { ownerUid: "alice", type: "missing", status: "pending_review", reporter: { phone: "0820000000" } })
      await put("poi-submissions/s_b", { ownerUid: "bob", type: "missing", status: "pending_review" })
      await put("poi-public/s_pub", { status: "published", kind: "missing", name: "Test Person", expiresAt: new Date(Date.now() + 86400000 * 30) })
      await put("poi-public/s_exp", { status: "published", kind: "missing", name: "Past Expiry", expiresAt: new Date(Date.now() - 1000) })
      await put("poi-public/s_old", { status: "withdrawn", kind: "missing", name: "Gone" })
      await put("poi-wanted-notices/w_ok", { listable: true, kind: "wanted", expiresAt: new Date(Date.now() + 86400000) }); await put("poi-wanted-notices/w_no", { listable: false, kind: "wanted" }); await put("poi-wanted-notices/w_legacy", { type: "wanted", name: "Legacy" })
      for (const c of ["poi-moderation", "poi-safety-reports", "poi-removal-requests", "poi-config", "poi-limits"]) await put(`${c}/x`, { note: "private" })
      await put("Person-Of-Interest/old", { type: "wanted", name: "Legacy" })
    })
  })
  const fs = (uid, claims, v) => as(env, uid, claims, v).firestore(), anon = () => env.unauthenticatedContext().firestore()
  const st = (uid, claims, v) => (uid ? as(env, uid, claims, v).storage() : env.unauthenticatedContext().storage())
  const SA = { superAdmin: true }, ED = { editor: true }
  const ROLES = { anonymous: () => anon(), ordinary: () => fs("alice"), editor: () => fs("ed", ED), orgOwner: () => fs("ownerA"), superAdmin: () => fs("root", SA) }

  it("NO role can write any PoI collection from a client, including creating a wanted notice or a published record", async () => {
    for (const [role, db] of Object.entries(ROLES)) for (const c of ["poi-submissions", "poi-public", "poi-wanted-notices", "poi-moderation", "poi-safety-reports", "poi-removal-requests", "poi-config", "poi-limits"]) {
      await assertFails(setDoc(doc(db(), `${c}/new_${role}`), { type: "wanted", listable: true, status: "published", ownerUid: "alice" }))
      await assertFails(addDoc(collection(db(), c), { type: "wanted", listable: true }))
    }
    await assertFails(updateDoc(doc(fs("alice"), "poi-submissions/s_a"), { status: "published" })); await assertFails(deleteDoc(doc(fs("root", SA), "poi-public/s_pub")))
    await assertFails(updateDoc(doc(fs("root", SA), "poi-wanted-notices/w_ok"), { listable: false }))
  })
  it("private submissions: owner and active Super Admin only; list capped; a stranger and an editor are denied", async () => {
    await assertSucceeds(getDoc(doc(fs("alice"), "poi-submissions/s_a"))); await assertSucceeds(getDoc(doc(fs("root", SA), "poi-submissions/s_a")))
    await assertFails(getDoc(doc(fs("bob"), "poi-submissions/s_a"))); await assertFails(getDoc(doc(fs("ed", ED), "poi-submissions/s_a"))); await assertFails(getDoc(doc(anon(), "poi-submissions/s_a")))
    await assertFails(getDoc(doc(fs("alice", SA), "poi-submissions/s_b")), "a claim alone is nothing")
    await assertSucceeds(getDocs(query(collection(fs("alice"), "poi-submissions"), where("ownerUid", "==", "alice"), limit(20))))
    await assertFails(getDocs(query(collection(fs("alice"), "poi-submissions"), where("ownerUid", "==", "alice"), limit(21))))
    await assertFails(getDocs(query(collection(fs("alice"), "poi-submissions"), where("ownerUid", "==", "alice"))), "unbounded")
    await assertFails(getDocs(query(collection(fs("alice"), "poi-submissions"), limit(20))), "someone else's reports")
    await assertFails(getDocs(query(collection(fs("bob"), "poi-submissions"), where("ownerUid", "==", "alice"), limit(20))))
  })
  it("public notices: only published, bounded; withdrawn and unapproved are unreachable", async () => {
    await assertSucceeds(getDoc(doc(anon(), "poi-public/s_pub"))); await assertFails(getDoc(doc(anon(), "poi-public/s_old"))); await assertFails(getDoc(doc(anon(), "poi-public/s_exp")), "an expired notice is unreadable before the sweep deletes it")
    // direct listing is DENIED to the public (expiry cannot be enforced by a list rule): the app uses the poiListPublic function
    for (const [who, db] of [["anonymous", anon()], ["ordinary", fs("alice")], ["editor", fs("ed", ED)]]) {
      await assertFails(getDocs(query(collection(db, "poi-public"), where("status", "==", "published"), limit(50))), `${who} cannot list poi-public`)
      await assertFails(getDocs(query(collection(db, "poi-public"), limit(50))), `${who} unfiltered`)
    }
    await assertSucceeds(getDocs(query(collection(fs("root", SA), "poi-public"), where("status", "==", "published"), limit(50))), "CMS Super Admin")
    await assertFails(getDocs(query(collection(fs("root", SA), "poi-public"), limit(51))))
  })
  it("wanted notices: readable only while listable == true; a record merely labelled wanted is NOT trusted", async () => {
    await assertSucceeds(getDoc(doc(anon(), "poi-wanted-notices/w_ok"))); await assertFails(getDoc(doc(anon(), "poi-wanted-notices/w_no"))); await assertFails(getDoc(doc(anon(), "poi-wanted-notices/w_legacy")))
    await assertFails(getDocs(query(collection(anon(), "poi-wanted-notices"), where("listable", "==", true), limit(50))), "no direct public listing of wanted notices"); await assertSucceeds(getDocs(query(collection(fs("root", SA), "poi-wanted-notices"), where("listable", "==", true), limit(50))))
  })
  it("moderation, safety reports, removal requests and settings: active Super Admin read only; counters: nobody", async () => {
    for (const c of ["poi-moderation", "poi-safety-reports", "poi-removal-requests", "poi-config"]) {
      await assertSucceeds(getDoc(doc(fs("root", SA), `${c}/x`)))
      for (const [role, db] of Object.entries(ROLES)) if (role !== "superAdmin") await assertFails(getDoc(doc(db(), `${c}/x`)))
      await assertFails(getDoc(doc(fs("exSA", SA), `${c}/x`)))
    }
    for (const db of Object.values(ROLES)) await assertFails(getDoc(doc(db(), "poi-limits/x")))
  })
  it("the legacy collection stays closed to everyone", async () => {
    for (const db of Object.values(ROLES)) { await assertFails(getDoc(doc(db(), "Person-Of-Interest/old"))); await assertFails(setDoc(doc(db(), "Person-Of-Interest/new"), { type: "wanted" })) }
  })
  it("storage: uploads go only to the signed-in verified owner's pending folder, as small images with safe names, create-only", async () => {
    const png = { contentType: "image/png" }, bytes = (n = 100) => new Uint8Array(n), put = (s, p, d = bytes(), m = png) => uploadBytes(ref(s, p), d, m)
    await assertSucceeds(put(st("alice"), "poi-pending/alice/upload_0001/photo_one.png"))
    await assertFails(put(st("alice"), "poi-pending/alice/upload_0001/photo_one.png"), "no overwrite")
    await assertFails(put(st("bob"), "poi-pending/alice/upload_0002/photo_one.png")); await assertFails(put(st(), "poi-pending/alice/upload_0002/photo_one.png"))
    await assertFails(put(st("alice", {}, false), "poi-pending/alice/upload_0003/photo_one.png"), "unverified email")
    await assertFails(put(st("alice"), "poi-pending/alice/upload_0004/photo_one.png", bytes(), { contentType: "text/html" }))
    await assertFails(put(st("alice"), "poi-pending/alice/upload_0005/photo_one.png", bytes(6 * 1024 * 1024)))
    for (const f of ["../x.png", "a.png", "photo one.png", "photo_one.svg", "photo_one.png.exe"]) await assertFails(put(st("alice"), `poi-pending/alice/upload_0006/${f}`))
    await assertFails(put(st("alice"), "poi-pending/alice/up/photo_one.png"), "short upload id")
  })
  it("storage: pending photos cannot be read or listed by anyone from a client; only the owner may delete; review is Super Admin read; published is get-only", async () => {
    const png = { contentType: "image/png" }
    await put_(st("alice"), "poi-pending/alice/upload_0007/photo_one.png", png)
    for (const s of [st("alice"), st("bob"), st(), st("root", SA)]) { await assertFails(getBytes(ref(s, "poi-pending/alice/upload_0007/photo_one.png"))); await assertFails(listAll(ref(s, "poi-pending/alice"))) }
    await assertFails(deleteObject(ref(st("bob"), "poi-pending/alice/upload_0007/photo_one.png"))); await assertSucceeds(deleteObject(ref(st("alice"), "poi-pending/alice/upload_0007/photo_one.png")))
    // The Storage rule reads poi-public/{id} (cross-service lookup). Needs BOTH emulators running: see docs/poi/PHOTO_ACCESS_AND_LISTING.md
    const P = (id, op, f) => `poi-published/${id}/${op}/${f}`
    await env.withSecurityRulesDisabled(async (ctx) => {
      for (const p of [P("s_a", "op1", "p.png"), P("s_a", "op0", "superseded.png"), P("s_a", "op9", "unapproved.png"), P("s_w", "op1", "p.png"), P("s_x", "op1", "p.png"), P("s_gone", "op1", "p.png")]) await uploadBytes(ref(ctx.storage(), p), new Uint8Array(10), png)
      await uploadBytes(ref(ctx.storage(), "poi-review/s_a/op1/p.png"), new Uint8Array(10), png)
      const db = ctx.firestore(), put = (p, d) => setDoc(doc(db, p), d)
      await put("poi-public/s_a", { status: "published", kind: "missing", expiresAt: new Date(Date.now() + 86400000), imagePaths: [P("s_a", "op1", "p.png")] }) // op0 was superseded, op9 never approved
      await put("poi-public/s_x", { status: "published", kind: "missing", expiresAt: new Date(Date.now() - 1000), imagePaths: [P("s_x", "op1", "p.png")] }) // expired
      await put("poi-public/s_w", { status: "withdrawn", kind: "missing", expiresAt: new Date(Date.now() + 86400000), imagePaths: [P("s_w", "op1", "p.png")] })
    })
    await assertSucceeds(getBytes(ref(st("root", SA), "poi-review/s_a/op1/p.png")))
    for (const s of [st("alice"), st("ed", ED), st()]) await assertFails(getBytes(ref(s, "poi-review/s_a/op1/p.png")))
    for (const s of [st(), st("alice"), st("root", SA)]) await assertSucceeds(getBytes(ref(s, P("s_a", "op1", "p.png"))), "the exact path listed by a published, unexpired notice")
    await assertFails(listAll(ref(st(), "poi-published/s_a/op1")))
    await assertFails(getBytes(ref(st(), P("s_a", "op0", "superseded.png"))), "superseded revision path")
    await assertFails(getBytes(ref(st(), P("s_a", "op9", "unapproved.png"))), "never-approved path of a published notice")
    await assertFails(getBytes(ref(st(), P("s_x", "op1", "p.png"))), "expired notice")
    await assertFails(getBytes(ref(st(), P("s_w", "op1", "p.png"))), "withdrawn notice")
    await assertFails(getBytes(ref(st(), P("s_gone", "op1", "p.png"))), "no public document at all (before approval / after removal)")
    await env.withSecurityRulesDisabled(async (ctx) => { await deleteDoc(doc(ctx.firestore(), "poi-public/s_a")) })
    await assertFails(getBytes(ref(st(), P("s_a", "op1", "p.png"))), "access ends the moment the public document is deleted, even though the file still exists")
    for (const p of ["poi-review/s_a/op1/q.png", "poi-published/s_a/op1/q.png"]) for (const s of [st("alice"), st("root", SA), st()]) await assertFails(uploadBytes(ref(s, p), new Uint8Array(10), png))
    await assertFails(deleteObject(ref(st("root", SA), P("s_a", "op1", "p.png"))), "withdrawal is a server action")
  })
  it("legacy Storage folder person-of-interest/* stays denied", async () => {
    await assertFails(uploadBytes(ref(st("root", SA), "person-of-interest/a.png"), new Uint8Array(10), { contentType: "image/png" })); await assertFails(getBytes(ref(st("root", SA), "person-of-interest/a.png")))
  })
  async function put_(s, p, m) { return uploadBytes(ref(s, p), new Uint8Array(100), m) }
})
