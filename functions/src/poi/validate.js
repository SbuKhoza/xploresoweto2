"use strict"
const V = require("../lib/validate")
const clock = require("../lib/clock")
const { sha256hex } = require("../lib/crypto")
const { RELATIONSHIPS, GENDERS, BUILDS, TIMES, LIMITS, NOTICE_VERSION } = require("./constants")
const { scanPublicText } = require("./text")

const TEXT = { fullName: [2, 80], otherName: [1, 80], ageApprox: [1, 30], height: [1, 40], hairColour: [1, 30], eyeColour: [1, 30], distinguishingFeatures: [1, 300], clothing: [1, 200],
  township: [2, 60], area: [2, 100], circumstances: [10, 800], policeStation: [1, 80], policeReference: [1, 40] }
const PUBLIC_FIELDS = ["fullName", "otherName", "ageApprox", "height", "hairColour", "eyeColour", "distinguishingFeatures", "clothing", "township", "area", "circumstances", "policeStation"]

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

// A public text field: validated for length/control characters AND scanned. Returns the trimmed text; collects moderator flags.
function publicText(v, name, flags, { required = false } = {}) {
  const [min, max] = TEXT[name]
  const s = required ? V.str(v, name, { min, max }) : V.optStr(v, name, { max })
  if (s === undefined) return undefined
  if (s.length < min) throw V.bad(`${name} is too short`)
  const scan = scanPublicText(s)
  if (scan.refuse) throw V.bad(`${name}: ${scan.refuse}`)
  for (const f of scan.flags) flags.add(`${name}:${f}`)
  return s
}

