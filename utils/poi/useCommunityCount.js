// Community card count: approved, ACTIVE missing-person notices only. The query is capped, so a full page is shown as "N+" and never as an exact total.
// Read-only, in memory, no persistence. Used only when FEATURES.personOfInterest is on (screens/Community.js picks the hook once at module load).
import { useCallback, useEffect, useRef, useState } from "react"
import { loadNotices } from "./api"
import { PAGE_LIMIT } from "./constants"
import { countLabel } from "./notices"

export function usePoiCount() {
  const [text, setText] = useState(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const load = useCallback(async (force) => {
    try {
      const r = await loadNotices("missing", { force })
      if (mounted.current) setText(r.items.length ? `${countLabel(r.items.length, PAGE_LIMIT)} active case${r.items.length === 1 && !r.capped ? "" : "s"}` : "No active cases right now")
      return true
    } catch { return false } // keep what was shown; the screen reports a failed refresh
  }, [])
  useEffect(() => { load(false) }, [load])
  return { countText: text, refresh: (o) => load(!!(o && o.force)) }
}
