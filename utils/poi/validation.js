// Client-side checks that mirror functions/src/poi/validate.js so people get fast, specific feedback. The SERVER is the authority: it re-validates everything.
import { MAX_IMAGES, MAX_IMAGE_BYTES } from "./constants"

const SA_ID = /(?<!\d)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{4}[01]\d{2}(?!\d)/
export const scanText = (s) => {
  const t = String(s || "")
  if (SA_ID.test(t.replace(/[\s-]/g, ""))) return "Please remove identity numbers."
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(t)) return "Please remove email addresses."
  if (/https?:\/\/|www\./i.test(t)) return "Please remove links."
  if (/(\d[\s-]?){9,}/.test(t)) return "Please remove phone numbers."
  return null
}
export const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
const len = (v, min, max, label) => { const s = String(v ?? "").trim(); if (s.length < min) return min > 1 ? `${label} must be at least ${min} characters.` : `${label} is required.`; if (s.length > max) return `${label} is too long (max ${max}).`; return null }
const optLen = (v, max, label) => (String(v ?? "").trim() ? len(v, 1, max, label) : null)
const pub = (v, min, max, label, optional) => (optional && !String(v ?? "").trim() ? null : len(v, min, max, label) || scanText(v))

export const emptyDraft = () => ({
  person: { fullName: "", otherName: "", ageKnown: true, age: "", ageApprox: "", gender: "" },
  physical: { height: "", build: "", hairColour: "", eyeColour: "", distinguishingFeatures: "", clothing: "" },
  disappearance: { dateLastSeen: "", timeOfDay: "", township: "", area: "", circumstances: "", policeStation: "", policeReference: "" },
  reporter: { name: "", relationship: "", phone: "", email: "" },
  safeguarding: { possiblyUnder18: "", vulnerable: false, safetyConcerns: false, reportedToPolice: "" },
  declarations: { authority: false, accuracy: false, privacyNotice: false },
  images: [], // { uri, name, state: "local" | "uploaded" }
})

// -> { field: message } for one step (1..4). Empty object = valid.
export function validateStep(step, d, today = ymd(new Date()), existing = 0) {
  const e = {}; const set = (k, m) => { if (m) e[k] = m }
  if (step === 1) {
    set("fullName", pub(d.person.fullName, 2, 80, "Full name"))
    set("otherName", pub(d.person.otherName, 1, 80, "Other name", true))
    if (d.person.ageKnown) { const n = Number(d.person.age); if (d.person.age === "" || !Number.isInteger(n) || n < 0 || n > 120) e.age = "Enter an age between 0 and 120, or choose “I don’t know”." }
    else set("ageApprox", pub(d.person.ageApprox, 1, 30, "Approximate age", true))
    if (d.images.length + existing === 0) e.images = "Add at least one recent photo."
    if (d.images.length + existing > MAX_IMAGES) e.images = `You can add up to ${MAX_IMAGES} photos.`
    // a photo that is unsupported, unreadable or too large stays on screen with its reason; it must be replaced or removed before going on
    if (d.images.some((im) => im.problem || (im.size && im.size > MAX_IMAGE_BYTES))) e.images = "One or more photos need attention. Replace or remove them below."
  }
  if (step === 2) {
    for (const [k, max, label] of [["height", 40, "Height"], ["hairColour", 30, "Hair colour"], ["eyeColour", 30, "Eye colour"], ["distinguishingFeatures", 300, "Distinguishing features"], ["clothing", 200, "Clothing"]]) set(k, pub(d.physical[k], 1, max, label, true))
  }
  if (step === 3) {
    const x = d.disappearance
    if (!/^\d{4}-\d{2}-\d{2}$/.test(x.dateLastSeen)) e.dateLastSeen = "Choose the date the person was last seen."
    else if (x.dateLastSeen > today) e.dateLastSeen = "The date cannot be in the future."
    else if (Date.parse(x.dateLastSeen) < Date.parse(today) - 1825 * 86400000) e.dateLastSeen = "Reports older than 5 years cannot be published here. Please contact SAPS."
    set("township", pub(x.township, 2, 60, "Township")); set("area", pub(x.area, 2, 100, "General area")); set("circumstances", pub(x.circumstances, 10, 800, "Circumstances"))
    set("policeStation", pub(x.policeStation, 1, 80, "Police station", true))
    if (x.policeReference && (len(x.policeReference, 1, 40, "Case number") || scanText(x.policeReference))) e.policeReference = "Check the case number."
  }
  if (step === 4) {
    const r = d.reporter, s = d.safeguarding, c = d.declarations
    set("reporterName", len(r.name, 2, 80, "Your name")); if (!r.relationship) e.relationship = "Choose your relationship to the person."
    if (!/^\+?\d[\d\s-]{8,16}$/.test(r.phone.trim())) e.phone = "Enter a valid phone number."
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email.trim())) e.email = "Enter a valid email address."
    if (!s.possiblyUnder18) e.possiblyUnder18 = "Please answer this question."
    if (!s.reportedToPolice) e.reportedToPolice = "Please answer this question."
    if (!c.authority || !c.accuracy || !c.privacyNotice) e.declarations = "Please confirm all three statements."
  }
  return e
}
export const requiresSafeguarding = (d) => d.safeguarding.possiblyUnder18 !== "no" || (d.person.ageKnown && Number(d.person.age) < 18) || (!d.person.ageKnown && !String(d.person.ageApprox).trim()) || d.safeguarding.vulnerable || d.safeguarding.safetyConcerns

/** True when the draft differs from a blank form (or from `initial`), so Back/Close can warn before anything typed or picked is thrown away. */
export const isDirty = (d, initial = emptyDraft()) => JSON.stringify(d) !== JSON.stringify(initial)

// The exact payload the callable accepts: no type, no status, no ids. imageFiles are the uploaded object names.
export function toPayload(d, files) {
  const o = (s) => { const t = String(s ?? "").trim(); return t === "" ? undefined : t }
  return {
    person: { fullName: d.person.fullName.trim(), otherName: o(d.person.otherName), ageKnown: !!d.person.ageKnown, ...(d.person.ageKnown ? { age: Number(d.person.age) } : { ageApprox: o(d.person.ageApprox) }), gender: o(d.person.gender) },
    physical: { height: o(d.physical.height), build: o(d.physical.build), hairColour: o(d.physical.hairColour), eyeColour: o(d.physical.eyeColour), distinguishingFeatures: o(d.physical.distinguishingFeatures), clothing: o(d.physical.clothing) },
    disappearance: { dateLastSeen: d.disappearance.dateLastSeen, timeOfDay: o(d.disappearance.timeOfDay), township: d.disappearance.township.trim(), area: d.disappearance.area.trim(), circumstances: d.disappearance.circumstances.trim(), policeStation: o(d.disappearance.policeStation), policeReference: o(d.disappearance.policeReference) },
    reporter: { name: d.reporter.name.trim(), relationship: d.reporter.relationship, phone: d.reporter.phone.trim(), email: d.reporter.email.trim() },
    safeguarding: { possiblyUnder18: d.safeguarding.possiblyUnder18, vulnerable: !!d.safeguarding.vulnerable, safetyConcerns: !!d.safeguarding.safetyConcerns, reportedToPolice: d.safeguarding.reportedToPolice },
    declarations: { authority: true, accuracy: true, privacyNotice: true },
    imageFiles: files,
  }
}
