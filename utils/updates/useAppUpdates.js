import { useEffect, useSyncExternalStore } from "react"
import { appUpdates, getUpdatesModule } from "./appUpdates"

// Expo's own hook reports what the library already did at launch (an update downloaded but not yet running). Chosen once at module load so the
// hook order never changes; when it does not exist (Expo Go, web, older runtime) it is a no-op.
const updatesModule = getUpdatesModule()
const useExpoUpdates = updatesModule && typeof updatesModule.useUpdates === "function" ? updatesModule.useUpdates : () => null

/** Subscribes a component to the single app-wide update manager. `autoCheck` runs ONE silent check per session; it never downloads or restarts. */
export function useAppUpdates({ autoCheck = false } = {}) {
  const state = useSyncExternalStore(appUpdates.subscribe, appUpdates.getState, appUpdates.getState)
  const info = useExpoUpdates()
  const pending = !!(info && info.isUpdatePending)
  useEffect(() => { if (pending) appUpdates.syncPending({ isUpdatePending: true }) }, [pending])
  useEffect(() => { if (autoCheck) appUpdates.autoCheck() }, [autoCheck])
  return { state, manager: appUpdates }
}
