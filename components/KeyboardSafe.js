// Keyboard handling shared by the app's form screens (written for Android edge-to-edge, where the window no longer resizes for the keyboard; iOS keeps
// the standard KeyboardAvoidingView padding behaviour).
//
//   <KeyboardSafeView>            container: lifts everything inside (including a fixed footer) above the keyboard
//     <KeyboardSafeScroll>        ScrollView: taps reach buttons while typing, dragging dismisses the keyboard, the focused input is scrolled into view
//
// Typed text lives in the screens' own state, so opening/closing the keyboard never touches it. Nothing here logs or stores anything.
import React, { forwardRef, useCallback, useEffect, useRef, useState } from "react"
import { BackHandler, Keyboard, KeyboardAvoidingView, Platform, ScrollView, TextInput, View } from "react-native"

/** Pure: where to scroll so an input (y, height in content coordinates) is fully visible above the keyboard. Returns null when it already is. */
export function computeScrollTarget({ inputY, inputH, scrollY, viewportH, margin = 24 }) {
  if (![inputY, inputH, scrollY, viewportH].every(Number.isFinite) || viewportH <= 0) return null
  if (inputY - margin < scrollY) return Math.max(0, inputY - margin)                 // hidden above (or too close to the top)
  if (inputY + inputH + margin > scrollY + viewportH) return Math.max(0, inputY + inputH + margin - viewportH)   // hidden below the keyboard
  return null
}

/** Keyboard height in px (0 when hidden). */
export function useKeyboardHeight() {
  const [h, setH] = useState(0)
  useEffect(() => {
    const ios = Platform.OS === "ios"
    const subs = [
      Keyboard.addListener(ios ? "keyboardWillChangeFrame" : "keyboardDidShow", (e) => setH(Math.max(0, Math.round(e?.endCoordinates?.height || 0)))),
      Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", () => setH(0)),
    ]
    return () => subs.forEach((s) => s && s.remove && s.remove())
  }, [])
  return h
}

/** True (and the keyboard is dismissed) when it was open. Use first in any Back / close handler so Back closes the keyboard before leaving the screen. */
export function closeKeyboardIfOpen() {
  try { if (typeof Keyboard.isVisible === "function" && Keyboard.isVisible()) { Keyboard.dismiss(); return true } } catch { /* ignore */ }
  return false
}

/** Screen-level hardware Back: dismisses an open keyboard first, otherwise lets the normal handler run. (Modals use closeKeyboardIfOpen in onRequestClose.) */
export function useDismissKeyboardOnBack(enabled = true) {
  useEffect(() => {
    if (!enabled || Platform.OS !== "android") return undefined
    const sub = BackHandler.addEventListener("hardwareBackPress", () => closeKeyboardIfOpen())
    return () => sub.remove()
  }, [enabled])
}

// The scroll view currently on screen (a stack: modals can open over screens). Parents of the inputs call the handler from useFocusScroll().
const scrollers = []
/** onFocus handler for any TextInput shown inside a KeyboardSafeScroll: keeps a newly focused input visible without a screen jump. No-op when none is mounted. */
export function useFocusScroll() {
  return useCallback(() => { const top = scrollers[scrollers.length - 1]; if (top) top() }, [])
}

/**
 * Container. Android: bottom padding = the keyboard height not already covered by this view's own distance from the screen bottom.
 * iOS: KeyboardAvoidingView padding with the supplied offset (navigation header + safe area).
 */
export function KeyboardSafeView({ children, style, offset = 0, testID }) {
  const kb = useKeyboardHeight()
  const base = useRef(0)
  const [systemResized, setSystemResized] = useState(false)
  useEffect(() => { if (kb === 0) setSystemResized(false) }, [kb])
  // If the OS already shrank this view for the keyboard (adjustResize), adding padding too would double-lift it: detect that and stand aside.
  const onLayout = (e) => {
    const h = e.nativeEvent.layout.height
    if (kb === 0) base.current = h
    else if (base.current > 0 && h <= base.current - kb * 0.6) setSystemResized(true)
  }
  if (Platform.OS === "ios") return <KeyboardAvoidingView testID={testID} style={[{ flex: 1 }, style]} behavior="padding" keyboardVerticalOffset={offset}>{children}</KeyboardAvoidingView>
  return <View testID={testID} onLayout={onLayout} style={[{ flex: 1 }, style, { paddingBottom: systemResized ? 0 : Math.max(0, kb - Math.max(0, offset)) }]}>{children}</View>
}

export const KeyboardSafeScroll = forwardRef(function KeyboardSafeScroll({ children, contentContainerStyle, onScroll, onLayout, ...rest }, outerRef) {
  const ref = useRef(null), y = useRef(0), vh = useRef(0), timer = useRef(null)
  const kb = useKeyboardHeight()
  const setRef = (n) => { ref.current = n; if (typeof outerRef === "function") outerRef(n); else if (outerRef) outerRef.current = n }
  const ensureVisible = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {          // after the keyboard/layout change has settled
      try {
        const input = TextInput.State && TextInput.State.currentlyFocusedInput && TextInput.State.currentlyFocusedInput()
        const sv = ref.current
        const inner = sv && (sv.getInnerViewRef ? sv.getInnerViewRef() : sv.getInnerViewNode && sv.getInnerViewNode())
        if (!input || !inner || typeof input.measureLayout !== "function") return
        input.measureLayout(inner, (_x, inputY, _w, inputH) => {
          const to = computeScrollTarget({ inputY, inputH, scrollY: y.current, viewportH: vh.current })
          if (to !== null && ref.current) ref.current.scrollTo({ y: to, animated: true })
        }, () => {})
      } catch { /* never let a measuring problem break typing */ }
    }, 60)
  }, [])
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => { if (kb > 0) ensureVisible() }, [kb, ensureVisible])
  useEffect(() => { scrollers.push(ensureVisible); return () => { const i = scrollers.lastIndexOf(ensureVisible); if (i >= 0) scrollers.splice(i, 1) } }, [ensureVisible])
  return (
    <>
      <ScrollView
        ref={setRef}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        scrollEventThrottle={32}
        onScroll={(e) => { y.current = e.nativeEvent.contentOffset.y; onScroll && onScroll(e) }}
        onLayout={(e) => { vh.current = e.nativeEvent.layout.height; if (kb > 0) ensureVisible(); onLayout && onLayout(e) }}
        {...rest}
        contentContainerStyle={contentContainerStyle}
      >{children}</ScrollView>
    </>
  )
})
