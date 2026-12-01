"use strict"
// Scheduler deployment compatibility, idempotency and environment isolation. gcloud is a fake (a tiny in-memory "cloud"); nothing touches a real project.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const root = path.join(__dirname, "..", "..")
const S = require("../../scripts/staging/poiScheduler")
const read = (f) => fs.readFileSync(path.join(root, f), "utf8")

const STAGING = "xploresoweto-staging", PROD = "xploresoweto"
const URI = (p) => `https://poisweep-abc123-bq.a.run.app/${p}`.replace(/\/[^/]*$/, "") // resolved per project below
// A fake project: functions, service accounts, run IAM, scheduler jobs. Records every mutating command.
function cloud(project, o = {}) {
  const st = { fn: o.fn === undefined ? { state: "ACTIVE", serviceConfig: { uri: `https://poisweep-${project.length}x-bq.a.run.app`, service: "projects/p/locations/africa-south1/services/poisweep" } } : o.fn,
    sa: o.sa ?? false, runPolicy: o.runPolicy || { bindings: [] }, projPolicy: o.projPolicy || { bindings: [{ role: "roles/firebaserules.firestoreServiceAgent", members: ["serviceAccount:service-123@gcp-sa-firebasestorage.iam.gserviceaccount.com"] }, { role: "roles/owner", members: ["user:owner@example.test"] }] },
    jobs: o.jobs || {}, ann: o.ann || {}, ttl: o.ttl ?? 5, mutations: [], calls: [] }
  const flag = (a, n) => { const x = a.find((v) => v.startsWith(`--${n}=`)); return x && x.slice(n.length + 3) }
  const run = (a) => {
    st.calls.push(a.join(" ")); const j = (d) => ({ status: 0, stdout: JSON.stringify(d), stderr: "" }), nf = { status: 1, stdout: "", stderr: "NOT_FOUND: not found" }
    const s = a.slice(0, 3).join(" ")
    if (a[0] === "--version") return { status: 0, stdout: "Google Cloud SDK", stderr: "" }
    if (s === "functions describe poiSweep") return st.fn ? j(st.fn) : nf
    if (s === "iam service-accounts describe") return st.sa ? j({ email: a[3] }) : nf
    if (s === "iam service-accounts create") { st.mutations.push(a.join(" ")); st.sa = true; return { status: 0, stdout: "", stderr: "" } }
    if (s === "run services get-iam-policy") return j(st.runPolicy)
    if (s === "run services add-iam-policy-binding") { st.mutations.push(a.join(" ")); const m = flag(a, "member"); const b = st.runPolicy.bindings.find((x) => x.role === flag(a, "role")); if (b) { if (!b.members.includes(m)) b.members.push(m) } else st.runPolicy.bindings.push({ role: flag(a, "role"), members: [m] }); return { status: 0, stdout: "", stderr: "" } }
    if (s === "run services describe") return j({ metadata: { annotations: st.ann } })
    if (a[0] === "projects" && a[1] === "get-iam-policy") return j(st.projPolicy)
    if (a[0] === "projects" && a[1] === "describe") return { status: 0, stdout: "123\n", stderr: "" }
    if (s === "scheduler jobs describe") return st.jobs[a[3]] ? j(st.jobs[a[3]]) : nf
    if (s === "scheduler jobs list") return j(Object.values(st.jobs))
    if (s === "scheduler jobs create" || s === "scheduler jobs update") { st.mutations.push(a.join(" ")); const name = a[4], exists = !!st.jobs[name]; if ((s.endsWith("create")) === exists) return { status: 1, stdout: "", stderr: exists ? "ALREADY_EXISTS" : "NOT_FOUND" }
      st.jobs[name] = { name: `projects/p/locations/${flag(a, "location")}/jobs/${name}`, state: "ENABLED", schedule: flag(a, "schedule"), timeZone: flag(a, "time-zone"), attemptDeadline: flag(a, "attempt-deadline"), httpTarget: { uri: flag(a, "uri"), httpMethod: flag(a, "http-method"), oidcToken: { serviceAccountEmail: flag(a, "oidc-service-account-email"), audience: flag(a, "oidc-token-audience") } } }; return { status: 0, stdout: "", stderr: "" } }
    if (s === "scheduler jobs resume") { st.mutations.push(a.join(" ")); st.jobs[a[3]].state = "ENABLED"; return { status: 0, stdout: "", stderr: "" } }
    if (s === "scheduler jobs pause") { st.mutations.push(a.join(" ")); st.jobs[a[3]].state = "PAUSED"; return { status: 0, stdout: "", stderr: "" } }
    if (s === "scheduler jobs delete") { st.mutations.push(a.join(" ")); delete st.jobs[a[3]]; return { status: 0, stdout: "", stderr: "" } }
    if (s === "firestore fields ttls") return j(Array.from({ length: st.ttl }, (_, i) => ({ name: `f${i}` })))
    throw new Error(`unexpected gcloud call: ${a.join(" ")}`)
  }
  return { st, run }
}
const T = (p) => S.resolveTarget(p, p === PROD ? { POI_SCHEDULER_CONFIRM_PRODUCTION: PROD } : {})
const ok401 = async () => 403

