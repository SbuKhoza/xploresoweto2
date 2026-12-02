// Turns a failure into something the person can act on, and says which step to fix. Messages are generic: no names, contact details, file names or paths.
import { MESSAGES_BY_REASON } from "./constants"
import { SAFE_IMAGE_BYTES, formatSize } from "./photos"

const NETWORK_CODES = /^(unavailable|deadline-exceeded|internal|network-request-failed|retry-limit-exceeded|canceled)$/
const SESSION_CODES = /^(unauthenticated|auth\/.*|storage\/unauthenticated)$/

/**
 * -> { kind, title, message, step|null, action: "try-again" | "fix-step" | "sign-in" }
 * `phase`: "upload" | "send" | "check". `e.imageIndex` (set by uploadPending) says which photo failed.
 */
export function describeFailure(e, phase = "send") {
  const code = String(e?.code || "").replace(/^functions\//, ""), raw = String(e?.rawMessage || "")
  const idx = Number.isInteger(e?.imageIndex) ? e.imageIndex : null
  const msg = String(e?.message || "")
  if (SESSION_CODES.test(code) || /sign in/i.test(msg) && code === "unauthenticated")
    return { kind: "session", title: "Please sign in again", message: "Your session has expired. Sign in again, then come back and press Try again. Your answers on this screen are kept while the app stays open.", step: null, action: "sign-in" }
  if (/^image-too-large/.test(raw) || /larger than 5 MB/i.test(msg))
    return { kind: "photo-too-large", title: "A photo is too large", message: `A photo is over the size limit and could not be made smaller (limit ${formatSize(SAFE_IMAGE_BYTES)}). Replace or remove it, then try again.`, step: 1, action: "fix-step", imageIndex: idx }
  if (/not-an-image|corrupt-image|image-too-small|image-dimensions/.test(raw))
    return { kind: "photo-invalid", title: "A photo can't be used", message: "One of the photos could not be used. Replace or remove it, then try again.", step: 1, action: "fix-step", imageIndex: idx }
  if (MESSAGES_BY_REASON[raw]) return { kind: "server-rule", title: "Not sent", message: MESSAGES_BY_REASON[raw], step: null, action: "try-again" }
  if (NETWORK_CODES.test(code) || /network|offline|failed to fetch|timeout/i.test(msg))
    return { kind: "network", title: "Network connection failed", message: `We couldn't reach the server. Check your connection and press Try again.${phase === "send" ? " Your photos are already uploaded and will not be sent again." : " Photos that already uploaded will not be sent again."}`, step: null, action: "try-again" }
  if (idx !== null || phase === "upload")
    return { kind: "photo-upload", title: "Photo upload failed", message: idx !== null ? `Photo ${idx + 1} could not be uploaded. Photos that already uploaded will not be sent again. Press Try again.` : "A photo could not be uploaded. Press Try again.", step: 1, action: "fix-step", imageIndex: idx }
  return { kind: "submit", title: "Report not sent", message: "The report could not be sent. Your answers and photos are still here. Press Try again; no duplicate report will be created.", step: null, action: "try-again" }
}
