"use strict"
// Person of Interest housekeeping scheduler: an EXTERNAL Cloud Scheduler job that calls the private HTTP function `poiSweep`.
// Why external: Cloud Scheduler is not available in africa-south1, where every function, Firestore and Storage live. The job lives in europe-west1 and only
// carries a schedule and an identity; it holds no data.
//
// PURE planning + an injectable `run(args)` (gcloud) and `probe(url, method)` (HTTP), so every decision is unit-tested offline. Nothing here runs against the cloud
// unless the CLI is invoked with an explicit --apply. The function URL is ALWAYS resolved from the deployed function; no endpoint is stored anywhere.
const path = require("node:path")
const { ENVIRONMENTS } = require(path.join(__dirname, "..", "..", "config", "environments"))

const FUNCTION = "poiSweep", JOB = "poi-sweep", SCHEDULE = "0 */6 * * *", TIME_ZONE = "Africa/Johannesburg", ATTEMPT_DEADLINE = "300s", FUNCTION_REGION = "africa-south1", SCHEDULER_REGION = "europe-west1"
const INVOKE_ROLES = ["roles/run.invoker", "roles/run.admin"] // roles that let a principal call a Cloud Run service (owner/editor also can: reported separately)
const BROAD = ["allUsers", "allAuthenticatedUsers"]
const EXPECTED_TTL_POLICIES = 5
const STORAGE_AGENT_ROLE = "roles/firebaserules.firestoreServiceAgent"

const serviceAccountFor = (project) => `poi-scheduler@${project}.iam.gserviceaccount.com`
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// Project must be exactly one of the two known projects. Production is refused unless the operator ALSO sets POI_SCHEDULER_CONFIRM_PRODUCTION to the production project id.
function resolveTarget(project, env = process.env) {
  const problems = []
  if (project !== ENVIRONMENTS.staging.projectId && project !== ENVIRONMENTS.production.projectId) problems.push(`"${project || ""}" is not an allowed project`)
  if (project === ENVIRONMENTS.production.projectId && env.POI_SCHEDULER_CONFIRM_PRODUCTION !== project) problems.push("production needs POI_SCHEDULER_CONFIRM_PRODUCTION=xploresoweto (typed deliberately, never set by the scripts)")
  return { ok: problems.length === 0, problems, project, functionRegion: FUNCTION_REGION, schedulerRegion: SCHEDULER_REGION, serviceAccount: serviceAccountFor(project) }
}

