// Safe-display plumbing for popups: which screen has focus, and whether the person is in the middle of something a popup must not interrupt.
import { useEffect } from "react"

/** The name of the deepest focused route in a React Navigation state (nested stacks / tabs). null when it cannot be determined. */
export const getFocusedRouteName = (state) => {
  let s = state, name = null, guard = 0
  while (s && Array.isArray(s.routes) && guard++ < 10) {
    const route = s.routes[typeof s.index === "number" ? s.index : s.routes.length - 1]
    if (!route) break
    name = route.name
    s = route.state
  }
  return name
}

// ── blockers: sensitive operations register here while they are active (reservation forms, detail sheets, Malloya answering, loaders…)
const holders = new Set()
const listeners = new Set()
let seq = 0
const notify = () => listeners.forEach((l) => l(holders.size))
export const getBlockedCount = () => holders.size
export const subscribeBlockers = (fn) => { listeners.add(fn); return () => listeners.delete(fn) }
/** Block popups for as long as `active` is true. Cleans itself up on unmount. */
export const usePopupBlocker = (active) => {
  useEffect(() => {
    if (!active) return undefined
    const h = ++seq
    holders.add(h); notify()
    return () => { holders.delete(h); notify() }
  }, [active])
}
export const resetBlockersForTests = () => { holders.clear(); notify() }

// ── focus: the route currently on screen, fed from NavigationContainer
let focusedRoute = null
const focusListeners = new Set()
export const setFocusedRoute = (name) => { if (name === focusedRoute) return; focusedRoute = name; focusListeners.forEach((l) => l(name)) }
export const getFocusedRoute = () => focusedRoute
export const subscribeFocus = (fn) => { focusListeners.add(fn); return () => focusListeners.delete(fn) }
