// Person of Interest photographs: pick, optimise, size-check, describe. No dependency was added: it uses the already-installed react-native-image-picker (which
// can downscale and re-encode while picking, baking the EXIF rotation into the pixels) and falls back to the existing expo-image-picker.
// Photographs never leave the device here; uploading goes to the private pending folder (utils/poi/api.js). The SERVER limit (5 MB) is unchanged.
import { MAX_IMAGE_BYTES } from "./constants"
import { uriToBlob } from "../uriToBlob"

export const SAFE_IMAGE_BYTES = Math.floor(MAX_IMAGE_BYTES * 0.9)     // 4.5 MB: a safe margin under the server limit
export const OPTIMISE = Object.freeze({ maxEdge: 2560, quality: 0.85 }) // plenty for identification; typically 0.5-1.5 MB
export const FALLBACK_QUALITY = 0.7                                      // expo-image-picker can only re-encode (no resize)
const OK_TYPES = /^image\/(jpeg|jpg|png|webp)$/i, OK_EXT = /\.(jpe?g|png|webp)$/i

export const formatSize = (b) => (!Number.isFinite(b) || b < 0 ? "unknown size" : b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`)

export const PROBLEM = Object.freeze({ TOO_LARGE: "too-large", UNSUPPORTED: "unsupported", UNREADABLE: "unreadable" })
export const problemText = (im) => {
  if (im.problem === PROBLEM.TOO_LARGE) return `This photo is ${formatSize(im.size)}, over the ${formatSize(SAFE_IMAGE_BYTES)} limit, and could not be made smaller. Replace it with another photo or remove it.`
  if (im.problem === PROBLEM.UNSUPPORTED) return "This photo type is not supported. Please use a JPEG, PNG or WebP photo. Replace it or remove it."
  if (im.problem === PROBLEM.UNREADABLE) return "This photo could not be read. Replace it or remove it."
  return null
}

let seq = 0
const newId = () => `ph${Date.now().toString(36)}${(seq++).toString(36)}`

/** Size in bytes: the picker's value when present, otherwise measured from the file. null when it cannot be read. */
export async function measureSize(asset, blobReader = uriToBlob) {
  const n = Number(asset.fileSize ?? asset.size)
  if (Number.isFinite(n) && n > 0) return n
  try { const b = await blobReader(asset.uri); return b && Number.isFinite(b.size) && b.size > 0 ? b.size : null } catch { return null }
}

/** One picked asset -> a photo entry. A photo that cannot be used is KEPT with a problem (never silently dropped) so the person can replace or remove it. */
export async function toEntry(asset, { optimised = false, blobReader } = {}) {
  const fileName = asset.fileName || asset.filename || ""
  const mimeType = asset.mimeType || asset.type || ""
  const base = { id: newId(), uri: asset.uri, fileName, mimeType, width: asset.width || null, height: asset.height || null, optimised, state: "local", name: null, problem: null, size: null }
  if (!asset.uri) return { ...base, problem: PROBLEM.UNREADABLE }
  if (!(OK_TYPES.test(mimeType) || (!mimeType && OK_EXT.test(fileName || asset.uri)) || OK_EXT.test(fileName))) return { ...base, problem: PROBLEM.UNSUPPORTED }
  const size = await measureSize(asset, blobReader)
  if (size === null) return { ...base, problem: PROBLEM.UNREADABLE }
  return { ...base, size, problem: size > SAFE_IMAGE_BYTES ? PROBLEM.TOO_LARGE : null }
}

// ---- engines (replaceable in tests) ----
export const optimisingEngine = () => {
  let lib = null
  try { lib = require("react-native-image-picker") } catch { return null }
  if (!lib || typeof lib.launchImageLibrary !== "function") return null
  return {
    optimised: true,
    pick: async (room) => {
      const r = await lib.launchImageLibrary({ mediaType: "photo", selectionLimit: room, maxWidth: OPTIMISE.maxEdge, maxHeight: OPTIMISE.maxEdge, quality: OPTIMISE.quality, includeExtra: false, assetRepresentationMode: "compatible" })
      if (r.didCancel) return { canceled: true, assets: [] }
      if (r.errorCode) { const e = new Error(r.errorCode); e.code = r.errorCode; throw e }
      return { canceled: false, assets: r.assets || [] }
    },
  }
}
export const fallbackEngine = (ImagePicker) => ({
  optimised: false,
  pick: async (room) => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync()
    if (!perm.granted) { const e = new Error("permission"); e.code = "permission"; throw e }
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: room, quality: FALLBACK_QUALITY, allowsEditing: false, exif: false })
    return { canceled: !!r.canceled, assets: r.assets || [] }
  },
})

/**
 * Pick up to `room` photographs. Returns { canceled, items, error }: `items` always holds one entry per selected photo (with `problem` set when it cannot be used);
 * `error` is a short, generic message when the picker itself failed. The optimising engine is preferred; if it is unavailable or fails to open, the fallback is used.
 */
export async function pickPhotos(room, { engines, ImagePicker, blobReader } = {}) {
  let list = engines
  if (!list) list = [optimisingEngine(), ImagePicker ? fallbackEngine(ImagePicker) : null].filter(Boolean)
  let lastErr = null
  for (const eng of list) {
    try {
      const r = await eng.pick(room)
      if (r.canceled) return { canceled: true, items: [], error: null }
      const items = []
      for (const a of (r.assets || []).slice(0, room)) items.push(await toEntry(a, { optimised: eng.optimised, blobReader }))
      return { canceled: false, items, error: null }
    } catch (e) {
      lastErr = e
      if (e && e.code === "permission") return { canceled: false, items: [], error: "Photo access is needed to add pictures. You can allow it in Settings.", permission: true }
    }
  }
  return { canceled: false, items: [], error: "We couldn't open your photos. Please try again.", cause: lastErr && lastErr.code ? String(lastErr.code) : null }
}

/** Problems that block submitting (any photo that cannot be used, or that would exceed the server limit). -> [{ index, problem }] */
export const photoProblems = (images) => images.map((im, index) => ({ index, problem: im.problem || (im.size && im.size > MAX_IMAGE_BYTES ? PROBLEM.TOO_LARGE : null) })).filter((x) => x.problem)
