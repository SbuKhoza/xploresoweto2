// Person of Interest data access. Public notices are cached IN MEMORY ONLY (bounded freshness); NOTHING private (own reports, sightings, moderation) is
// ever written to AsyncStorage or any general offline cache, and these collections never go through useOfflineData.
import { collection, query, where, limit, orderBy, getDocs, getDoc, doc } from "firebase/firestore"
import { ref, uploadBytesResumable } from "firebase/storage"
import { db, storage, auth } from "../../Firebase/config"
import { callFunction } from "../callable"
import { uriToBlob } from "../uriToBlob"
import { POI_COLLECTIONS as C, PENDING_FOLDER, PAGE_LIMIT, MINE_LIMIT, FRESH_MS, MAX_IMAGE_BYTES } from "./constants"
import { displayable, isStale } from "./notices"

const mem = { missing: null, wanted: null }
export const resetPoiMemory = () => { mem.missing = null; mem.wanted = null }
export const clearPoiMemory = resetPoiMemory

// Public notices are NOT read straight from Firestore: the rules deny direct listing (a list rule cannot enforce expiry). The poiListPublic function returns only
// published, unexpired notices, newest first, at most PAGE_LIMIT per call (bounded reads, shared server-side cache). Expiry is still re-checked on the device.
async function fetchNotices(kind) {
  const r = await callFunction("poiListPublic", { kind: kind === "wanted" ? "wanted" : "missing", limit: PAGE_LIMIT })
  return { raw: Array.isArray(r?.items) ? r.items : [], capped: !!r?.nextCursor }
}

/**
 * Public notices of one kind. Returns { items, capped, stale, fromMemory }. `force` skips the in-memory copy.
 * On a failed read an older in-memory copy is returned ONLY while it is younger than MAX_STALE_MS (and still re-filtered for expiry); otherwise the error is thrown
 * so the screen shows an error/offline state instead of possibly-withdrawn notices.
 */
export async function loadNotices(kind, { force = false, now = Date.now() } = {}) {
  const m = mem[kind]
  if (!force && m && now - m.at < FRESH_MS) return { items: displayable(m.items, kind, now), capped: m.capped, stale: false, fromMemory: true }
  try {
    const { raw, capped } = await fetchNotices(kind)
    mem[kind] = { at: now, items: raw, capped }
    return { items: displayable(raw, kind, now), capped, stale: false, fromMemory: false }
  } catch (e) {
    if (m && !isStale(m.at, now)) return { items: displayable(m.items, kind, now), capped: m.capped, stale: true, fromMemory: true }
    mem[kind] = null
    throw e
  }
}

// The signed-in person's OWN reports (rules: owner only, limit <= 20). Never cached.
export async function loadMyReports() {
  const uid = auth?.currentUser?.uid
  if (!uid) return []
  const snap = await getDocs(query(collection(db, C.mine), where("ownerUid", "==", uid), orderBy("createdAt", "desc"), limit(MINE_LIMIT)))
  return snap.docs.map((d) => {
    const x = d.data()
    // only what the "My Reports" list needs; reporter contact and safeguarding answers are not carried into UI state
    return { id: d.id, status: x.status, name: x.person?.fullName || "", township: x.disappearance?.township || "", lastSeen: x.disappearance?.dateLastSeen || "", photos: Array.isArray(x.imagePaths) ? x.imagePaths.length : 0,
      correction: x.correction?.message || null, rejection: x.rejection?.reason || null, revisionPending: !!x.pendingRevision, createdAt: x.createdAt, updatedAt: x.updatedAt, version: x.version || 1, closedReason: x.closedReason || null }
  })
}

