"use strict"
// poiSweep as a private HTTP function: method and identity enforcement, execution lease (overlap, expiry, failure), and the OIDC verifier. Synthetic keys only.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const crypto = require("node:crypto")
const { poiEnv, makeJpeg } = require("./poi_helpers")
const { T0 } = require("./helpers")
const S = require("../src/handlers/poiSweep")
const { verifyOidc } = require("../src/lib/oidc")

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 })
const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 })
const pem = publicKey.export({ type: "spki", format: "pem" }), CERTS = { k1: pem }
const SA = "poi-scheduler@xploresoweto-staging.iam.gserviceaccount.com", HOST = "poisweep-abc-bq.a.run.app", NOW = 1800000000000
const b64u = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url")
function jwt(over = {}, key = privateKey, kid = "k1", alg = "RS256") {
  const claims = { iss: "https://accounts.google.com", aud: `https://${HOST}`, email: SA, email_verified: true, iat: NOW / 1000 - 10, exp: NOW / 1000 + 3000, ...over }
  const head = `${b64u({ alg, kid, typ: "JWT" })}.${b64u(claims)}`
  return `Bearer ${head}.${crypto.sign("RSA-SHA256", Buffer.from(head), key).toString("base64url")}`
}
const verify = (h, o) => verifyOidc(h, { ...o, certs: CERTS, now: NOW })
const res = () => { const r = { code: null, body: null, headers: {} }; r.set = (k, v) => { r.headers[k.toLowerCase()] = v; return r }; r.status = (c) => { r.code = c; return r }; r.json = (b) => { r.body = b; return r }; return r }
const reqOf = (method, authorization) => ({ method, get: (h) => ({ authorization, host: HOST }[h.toLowerCase()]) })
const ENV = { GCLOUD_PROJECT: "xploresoweto-staging" }
const call = (method, auth, run) => { const r = res(); return S.poiSweepHandler(reqOf(method, auth), r, { verify, env: ENV, run }).then(() => r) }

test("only POST is accepted: every other method is 405 with Allow: POST, and no sweep runs", async () => {
  let ran = 0
  for (const m of ["GET", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) { const r = await call(m, jwt(), async () => { ran++; return {} }); assert.equal(r.code, 405, m); assert.equal(r.headers.allow, "POST") }
  assert.equal(ran, 0)
})
test("unauthorised callers are refused (403) before any work: no token, malformed, wrong signer, wrong account, wrong audience, expired, unverified, tampered", async () => {
  let ran = 0; const run = async () => { ran++; return {} }
  const bad = [undefined, "", "Bearer", "Bearer a.b", "Basic abc", jwt({}, other.privateKey), jwt({ email: "someone@example.com" }), jwt({ aud: "https://evil.example.com" }), jwt({ exp: NOW / 1000 - 5 }), jwt({ email_verified: false }), jwt({ iss: "https://evil.example.com" }), jwt({}, privateKey, "unknown"), jwt({}, privateKey, "k1", "HS256")]
  const t = jwt(); const parts = t.split("."); bad.push(`${parts[0]}.${b64u({ iss: "https://accounts.google.com", aud: `https://${HOST}`, email: SA, email_verified: true, exp: NOW / 1000 + 9999 })}.${parts[2]}`)
  for (const h of bad) { const r = await call("POST", h, run); assert.equal(r.code, 403, String(h).slice(0, 40)); assert.deepEqual(r.body, { error: "forbidden" }) }
  assert.equal(ran, 0)
})
test("the scheduler identity with the right audience runs the sweep; failures return 500 without details", async () => {
  const ok = await call("POST", jwt(), async () => ({ expired: 2 })); assert.equal(ok.code, 200); assert.deepEqual(ok.body, { expired: 2 }); assert.equal(ok.headers["cache-control"], "no-store")
  const boom = await call("POST", jwt(), async () => { throw new Error("secret internal detail /path") }); assert.equal(boom.code, 500); assert.deepEqual(boom.body, { error: "sweep-failed" })
  assert.equal(S.schedulerAccount(ENV), SA); assert.equal(S.schedulerAccount({ GCLOUD_PROJECT: "xploresoweto" }), "poi-scheduler@xploresoweto.iam.gserviceaccount.com", "the expected identity follows the project: no staging value in production")
})
test("an identity from the other environment is refused", async () => {
  const r = res(); await S.poiSweepHandler(reqOf("POST", jwt({ email: "poi-scheduler@xploresoweto.iam.gserviceaccount.com" })), r, { verify, env: ENV, run: async () => ({}) }); assert.equal(r.code, 403)
})
test("lease: a second sweep started while one runs is skipped, and the work runs once", async () => {
  const { env } = poiEnv(); let inside = 0, max = 0, runs = 0
  const real = S.runSweep
  const slow = (async () => { const l = await S.acquireLease(); assert.ok(l); inside++; max = Math.max(max, inside); runs++; await new Promise((r) => setTimeout(r, 30)); inside--; await S.releaseLease(l) })()
  const second = await S.runLeasedSweep() // while the first holds the lease
  await slow
  assert.deepEqual(second, { skipped: "already-running" }); assert.equal(max, 1); void real; void env
  const third = await S.runLeasedSweep(); assert.ok(!third.skipped, "released: the next run proceeds")
})
test("lease: concurrent starts, an expired lease is taken over, a crashed run does not block forever, and a stale owner cannot free a successor's lease", async () => {
  const { env } = poiEnv()
  const got = await Promise.all([S.acquireLease(), S.acquireLease(), S.acquireLease()]); assert.equal(got.filter(Boolean).length, 1)
  const first = got.find(Boolean)
  assert.ok(env.get("poi-limits/sweep_lease").until.toMillis() > T0 + S.LEASE_MS - 1000)
  env.time.now = T0 + S.LEASE_MS + 1 // the holder crashed: the lease expires on its own
  const second = await S.acquireLease(); assert.ok(second); assert.notEqual(second.owner, first.owner)
  await S.releaseLease(first); assert.ok(env.get("poi-limits/sweep_lease"), "the old owner cannot release the new lease")
  await S.releaseLease(second); assert.equal(env.get("poi-limits/sweep_lease"), undefined)
})
test("lease: a sweep that fails releases the lease so the next scheduled run is not blocked", async () => {
  const { env } = poiEnv()
  await assert.rejects(S.runLeasedSweep(async () => { assert.ok(env.get("poi-limits/sweep_lease")); throw new Error("boom") }), /boom/)
  assert.equal(env.get("poi-limits/sweep_lease"), undefined); assert.ok(!(await S.runLeasedSweep()).skipped)
})
test("cleanup keeps working after a failed run: failed deletions stay queued and are finished by the next leased run", async () => {
  const { env } = poiEnv(); const p = "poi-published/s_x/op1/a.jpg"
  env.seed("poi-moderation/s_x", { deletePending: true, pendingDeletes: [p] }); env.bucket.put(p, makeJpeg())
  env.bucket.failNext("delete", (x) => x === p, 1)
  const a = await S.runLeasedSweep(); assert.equal(a.deletionsStillPending, 1); assert.ok(env.bucket.files.has(p))
  const b = await S.runLeasedSweep(); assert.equal(b.deletionsRetried, 1); assert.ok(!env.bucket.files.has(p))
})
test("manifest-level intent: index.js exports poiSweep as a private onRequest function and no scheduled trigger remains", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "index.js"), "utf8")
  assert.match(src, /poiSweep: onRequest\(\{[^}]*invoker: "private"[^}]*\}, poiSweepHandler\)/); assert.ok(!/onSchedule|firebase-functions\/v2\/scheduler/.test(src))
})
