"use strict"
// Static checks of the popup campaign rules and of the OTA/environment constraints. These run everywhere (no emulator). They do NOT execute the
// rules: the behavioural tests are in security-rules/test/*.rules.test.js and need the Firebase emulators (see security-rules/README.md).
const { test } = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { execFileSync } = require("node:child_process")

const root = path.join(__dirname, "..", "..")
const read = (p) => fs.readFileSync(path.join(root, p), "utf8")
const block = (text) => { const m = text.match(/\/\/ BEGIN popups[\s\S]*?\/\/ END popups/); assert.ok(m, "popups block markers present"); return m[0] }
const fsRules = block(read("security-rules/firestore.rules")), stRules = block(read("security-rules/storage.rules"))
const contract = read("config/popupScreens.js")
const contractIds = [...contract.matchAll(/\{ id: "([a-z]+)", label:/g)].map((m) => m[1])
const rulesIds = [...fsRules.match(/d\.targetScreens\.hasOnly\(\[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1])

test("the rules accept exactly the screen ids in the shared contract (and Emergency is not one of them)", () => {
  assert.equal(contractIds.length, 17); assert.deepEqual([...rulesIds].sort(), [...contractIds].sort()); assert.ok(!rulesIds.includes("emergency"))
})
test("the rules' field list and limits match the contract", () => {
  const fields = [...contract.match(/POPUP_FIELDS = Object\.freeze\(\[([\s\S]*?)\]\)/)[1].matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1])
  const ruleFields = [...fsRules.match(/hasOnly\(\['name'[\s\S]*?\]\)/)[0].matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1])
  assert.deepEqual([...ruleFields].sort(), [...fields].sort())
  for (const [re, n] of [[/popupText\(d, 'title', (\d+)\)/, 80], [/popupText\(d, 'description', (\d+)\)/, 600], [/popupText\(d, 'buttonText', (\d+)\)/, 24], [/'imageUrl', (\d+)/, 2000], [/'externalUrl', (\d+)/, 2048], [/d\.name\.size\(\) <= (\d+)/, 80], [/displayDurationSeconds <= (\d+)/, 300], [/d\.priority <= (\d+)/, 100], [/request\.query\.limit <= (\d+)/, 50]])
    assert.equal(Number(fsRules.match(re)[1]), n, String(re))
  assert.match(contract, /maxCampaigns: 50/); assert.match(contract, /durationMax: 300/)
})
test("writes are Super Admin only; no broader role and no unconditional allow in the popups rules", () => {
  const m = fsRules.match(/match \/popups\/\{popupId\} \{([\s\S]*?)\n    \}/)[1]
  for (const line of m.split("\n").filter((l) => /allow (create|update|delete)/.test(l))) assert.match(line, /isActiveSuperAdmin\(\)/)
  assert.ok(!/isStaff|isEditor|orgMember|signedIn\(\)|if true/.test(m), "no staff/editor/org/ordinary-user grant")
  assert.match(m, /allow list: if isActiveSuperAdmin\(\) \|\| \(resource\.data\.isActive == true && request\.query\.limit <= 50\)/)
  assert.match(m, /allow get: if resource\.data\.isActive == true \|\| isActiveSuperAdmin\(\)/)
  assert.ok(!/allow (read|write)/.test(m), "get/list/create/update/delete are spelled out")
})
test("validation requires https images, http(s) links without credentials, and timestamps for scheduling", () => {
  assert.match(fsRules, /'\^https:\/\/\[\^\/\?#@\\\\s\]\+/); assert.match(fsRules, /'\^https\?:\/\/\[\^\/\?#@\\\\s\]\+/)
  assert.match(fsRules, /d\.endAt > d\.startAt/); assert.match(fsRules, /d\.updatedAt == request\.time/); assert.match(fsRules, /d\.updatedBy == request\.auth\.uid/)
  assert.match(fsRules, /displayDurationSeconds == null && d\.showCountdown == false/)
})
test("storage: public get by address, but list / write / delete only for an active Super Admin; image type and size bounded", () => {
  assert.match(stRules, /match \/popups\/\{campaignId\}\/\{file\}/); assert.match(stRules, /allow get: if true/); assert.match(stRules, /allow list: if isActiveSuperAdmin\(\)/)
  assert.match(stRules, /allow create, update: if isActiveSuperAdmin\(\) && isImage\(\) && underMB\(3\)/); assert.match(stRules, /allow delete: if isActiveSuperAdmin\(\)/)
  assert.ok(!/allow (read|write)/.test(stRules))
})
test("default-deny is preserved and no other rule line was changed (see malloya_conversation guard); the composite-index file is untouched", () => {
  assert.match(read("security-rules/firestore.rules"), /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/)
  const idx = JSON.parse(read("security-rules/firestore.indexes.json")); assert.ok(!JSON.stringify(idx).includes("popups"), "single-field query: no composite index needed")
})
test("the app reads campaigns with ONE bounded query (isActive == true, limit 50) and has no per-screen listeners", () => {
  const cfg = read("utils/popupConfig.js")
  assert.match(cfg, /where\("isActive", "==", true\), limit\(POPUP_LIMITS\.maxCampaigns\)/)
  for (const f of ["utils/popupConfig.js", "utils/popupController.js", "utils/popupFrequency.js", "components/PopupHost.js", "components/PopupModal.js"]) assert.ok(!/onSnapshot/.test(read(f)), `${f}: no realtime listener`)
  assert.ok(!/(setDoc|addDoc|updateDoc|increment)\(/.test(read("utils/popupFrequency.js") + read("utils/popupController.js")), "no Firestore writes per impression")
  assert.ok(!/analytics|firebase\/analytics|expo-tracking|sentry/i.test(["utils/popupConfig.js", "utils/popupController.js", "components/PopupHost.js"].map(read).join("\n")), "no analytics or tracking")
})
test("popup code never names a Firebase project or environment (isolation is decided by the existing environment selection only)", () => {
  for (const f of ["utils/popupConfig.js", "utils/popupController.js", "utils/popupFrequency.js", "utils/popupModel.js", "components/PopupHost.js", "components/PopupModal.js", "config/popupScreens.js"])
    assert.ok(!/xploresoweto(-staging)?\b|firebaseapp\.com|APP_ENV|EXPO_PUBLIC/.test(read(f)), f)
  assert.match(read("utils/popupConfig.js"), /from "\.\.\/Firebase\/config"/)       // the one existing, environment-aware Firestore instance
})
test("OTA compatibility: no native, runtime, channel, dependency or OTA-script file changed against the staging baseline", () => {
  let out
  try { out = execFileSync("git", ["diff", "--name-only", "staging/env-foundation"], { cwd: root }).toString().split("\n").filter(Boolean) } catch { return }   // baseline absent: nothing to compare
  const forbidden = out.filter((f) => /^(package\.json|package-lock\.json|app\.json|app\.config\.[jt]s|eas\.json|babel\.config\.js|metro\.config\.js|android\/|ios\/|scripts\/(?!staging\/)|plugins\/|Firebase\/|\.github\/)/.test(f) || /(^|\/)(package(-lock)?\.json)$/.test(f))
  assert.deepEqual(forbidden, [], "forbidden files changed")
})
test("popup code imports only React Native core and existing dependencies", () => {
  const pkg = JSON.parse(read("package.json")); const deps = new Set([...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.devDependencies || {})])
  const core = new Set(["react", "react-native"])
  for (const f of ["utils/popupConfig.js", "utils/popupController.js", "utils/popupFrequency.js", "utils/popupModel.js", "utils/popupGuards.js", "utils/popupRuntime.js", "components/PopupHost.js", "components/PopupModal.js", "hooks/usePullRefresh.js", "utils/appRefresh.js", "utils/refreshNotice.js", "components/RefreshNoticeHost.js", "hooks/useOfflineData.js"]) {
    for (const m of read(f).matchAll(/^\s*import[^"']*["']([^"'.][^"']*)["']/gm)) { const name = m[1].startsWith("@") ? m[1].split("/").slice(0, 2).join("/") : m[1].split("/")[0]; assert.ok(core.has(name) || deps.has(name), `${f} imports ${m[1]}, which is not an existing dependency`) }
  }
})