export const extOf = (name = "", mime = "") => { const m = /\.(jpe?g|png|webp)$/i.exec(name) ; if (m) return m[1].toLowerCase().replace("jpeg", "jpg"); if (/png/.test(mime)) return "png"; if (/webp/.test(mime)) return "webp"; return "jpg" }
export const mimeOf = (ext) => (ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg")
const rand = () => Math.random().toString(36).slice(2, 8)

/**
 * Uploads picked images to the person's PRIVATE pending folder. Returns the object names. Already-uploaded images (state "uploaded") are skipped so a retry never
 * re-sends them (the rules are create-only). No download URL is ever requested, so no persistent link to a private photo exists.
 * onProgress(0..1 for the whole batch). Throws an Error with .imageIndex on failure; completed uploads are kept on the image entries via onUploaded(index, name).
 */
export async function uploadPending(uid, uploadId, images, { onProgress = () => {}, onUploaded = () => {} } = {}) {
  const names = []
  for (let i = 0; i < images.length; i++) {
    const img = images[i]
    if (img.state === "uploaded" && img.name) { names.push(img.name); onProgress((i + 1) / images.length); continue }
    const ext = extOf(img.fileName || img.uri, img.mimeType), name = `p${i + 1}_${rand()}${rand()}.${ext}`
    if (img.size && img.size > MAX_IMAGE_BYTES) { const e = new Error("A photo is larger than 5 MB."); e.imageIndex = i; throw e }
    try {
      const blob = await uriToBlob(img.uri)
      if (blob.size && blob.size > MAX_IMAGE_BYTES) throw new Error("A photo is larger than 5 MB.")
      await new Promise((resolve, reject) => {
        const task = uploadBytesResumable(ref(storage, `${PENDING_FOLDER}/${uid}/${uploadId}/${name}`), blob, { contentType: mimeOf(ext) })
        task.on("state_changed", (s) => onProgress((i + (s.totalBytes ? s.bytesTransferred / s.totalBytes : 0)) / images.length), reject, resolve)
      })
    } catch (e) { const err = new Error(e?.message || "A photo could not be uploaded. Check your connection and try again."); err.imageIndex = i; err.code = e?.code; throw err }
    onUploaded(i, name); names.push(name); onProgress((i + 1) / images.length)
  }
  return names
}

export const submitReport = (requestId, payload) => callFunction("poiSubmitReport", { requestId, uploadId: requestId, payload })
export const updateReport = (id, uploadId, payload, keepImages) => callFunction("poiUpdateReport", { id, ...(payload.imageFiles?.length ? { uploadId } : {}), payload, keepImages })
export const reportAction = (id, action) => callFunction("poiMyReportAction", { id, action })
export const sendSafetyReport = (o) => callFunction("poiSubmitSafetyReport", o)
export const sendRemovalRequest = (o) => callFunction("poiRequestRemoval", o)

// Full copy of one of the person's OWN reports, to answer a correction request. Held in component state only (never cached).
export async function loadReportDraft(id) {
  const uid = auth?.currentUser?.uid
  const snap = await getDoc(doc(db, C.mine, id))
  const x = snap.exists() ? snap.data() : null
  if (!x || x.ownerUid !== uid) throw new Error("That report isn't available.")
  const t = (v) => (v === null || v === undefined ? "" : String(v))
  const p = x.person || {}, ph = x.physical || {}, di = x.disappearance || {}, re = x.reporter || {}, sg = x.safeguarding || {}
  return { id, status: x.status, keepImages: Array.isArray(x.imagePaths) ? x.imagePaths : [], version: x.version || 1, correction: x.correction?.message || null, draft: {
    person: { fullName: t(p.fullName), otherName: t(p.otherName), ageKnown: p.ageKnown !== false, age: t(p.age), ageApprox: t(p.ageApprox), gender: t(p.gender) },
    physical: { height: t(ph.height), build: t(ph.build), hairColour: t(ph.hairColour), eyeColour: t(ph.eyeColour), distinguishingFeatures: t(ph.distinguishingFeatures), clothing: t(ph.clothing) },
    disappearance: { dateLastSeen: t(di.dateLastSeen), timeOfDay: t(di.timeOfDay), township: t(di.township), area: t(di.area), circumstances: t(di.circumstances), policeStation: t(di.policeStation), policeReference: t(di.policeReference) },
    reporter: { name: t(re.name), relationship: t(re.relationship), phone: t(re.phone), email: t(re.email) },
    safeguarding: { possiblyUnder18: t(sg.possiblyUnder18), vulnerable: !!sg.vulnerable, safetyConcerns: !!sg.safetyConcerns, reportedToPolice: t(sg.reportedToPolice) },
    declarations: { authority: false, accuracy: false, privacyNotice: false }, images: [] } }
}