// -> the stored shape (public draft + private reporter/safeguarding) and moderator flags. Never trusts client-chosen state or type.
function validateReport(data) {
  const flags = new Set()
  const d = V.object(data.payload ?? data, "payload")
  V.onlyKeys(d, ["person", "physical", "disappearance", "reporter", "safeguarding", "declarations", "imageFiles"], "payload")
  const p = V.object(d.person, "person"), ph = V.object(d.physical, "physical"), di = V.object(d.disappearance, "disappearance"), re = V.object(d.reporter, "reporter")
  const sg = V.object(d.safeguarding, "safeguarding"), dc = V.object(d.declarations, "declarations")
  V.onlyKeys(p, ["fullName", "otherName", "ageKnown", "age", "ageApprox", "gender"], "person")
  V.onlyKeys(ph, ["height", "build", "hairColour", "eyeColour", "distinguishingFeatures", "clothing"], "physical")
  V.onlyKeys(di, ["dateLastSeen", "timeOfDay", "township", "area", "circumstances", "policeStation", "policeReference"], "disappearance")
  V.onlyKeys(re, ["name", "relationship", "phone", "email"], "reporter")
  V.onlyKeys(sg, ["possiblyUnder18", "vulnerable", "safetyConcerns", "reportedToPolice"], "safeguarding")
  V.onlyKeys(dc, ["authority", "accuracy", "privacyNotice"], "declarations")
  if (dc.authority !== true || dc.accuracy !== true || dc.privacyNotice !== true) throw V.bad("declarations-required")

  const person = { fullName: publicText(p.fullName, "fullName", flags, { required: true }), otherName: publicText(p.otherName, "otherName", flags) || null }
  if (typeof p.ageKnown !== "boolean") throw V.bad("ageKnown must be true or false")
  if (p.ageKnown) { person.age = V.intRange(p.age, "age", 0, 120); person.ageApprox = null }
  else { person.age = null; person.ageApprox = publicText(p.ageApprox, "ageApprox", flags) || null }
  person.ageKnown = p.ageKnown
  person.gender = p.gender === undefined || p.gender === null || p.gender === "" ? null : V.oneOf(p.gender, "gender", GENDERS)

  const physical = {
    height: publicText(ph.height, "height", flags) || null, build: ph.build === undefined || ph.build === null || ph.build === "" ? null : V.oneOf(ph.build, "build", BUILDS),
    hairColour: publicText(ph.hairColour, "hairColour", flags) || null, eyeColour: publicText(ph.eyeColour, "eyeColour", flags) || null,
    distinguishingFeatures: publicText(ph.distinguishingFeatures, "distinguishingFeatures", flags) || null, clothing: publicText(ph.clothing, "clothing", flags) || null,
  }
  const today = clock.todaySAST(), date = V.ymd(di.dateLastSeen, "dateLastSeen")
  if (date > today) throw V.bad("date-in-future")
  if (date < addDays(today, -LIMITS.MAX_DATE_AGE_DAYS)) throw V.bad("date-too-old")
  let timeOfDay = null
  if (di.timeOfDay !== undefined && di.timeOfDay !== null && di.timeOfDay !== "") {
    const t = V.str(di.timeOfDay, "timeOfDay", { max: 9 })
    if (!TIMES.includes(t) && !/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw V.bad("Invalid timeOfDay")
    timeOfDay = t
  }
  const policeReference = V.optStr(di.policeReference, "policeReference", { max: TEXT.policeReference[1] }) || null
  if (policeReference) { const sc = scanPublicText(policeReference); if (sc.refuse === "contains-identity-number" || sc.refuse === "contains-email" || sc.refuse === "contains-link") throw V.bad(`policeReference: ${sc.refuse}`) }
  const disappearance = { dateLastSeen: date, timeOfDay, township: publicText(di.township, "township", flags, { required: true }), area: publicText(di.area, "area", flags, { required: true }),
    circumstances: publicText(di.circumstances, "circumstances", flags, { required: true }), policeStation: publicText(di.policeStation, "policeStation", flags) || null, policeReference }
  const reporter = { name: V.str(re.name, "reporter name", { min: 2, max: 80 }), relationship: V.oneOf(re.relationship, "relationship", RELATIONSHIPS), phone: V.optPhone(re.phone, "phone"), email: V.email(re.email) }
  if (!reporter.phone) throw V.bad("phone is required")
  const yn = (v, name, list) => V.oneOf(v, name, list)
  const safeguarding = { possiblyUnder18: yn(sg.possiblyUnder18, "possiblyUnder18", ["yes", "no", "unsure"]), vulnerable: sg.vulnerable === true, safetyConcerns: sg.safetyConcerns === true, reportedToPolice: yn(sg.reportedToPolice, "reportedToPolice", ["yes", "no", "unsure"]) }
  const child = safeguarding.possiblyUnder18 !== "no" || (person.ageKnown && person.age < 18) || !person.ageKnown && !person.ageApprox
  safeguarding.requiresSafeguarding = child || safeguarding.vulnerable || safeguarding.safetyConcerns
  const risk = []
  if (child) risk.push("child-or-unknown-age"); if (safeguarding.vulnerable) risk.push("vulnerable"); if (safeguarding.safetyConcerns) risk.push("safety-concern")
  const fingerprint = sha256hex([person.fullName.toLowerCase(), date, disappearance.township.toLowerCase()].join("|")).slice(0, 32)
  const imageFiles = Array.isArray(d.imageFiles) ? d.imageFiles : d.imageFiles === undefined ? [] : null
  if (!imageFiles || imageFiles.length > LIMITS.MAX_IMAGES) throw V.bad(`imageFiles must be a list of at most ${LIMITS.MAX_IMAGES} files`)
  const files = imageFiles.map((f) => { const s = V.str(f, "image file", { max: 60 }); if (!/^[A-Za-z0-9_-]{6,48}\.(jpg|jpeg|png|webp)$/i.test(s)) throw V.bad("Invalid image file name"); return s })
  if (new Set(files).size !== files.length) throw V.bad("Duplicate image file")
  return { person, physical, disappearance, reporter, safeguarding, riskFlags: risk, flags: [...flags], fingerprint, files, noticeVersion: NOTICE_VERSION }
}

const OVERRIDABLE = ["otherName", "distinguishingFeatures", "clothing", "area", "circumstances"]
// Moderator-supplied replacement text for public fields (e.g. to remove a street address). Scanned strictly: a flagged phrase can NOT be published.
function validateOverrides(o) {
  if (o === undefined || o === null) return {}
  const x = V.object(o, "overrides"); V.onlyKeys(x, OVERRIDABLE, "overrides")
  const out = {}
  for (const k of OVERRIDABLE) {
    if (x[k] === undefined) continue
    if (x[k] === null || x[k] === "") { if (k === "area" || k === "circumstances") throw V.bad(`${k} cannot be empty`); out[k] = null } else out[k] = V.str(x[k], k, { min: TEXT[k][0], max: TEXT[k][1] })
  }
  return out
}
// The ONLY place public data is assembled: an explicit allow-list, then a final strict scan of every public text value.
function buildPublic(sub, { overrides = {}, showPoliceReference = false, imageUrls, imagePaths, expiresAtMs, nowMs, Timestamp, serverTs }) {
  const pr = sub.person, ph = sub.physical, di = sub.disappearance
  const text = { otherName: pr.otherName, distinguishingFeatures: ph.distinguishingFeatures, clothing: ph.clothing, area: di.area, circumstances: di.circumstances, ...overrides }
  const strict = { fullName: pr.fullName, ageApprox: pr.ageApprox, height: ph.height, hairColour: ph.hairColour, eyeColour: ph.eyeColour, township: di.township, policeStation: di.policeStation, ...text }
  for (const [k, v] of Object.entries(strict)) {
    if (!v) continue
    const sc = scanPublicText(v)
    if (sc.refuse) throw V.bad(`public-text-${sc.refuse}:${k}`)
    if (sc.flags.length) throw V.bad(`public-text-${sc.flags[0]}:${k}`)
  }
  return {
    kind: "missing", status: "published", name: pr.fullName, nameLower: pr.fullName.toLowerCase(), otherName: text.otherName || null,
    ageYears: pr.ageKnown ? pr.age : null, ageText: pr.ageKnown ? String(pr.age) : pr.ageApprox || null, gender: pr.gender || null,
    height: ph.height || null, build: ph.build || null, hairColour: ph.hairColour || null, eyeColour: ph.eyeColour || null,
    distinguishingFeatures: text.distinguishingFeatures || null, clothing: text.clothing || null,
    lastSeenDate: di.dateLastSeen, lastSeenTime: di.timeOfDay || null, township: di.township, townshipLower: di.township.toLowerCase(), area: text.area, circumstances: text.circumstances,
    policeStation: di.policeStation || null, policeReference: showPoliceReference ? di.policeReference || null : null,
    imageUrls, imagePaths, publishedAt: serverTs, updatedAt: serverTs, expiresAt: Timestamp.fromMillis(expiresAtMs),
  }
}
module.exports = { validateReport, validateOverrides, buildPublic, PUBLIC_FIELDS, OVERRIDABLE, addDays }
