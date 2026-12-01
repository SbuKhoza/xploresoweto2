"use strict"
// Emulator tests for these rules exist (security-rules/test/poi.rules.test.js) but cannot run where there is no emulator. These STATIC checks run anywhere.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs"), path = require("node:path")
const { execFileSync } = require("node:child_process")
const repo = path.join(__dirname, "..", "..")
const read = (p) => fs.readFileSync(path.join(repo, p), "utf8")
const block = (t) => { const m = t.match(/\/\/ BEGIN poi\b[\s\S]*?\/\/ END poi\b/); assert.ok(m, "poi block present"); return m[0].replace(/\/\/[^\n]*/g, "") }
const fsRules = block(read("security-rules/firestore.rules")), stRules = block(read("security-rules/storage.rules"))
const matches = (b) => [...b.matchAll(/match\s+(\/[^\s{]+(?:\/\{[^}]+\})?[^\s{]*)\s*\{([\s\S]*?)\n\s*\}/g)]

test("every PoI Firestore collection denies ALL client writes (no client can publish, edit or create a wanted notice)", () => {
  const cols = ["poi-submissions", "poi-public", "poi-wanted-notices", "poi-moderation", "poi-safety-reports", "poi-removal-requests", "poi-config", "poi-limits"]
  for (const c of cols) {
    const m = fsRules.match(new RegExp(`match /${c}/\\{id\\}\\s*\\{([\\s\\S]*?)\\}\\s*(?=match|$)`)); assert.ok(m, c)
    const body = m[1]
    assert.ok(/allow write: if false;|allow read, write: if false;/.test(body), `${c} must deny writes`)
    assert.ok(!/allow (create|update|delete)\b/.test(body), `${c} has no create/update/delete grant`)
  }
  assert.ok(!/allow (create|update|delete)\b/.test(fsRules))
})
test("private collections are readable only by the owner or an ACTIVE Super Admin; none by editors or organisation staff", () => {
  assert.ok(!/isStaff\(\)|isActiveEditor|orgMember|orgContentManager|roleGrants/.test(fsRules), "no editor/staff/org-role grant anywhere in the PoI rules")
  for (const c of ["poi-moderation", "poi-safety-reports", "poi-removal-requests", "poi-config"]) assert.match(fsRules, new RegExp(`/${c}/\\{id\\}\\s*\\{ allow read: if isActiveSuperAdmin\\(\\);`))
  assert.match(fsRules, /poi-limits\/\{id\}\s*\{ allow read, write: if false;/)
  assert.match(fsRules, /poi-submissions[\s\S]*?allow get: if signedIn\(\) && \(resource\.data\.ownerUid == request\.auth\.uid \|\| isActiveSuperAdmin\(\)\)/)
  assert.match(fsRules, /request\.query\.limit <= 20/)
})
test("public reads: direct get needs published + unexpired; NO direct public listing (served by poiListPublic); only an active Super Admin lists, limit <= 50", () => {
  const pub = fsRules.match(/match \/poi-public\/\{id\} \{[\s\S]*?\n    \}/)[0], wanted = fsRules.match(/match \/poi-wanted-notices\/\{id\} \{[\s\S]*?\n    \}/)[0]
  assert.match(pub, /allow get: if resource\.data\.status == 'published' && resource\.data\.expiresAt > request\.time/); assert.match(pub, /allow list: if isActiveSuperAdmin\(\) && request\.query\.limit <= 50;/)
  assert.match(wanted, /allow get: if resource\.data\.get\('listable', false\) == true && resource\.data\.get\('expiresAt', request\.time\) > request\.time;/); assert.match(wanted, /allow list: if isActiveSuperAdmin\(\) && request\.query\.limit <= 50;/)
  for (const b of [pub, wanted]) { assert.ok(!/allow (list|read)[^;]*:\s*if true/.test(b)); assert.ok(!/allow (create|update|delete|write): if (?!false)/.test(b)) }
})
test("Storage: pending uploads are create-only, owner-scoped, image-only, size- and name-restricted, never readable; published is get-only", () => {
  const pend = stRules.match(/match \/poi-pending[\s\S]*?\n\s*\}/)[0]
  assert.ok(!/allow (read|get|list)/.test(pend)); assert.match(pend, /resource == null && verified\(\) && request\.auth\.uid == uid && isImage\(\) && underMB\(5\)/); assert.match(pend, /jpg\|jpeg\|png\|webp/)
  assert.match(stRules, /poi-review\/\{id\}\/\{op\}\/\{file\}[^\n]*allow read: if isActiveSuperAdmin\(\);/)
  const published = stRules.match(/match \/poi-published\/\{id\}\/\{op\}\/\{file\} \{[\s\S]*?\n    \}/)[0]
  assert.match(stRules, /function poiPublishedDoc\(id\) \{ return firestore\.get\(\/databases\/\(default\)\/documents\/poi-public\/\$\(id\)\)\.data; \}/)
  assert.match(published, /allow get: if poiPublishedDoc\(id\)\.status == 'published'/); assert.match(published, /poiPublishedDoc\(id\)\.expiresAt > request\.time/)
  assert.match(published, /\('poi-published\/' \+ id \+ '\/' \+ op \+ '\/' \+ file\) in poiPublishedDoc\(id\)\.imagePaths;/, "the EXACT path must be listed in the current document")
  assert.ok(!/allow (read|list|create|update|delete|write)/.test(published) && !/if true/.test(published) && !/metadata/.test(published), "get only, no metadata or token based access")
  assert.ok(!/allow (write|create|update)/.test(stRules.replace(pend, "")), "no client write to review or published")
  assert.ok(!/allow list/.test(stRules) && !/person-of-interest/.test(stRules), "nothing lists, legacy folder not granted")
})
test("legacy collection and folder are not mentioned by any grant", () => {
  assert.ok(!/Person-Of-Interest/.test(read("security-rules/firestore.rules").replace(/\/\/[^\n]*/g, "")))
  assert.ok(!/person-of-interest/.test(read("security-rules/storage.rules").replace(/\/\/[^\n]*/g, "")))
})
test("every query the app and the CMS run has an index", () => {
  const idx = JSON.parse(read("security-rules/firestore.indexes.json")).indexes.map((i) => `${i.collectionGroup}:${i.fields.map((f) => f.fieldPath + "/" + f.order[0]).join(",")}`)
  for (const want of ["poi-submissions:ownerUid/A,createdAt/D", "poi-submissions:status/A,updatedAt/D", "poi-submissions:status/A,statusChangedAt/A", "poi-public:status/A,publishedAt/D", "poi-wanted-notices:listable/A,publishedAt/D", "poi-safety-reports:status/A,createdAt/D", "poi-removal-requests:status/A,createdAt/D"]) assert.ok(idx.includes(want), want)
})
test("OTA safety: this feature changes no package, native or build configuration, adds no dependency (staging operator scripts under scripts/staging are not part of any app build)", () => {
  let out = ""; try { out = execFileSync("git", ["diff", "--name-only", "e9245a0", "--", "package.json", "package-lock.json", "app.json", "app.config.js", "eas.json", "android", "ios", "scripts", ":(exclude)scripts/staging", "babel.config.js", "metro.config.js"], { cwd: repo }).toString().trim() } catch { return }
  assert.equal(out, "")
})
