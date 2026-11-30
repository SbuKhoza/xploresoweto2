// The single popup state machine. One campaign at a time, never stacked. No React here: the host component renders `getState()`.
//
//   idle ──pick──▶ preparing (image preloaded, bounded) ──ready──▶ presenting (modal mounted) ──onShow──▶ visible (impression recorded, timer runs)
//
// A campaign is recorded as shown only on `shown()`, i.e. when the modal reports it is on screen. Timers carry the token of the campaign they
// belong to, so a stale timer can never dismiss a later campaign. Everything is re-checked immediately before display.
import { pickPopup, isInWindow, targetsScreen } from "./popupModel"

export const SETTLE_MS = 900            // wait after arriving on a screen, so quick pass-throughs do not flash a popup
export const COOLDOWN_MS = 45e3         // minimum quiet time after a popup closes before the next one
export const PREPARE_TIMEOUT_MS = 6e3   // image preload bound: after this the popup shows without its image (or is skipped if it was image-only)
export const PRESENT_TIMEOUT_MS = 3e3   // the modal must report onShow within this, otherwise nothing is recorded and the attempt is dropped

export const createPopupController = ({ config, frequency, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) => {
  const IDLE = { phase: "idle", popup: null, token: 0, imageFailed: false, remainingMs: null, resumedAt: null, paused: false }
  let state = IDLE, tokenSeq = 0
  let screenId = null, visit = 0, blockers = 0, appActive = true, uid = null, uidReady = false, lastClosedAt = -Infinity
  let shownThisVisit = new Set()
  let evalTimer = null, dismissTimer = null, stageTimer = null
  const listeners = new Set()

  const set = (next) => { state = next; listeners.forEach((l) => l()) }
  const clearAll = () => { if (dismissTimer) clearTimer(dismissTimer); if (stageTimer) clearTimer(stageTimer); dismissTimer = stageTimer = null }

  const canShow = (p) => frequency.canShow(p, uid)
  const stillEligible = (p) => {
    const live = config.getItems().find((x) => x.id === p.id)
    return !!live && isInWindow(live, now()) && targetsScreen(live, screenId) && canShow(live)
  }

  const schedule = (delay = SETTLE_MS) => { if (evalTimer) clearTimer(evalTimer); evalTimer = setTimer(() => { evalTimer = null; evaluate() }, delay) }

  function evaluate() {
    if (state.phase !== "idle" || !screenId || blockers > 0 || !appActive || !uidReady) return
    const wait = lastClosedAt + COOLDOWN_MS - now()
    if (wait > 0) { schedule(wait); return }
    const p = pickPopup(config.getItems(), { now: now(), screenId, canShow, shownThisVisit })
    if (!p) return
    const token = ++tokenSeq
    set({ ...IDLE, phase: "preparing", popup: p, token })
    stageTimer = setTimer(() => ready(token, { imageOk: false }), PREPARE_TIMEOUT_MS)
  }

  function abort(markSeen) {
    const id = state.popup?.id
    clearAll()
    if (markSeen && id) shownThisVisit.add(id)
    set(IDLE)
  }

  function ready(token, { imageOk = true } = {}) {
    if (token !== state.token || state.phase !== "preparing") return
    clearAll()
    const p = state.popup
    const imageFailed = !!p.imageUrl && !imageOk
    if (imageFailed && !p.title && !p.description) { abort(true); schedule(0); return }     // image-only and the image failed: skip it
    if (blockers > 0 || !appActive || !stillEligible(p)) { abort(false); schedule(); return }
    set({ ...state, phase: "presenting", imageFailed })
    stageTimer = setTimer(() => { if (token === state.token && state.phase === "presenting") { abort(true); schedule() } }, PRESENT_TIMEOUT_MS)
  }

  function startDismissTimer(ms, token) {
    if (dismissTimer) clearTimer(dismissTimer)
    dismissTimer = setTimer(() => { if (token === state.token && state.phase === "visible") dismiss("timeout") }, ms)
  }

  function shown(token) {
    if (token !== state.token || state.phase !== "presenting") return
    if (stageTimer) clearTimer(stageTimer); stageTimer = null
    const p = state.popup
    shownThisVisit.add(p.id)
    Promise.resolve(frequency.recordShown(p, uid)).catch(() => {})
    const remainingMs = p.autoDismiss ? p.durationSeconds * 1000 : null
    set({ ...state, phase: "visible", remainingMs, resumedAt: appActive ? now() : null, paused: !appActive })
    if (remainingMs != null && appActive) startDismissTimer(remainingMs, token)
  }

  function dismiss() {
    if (state.phase === "idle") return
    const wasVisible = state.phase === "visible"
    abort(true)
    if (wasVisible) lastClosedAt = now()
    schedule()
  }

  return {
    getState: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    ready, shown, dismiss: (reason) => dismiss(reason),
    /** The screen the person is on (a stable id, or null for a screen that cannot show popups). A change dismisses the current popup. */
    setScreen(id) {
      if (id === screenId) return
      screenId = id; visit += 1; shownThisVisit = new Set()
      if (state.phase !== "idle") { const wasVisible = state.phase === "visible"; abort(false); if (wasVisible) lastClosedAt = now() }
      if (evalTimer) { clearTimer(evalTimer); evalTimer = null }
      if (id) schedule()
    },
    getVisit: () => visit,
    setBlocked(count) {
      const was = blockers; blockers = Math.max(0, count | 0)
      if (blockers > 0 && (state.phase === "preparing" || state.phase === "presenting")) { abort(false) }
      if (was > 0 && blockers === 0) schedule()
    },
    setAppActive(active) {
      if (active === appActive) return
      appActive = active
      if (state.phase === "visible" && state.remainingMs != null) {
        if (!active) { // pause: keep what is left, drop the timer
          if (dismissTimer) clearTimer(dismissTimer); dismissTimer = null
          set({ ...state, paused: true, remainingMs: Math.max(0, state.remainingMs - (now() - (state.resumedAt ?? now()))), resumedAt: null })
        } else {
          set({ ...state, paused: false, resumedAt: now() })
          if (state.remainingMs <= 0) dismiss("timeout"); else startDismissTimer(state.remainingMs, state.token)
        }
      } else if (active) schedule()
    },
    /** Identity changed (sign-in/out): load that person's frequency history before any popup is considered. */
    async setUser(nextUid) {
      uidReady = false; uid = nextUid || null
      if (state.phase !== "idle") abort(false)
      try { await frequency.load(uid) } catch { /* unreadable history = treated as empty */ }
      uidReady = true; schedule(0)
    },
    /** New configuration. A campaign already on screen keeps its timer; it is only closed if it is no longer allowed. */
    onConfig() {
      if (state.phase !== "idle") {
        const live = config.getItems().find((x) => x.id === state.popup.id)
        if (!live || !isInWindow(live, now()) || !targetsScreen(live, screenId)) { const wasVisible = state.phase === "visible"; abort(false); if (wasVisible) lastClosedAt = now(); schedule(); return }
        return
      }
      schedule()
    },
    destroy() { clearAll(); if (evalTimer) clearTimer(evalTimer); evalTimer = null; listeners.clear() },
  }
}
