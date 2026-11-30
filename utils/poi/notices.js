// Pure rules for what the app may SHOW. Fail safe: anything malformed, expired, unverified or stale is hidden, never displayed "just in case".
import { MAX_STALE_MS } from "./constants"

export const millis = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : v && typeof v.seconds === "number" ? v.seconds * 1000 : typeof v === "number" ? v : null)
const str = (v) => typeof v === "string" && v.trim().length > 0
const SAFE_IMG = /^https:\/\/(firebasestorage\.googleapis\.com|storage\.googleapis\.com)\//
export const safeImageUrls = (n) => (Array.isArray(n?.imageUrls) ? n.imageUrls.filter((u) => typeof u === "string" && SAFE_IMG.test(u)).slice(0, 5) : [])

export function isDisplayableMissing(n, now = Date.now()) {
  if (!n || typeof n !== "object") return false
  if (n.status !== "published" || n.kind !== "missing") return false
  if (!str(n.name) || !str(n.township)) return false
  const exp = millis(n.expiresAt)
  return exp !== null && exp > now // no usable expiry = hidden
}
// A wanted notice is shown only with COMPLETE official provenance. A record that is merely labelled "wanted" (e.g. a legacy one) is never shown.
export function isDisplayableWanted(n, now = Date.now()) {
  if (!n || typeof n !== "object") return false
  if (n.listable !== true || n.kind !== "wanted") return false
  if (!str(n.name) || !str(n.authority) || !str(n.officialSource) || !str(n.reference)) return false
  if (!n.verification || n.verification.status !== "verified") return false
  const exp = millis(n.expiresAt)
  return exp !== null && exp > now
}
export const displayable = (list, kind, now = Date.now()) => (Array.isArray(list) ? list : []).filter((n) => (kind === "wanted" ? isDisplayableWanted(n, now) : isDisplayableMissing(n, now)))
export const isStale = (fetchedAt, now = Date.now()) => !fetchedAt || now - fetchedAt > MAX_STALE_MS

export const ageLabel = (n) => (n.ageYears !== null && n.ageYears !== undefined ? `${n.ageYears} years` : str(n.ageText) ? `About ${n.ageText}` : "Age unknown")
export const dateLabel = (ymd) => { const d = new Date(`${ymd}T00:00:00`); return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" }) }

// Search by name (also the other known name) and township; optional township / recency filters. Case and surrounding-space insensitive.
export function filterNotices(list, { q = "", township = "", days = 0 } = {}, now = Date.now()) {
  const s = q.trim().toLowerCase(), t = township.trim().toLowerCase()
  return list.filter((n) => {
    if (s && !`${n.name || ""} ${n.otherName || ""} ${n.township || ""} ${n.area || ""}`.toLowerCase().includes(s)) return false
    if (t && String(n.township || "").toLowerCase() !== t) return false
    if (days) { const d = Date.parse(`${n.lastSeenDate}T00:00:00`); if (!(d >= now - days * 86400000)) return false }
    return true
  })
}
export const townshipsOf = (list) => [...new Set(list.map((n) => String(n.township || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b))
// "N" only when the result is complete; "N+" when the query hit its cap, so a capped count is never presented as exact.
export const countLabel = (n, cap) => (n >= cap ? `${cap}+` : String(n))
