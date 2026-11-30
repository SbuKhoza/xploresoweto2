// Pure campaign logic (no React, no Firebase): normalising a stored document, deciding if it may be shown, and ordering. Everything here is
// evaluated locally on the device from the cached configuration, so scheduling needs no extra reads.
import { toExternalUrl } from "./externalLink"
import { DEFAULT_FREQUENCY, POPUP_FREQUENCIES, POPUP_LIMITS, isPopupScreenId, POPUP_SCREEN_IDS } from "../config/popupScreens"

const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "")
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null)

/** Firestore Timestamp | {seconds} | Date | ms number | ISO string -> epoch ms, or null. */
export const toMs = (v) => {
  if (v == null) return null
  if (typeof v === "number") return Number.isFinite(v) ? v : null
  if (typeof v === "string") { const t = Date.parse(v); return Number.isFinite(t) ? t : null }
  if (v instanceof Date) { const t = v.getTime(); return Number.isFinite(t) ? t : null }
  if (typeof v.toMillis === "function") { try { return toMs(v.toMillis()) } catch { return null } }
  if (typeof v.seconds === "number") return v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1e6)
  return null
}

const toImageUrl = (v) => { const u = toExternalUrl(v); return u && u.length <= POPUP_LIMITS.imageUrl ? u : "" }

/**
 * A usable campaign, or null when the document is unusable. Never throws; never trusts the stored shape.
 *  - unknown screen ids are dropped; a campaign with no known screen (and allScreens !== true) is unusable, it is NEVER treated as "all screens"
 *  - an external URL is shown only when it passes the same http(s) validation as the CMS; otherwise there is no button and the image is not tappable
 *  - at least one of heading, text or image is required
 *  - automatic dismissal needs a whole number of seconds in 1..300; anything else falls back to manual dismissal (never a flash)
 */
export const normalizePopup = (raw, id) => {
  try {
    if (!raw || typeof raw !== "object") return null
    const docId = typeof id === "string" && id ? id : typeof raw.id === "string" ? raw.id : ""
    if (!docId) return null
    const title = text(raw.title, POPUP_LIMITS.title)
    const description = text(raw.description, POPUP_LIMITS.description)
    const imageUrl = toImageUrl(raw.imageUrl)
    if (!title && !description && !imageUrl) return null
    const allScreens = raw.allScreens === true
    const targetScreens = [...new Set(Array.isArray(raw.targetScreens) ? raw.targetScreens.filter(isPopupScreenId) : [])]
    if (!allScreens && targetScreens.length === 0) return null
    const d = num(raw.displayDurationSeconds)
    const auto = raw.autoDismiss === true && Number.isInteger(d) && d >= POPUP_LIMITS.durationMin && d <= POPUP_LIMITS.durationMax
    const externalUrl = toExternalUrl(raw.externalUrl)
    return {
      id: docId,
      name: text(raw.name, POPUP_LIMITS.name),
      title, description, imageUrl, externalUrl,
      buttonText: text(raw.buttonText, POPUP_LIMITS.buttonText) || POPUP_LIMITS.defaultButtonText,
      allScreens, targetScreens: allScreens ? [...POPUP_SCREEN_IDS] : targetScreens,
      isActive: raw.isActive === true,
      priority: Math.min(POPUP_LIMITS.priorityMax, Math.max(POPUP_LIMITS.priorityMin, Math.round(num(raw.priority) ?? 0))),
      frequency: POPUP_FREQUENCIES.includes(raw.frequency) ? raw.frequency : DEFAULT_FREQUENCY,
      autoDismiss: auto, durationSeconds: auto ? d : null, showCountdown: auto && raw.showCountdown === true,
      startAt: toMs(raw.startAt), endAt: toMs(raw.endAt), createdAt: toMs(raw.createdAt), updatedAt: toMs(raw.updatedAt),
    }
  } catch { return null }
}

/** Active, started and not expired, judged on the device clock. (Documented: client-side scheduling is not a confidentiality control.) */
export const isInWindow = (p, now) => p.isActive === true && (p.startAt == null || p.startAt <= now) && (p.endAt == null || p.endAt > now)
export const targetsScreen = (p, screenId) => isPopupScreenId(screenId) && p.targetScreens.includes(screenId)

/** Highest priority first; ties: older campaign first, then id, so the order never depends on read order. */
export const comparePopups = (a, b) =>
  b.priority - a.priority || (a.createdAt ?? Infinity) - (b.createdAt ?? Infinity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/**
 * The campaign to show now, or null.
 * @param {object[]} popups normalised campaigns
 * @param {{ now:number, screenId:string, canShow:(p)=>boolean, shownThisVisit:Set<string> }} ctx canShow is the frequency check
 */
export const pickPopup = (popups, { now, screenId, canShow, shownThisVisit }) =>
  (popups || [])
    .filter((p) => p && isInWindow(p, now) && targetsScreen(p, screenId) && !shownThisVisit?.has(p.id) && canShow(p))
    .sort(comparePopups)[0] || null
