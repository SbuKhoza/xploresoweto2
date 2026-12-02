// Small shared pieces for the Person of Interest screens (design tokens come from tailwind.config.js: brand orange, teal, bg, surface, ink, muted, line).
import React from "react"
import { Text, View, TouchableOpacity, TextInput, ActivityIndicator } from "react-native"
import { Ionicons } from "@expo/vector-icons"
import { useFocusScroll } from "../KeyboardSafe"

export const COLORS = { brand: "#E8600A", teal: "#1B4D5C", ink: "#14213D", muted: "#5E7088", line: "#DDE2EA", danger: "#B42318", dangerBg: "#FFE9E7", ok: "#16794C" }

export const Button = ({ label, onPress, kind = "primary", disabled, busy, icon, testID, a11y }) => {
  const primary = kind === "primary", ghost = kind === "ghost"
  return (
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={a11y || label} accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy }} testID={testID}
      activeOpacity={0.85} disabled={disabled || busy} onPress={onPress}
      style={{ minHeight: 48, borderRadius: 16, paddingHorizontal: 18, alignItems: "center", justifyContent: "center", flexDirection: "row", opacity: disabled ? 0.5 : 1,
        backgroundColor: primary ? COLORS.brand : ghost ? "transparent" : "#fff", borderWidth: primary || ghost ? 0 : 1, borderColor: COLORS.line }}>
      {busy ? <ActivityIndicator color={primary ? "#fff" : COLORS.brand} /> : icon ? <Ionicons name={icon} size={18} color={primary ? "#fff" : COLORS.teal} style={{ marginRight: 8 }} /> : null}
      <Text style={{ fontSize: 15, fontWeight: "800", color: primary ? "#fff" : COLORS.teal }}>{label}</Text>
    </TouchableOpacity>
  )
}
export const Chip = ({ label, active, onPress, testID }) => (
  <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: !!active }} accessibilityLabel={label} testID={testID} onPress={onPress} activeOpacity={0.85}
    style={{ minHeight: 40, paddingHorizontal: 14, borderRadius: 999, justifyContent: "center", marginRight: 8, marginBottom: 8, backgroundColor: active ? COLORS.teal : "#fff", borderWidth: 1, borderColor: active ? COLORS.teal : COLORS.line }}>
    <Text style={{ fontSize: 13, fontWeight: "700", color: active ? "#fff" : COLORS.ink }}>{label}</Text>
  </TouchableOpacity>
)
export const Field = ({ label, value, onChangeText, error, hint, multiline, keyboardType, maxLength, placeholder, testID, autoCapitalize }) => {
  const onFocus = useFocusScroll()   // keeps the focused input visible above the keyboard (no-op outside a KeyboardSafeScroll)
  return (
  <View style={{ marginBottom: 14 }}>
    <Text style={{ fontSize: 13, fontWeight: "800", color: COLORS.ink, marginBottom: 6 }}>{label}</Text>
    <TextInput testID={testID} accessibilityLabel={label} value={value} onChangeText={onChangeText} multiline={multiline} keyboardType={keyboardType} maxLength={maxLength} placeholder={placeholder} onFocus={onFocus} blurOnSubmit={!multiline}
      placeholderTextColor="#8A97A8" autoCapitalize={autoCapitalize}
      style={{ minHeight: multiline ? 96 : 48, textAlignVertical: multiline ? "top" : "center", borderRadius: 14, borderWidth: 1, borderColor: error ? COLORS.danger : COLORS.line, backgroundColor: "#fff", paddingHorizontal: 14, paddingVertical: 10, fontSize: 15, color: COLORS.ink }} />
    {error ? <Text accessibilityRole="alert" style={{ color: COLORS.danger, fontSize: 12, fontWeight: "600", marginTop: 4 }}>{error}</Text> : hint ? <Text style={{ color: COLORS.muted, fontSize: 12, marginTop: 4 }}>{hint}</Text> : null}
  </View>
  )
}
export const Choice = ({ label, options, value, onChange, error }) => (
  <View style={{ marginBottom: 14 }}>
    <Text style={{ fontSize: 13, fontWeight: "800", color: COLORS.ink, marginBottom: 8 }}>{label}</Text>
    <View style={{ flexDirection: "row", flexWrap: "wrap" }}>{options.map(([v, l]) => <Chip key={v} label={l} active={value === v} onPress={() => onChange(value === v ? "" : v)} />)}</View>
    {error ? <Text accessibilityRole="alert" style={{ color: COLORS.danger, fontSize: 12, fontWeight: "600" }}>{error}</Text> : null}
  </View>
)
export const Card = ({ children, style, tone }) => (
  <View style={[{ backgroundColor: tone === "warn" ? "#FFF6E5" : tone === "info" ? "#E8F3F6" : "#fff", borderRadius: 18, padding: 14, borderWidth: 1, borderColor: tone === "warn" ? "#F5D79A" : COLORS.line }, style]}>{children}</View>
)
export const Banner = ({ icon = "information-circle", title, children, tone = "info" }) => (
  <Card tone={tone} style={{ flexDirection: "row" }}>
    <Ionicons name={icon} size={22} color={tone === "warn" ? "#B26A00" : COLORS.teal} style={{ marginRight: 10, marginTop: 1 }} />
    <View style={{ flex: 1 }}>{title ? <Text style={{ fontSize: 14, fontWeight: "800", color: COLORS.ink, marginBottom: 2 }}>{title}</Text> : null}<Text style={{ fontSize: 13, color: COLORS.ink, lineHeight: 19 }}>{children}</Text></View>
  </Card>
)
