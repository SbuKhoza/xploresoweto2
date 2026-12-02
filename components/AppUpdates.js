import { View, Text, TouchableOpacity, ActivityIndicator } from "react-native"
import { Ionicons } from "@expo/vector-icons"
import { APP_ENV } from "../Firebase/config"
import { STATUS, STATUS_TEXT } from "../utils/updates/updateManager"
import { getRuntimeInfo } from "../utils/updates/appUpdates"
import { useAppUpdates } from "../utils/updates/useAppUpdates"
import { useSyncExternalStore } from "react"
import { getBlockedCount, subscribeBlockers } from "../utils/popupGuards"

const TEAL = "#1B4D5C", BRAND = "#E8600A", MUTED = "#7A8A8F", INK = "#14213D"
const shadow = { shadowColor: TEAL, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.08, shadowRadius: 12, elevation: 3 }

const Btn = ({ label, onPress, primary, disabled }) => (
  <TouchableOpacity
    onPress={onPress} disabled={disabled} activeOpacity={0.85}
    accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }}
    style={{ minHeight: 44, paddingHorizontal: 16, borderRadius: 14, alignItems: "center", justifyContent: "center", marginRight: 8, marginTop: 8,
      backgroundColor: primary ? BRAND : "#FFFFFF", borderWidth: primary ? 0 : 1.5, borderColor: "#ECE6DD", opacity: disabled ? 0.5 : 1 }}
  >
    <Text style={{ fontSize: 13.5, fontWeight: "700", color: primary ? "#FFFFFF" : TEAL }}>{label}</Text>
  </TouchableOpacity>
)

const Row = ({ label, value }) => (
  <View style={{ flexDirection: "row", paddingVertical: 4 }}>
    <Text style={{ width: 118, fontSize: 11.5, color: MUTED, fontWeight: "600" }}>{label}</Text>
    <Text selectable style={{ flex: 1, fontSize: 12.5, color: INK }}>{value || "Not available"}</Text>
  </View>
)

function Actions({ state, manager, compact }) {
  const s = state.status
  const showLater = !state.dismissed
  if (s === STATUS.AVAILABLE) return (
    <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
      <Btn primary label={state.rollback ? "Restore original version" : "Update now"} onPress={() => manager.download()} />
      {showLater && <Btn label="Later" onPress={() => manager.later()} />}
    </View>
  )
  if (s === STATUS.DOWNLOADED) return (
    <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
      <Btn primary label="Restart now" disabled={state.restarting} onPress={() => manager.restart()} />
      {showLater && <Btn label="Later" onPress={() => manager.later()} />}
    </View>
  )
  if (compact) return null
  if (s === STATUS.DOWNLOAD_FAILED) return <View style={{ flexDirection: "row" }}><Btn primary label="Try again" onPress={() => manager.download()} /></View>
  if (s === STATUS.UNAVAILABLE || s === STATUS.CHECKING || s === STATUS.DOWNLOADING) return null
  return <View style={{ flexDirection: "row" }}><Btn primary label="Check for updates" onPress={() => manager.check()} /></View>
}

function statusLine(state) {
  if (state.status === STATUS.AVAILABLE && state.rollback) return "An earlier, original version of the app is available"
  if (state.status === STATUS.DOWNLOADED && state.rollback) return "Original version downloaded. Restart required"
  return STATUS_TEXT[state.status] || STATUS_TEXT[STATUS.IDLE]
}

/** The App Updates card (Profile → between Password & Security and Log Out). Shows real runtime values; never restarts by itself. */
export default function AppUpdates() {
  const { state, manager } = useAppUpdates({ autoCheck: true })
  const info = getRuntimeInfo(APP_ENV)
  const busy = state.status === STATUS.CHECKING || state.status === STATUS.DOWNLOADING
  const failed = state.status === STATUS.CHECK_FAILED || state.status === STATUS.DOWNLOAD_FAILED
  return (
    <View style={[{ backgroundColor: "#FFFFFF", borderRadius: 20, padding: 16, marginBottom: 16 }, shadow]} accessibilityLabel="App updates">
      <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 12 }}>
        <View style={{ width: 36, height: 36, borderRadius: 12, backgroundColor: "#E8F4F7", alignItems: "center", justifyContent: "center", marginRight: 12 }}>
          <Ionicons name="cloud-download-outline" size={18} color={TEAL} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 15, fontWeight: "800", color: INK }}>App Updates</Text>
          <Text style={{ fontSize: 11.5, color: MUTED }}>Check for and install the latest version</Text>
        </View>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", minHeight: 24 }}>
        {busy ? <ActivityIndicator size="small" color={BRAND} accessibilityLabel="In progress" style={{ marginRight: 8 }} />
          : <Ionicons name={failed ? "alert-circle-outline" : state.status === STATUS.UP_TO_DATE ? "checkmark-circle-outline" : "information-circle-outline"} size={18} color={failed ? "#DC3B3B" : TEAL} style={{ marginRight: 8 }} />}
        <Text accessibilityLiveRegion="polite" accessibilityRole="text" style={{ flex: 1, fontSize: 13.5, fontWeight: "700", color: failed ? "#DC3B3B" : INK }}>{statusLine(state)}</Text>
      </View>
      {state.restartBlocked && <Text accessibilityLiveRegion="polite" style={{ fontSize: 12, color: "#B45309", marginTop: 6 }}>Finish or save what you are doing first, then restart.</Text>}
      {state.restartFailed && <Text accessibilityLiveRegion="polite" style={{ fontSize: 12, color: "#DC3B3B", marginTop: 6 }}>The restart did not start. Please try again.</Text>}
      <Actions state={state} manager={manager} />

      <View style={{ height: 1, backgroundColor: "#F0EBE3", marginVertical: 12 }} />
      <Row label="App version" value={info.version} />
      <Row label="Build number" value={info.build} />
      <Row label="Environment" value={info.environment} />
      <Row label="Runtime version" value={info.runtimeVersion} />
      <Row label="Update channel" value={info.channel} />
      <Row label="Update ID" value={info.updateId} />
      <Row label="Running" value={info.source === "downloaded" ? "Downloaded update" : "Embedded (built-in) update"} />
    </View>
  )
}

/** Dismissible, non-blocking notice. Shown only while nothing sensitive is active; "Later" hides it for the rest of the session. */
export function UpdateBanner() {
  const { state, manager } = useAppUpdates()
  const blocked = useSyncExternalStore(subscribeBlockers, getBlockedCount, getBlockedCount) > 0   // re-evaluated the moment any form/edit/upload starts or ends
  const actionable = state.status === STATUS.AVAILABLE || state.status === STATUS.DOWNLOADED
  if (!actionable || state.dismissed || blocked) return null
  const downloaded = state.status === STATUS.DOWNLOADED
  return (
    <View accessibilityRole="alert" accessibilityLabel={downloaded ? "An update has been downloaded" : "An update is available"}
      style={{ backgroundColor: "#FFF1E8", borderRadius: 16, padding: 14, marginBottom: 16, borderWidth: 1, borderColor: "#F8D5BD" }}>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Ionicons name="sparkles-outline" size={18} color={BRAND} style={{ marginRight: 8 }} />
        <Text style={{ flex: 1, fontSize: 13.5, fontWeight: "700", color: INK }}>{downloaded ? "Update downloaded. Restart when you are ready." : state.rollback ? "An earlier version of the app is available." : "A new version of the app is available."}</Text>
      </View>
      <Actions state={state} manager={manager} compact />
    </View>
  )
}
