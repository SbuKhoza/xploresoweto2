// App-update state machine over the installed expo-updates API (checkForUpdateAsync / fetchUpdateAsync / reloadAsync).
// PURE of React and of the native module: the module is injected (`getUpdates`), so tests use a mock and make no update request.
//
// Guarantees:
//  * never restarts by itself: restart() is only called from an explicit tap and re-checks the safety guard first
//  * one check and one download at a time (duplicate calls share the in-flight promise)
//  * never changes the channel, runtime, update URL or Firebase project (it only READS those values)
//  * no personal data is sent or logged: nothing but the library's own request is made, and nothing is logged
//  * "Later" is remembered for the session only (in memory)
export const STATUS = Object.freeze({
  IDLE: "idle",                 // ready to check
  CHECKING: "checking",
  UP_TO_DATE: "upToDate",
  AVAILABLE: "available",       // update available (or a rollback to the embedded build)
  DOWNLOADING: "downloading",
  DOWNLOADED: "downloaded",     // downloaded, restart required
  CHECK_FAILED: "checkFailed",
  DOWNLOAD_FAILED: "downloadFailed",
  UNAVAILABLE: "unavailable",   // Expo Go, development, web, updates disabled, unsupported runtime
})

const initial = () => ({ status: STATUS.IDLE, rollback: false, dismissed: false, restartBlocked: false, restarting: false, restartFailed: false, errorCode: null, lastCheckedAt: null })

// getUpdates(): the expo-updates module or null.  isBlocked(): true while unsaved work or a sensitive flow is active.  platform: "android" | "ios" | "web"
export function createUpdateManager({ getUpdates, isBlocked = () => false, platform = "android", now = () => Date.now() }) {
  let state = initial()
  let checkP = null, downloadP = null, restartP = null
  let autoChecked = false
  const listeners = new Set()
  const set = (patch) => { state = { ...state, ...patch }; listeners.forEach((l) => l()) }
  const mod = () => { try { return getUpdates() || null } catch { return null } }
  const supported = () => { const u = mod(); return !!u && platform !== "web" && u.isEnabled === true && typeof u.checkForUpdateAsync === "function" && typeof u.fetchUpdateAsync === "function" && typeof u.reloadAsync === "function" }
  const codeOf = (e) => (e && typeof e.code === "string" && /^[A-Z0-9_]{1,40}$/.test(e.code) ? e.code : "ERROR")   // a short code only, never the message

  const api = {
    getState: () => state,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    isSupported: supported,

    async check() {
      if (!supported()) { set({ status: STATUS.UNAVAILABLE }); return state }
      if (checkP) return checkP                                   // duplicate check shares the one in flight
      if (state.status === STATUS.DOWNLOADING || state.status === STATUS.DOWNLOADED) return state   // nothing to re-check; no duplicate download
      checkP = (async () => {
        set({ status: STATUS.CHECKING, errorCode: null, restartBlocked: false })
        try {
          const r = await mod().checkForUpdateAsync()
          if (r && r.isRollBackToEmbedded === true) set({ status: STATUS.AVAILABLE, rollback: true, lastCheckedAt: now() })
          else if (r && r.isAvailable === true) set({ status: STATUS.AVAILABLE, rollback: false, lastCheckedAt: now() })
          else set({ status: STATUS.UP_TO_DATE, rollback: false, lastCheckedAt: now() })
        } catch (e) { set({ status: STATUS.CHECK_FAILED, errorCode: codeOf(e) }) }
        finally { checkP = null }
        return state
      })()
      return checkP
    },

    /** One silent check per session (used when the screen opens). Never downloads. */
    async autoCheck() {
      if (autoChecked || !supported()) return state
      autoChecked = true
      if (state.status !== STATUS.IDLE) return state
      return api.check()
    },

    async download() {
      if (!supported()) { set({ status: STATUS.UNAVAILABLE }); return state }
      if (downloadP) return downloadP                              // duplicate download shares the one in flight
      if (state.status === STATUS.DOWNLOADED) return state          // already downloaded (e.g. by Expo at launch): do not fetch again
      if (state.status !== STATUS.AVAILABLE && state.status !== STATUS.DOWNLOAD_FAILED) return state
      downloadP = (async () => {
        set({ status: STATUS.DOWNLOADING, errorCode: null })
        try {
          const r = await mod().fetchUpdateAsync()
          if (r && (r.isRollBackToEmbedded === true || r.isNew === true)) set({ status: STATUS.DOWNLOADED, rollback: r.isRollBackToEmbedded === true, dismissed: false })
          else set({ status: STATUS.UP_TO_DATE, rollback: false })
        } catch (e) { set({ status: STATUS.DOWNLOAD_FAILED, errorCode: codeOf(e) }) }
        finally { downloadP = null }
        return state
      })()
      return downloadP
    },

    /** The person chose "Later": hide the notification for the rest of this session. */
    later() { set({ dismissed: true, restartBlocked: false }) },

    /** Called only from an explicit tap. Re-checks safety first; returns true only if a restart was requested. */
    async restart() {
      if (state.status !== STATUS.DOWNLOADED || !supported()) return false
      if (restartP) return false
      if (isBlocked()) { set({ restartBlocked: true }); return false }
      set({ restartBlocked: false, restartFailed: false, restarting: true })
      restartP = (async () => {
        try { await mod().reloadAsync(); return true }
        catch (e) { set({ restarting: false, restartFailed: true, errorCode: codeOf(e) }); return false }
        finally { restartP = null }
      })()
      return restartP
    },

    /** Adopt what Expo's own launch-time mechanism already did (useUpdates): a downloaded-but-not-running update needs a restart, not a re-download. */
    syncPending(info) {
      if (!info || !supported()) return
      if (info.isUpdatePending === true && state.status !== STATUS.DOWNLOADED && state.status !== STATUS.DOWNLOADING && state.status !== STATUS.CHECKING)
        set({ status: STATUS.DOWNLOADED, dismissed: false })
    },

    /** Safe to show an unsolicited notification (not blocked by unsaved work). */
    canNotify: () => !isBlocked(),
    _resetForTests() { state = initial(); checkP = downloadP = restartP = null; autoChecked = false },
  }
  if (!supported()) state = { ...state, status: STATUS.UNAVAILABLE }
  return api
}

