// A tiny non-blocking notice ("couldn't refresh"). No alert, no modal: it fades away by itself and never takes focus.
const listeners = new Set()
let current = null, seq = 0
export const showNotice = (message) => { current = { id: ++seq, message }; listeners.forEach((l) => l(current)) }
export const clearNotice = () => { current = null; listeners.forEach((l) => l(null)) }
export const subscribeNotice = (fn) => { listeners.add(fn); return () => listeners.delete(fn) }
export const getNotice = () => current

export const REFRESH_FAILED = "Couldn't refresh right now. Showing what you already have."
export const REFRESH_OFFLINE = "You're offline. Showing saved content."
