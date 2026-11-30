// ONE central cache of the active campaigns. No per-screen listeners: a bounded one-shot read (limit = maxCampaigns, isActive == true) that is
//   * served from AsyncStorage on start, refreshed when older than TTL on launch / when the app returns to the foreground,
//   * force-refreshed by an explicit pull-to-refresh, but never more often than FORCE_MIN_INTERVAL (protects the read budget),
//   * de-duplicated: simultaneous requests share one in-flight read.
// Cached campaigns older than MAX_STALE are ignored, so a campaign switched off in the CMS cannot keep appearing from an old cache when the
// device stays offline. Scheduling (start/end) is evaluated locally from these documents; see docs/POPUPS.md for what that does and does not protect.
import AsyncStorage from "@react-native-async-storage/async-storage"
import { collection, getDocs, limit, query, where } from "firebase/firestore"
import { db } from "../Firebase/config"
import { normalizePopup } from "./popupModel"
import { POPUP_LIMITS } from "../config/popupScreens"

export const CONFIG_KEY = "popups_config_v1"
export const TTL_MS = 30 * 60e3
export const FORCE_MIN_INTERVAL_MS = 15e3
export const MAX_STALE_MS = 24 * 3600e3

const fetchActiveDocs = async () => {
  const snap = await getDocs(query(collection(db, "popups"), where("isActive", "==", true), limit(POPUP_LIMITS.maxCampaigns)))
  const rows = []
  snap.forEach((d) => rows.push({ id: d.id, ...d.data() }))
  return rows
}

export const createPopupConfig = ({ fetchDocs = fetchActiveDocs, storage = AsyncStorage, now = Date.now } = {}) => {
  let items = [], fetchedAt = 0, ready = null, inflight = null
  const listeners = new Set()
  const emit = () => listeners.forEach((l) => { try { l(api.getItems()) } catch { /* a bad listener must not break the others */ } })

  const init = () => (ready ||= (async () => {
    try {
      const raw = await storage.getItem(CONFIG_KEY)
      const c = raw ? JSON.parse(raw) : null
      if (c && Array.isArray(c.items) && typeof c.fetchedAt === "number") { items = c.items.map((x) => normalizePopup(x, x?.id)).filter(Boolean); fetchedAt = c.fetchedAt }
    } catch { items = []; fetchedAt = 0 }
    emit()
  })())

  const api = {
    init,
    /** Campaigns usable right now (empty when never fetched or the cache is too old). */
    getItems: () => (fetchedAt > 0 && now() - fetchedAt <= MAX_STALE_MS ? items : []),
    getFetchedAt: () => fetchedAt,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    /** @returns {Promise<{ok:boolean, skipped?:boolean}>} never rejects */
    async refresh({ force = false } = {}) {
      await init()
      if (inflight) return inflight
      const age = now() - fetchedAt
      if (fetchedAt > 0 && (force ? age < FORCE_MIN_INTERVAL_MS : age < TTL_MS)) return { ok: true, skipped: true }
      inflight = (async () => {
        try {
          const rows = await fetchDocs()
          const list = rows.map((r) => normalizePopup(r, r?.id)).filter(Boolean).slice(0, POPUP_LIMITS.maxCampaigns)
          items = list; fetchedAt = now()
          try { await storage.setItem(CONFIG_KEY, JSON.stringify({ fetchedAt, items })) } catch { /* cache is best-effort */ }
          emit()
          return { ok: true }
        } catch { return { ok: false } }       // the previous configuration is kept
        finally { inflight = null }
      })()
      return inflight
    },
  }
  return api
}

export const popupConfig = createPopupConfig()
/** Pull-to-refresh / foreground entry points. Never throws. */
export const refreshPopupConfig = (opts) => popupConfig.refresh(opts)