const desiredJob = (uri, project) => ({ schedule: SCHEDULE, timeZone: TIME_ZONE, uri: normalizeEndpoint(uri), httpMethod: "POST", oidcEmail: serviceAccountFor(project), audience: uri, attemptDeadline: ATTEMPT_DEADLINE })
const normalizeEndpoint = (uri) =>
  typeof uri === "string" ? uri.replace(/^(https:\/\/[^/?#]+)\/$/, "$1") : uri

function normalizeJob(j) {
  const h = (j && j.httpTarget) || {}, o = h.oidcToken || {}
  return { schedule: j && j.schedule, timeZone: j && j.timeZone, uri: normalizeEndpoint(h.uri), httpMethod: h.httpMethod, oidcEmail: o.serviceAccountEmail, audience: o.audience, attemptDeadline: j && j.attemptDeadline }
}
const jobFlags = (d, t) => [`--location=${t.schedulerRegion}`, `--project=${t.project}`, `--schedule=${d.schedule}`, `--time-zone=${d.timeZone}`, `--uri=${d.uri}`, "--http-method=POST", `--oidc-service-account-email=${d.oidcEmail}`, `--oidc-token-audience=${d.audience}`, `--attempt-deadline=${d.attemptDeadline}`]

// gcloud JSON helper: returns { ok, data }
function json(run, args) {
  const r = run([...args, "--format=json"])
  if (r.status !== 0) return { ok: false, data: null, stderr: r.stderr || "" }
  try { return { ok: true, data: JSON.parse(r.stdout || "null") } } catch { return { ok: false, data: null, stderr: "unparseable output" } }
}
const notFound = (r) => !r.ok && /NOT_FOUND|not found|does not exist|404/i.test(r.stderr || "")

function describeFunction(run, t) {
  const r = json(run, ["functions", "describe", FUNCTION, "--v2", `--region=${t.functionRegion}`, `--project=${t.project}`])
  if (!r.ok) return { ok: false, error: notFound(r) ? "the poiSweep function is not deployed" : `could not describe poiSweep: ${r.stderr}` }
  const d = r.data || {}, uri = d.serviceConfig && d.serviceConfig.uri, service = d.serviceConfig && d.serviceConfig.service
  if (!uri || !/^https:\/\//.test(uri)) return { ok: false, error: "the deployed function has no HTTPS uri (is it still the old scheduled trigger?)" }
  if (d.state !== "ACTIVE") return { ok: false, error: `poiSweep is ${d.state}, not ACTIVE` }
  return { ok: true, uri, service: String(service || "").split("/").pop() || FUNCTION.toLowerCase(), raw: d }
}

// PLAN: read-only. Returns the ordered actions an apply would take (empty = already converged) and any blockers.
function plan(run, t) {
  const out = { blockers: [], actions: [], facts: {} }
  const fn = describeFunction(run, t)
  if (!fn.ok) { out.blockers.push(fn.error); return out }
  out.facts.uri = fn.uri; out.facts.service = fn.service
  const sa = json(run, ["iam", "service-accounts", "describe", t.serviceAccount, `--project=${t.project}`])
  if (!sa.ok) { if (notFound(sa)) out.actions.push({ type: "create-service-account", args: ["iam", "service-accounts", "create", "poi-scheduler", `--project=${t.project}`, "--display-name=PoI housekeeping scheduler"] }); else out.blockers.push(`could not read the service account: ${sa.stderr}`) }
  const pol = json(run, ["run", "services", "get-iam-policy", fn.service, `--region=${t.functionRegion}`, `--project=${t.project}`])
  if (!pol.ok) out.blockers.push(`could not read the invoker policy: ${pol.stderr}`)
  else if (!(((pol.data || {}).bindings) || []).some((b) => b.role === "roles/run.invoker" && (b.members || []).includes(`serviceAccount:${t.serviceAccount}`))) out.actions.push({ type: "grant-invoker", args: ["run", "services", "add-iam-policy-binding", fn.service, `--region=${t.functionRegion}`, `--project=${t.project}`, `--member=serviceAccount:${t.serviceAccount}`, "--role=roles/run.invoker"] })
  const want = desiredJob(fn.uri, t.project), job = json(run, ["scheduler", "jobs", "describe", JOB, `--location=${t.schedulerRegion}`, `--project=${t.project}`])
  if (!job.ok) { if (notFound(job)) out.actions.push({ type: "create-job", args: ["scheduler", "jobs", "create", "http", JOB, ...jobFlags(want, t), "--description=Person of Interest housekeeping (calls the private poiSweep function)"] }); else out.blockers.push(`could not read the scheduler job: ${job.stderr}`) }
  else { out.facts.job = normalizeJob(job.data); if (!same(out.facts.job, want)) out.actions.push({ type: "update-job", args: ["scheduler", "jobs", "update", "http", JOB, ...jobFlags(want, t)] }); if (job.data.state && job.data.state !== "ENABLED") out.actions.push({ type: "resume-job", args: ["scheduler", "jobs", "resume", JOB, `--location=${t.schedulerRegion}`, `--project=${t.project}`] }) }
  return out
}
// APPLY: executes the plan once. Idempotent: a converged plan runs nothing, and the job is looked up by name so a second run can never create a duplicate.
function apply(run, t) {
  const p = plan(run, t)
  if (p.blockers.length) return { ok: false, ...p, done: [] }
  const done = []
  for (const a of p.actions) { const r = run(a.args); if (r.status !== 0) return { ok: false, ...p, done, error: `${a.type} failed: ${r.stderr}` }; done.push(a.type) }
  return { ok: true, ...p, done }
}

// VERIFY: read-only checks of what is actually deployed, including inherited IAM and the Cloud Run invoker check. `probe` makes an UNAUTHENTICATED request.
async function verify(run, t, probe) {
  const problems = [], notes = []
  const fn = describeFunction(run, t)
  if (!fn.ok) return { ok: false, problems: [fn.error], notes }
  const svc = json(run, ["run", "services", "describe", fn.service, `--region=${t.functionRegion}`, `--project=${t.project}`])
  if (!svc.ok) problems.push(`cannot read the Cloud Run service: ${svc.stderr}`)
  else {
    const ann = ((svc.data || {}).metadata || {}).annotations || {}
    if (String(ann["run.googleapis.com/invoker-iam-disabled"]) === "true") problems.push("the Cloud Run invoker IAM check is DISABLED on poiSweep: anyone can call it")
    if (ann["run.googleapis.com/ingress"] === undefined) notes.push("ingress annotation not reported")
  }
  const pol = json(run, ["run", "services", "get-iam-policy", fn.service, `--region=${t.functionRegion}`, `--project=${t.project}`])
  if (!pol.ok) problems.push(`cannot read the service IAM policy: ${pol.stderr}`)
  else for (const b of (pol.data || {}).bindings || []) {
    const bad = (b.members || []).filter((m) => BROAD.includes(m))
    if (bad.length) problems.push(`service policy: ${b.role} is granted to ${bad.join(", ")}`)
    if (INVOKE_ROLES.includes(b.role)) for (const m of b.members || []) if (m !== `serviceAccount:${t.serviceAccount}` && !BROAD.includes(m)) problems.push(`service policy: ${m} may invoke poiSweep (${b.role})`)
  }
  if (pol.ok && !(((pol.data || {}).bindings) || []).some((b) => b.role === "roles/run.invoker" && (b.members || []).includes(`serviceAccount:${t.serviceAccount}`))) problems.push("the scheduler service account does not hold roles/run.invoker on poiSweep")
  const proj = json(run, ["projects", "get-iam-policy", t.project])
  if (!proj.ok) problems.push(`cannot read the project IAM policy (inherited permissions): ${proj.stderr}`)
  else for (const b of (proj.data || {}).bindings || []) {
    const bad = (b.members || []).filter((m) => BROAD.includes(m))
    if (bad.length && (INVOKE_ROLES.includes(b.role) || ["roles/owner", "roles/editor"].includes(b.role))) problems.push(`INHERITED project policy: ${b.role} is granted to ${bad.join(", ")}`)
    if (INVOKE_ROLES.includes(b.role)) for (const m of b.members || []) if (m !== `serviceAccount:${t.serviceAccount}`) problems.push(`INHERITED project policy: ${m} holds ${b.role} and can invoke poiSweep`)
    if (["roles/owner", "roles/editor"].includes(b.role)) notes.push(`${b.role} (project administrators) can invoke Cloud Run services: ${(b.members || []).length} principal(s); review them`)
  }
  const want = desiredJob(fn.uri, t.project), job = json(run, ["scheduler", "jobs", "describe", JOB, `--location=${t.schedulerRegion}`, `--project=${t.project}`])
  if (!job.ok) problems.push(notFound(job) ? `scheduler job ${JOB} does not exist in ${t.schedulerRegion}` : `cannot read the scheduler job: ${job.stderr}`)
  else {
    const got = normalizeJob(job.data); for (const k of Object.keys(want)) if (got[k] !== want[k]) problems.push(`job ${k}: expected ${want[k]}, found ${got[k]}`)
    if ((job.data || {}).state !== "ENABLED") problems.push(`job state is ${(job.data || {}).state}`)
  }
  const jobs = json(run, ["scheduler", "jobs", "list", `--location=${t.schedulerRegion}`, `--project=${t.project}`])
  if (jobs.ok) { const mine = (jobs.data || []).filter((j) => String(j.name || "").endsWith(`/jobs/${JOB}`) || (normalizeEndpoint((j.httpTarget || {}).uri) === normalizeEndpoint(fn.uri))); if (mine.length !== 1) problems.push(`expected exactly one scheduler job for poiSweep, found ${mine.length}`) }
  if (probe) for (const method of ["POST", "GET"]) {
    let st; try { st = await probe(fn.uri, method) } catch (e) { problems.push(`unauthenticated ${method} probe could not be made (${e.message}): authentication is unverified`); continue }
    if (st !== 401 && st !== 403) problems.push(`unauthenticated ${method} returned HTTP ${st}, expected 401 or 403`)
  }
  const ttl = json(run, ["firestore", "fields", "ttls", "list", `--project=${t.project}`])
  if (ttl.ok) { const n = (ttl.data || []).length; if (n !== EXPECTED_TTL_POLICIES) problems.push(`expected ${EXPECTED_TTL_POLICIES} Firestore TTL policies, found ${n}`); else notes.push(`${n} Firestore TTL policies present (unchanged by this tooling)`) } else problems.push(`cannot list Firestore TTL policies: ${ttl.stderr}`)
  const num = run(["projects", "describe", t.project, "--format=value(projectNumber)"])
  if (num.status === 0 && num.stdout.trim()) {
    const agent = `serviceAccount:service-${num.stdout.trim()}@gcp-sa-firebasestorage.iam.gserviceaccount.com`
    if (proj.ok && !((proj.data || {}).bindings || []).some((b) => b.role === STORAGE_AGENT_ROLE && (b.members || []).includes(agent))) problems.push(`Storage rules cross-service lookups need ${STORAGE_AGENT_ROLE} on ${agent}`)
  } else notes.push("project number unavailable: Storage-rules agent role not checked")
  return { ok: problems.length === 0, problems, notes, facts: { uri: fn.uri, service: fn.service } }
}
// ROLLBACK helpers
const pause = (run, t) => run(["scheduler", "jobs", "pause", JOB, `--location=${t.schedulerRegion}`, `--project=${t.project}`])
const removeJob = (run, t) => run(["scheduler", "jobs", "delete", JOB, `--location=${t.schedulerRegion}`, `--project=${t.project}`, "--quiet"])

module.exports = { FUNCTION, JOB, SCHEDULE, TIME_ZONE, ATTEMPT_DEADLINE, FUNCTION_REGION, SCHEDULER_REGION, EXPECTED_TTL_POLICIES, STORAGE_AGENT_ROLE, serviceAccountFor, resolveTarget, desiredJob, normalizeJob, plan, apply, verify, pause, removeJob }