test("apply creates the job once, then converges: a second and third apply change nothing and never create a duplicate", () => {
  const { st, run } = cloud(STAGING), t = T(STAGING)
  const a = S.apply(run, t); assert.equal(a.ok, true); assert.deepEqual(a.done, ["create-service-account", "grant-invoker", "create-job"])
  assert.equal(Object.keys(st.jobs).length, 1)
  const j = st.jobs[S.JOB]; assert.equal(j.schedule, "0 */6 * * *"); assert.equal(j.timeZone, "Africa/Johannesburg"); assert.equal(j.httpTarget.httpMethod, "POST"); assert.equal(j.attemptDeadline, "300s")
  assert.equal(j.httpTarget.oidcToken.serviceAccountEmail, `poi-scheduler@${STAGING}.iam.gserviceaccount.com`); assert.equal(j.httpTarget.oidcToken.audience, j.httpTarget.uri)
  assert.match(st.calls.find((c) => c.startsWith("scheduler jobs create")), /--location=europe-west1/)
  const before = st.mutations.length
  for (let i = 0; i < 2; i++) { const r = S.apply(run, t); assert.equal(r.ok, true); assert.deepEqual(r.done, []) }
  assert.equal(st.mutations.length, before, "no mutating command on repeat runs"); assert.equal(Object.keys(st.jobs).length, 1)
})
test("drift is corrected by UPDATE (never by creating a second job); a paused job is resumed", () => {
  const { st, run } = cloud(STAGING), t = T(STAGING); S.apply(run, t)
  st.jobs[S.JOB].schedule = "*/5 * * * *"; st.jobs[S.JOB].state = "PAUSED"
  const r = S.apply(run, t); assert.deepEqual(r.done, ["update-job", "resume-job"]); assert.equal(st.jobs[S.JOB].schedule, "0 */6 * * *"); assert.equal(Object.keys(st.jobs).length, 1)
})
test("a trailing slash on the Scheduler root URL does not cause configuration drift", async () => {
  const { st, run } = cloud(STAGING), t = T(STAGING)
  S.apply(run, t)

  const job = st.jobs[S.JOB]
  const originalAudience = job.httpTarget.oidcToken.audience

  job.httpTarget.uri = `${job.httpTarget.uri}/`

  const before = st.mutations.length
  const applied = S.apply(run, t)

  assert.equal(applied.ok, true)
  assert.deepEqual(applied.done, [])
  assert.equal(st.mutations.length, before, "no unnecessary Scheduler update")

  const verified = await S.verify(run, t, ok401)

  assert.equal(verified.ok, true, verified.problems.join("; "))
  assert.equal(job.httpTarget.oidcToken.audience, originalAudience,
    "OIDC audience must remain unchanged")
})
test("the function URL is resolved from the deployed function: a changed URL updates the job, and no URL is stored in the repository", () => {
  const { st, run } = cloud(STAGING), t = T(STAGING); S.apply(run, t)
  st.fn.serviceConfig.uri = "https://poisweep-new-bq.a.run.app"
  const r = S.apply(run, t); assert.deepEqual(r.done, ["update-job"]); assert.equal(st.jobs[S.JOB].httpTarget.uri, "https://poisweep-new-bq.a.run.app"); assert.equal(st.jobs[S.JOB].httpTarget.oidcToken.audience, "https://poisweep-new-bq.a.run.app")
  for (const f of ["scripts/staging/poiScheduler.js", "scripts/staging/poi-scheduler.js", "scripts/staging/poi-scheduler.ps1", "functions/index.js", "functions/src/handlers/poiSweep.js"]) assert.ok(!/run\.app|cloudfunctions\.net/.test(read(f).replace(/^\s*\/\/.*$/gm, "").replace(/\(audience is compared[^)]*\)/, "")), `${f} hardcodes no endpoint`)
})
test("blockers stop apply before anything changes: function missing, still the old scheduled trigger (no https uri), function not ACTIVE", () => {
  for (const fn of [null, { state: "ACTIVE", serviceConfig: {} }, { state: "FAILED", serviceConfig: { uri: "https://x.a.run.app" } }]) {
    const { st, run } = cloud(STAGING, { fn }); const r = S.apply(run, T(STAGING)); assert.equal(r.ok, false); assert.ok(r.blockers.length); assert.equal(st.mutations.length, 0)
  }
})
test("environment isolation: production is refused without the typed confirmation, unknown projects always, and nothing from staging leaks into a production plan", () => {
  assert.equal(S.resolveTarget(PROD, {}).ok, false); assert.equal(S.resolveTarget("xploresoweto-staging-2", {}).ok, false); assert.equal(S.resolveTarget(undefined, {}).ok, false); assert.equal(S.resolveTarget(PROD, { POI_SCHEDULER_CONFIRM_PRODUCTION: "yes" }).ok, false)
  assert.equal(T(STAGING).ok, true); assert.equal(T(PROD).ok, true)
  const { st, run } = cloud(PROD), t = T(PROD); S.apply(run, t)
  assert.ok(st.calls.every((c) => !c.includes(STAGING)), "no staging project id in any production command"); assert.equal(st.jobs[S.JOB].httpTarget.oidcToken.serviceAccountEmail, `poi-scheduler@${PROD}.iam.gserviceaccount.com`)
  const ps = read("scripts/staging/poi-scheduler.ps1"); assert.match(ps, /\$Project = 'xploresoweto-staging'/); assert.ok(!/xploresoweto'(?!-)/.test(ps), "the staging wrapper cannot target production"); assert.ok(!/param\([^)]*Project/i.test(ps.replace(/<#[\s\S]*?#>/g, "")))
})
test("the CLI never mutates without --apply (dry run) and needs an explicit project", () => {
  const cli = read("scripts/staging/poi-scheduler.js"); assert.match(cli, /plan[\s\S]*apply && !apply|cmd === "apply" && !apply/); assert.match(cli, /opt\("--project"\)/); assert.ok(!/GCLOUD_PROJECT|gcloud config/.test(cli.replace(/^\/\/.*$/gm, "")), "the active gcloud project is never used")
  const { spawnSync } = require("node:child_process"); const r = spawnSync(process.execPath, [path.join(root, "scripts/staging/poi-scheduler.js"), "plan"], { encoding: "utf8" }); assert.equal(r.status, 2); assert.match(r.stderr, /not an allowed project/)
})
test("verify passes on a correctly converged project", async () => {
  const { run } = cloud(STAGING), t = T(STAGING); S.apply(run, t)
  const v = await S.verify(run, t, ok401); assert.equal(v.ok, true, v.problems.join("; ")); assert.ok(v.notes.some((n) => /5 Firestore TTL policies/.test(n)))
})
test("verify catches effective-authentication failures: public invoker, inherited project permissions, disabled Cloud Run invoker check, open unauthenticated probe", async () => {
  const setup = () => { const c = cloud(STAGING); S.apply(c.run, T(STAGING)); return c }
  let c = setup(); c.st.runPolicy.bindings.push({ role: "roles/run.invoker", members: ["allUsers"] }); assert.match((await S.verify(c.run, T(STAGING), ok401)).problems.join("|"), /allUsers/)
  c = setup(); c.st.runPolicy.bindings[0].members.push("user:someone@example.test"); assert.match((await S.verify(c.run, T(STAGING), ok401)).problems.join("|"), /someone@example\.test may invoke/)
  c = setup(); c.st.projPolicy.bindings.push({ role: "roles/run.invoker", members: ["group:everyone@example.test"] }); assert.match((await S.verify(c.run, T(STAGING), ok401)).problems.join("|"), /INHERITED project policy/)
  c = setup(); c.st.projPolicy.bindings.push({ role: "roles/run.admin", members: ["allAuthenticatedUsers"] }); assert.match((await S.verify(c.run, T(STAGING), ok401)).problems.join("|"), /INHERITED project policy: roles\/run\.admin is granted to allAuthenticatedUsers/)
  c = setup(); c.st.ann["run.googleapis.com/invoker-iam-disabled"] = "true"; assert.match((await S.verify(c.run, T(STAGING), ok401)).problems.join("|"), /invoker IAM check is DISABLED/)
  c = setup(); assert.match((await S.verify(c.run, T(STAGING), async (u, m) => (m === "GET" ? 200 : 403))).problems.join("|"), /unauthenticated GET returned HTTP 200/)
  c = setup(); assert.match((await S.verify(c.run, T(STAGING), async () => { throw new Error("offline") })).problems.join("|"), /authentication is unverified/)
})
test("verify catches a wrong or missing job, duplicates, TTL policy loss and a missing Storage-rules agent role", async () => {
  let c = cloud(STAGING); assert.match((await S.verify(c.run, T(STAGING), ok401)).problems.join("|"), /does not exist/)
  c = cloud(STAGING); S.apply(c.run, T(STAGING)); c.st.jobs[S.JOB].httpTarget.httpMethod = "GET"; c.st.jobs[S.JOB].schedule = "* * * * *"; const p = (await S.verify(c.run, T(STAGING), ok401)).problems.join("|"); assert.match(p, /httpMethod/); assert.match(p, /schedule/)
  c = cloud(STAGING); S.apply(c.run, T(STAGING)); c.st.jobs.duplicate = { ...c.st.jobs[S.JOB], name: "projects/p/locations/europe-west1/jobs/duplicate" }; assert.match((await S.verify(c.run, T(STAGING), ok401)).problems.join("|"), /exactly one scheduler job/)
  c = cloud(STAGING, { ttl: 4 }); S.apply(c.run, T(STAGING)); assert.match((await S.verify(c.run, T(STAGING), ok401)).problems.join("|"), /expected 5 Firestore TTL policies, found 4/)
  c = cloud(STAGING, { projPolicy: { bindings: [] } }); S.apply(c.run, T(STAGING)); assert.match((await S.verify(c.run, T(STAGING), ok401)).problems.join("|"), /firestoreServiceAgent/)
})
test("rollback commands touch only the job; the sweep itself and TTL policies are untouched", () => {
  const { st, run } = cloud(STAGING), t = T(STAGING); S.apply(run, t); const n = st.mutations.length
  assert.equal(S.pause(run, t).status, 0); assert.equal(st.jobs[S.JOB].state, "PAUSED"); assert.equal(S.removeJob(run, t).status, 0); assert.deepEqual(Object.keys(st.jobs), [])
  assert.deepEqual(st.mutations.slice(n).map((m) => m.split(" ").slice(0, 3).join(" ")), ["scheduler jobs pause", "scheduler jobs delete"])
  assert.ok(!st.mutations.some((m) => /ttl|functions|firestore/.test(m)))
})
test("deploy tooling: manifests and scripts agree on 52 functions, the private HTTP trigger and the migration step; no force deploy anywhere", () => {
  for (const f of ["scripts/staging/verify-staging.ps1", "scripts/staging/deploy-staging.ps1"]) { const t = read(f); assert.ok(!/\b51\b/.test(t), `${f} still says 51`) }
  assert.match(read("scripts/staging/verify-staging.ps1"), /-ne 52/); assert.match(read("scripts/staging/verify-staging.ps1"), /poi-scheduler\.js verify --project \$Project/)
  assert.match(read("scripts/staging/deploy-staging.ps1"), /SCHEDULER\.md/); for (const f of ["deploy-staging.ps1", "poi-scheduler.ps1", "verify-staging.ps1"]) assert.ok(!/--force|\s-Force\b/.test(read(`scripts/staging/${f}`).replace(/<#[\s\S]*?#>/g, "")), f)
  const ps = read("scripts/staging/poi-scheduler.ps1"); assert.match(ps, /functions:delete poiSweep --region africa-south1 --project \$Project/); assert.match(ps, /Type the project id/)
  assert.match(read("functions/scripts/check-manifest.js"), /invoker/)
})
