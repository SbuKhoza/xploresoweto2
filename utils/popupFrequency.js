// Display-frequency memory. Local only (AsyncStorage, already a dependency): no Firestore writes per impression, no analytics, no tracking.
//   visit    every time the person arrives on a targeted screen (once per arrival)
//   session  once per app session: a session is the life of the JS process (cold start = new session; backgrounding does not end it)
//   daily    once per Africa/Johannesburg calendar day (the default)
//   install  once per person per installation: survives restarts, is lost when the app's data is cleared or the app is reinstalled
// Records are keyed by CAMPAIGN id and by the signed-in user's uid (a shared phone does not share history), never by screen, so a campaign that
// targets several screens obeys its frequency across all of them. Editing a campaign keeps its id, so history is not reset.
import AsyncStorage from "@react-native-async-storage/async-storage"

export const FREQ_PREFIX = "popup_freq_v1:"
export const MAX_RECORDS = 100                       // bounded: oldest records are dropped beyond this
export const MAX_RECORD_AGE_MS = 400 * 24 * 3600e3
const SAST_OFFSET_MS = 2 * 3600e3                    // Africa/Johannesburg is UTC+2 all year (no daylight saving)

/** "YYYY-MM-DD" in South African time. */
export const johannesburgDay = (ms) => new Date(ms + SAST_OFFSET_MS).toISOString().slice(0, 10)

const sessionShown = new Set()                       // module scope: lives exactly as long as the JS process
export const resetSessionForTests = () => sessionShown.clear()

export const createFrequencyStore = ({ storage = AsyncStorage, now = Date.now } = {}) => {
  const records = new Map()                          // uid -> { [popupId]: { day, t } }
  const loaded = new Map()
  const key = (uid) => FREQ_PREFIX + (uid || "anon")

  const load = async (uid) => {
    const k = uid || "anon"
    if (loaded.has(k)) return loaded.get(k)
    const p = (async () => {
      let map = {}
      try { const raw = await storage.getItem(key(uid)); const parsed = raw ? JSON.parse(raw) : null; if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) map = parsed } catch { map = {} }
      records.set(k, map); return map
    })()
    loaded.set(k, p); return p
  }
  const prune = (map) => {
    const cutoff = now() - MAX_RECORD_AGE_MS
    const entries = Object.entries(map).filter(([, r]) => r && typeof r === "object" && typeof r.t === "number" && r.t >= cutoff).sort((a, b) => b[1].t - a[1].t).slice(0, MAX_RECORDS)
    return Object.fromEntries(entries)
  }

  return {
    load,
    /** Synchronous check against what has been loaded (call load(uid) first). Unknown history = never shown. */
    canShow(popup, uid) {
      if (popup.frequency === "visit") return true
      if (popup.frequency === "session") return !sessionShown.has(`${uid || "anon"}:${popup.id}`)
      const rec = records.get(uid || "anon")?.[popup.id]
      if (!rec) return true
      if (popup.frequency === "install") return false
      return rec.day !== johannesburgDay(now())     // daily
    },
    /** Called only when the popup is actually visible. */
    async recordShown(popup, uid) {
      const k = uid || "anon"
      const map = await load(uid)
      sessionShown.add(`${k}:${popup.id}`)
      if (popup.frequency === "daily" || popup.frequency === "install") {
        map[popup.id] = { day: johannesburgDay(now()), t: now() }
        const next = prune(map); records.set(k, next)
        try { await storage.setItem(key(uid), JSON.stringify(next)) } catch { /* history is best-effort: worst case a campaign repeats */ }
      }
    },
    /** Forget records of campaigns that no longer exist (keeps the file small). */
    async forget(uid, keepIds) {
      const map = await load(uid); const keep = new Set(keepIds)
      let changed = false
      for (const id of Object.keys(map)) if (!keep.has(id) && now() - (map[id]?.t || 0) > 30 * 24 * 3600e3) { delete map[id]; changed = true }
      if (changed) { try { await storage.setItem(key(uid), JSON.stringify(map)) } catch { /* ignore */ } }
    },
  }
}
