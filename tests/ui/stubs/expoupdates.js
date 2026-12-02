// Mock of expo-updates. NO real update request is ever made. Tests drive it through globalThis.__UPDATES:
//   { isEnabled, channel, runtimeVersion, updateId, isEmbeddedLaunch, check: () => result|throws, fetch: () => result|throws, reload: () => void|throws, hook }
// Every call is recorded in globalThis.__UPDATES_CALLS.
const U = () => globalThis.__UPDATES || {}
const rec = (n) => { (globalThis.__UPDATES_CALLS ||= []).push(n) }
export const isEnabled = true    // overridden per test through the manager's getUpdates (see updates tests); here the default is "enabled"
export const channel = "staging"
export const runtimeVersion = "staging-1"
export const updateId = "0a1b2c3d-0000-4000-8000-000000000001"
export const isEmbeddedLaunch = true
export const checkForUpdateAsync = async () => { rec("check"); const r = U().check; if (typeof r === "function") return r(); return r ?? { isAvailable: false, isRollBackToEmbedded: false, reason: "noUpdateAvailableOnServer" } }
export const fetchUpdateAsync = async () => { rec("fetch"); const r = U().fetch; if (typeof r === "function") return r(); return r ?? { isNew: true, isRollBackToEmbedded: false, manifest: {} } }
export const reloadAsync = async () => { rec("reload"); const r = U().reload; if (typeof r === "function") return r() }
export const useUpdates = () => U().hook ?? { isUpdatePending: false, isUpdateAvailable: false, isChecking: false, isDownloading: false }
