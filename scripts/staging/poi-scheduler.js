#!/usr/bin/env node
"use strict"
// Operator CLI for the PoI housekeeping scheduler job. READ-ONLY unless --apply is given.
//   node scripts/staging/poi-scheduler.js plan    --project xploresoweto-staging
//   node scripts/staging/poi-scheduler.js apply   --project xploresoweto-staging --apply
//   node scripts/staging/poi-scheduler.js verify  --project xploresoweto-staging
//   node scripts/staging/poi-scheduler.js pause   --project xploresoweto-staging --apply      (rollback step 1)
//   node scripts/staging/poi-scheduler.js remove  --project xploresoweto-staging --apply      (rollback step 2: deletes only the job)
// The project is never inferred from gcloud's active configuration: --project is mandatory and checked against the two known project ids.
const { spawnSync } = require("node:child_process")
const S = require("./poiScheduler")
const win = process.platform === "win32"
const q = (a) => (win && /[\s"*&|<>^%]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)
const run = (args) => { const r = spawnSync(win ? "gcloud.cmd" : "gcloud", win ? args.map(q) : args, { encoding: "utf8", shell: win, timeout: 120000 }); return { status: r.status === null ? 1 : r.status, stdout: r.stdout || "", stderr: (r.stderr || "") + (r.error ? String(r.error.message) : "") } }
const probe = async (url, method) => { const r = await fetch(url, { method, headers: method === "POST" ? { "content-type": "application/json" } : {}, body: method === "POST" ? "{}" : undefined }); return r.status }

async function main(argv) {
  const [cmd, ...rest] = argv, opt = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined }, apply = rest.includes("--apply")
  const t = S.resolveTarget(opt("--project"))
  if (!t.ok) { console.error(`BLOCKED: ${t.problems.join("; ")}`); return 2 }
  if (!run(["--version"]).stdout) { console.error("BLOCKED: gcloud is not installed or not on PATH"); return 2 }
  console.log(`Project ${t.project} | function ${S.FUNCTION} (${t.functionRegion}) | scheduler job ${S.JOB} (${t.schedulerRegion}) | ${apply ? "APPLY" : "read-only"}`)
  if (cmd === "plan" || (cmd === "apply" && !apply)) { const p = S.plan(run, t); console.log(JSON.stringify(p, null, 2)); if (cmd === "apply") console.log("DRY RUN: add --apply to execute the actions above."); return p.blockers.length ? 1 : 0 }
  if (cmd === "apply") { const r = S.apply(run, t); console.log(JSON.stringify(r, null, 2)); return r.ok ? 0 : 1 }
  if (cmd === "verify") { const v = await S.verify(run, t, probe); console.log(JSON.stringify(v, null, 2)); return v.ok ? 0 : 1 }
  if ((cmd === "pause" || cmd === "remove") && apply) { const r = (cmd === "pause" ? S.pause : S.removeJob)(run, t); console.log(r.status === 0 ? `${cmd}: done` : `${cmd} failed: ${r.stderr}`); return r.status === 0 ? 0 : 1 }
  if (cmd === "pause" || cmd === "remove") { console.log(`DRY RUN: would ${cmd} job ${S.JOB}. Add --apply.`); return 0 }
  console.error("usage: poi-scheduler.js <plan|apply|verify|pause|remove> --project <id> [--apply]"); return 2
}
main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`FAILED: ${e.message}`); process.exit(1) })
