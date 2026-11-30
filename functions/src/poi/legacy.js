"use strict"
// Read-only classifier for LEGACY `Person-Of-Interest` records. It never writes and never returns personal content: findings are codes and counts only.
// NO legacy record can become public through it: `publicEligible` is ALWAYS false. A legacy record only becomes a notice if a Super Admin re-enters it through the
// moderated flow (docs/poi/LEGACY.md). `type: "wanted"` on a legacy record is never trusted as an official notice.
const isStr = (v) => typeof v === "string"
const isTs = (v) => v && (typeof v.toMillis === "function" || typeof v.seconds === "number" || typeof v._seconds === "number")

// The original code stored `postedBy` as an id string, while the original render path read it as an object ({ id | uid, name, ... }).
function postedByShape(v) {
  if (v === undefined || v === null || v === "") return "missing"
  if (isStr(v)) return "id"
  if (typeof v === "object" && !Array.isArray(v)) return isStr(v.id) || isStr(v.uid) || isStr(v.userId) ? "object" : "object-without-id"
  return "invalid"
}
const postedById = (v) => (isStr(v) ? v : v && typeof v === "object" ? [v.id, v.uid, v.userId].find(isStr) || null : null)

function classifyLegacy(id, d) {
  const f = []
  if (!d || typeof d !== "object" || Array.isArray(d)) return { id, shape: "malformed", type: "unknown", findings: ["not-an-object"], publicEligible: false, needsManualReview: true }
  const type = isStr(d.type) ? d.type.trim().toLowerCase() : null
  if (type !== "missing" && type !== "wanted") f.push(type ? "unknown-type" : "missing-type")
  if (type === "wanted") f.push("labelled-wanted-untrusted")
  const shape = postedByShape(d.postedBy); if (shape !== "id" && shape !== "object") f.push(`posted-by-${shape}`)
  if (!isStr(d.name) || !d.name.trim()) f.push("missing-name")
  if (d.age !== undefined && !(typeof d.age === "number" || (isStr(d.age) && d.age.trim() !== ""))) f.push("invalid-age")
  if (d.mentalStatus !== undefined && d.mentalStatus !== null && d.mentalStatus !== "") f.push("contains-mental-health-field")
  if (d.comments !== undefined) f.push(Array.isArray(d.comments) ? (d.comments.length ? "has-public-comments" : "empty-comments") : "invalid-comments")
  const imgs = d.images; const n = Array.isArray(imgs) ? imgs.length : 0
  if (imgs === undefined || n === 0) f.push("no-images"); else if (!Array.isArray(imgs) || imgs.some((u) => !isStr(u))) f.push("invalid-images"); else f.push("has-images-with-public-download-urls")
  if (!isStr(d.lastSeenLocation) || !d.lastSeenLocation.trim()) f.push("missing-last-seen-location"); else f.push("last-seen-is-free-text-may-be-an-address")
  if (!isTs(d.postedAt)) f.push("missing-or-invalid-postedAt")
  if (isStr(d.description) && /\b\d{13}\b/.test(d.description)) f.push("possible-identity-number-in-description")
  return { id, shape: shape === "object" || shape === "id" ? "known" : "malformed", postedByShape: shape, type: type || "unknown", imageCount: n, commentCount: Array.isArray(d.comments) ? d.comments.length : 0,
    findings: f, publicEligible: false, needsManualReview: true }
}
function summarise(rows) {
  const by = (fn) => rows.reduce((a, r) => { const k = fn(r); a[k] = (a[k] || 0) + 1; return a }, {})
  const codes = {}; rows.forEach((r) => r.findings.forEach((c) => { codes[c] = (codes[c] || 0) + 1 }))
  return { total: rows.length, byType: by((r) => r.type), byPostedByShape: by((r) => r.postedByShape || "n/a"), findings: codes, publicEligible: rows.filter((r) => r.publicEligible).length }
}
module.exports = { classifyLegacy, summarise, postedByShape, postedById }
