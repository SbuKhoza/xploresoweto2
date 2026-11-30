import { useCallback, useEffect, useRef, useState } from "react"
import { isOnline } from "../utils/offlineData"
import { REFRESH_FAILED, REFRESH_OFFLINE, showNotice } from "../utils/refreshNotice"

export const MIN_SPINNER_MS = 450          // the indicator is always visible long enough to read as "refreshing" and to reset the native control
export const REFRESH_COOLDOWN_MS = 3000   // a second pull this soon after a successful refresh does not read Firebase again
const BRAND = "#E8600A"

/**
 * One pull-to-refresh behaviour for every screen.
 *   - `task` does the reading and returns true on success (or false / throws on failure); see utils/appRefresh.refreshContent
 *   - overlapping pulls share the running refresh; a pull right after a successful one is absorbed (no extra reads)
 *   - existing content is never cleared here: a failure only shows a short non-blocking notice
 *   - nothing is set after the screen unmounts
 * @returns props to spread on <RefreshControl {...pull} />
 */
export function usePullRefresh(task, { cooldownMs = REFRESH_COOLDOWN_MS, accent = BRAND } = {}) {
  const [refreshing, setRefreshing] = useState(false)
  const mounted = useRef(true)
  const running = useRef(null)
  const lastOk = useRef(0)
  const taskRef = useRef(task)
  taskRef.current = task
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const onRefresh = useCallback(() => {
    if (running.current) return running.current
    const run = (async () => {
      const started = Date.now()
      if (mounted.current) setRefreshing(true)
      let ok = true
      try {
        if (started - lastOk.current >= cooldownMs) ok = (await taskRef.current()) !== false
      } catch { ok = false }
      const rest = MIN_SPINNER_MS - (Date.now() - started)
      if (rest > 0) await new Promise((r) => setTimeout(r, rest))
      if (ok) lastOk.current = Date.now()
      if (mounted.current) {
        setRefreshing(false)
        if (!ok) { const online = await isOnline().catch(() => false); if (mounted.current) showNotice(online ? REFRESH_FAILED : REFRESH_OFFLINE) }
      }
    })().finally(() => { running.current = null })
    running.current = run
    return run
  }, [cooldownMs])

  return { refreshing, onRefresh, colors: [accent], tintColor: accent }
}
