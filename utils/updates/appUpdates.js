// The one app-wide update manager, wired to the real modules (the manager treats a missing or disabled module as "unavailable").
import { Platform } from "react-native"
import * as ExpoUpdates from "expo-updates"
import DeviceInfo from "react-native-device-info"
import { createUpdateManager, readRuntimeInfo } from "./updateManager"
import { getBlockedCount } from "../popupGuards"

// Static imports: this file is only loaded when FEATURES.appUpdates is on (staging), and expo-updates is an installed dependency.
// In Expo Go / development / web the module exists but reports isEnabled === false, and the manager then says "unavailable".
export const getUpdatesModule = () => ExpoUpdates
const getDeviceInfo = () => (DeviceInfo && (DeviceInfo.default || DeviceInfo)) || null

// Any registered popup blocker (unsaved profile edits, password form, uploads, booking/report forms, Malloya answering, global loader…) blocks a restart.
export const appUpdates = createUpdateManager({ getUpdates: getUpdatesModule, isBlocked: () => getBlockedCount() > 0, platform: Platform.OS })

export const getRuntimeInfo = (appEnv) => readRuntimeInfo({ updates: getUpdatesModule(), deviceInfo: getDeviceInfo(), appEnv })
