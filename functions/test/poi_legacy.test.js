"use strict"
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs"), os = require("node:os"), path = require("node:path")
const { spawnSync } = require("node:child_process")
const { classifyLegacy, summarise, postedById } = require("../src/poi/legacy")
const legacy = { type: "missing", name: "Fictional Person", age: 30, height: "1.7m", description: "Test", mentalStatus: "Test condition", lastSeenLocation: "1 Test Street", images: ["https://example.test/a.jpg"], postedBy: "uid1", postedAt: { seconds: 1 }, updatedAt: { seconds: 1 }, comments: [{ text: "hi" }] }
test("both historical postedBy shapes are understood; malformed records are handled and never public", () => {
  const a = classifyLegacy("a", legacy), b = classifyLegacy("b", { ...legacy, postedBy: { id: "uid2", name: "X" } })
  assert.equal(a.postedByShape, "id"); assert.equal(b.postedByShape, "object"); assert.equal(postedById({ uid: "u" }), "u"); assert.equal(postedById("u"), "u"); assert.equal(postedById(7), null)
  for (const bad of [null, undefined, 5, "x", [], {}, { type: 7, name: null, images: "x", comments: 3, postedBy: 5, age: {} }]) { const r = classifyLegacy("m", bad); assert.equal(r.publicEligible, false); assert.ok(r.findings.length) }
  assert.ok(a.findings.includes("contains-mental-health-field") && a.findings.includes("has-public-comments") && a.findings.includes("last-seen-is-free-text-may-be-an-address"))
})
test("a record labelled wanted is flagged untrusted and nothing is ever public-eligible", () => {
  const w = classifyLegacy("w", { ...legacy, type: "wanted" }); assert.ok(w.findings.includes("labelled-wanted-untrusted")); assert.equal(w.publicEligible, false)
  assert.equal(summarise([w, classifyLegacy("a", legacy)]).publicEligible, 0)
})
test("findings never contain personal content", () => { assert.ok(!JSON.stringify(classifyLegacy("a", legacy)).match(/Fictional|Test Street|example\.test|Test condition/)) })
test("the assessment script is read-only: no write calls, refuses production, works offline", () => {
  const src = fs.readFileSync(path.join(__dirname, "../scripts/poi-legacy-assessment.js"), "utf8")
  assert.ok(!/\.(set|update|delete|add|create|batch|runTransaction)\(/.test(src)); assert.ok(/\.get\(\)/.test(src))
  const r = spawnSync(process.execPath, [path.join(__dirname, "../scripts/poi-legacy-assessment.js"), "--project", "xploresoweto"], { encoding: "utf8" }); assert.notEqual(r.status, 0); assert.match(r.stderr, /never runs against production/)
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "poi-")), "r.json"); fs.writeFileSync(f, JSON.stringify({ a: legacy, b: null }))
  const o = spawnSync(process.execPath, [path.join(__dirname, "../scripts/poi-legacy-assessment.js"), "--input", f], { encoding: "utf8" }); assert.equal(o.status, 0, o.stderr); assert.match(o.stdout, /Public-eligible under the new feature: 0/)
})