/** Real runtime values for display. Reads only; nothing here can change the channel, runtime or update URL. */
export function readRuntimeInfo({ updates, deviceInfo, appEnv }) {
  const u = updates || {}
  const safe = (fn) => { try { const v = fn(); return v === undefined || v === null || v === "" ? null : String(v) } catch { return null } }
  return {
    version: safe(() => deviceInfo && deviceInfo.getVersion()),
    build: safe(() => deviceInfo && deviceInfo.getBuildNumber()),
    environment: appEnv || null,
    runtimeVersion: safe(() => u.runtimeVersion),
    channel: safe(() => u.channel),
    updateId: safe(() => u.updateId),
    enabled: u.isEnabled === true,
    source: u.isEnabled === true ? (u.isEmbeddedLaunch ? "embedded" : "downloaded") : "embedded",
  }
}

export const STATUS_TEXT = Object.freeze({
  [STATUS.IDLE]: "Ready to check for updates",
  [STATUS.CHECKING]: "Checking for updates…",
  [STATUS.UP_TO_DATE]: "App is up to date",
  [STATUS.AVAILABLE]: "Update available",
  [STATUS.DOWNLOADING]: "Downloading update…",
  [STATUS.DOWNLOADED]: "Update downloaded. Restart required",
  [STATUS.CHECK_FAILED]: "Update check failed",
  [STATUS.DOWNLOAD_FAILED]: "Download failed",
  [STATUS.UNAVAILABLE]: "Updates are unavailable in this environment",
})
