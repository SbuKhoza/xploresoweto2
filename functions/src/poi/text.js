"use strict"
// Scans PUBLIC free text. Reports are published, so private identifiers must never reach a public field. Identity numbers, e-mail addresses,
// telephone numbers and links are REFUSED (the reporter is told to remove them); a possible street address or health/mental-health wording is
// FLAGGED for the moderator instead (too ambiguous to refuse automatically).
const SA_ID = /(?<!\d)\d{2}[01]\d[0-3]\d[\s-]?\d{4}[\s-]?\d{3}(?!\d)/ // 13-digit South African ID number (with or without separators)
const LONG_DIGITS = /(?:\d[\s().-]*){9,}/ // a telephone number or any long number
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/
const LINK = /\b(?:https?:\/\/|www\.)\S+/i
const STREET = /\b\d{1,5}\s+[A-Za-z][A-Za-z' -]{2,30}\s+(?:street|st|road|rd|avenue|ave|drive|dr|crescent|cres|lane|ln|close|way|extension|ext)\b|\b(?:erf|stand|house|unit|flat)\s*(?:no\.?|number)?\s*\d+/i
const HEALTH = /\b(?:diagnos\w*|schizophreni\w*|bipolar|depress\w*|psychosis|psychotic|suicid\w*|self[- ]harm\w*|mental(?:ly)?\s+(?:ill|health|disorder|unwell)|medicat\w*|epilep\w*|dementia|alzheimer\w*|autis\w*|hiv|aids|tb\b|cancer|dialysis|insulin)\b/i

// -> { refuse: "reason-code" | null, flags: string[] }
function scanPublicText(text) {
  const t = String(text || "")
  if (SA_ID.test(t)) return { refuse: "contains-identity-number", flags: [] }
  if (EMAIL.test(t)) return { refuse: "contains-email", flags: [] }
  if (LINK.test(t)) return { refuse: "contains-link", flags: [] }
  if (LONG_DIGITS.test(t)) return { refuse: "contains-phone-or-number", flags: [] }
  const flags = []
  if (STREET.test(t)) flags.push("possible-street-address")
  if (HEALTH.test(t)) flags.push("possible-health-information")
  return { refuse: null, flags }
}
module.exports = { scanPublicText }
