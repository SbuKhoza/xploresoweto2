"use strict"
// Person of Interest (missing-person reports + read-only official wanted notices). Architecture: docs/personofinterest/ARCHITECTURE.md
//
//   poi-submissions/{id}      PRIVATE  one report: public draft + reporter details + safeguarding answers. Owner and Super Admin read; only functions write.
//   poi-moderation/{id}       PRIVATE  moderator notes and recorded checks. Super Admin read only; only functions write.
//   poi-public/{id}           PUBLIC   sanitised missing-person notice (explicitly approved fields only). Exists ONLY while published; deleted on any other state.
//   poi-wanted-notices/{id}   PUBLIC   READ-ONLY official wanted notices. NO function, rule or CMS screen can create or edit one (future trusted integration).
//   poi-safety-reports/{id}   PRIVATE  tips/sightings sent about a notice. Never shown to the reporter. Super Admin read only.
//   poi-removal-requests/{id} PRIVATE  "please remove this" requests (depicted person / representative / anyone). Super Admin read only.
//   poi-limits/{key}          PRIVATE  per-user daily counters. poi-config/settings: switches.
// Storage: poi-pending/{uid}/{uploadId}/* (owner upload, never readable by clients) -> poi-review/{id}/* (server-validated, metadata-stripped; Super Admin read)
//          -> poi-published/{id}/* (public get by address, no listing). The LEGACY collection "Person-Of-Interest" and folder "person-of-interest" are untouched and stay denied.
const POI = Object.freeze({
  submissions: "poi-submissions", moderation: "poi-moderation", pub: "poi-public", wanted: "poi-wanted-notices",
  safety: "poi-safety-reports", removal: "poi-removal-requests", limits: "poi-limits", config: "poi-config",
})
const PATHS = Object.freeze({ pending: "poi-pending", review: "poi-review", published: "poi-published" })

const STATUS = Object.freeze({
  pending: "pending_review", corrections: "corrections_requested", published: "published", rejected: "rejected",
  resolved: "resolved", withdrawn: "withdrawn", expired: "expired", resolutionRequested: "resolution_requested",
})
const OPEN_STATUSES = Object.freeze([STATUS.pending, STATUS.corrections])
const FINAL_STATUSES = Object.freeze([STATUS.rejected, STATUS.resolved, STATUS.withdrawn, STATUS.expired])

const LIMITS = Object.freeze({
  MAX_IMAGES: 5, MAX_IMAGE_BYTES: 5 * 1024 * 1024, MIN_IMAGE_PX: 64, MAX_IMAGE_PX: 12000, MAX_IMAGE_PIXELS: 60e6,
  MAX_OPEN_REPORTS_PER_USER: 3, MAX_SUBMISSIONS_PER_DAY: 3, MAX_SAFETY_REPORTS_PER_DAY: 5, MAX_REMOVAL_REQUESTS_PER_DAY: 3,
  MAX_PUBLIC_NOTICES: 100, DEFAULT_EXPIRY_DAYS: 30, MIN_EXPIRY_DAYS: 7, MAX_EXPIRY_DAYS: 90,
  MAX_DATE_AGE_DAYS: 1825,
  MAX_IMAGE_CHUNKS: 8192, MAX_IMAGE_PROCESSINGS_PER_DAY: 15, OPERATION_CLAIM_SECONDS: 120, ORPHAN_GRACE_MINUTES: 120,
  SWEEP_PAGE_SIZE: 200, SWEEP_MAX_PAGES: 5, SWEEP_BUDGET_MS: 240000, SWEEP_RETRY_BATCH: 50,
  PENDING_UPLOAD_TTL_HOURS: 24, FINAL_IMAGE_RETENTION_DAYS: 90, SAFETY_REPORT_RETENTION_DAYS: 180, REMOVAL_REQUEST_RETENTION_DAYS: 365,
})
const NOTICE_VERSION = 1 // bump with the app's privacy notice wording

const RELATIONSHIPS = Object.freeze(["parent", "guardian", "spouse_partner", "sibling", "other_family", "friend", "employer", "other"])
const GENDERS = Object.freeze(["female", "male", "other"])
const BUILDS = Object.freeze(["slim", "medium", "heavy", "athletic", "unknown"])
const TIMES = Object.freeze(["morning", "afternoon", "evening", "night"])
const SAFETY_CATEGORIES = Object.freeze(["sighting", "information", "concern", "other"])
const REMOVAL_RELATIONSHIPS = Object.freeze(["depicted_person", "authorised_representative", "family", "other"])
const REMOVAL_REASONS = Object.freeze(["unsafe_to_publish", "person_found", "incorrect_information", "privacy", "other"])
const CHECKS = Object.freeze(["contentReviewed", "photosReviewed", "safeguardingReviewed", "reporterContacted", "policeReferenceChecked", "guardianOrPoliceConfirmed", "noSafetyConcern"])

module.exports = { POI, PATHS, STATUS, OPEN_STATUSES, FINAL_STATUSES, LIMITS, NOTICE_VERSION, RELATIONSHIPS, GENDERS, BUILDS, TIMES, SAFETY_CATEGORIES, REMOVAL_RELATIONSHIPS, REMOVAL_REASONS, CHECKS }
