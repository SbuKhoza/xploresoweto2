// Person of Interest (mobile). Architecture: docs/poi/ARCHITECTURE.md. All wording that touches safety lives here so it can be reviewed in one place.
export const POI_COLLECTIONS = Object.freeze({ pub: "poi-public", wanted: "poi-wanted-notices", mine: "poi-submissions" })
export const PENDING_FOLDER = "poi-pending"
export const MAX_IMAGES = 5
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
export const PAGE_LIMIT = 50            // bounded by the rules too (limit <= 50)
export const MINE_LIMIT = 20
export const FRESH_MS = 5 * 60 * 1000          // in-memory cache is reused for 5 minutes
export const MAX_STALE_MS = 60 * 60 * 1000     // fail safe: nothing older than 1 hour is shown unless it could be re-verified (never persisted to disk)
export const NOTICE_VERSION = 1

export const STATUS_LABEL = Object.freeze({
  pending_review: "Pending review", corrections_requested: "Corrections requested", published: "Published", rejected: "Not published",
  resolved: "Resolved", withdrawn: "Withdrawn", expired: "Expired", resolution_requested: "Resolution requested",
})
export const STATUS_HELP = Object.freeze({
  pending_review: "A moderator is reviewing your report. Nothing is public yet.",
  corrections_requested: "A moderator needs a change before this can be published.",
  published: "Visible in Missing People until it expires or you resolve it.",
  rejected: "This report was not published. It is not visible to anyone else.",
  resolved: "Marked as resolved. It is no longer public.", withdrawn: "You withdrew this report. It is no longer public.",
  expired: "This report reached its end date and is no longer public.", resolution_requested: "The notice is hidden while a moderator confirms the resolution.",
})
export const RELATIONSHIPS = [["parent", "Parent"], ["guardian", "Legal guardian"], ["spouse_partner", "Spouse or partner"], ["sibling", "Sibling"], ["other_family", "Other family"], ["friend", "Friend"], ["employer", "Employer"], ["other", "Other"]]
export const GENDERS = [["female", "Female"], ["male", "Male"], ["other", "Other"]]
export const BUILDS = [["slim", "Slim"], ["medium", "Medium"], ["heavy", "Heavy"], ["athletic", "Athletic"], ["unknown", "Not sure"]]
export const TIMES = [["morning", "Morning"], ["afternoon", "Afternoon"], ["evening", "Evening"], ["night", "Night"]]
export const SAFETY_CATEGORIES = [["sighting", "I may have seen this person"], ["information", "I have information"], ["concern", "This notice looks unsafe or wrong"], ["other", "Something else"]]
export const REMOVAL_RELATIONSHIPS = [["depicted_person", "I am the person shown"], ["authorised_representative", "I represent the person shown"], ["family", "Family member"], ["other", "Someone else"]]
export const REMOVAL_REASONS = [["unsafe_to_publish", "It is unsafe for this to be public"], ["person_found", "The person has been found"], ["incorrect_information", "The information is wrong"], ["privacy", "It exposes private information"], ["other", "Another reason"]]

// Official contacts. VERIFY these numbers with SAPS / the organisations before the production release (docs/poi/KNOWN_LIMITATIONS.md).
export const POLICE_CONTACTS = Object.freeze([
  { key: "emergency", label: "SAPS emergency", number: "10111", note: "Immediate danger" },
  { key: "crimestop", label: "Crime Stop", number: "0860010111", display: "08600 10111", note: "Anonymous tips to the police" },
  { key: "gbv", label: "GBV Command Centre", number: "0800428428", display: "0800 428 428", note: "Domestic abuse or stalking" },
  { key: "childline", label: "Childline", number: "0800055555", display: "0800 055 555", note: "A child is missing or at risk" },
])
export const SAFETY_GUIDANCE = Object.freeze([
  "Report a disappearance to the South African Police Service (SAPS) promptly. You do not have to wait before reporting. XploreSoweto does not open a police case.",
  "If you think you have seen someone, do NOT approach, follow or confront them. Send a private report here or call the police.",
  "Never share a notice with exact home addresses, ID numbers or medical details.",
  "In an emergency call 10111.",
])
export const PRIVACY_NOTICE = "If published, your report shows the person's name, photos, description, general last-seen area and date. Your own name, phone number and email stay private and are seen only by authorised moderators. A moderator checks every report before it is published, and may contact you or the police. You can withdraw or resolve the report at any time."
export const PUBLIC_FIELD_LABELS = ["Name and other known name", "Age (or approximate age) and gender", "Photos you upload and approve", "Height, build, hair, eyes, features, clothing", "Date last seen, township and general area", "What happened (moderated)", "Police station (and case number only if approved)"]
export const PRIVATE_FIELD_LABELS = ["Your name, relationship, phone and email", "Safeguarding answers", "Moderator notes and decisions", "Your account identity"]

// Reasons the server returns (error.rawMessage) -> plain-language text. Generic on purpose.
export const MESSAGES_BY_REASON = {
  "daily-limit": "You have reached today's limit for reports. Please try again tomorrow, and contact SAPS directly if this is urgent.",
  "too-many-open-reports": "You already have the maximum number of open reports. Resolve or withdraw one first.",
  "duplicate-report": "This looks like a report you already submitted. Check My Reports.",
  "reports-not-accepted": "Reports aren't being accepted right now. Please report to SAPS directly.",
  "email-not-verified": "Please verify your email address first (Profile).",
}
