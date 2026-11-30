import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import { AppState, Image } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import PopupModal from "./PopupModal"
import { popupConfig as sharedConfig } from "../utils/popupConfig"
import { popupController as sharedController } from "../utils/popupRuntime"
import { getBlockedCount, getFocusedRoute, subscribeBlockers, subscribeFocus } from "../utils/popupGuards"
import { screenIdForRoute } from "../config/popupScreens"
import { openExternalUrl } from "../utils/externalLink"

/**
 * The single central popup host. Mounted once, inside the signed-in, enrolled app only (never over sign-in, enrolment or splash).
 * It feeds the controller (navigation focus, blockers, app state, user) and renders at most one modal.
 */
export default function PopupHost({ uid, controller = sharedController, config = sharedConfig }) {
  const popupController = controller, popupConfig = config   // injectable for tests; the app uses the shared instances
  const insets = useSafeAreaInsets()
  const state = useSyncExternalStore(popupController.subscribe, popupController.getState, popupController.getState)
  const [, force] = useState(0)

  useEffect(() => { popupController.setUser(uid) }, [uid])
  // leaving the signed-in app (sign-out) closes anything that is showing
  useEffect(() => () => { popupController.setScreen(null); popupController.dismiss("unmount") }, [])
  useEffect(() => {
    popupConfig.refresh().then(() => popupController.onConfig())          // cache first, then a refresh only if older than the TTL
    const sub = AppState.addEventListener("change", (s) => {
      popupController.setAppActive(s === "active")
      if (s === "active") popupConfig.refresh()                             // TTL-gated: no read when the cache is fresh
    })
    popupController.setAppActive(AppState.currentState !== "background" && AppState.currentState !== "inactive")
    return () => sub?.remove?.()
  }, [])
  useEffect(() => { popupController.setScreen(screenIdForRoute(getFocusedRoute())); return subscribeFocus((r) => popupController.setScreen(screenIdForRoute(r))) }, [])
  useEffect(() => { popupController.setBlocked(getBlockedCount()); return subscribeBlockers((n) => popupController.setBlocked(n)) }, [])

  // preload the image (bounded by the controller): the popup is only shown once its content is ready, or without the image if it fails
  const { phase, popup, token } = state
  useEffect(() => {
    if (phase !== "preparing" || !popup) return undefined
    if (!popup.imageUrl) { popupController.ready(token, { imageOk: true }); return undefined }
    let live = true
    Image.prefetch(popup.imageUrl).then(
      (ok) => { if (live) popupController.ready(token, { imageOk: ok !== false }) },
      () => { if (live) popupController.ready(token, { imageOk: false }) },
    )
    return () => { live = false }
  }, [phase, popup, token])

  const onShow = useCallback(() => popupController.shown(token), [token])
  const onClose = useCallback(() => popupController.dismiss("user"), [])
  const onOpenLink = useCallback(async () => {
    if (!popup?.externalUrl) return
    const ok = await openExternalUrl(popup.externalUrl)       // re-validated; the browser opens only because of this tap
    if (ok) popupController.dismiss("link")
    else force((n) => n + 1)
  }, [popup])

  if (!popup || (phase !== "presenting" && phase !== "visible")) return null
  return (
    <PopupModal
      key={token} popup={popup} imageFailed={state.imageFailed} paused={state.paused} remainingMs={state.remainingMs}
      insets={insets} onShow={onShow} onClose={onClose} onOpenLink={onOpenLink}
    />
  )
}
