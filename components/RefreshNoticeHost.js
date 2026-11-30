import { useEffect, useRef, useState } from "react"
import { Animated, Text, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { clearNotice, getNotice, subscribeNotice } from "../utils/refreshNotice"

const SHOW_MS = 3500
/** Mounted once. Shows the latest refresh notice as a small snackbar above the bottom navigation. */
export default function RefreshNoticeHost() {
  const [notice, setNotice] = useState(getNotice())
  const opacity = useRef(new Animated.Value(0)).current
  const insets = useSafeAreaInsets()
  useEffect(() => subscribeNotice(setNotice), [])
  useEffect(() => {
    if (!notice) return undefined
    opacity.setValue(0)
    Animated.timing(opacity, { toValue: 1, duration: 180, useNativeDriver: true }).start()
    const t = setTimeout(() => { Animated.timing(opacity, { toValue: 0, duration: 220, useNativeDriver: true }).start(() => clearNotice()) }, SHOW_MS)
    return () => clearTimeout(t)
  }, [notice, opacity])
  if (!notice) return null
  return (
    <Animated.View pointerEvents="none" style={{ position: "absolute", left: 16, right: 16, bottom: insets.bottom + 92, opacity, alignItems: "center", zIndex: 50 }}>
      <View accessibilityLiveRegion="polite" accessibilityRole="alert" style={{ backgroundColor: "rgba(20,33,61,0.94)", borderRadius: 14, paddingHorizontal: 16, paddingVertical: 11, maxWidth: 420 }}>
        <Text style={{ color: "#fff", fontSize: 13.5, lineHeight: 19, textAlign: "center" }}>{notice.message}</Text>
      </View>
    </Animated.View>
  )
}
