#!/usr/bin/env node
"use strict"
/**
 * READ-ONLY assessment of the legacy `Person-Of-Interest` collection. It never writes (the only Firestore call is `.get()`), never prints names,
 * descriptions, locations, image URLs or comments (ids, shapes and finding codes only), and refuses production.
 *   node scripts/poi-legacy-assessment.js --project xploresoweto-staging [--out report.json]
 *   node scripts/poi-legacy-assessment.js --input records.json          (offline; { "<id>": {...}, ... } exported by someone authorised)
 * The assessment is advice for a human decision. NOTHING here migrates, publishes or deletes any record (see docs/poi/LEGACY.md).
 */
const fs = require("fs")
const { classifyLegacy, summarise } = require("../src/poi/legacy")
const argv = process.argv.slice(2)
const arg = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined }
const die = (m) => { console.error(`\nERROR: ${m}\n`); process.exit(1) }
const finish = (rows, source) => {
  const report = { source, readOnly: true, generatedAt: new Date().toISOString(), summary: summarise(rows), records: rows }
  console.log(`Assessed ${rows.length} legacy records (read-only). Public-eligible under the new feature: ${report.summary.publicEligible} (always 0: legacy records never become public automatically).`)
  console.log(JSON.stringify(report.summary, null, 2))
  const o = arg("out"); if (o) { fs.writeFileSync(o, JSON.stringify(report, null, 2)); console.log(`Report written to ${o}`) }
}
;(async () => {
  const input = arg("input")
  if (input) { const data = JSON.parse(fs.readFileSync(input, "utf8")); return finish(Object.entries(data).map(([id, d]) => classifyLegacy(id, d)), `file:${input}`) }
  const project = arg("project"); if (!project) die("Pass --project <staging project id> or --input <file>.")
  if (project === "xploresoweto") die("This script never runs against production data. Ask an authorised person to export the records and use --input.")
  if (project !== "xploresoweto-staging" && !process.env.FIRESTORE_EMULATOR_HOST) die("Only the staging project or the local emulator can be read.")
  const admin = require("firebase-admin"); admin.initializeApp({ projectId: project })
  const snap = await admin.firestore().collection("Person-Of-Interest").limit(5000).get()
  finish(snap.docs.map((d) => classifyLegacy(d.id, d.data())), `firestore:${project}`)
})().catch((e) => die(e.message))
