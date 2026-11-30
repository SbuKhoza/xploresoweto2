import { useEffect, useRef, useState } from "react"
import { Animated, Easing, Image, Modal, ScrollView, Text, TouchableOpacity, View, useWindowDimensions } from "react-native"
import { Ionicons } from "@expo/vector-icons"

const BRAND = "#E8600A", INK = "#14213D", MUTED = "#5E7088"

/**
 * The one popup modal. Presentation only: the controller decides what, when and for how long.
 * - description is plain text (never HTML); long text scrolls
 * - the image is drawn with "contain" so it is never distorted, and is only tappable when a valid link exists
 * - Android back, the close button and tapping outside all dismiss immediately; the countdown never blocks closing
 */
export default function PopupModal({ popup, imageFailed, paused, remainingMs, onShow, onClose, onOpenLink, insets }) {
  const { width, height } = useWindowDimensions()
  const [ratio, setRatio] = useState(16 / 9)
  const progress = useRef(new Animated.Value(1)).current
  const total = popup.durationSeconds ? popup.durationSeconds * 1000 : null
  const showImage = !!popup.imageUrl && !imageFailed
  const hasLink = !!popup.externalUrl
  const cardWidth = Math.min(width - 32, 420)
  const imgHeight = Math.min(Math.max(cardWidth / ratio, 90), Math.max(140, height * 0.32))

  // countdown bar: animates from the remaining fraction to zero; frozen while paused (app in background)
  useEffect(() => {
    if (!popup.showCountdown || !total || remainingMs == null) return undefined
    progress.stopAnimation()
    if (paused) return undefined
    progress.setValue(Math.max(0, Math.min(1, remainingMs / total)))
    const a = Animated.timing(progress, { toValue: 0, duration: Math.max(0, remainingMs), easing: Easing.linear, useNativeDriver: false })
    a.start()
    return () => a.stop()
  }, [popup.showCountdown, total, remainingMs, paused, progress])

  // the number only changes this small modal (twice a second at most); it is frozen while the app is in the background
  const [secondsLeft, setSecondsLeft] = useState(remainingMs != null ? Math.max(1, Math.ceil(remainingMs / 1000)) : null)
  useEffect(() => {
    if (remainingMs == null) return undefined
    const end = Date.now() + remainingMs
    setSecondsLeft(Math.max(1, Math.ceil(remainingMs / 1000)))
    if (paused) return undefined
    const id = setInterval(() => setSecondsLeft(Math.max(1, Math.ceil((end - Date.now()) / 1000))), 500)
    return () => clearInterval(id)
  }, [remainingMs, paused])
  const image = showImage ? (
    <Image
      source={{ uri: popup.imageUrl }} resizeMode="contain" accessible={false}
      onLoad={(e) => { const s = e?.nativeEvent?.source; if (s?.width && s?.height) setRatio(Math.min(2.2, Math.max(0.6, s.width / s.height))) }}
      style={{ width: "100%", height: imgHeight, backgroundColor: "#F1ECE6" }}
    />
  ) : null

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onShow={onShow} onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: "rgba(10,18,32,0.62)", alignItems: "center", justifyContent: "center", paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12, paddingHorizontal: 16 }} accessibilityViewIsModal importantForAccessibility="yes">
        <TouchableOpacity activeOpacity={1} onPress={onClose} accessible={false} importantForAccessibility="no" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
        <View style={{ width: cardWidth, maxHeight: height - insets.top - insets.bottom - 24, backgroundColor: "#FFFDF9", borderRadius: 24, overflow: "hidden", shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 24, shadowOffset: { width: 0, height: 10 }, elevation: 12 }} accessibilityLabel={popup.title || popup.name || "Announcement"}>
          {image ? (hasLink
            ? <TouchableOpacity activeOpacity={0.9} onPress={onOpenLink} accessibilityRole="link" accessibilityLabel={popup.title ? `${popup.title}. ${popup.buttonText}` : popup.buttonText}>{image}</TouchableOpacity>
            : image) : null}
          <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 22, paddingTop: showImage ? 18 : 26, paddingBottom: 8 }} bounces={false}>
            {popup.title ? <Text accessibilityRole="header" style={{ fontSize: 22, lineHeight: 28, fontWeight: "900", color: INK, paddingRight: showImage ? 0 : 36 }}>{popup.title}</Text> : null}
            {popup.description ? <Text style={{ fontSize: 15, lineHeight: 22, color: MUTED, marginTop: popup.title ? 8 : 0 }}>{popup.description}</Text> : null}
          </ScrollView>
          <View style={{ paddingHorizontal: 22, paddingTop: 12, paddingBottom: 20 }}>
            {hasLink ? (
              <TouchableOpacity onPress={onOpenLink} activeOpacity={0.88} accessibilityRole="link" accessibilityLabel={popup.buttonText} style={{ minHeight: 48, borderRadius: 14, backgroundColor: BRAND, flexDirection: "row", alignItems: "center", justifyContent: "center" }}>
                <Text style={{ color: "#fff", fontSize: 16, fontWeight: "800" }}>{popup.buttonText}</Text>
                <Ionicons name="open-outline" size={18} color="#fff" style={{ marginLeft: 8 }} />
              </TouchableOpacity>
            ) : null}
            {popup.showCountdown && total ? (
              <View style={{ marginTop: hasLink ? 14 : 4 }} accessible accessibilityLabel={`Closes automatically in ${secondsLeft} seconds`}>
                <View style={{ height: 4, borderRadius: 2, backgroundColor: "#EADFD3", overflow: "hidden" }}>
                  <Animated.View style={{ height: 4, borderRadius: 2, backgroundColor: BRAND, width: progress.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }) }} />
                </View>
                <Text style={{ marginTop: 6, fontSize: 11.5, color: MUTED, textAlign: "center" }}>Closes in {secondsLeft}s</Text>
              </View>
            ) : null}
          </View>
          <TouchableOpacity onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            style={{ position: "absolute", top: 10, right: 10, width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(20,33,61,0.72)", alignItems: "center", justifyContent: "center" }}>
            <Ionicons name="close" size={22} color="#fff" />
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  )
}
