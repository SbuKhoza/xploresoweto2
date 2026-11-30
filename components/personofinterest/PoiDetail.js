// Profile of one notice: photo gallery with a full-screen viewer, approved details only, official provenance for wanted notices, and the PRIVATE ways to help
// (safety report, removal request). No comments, likes, counts or sharing-for-engagement.
import React, { useState } from "react"
import { Modal, View, Text, ScrollView, TouchableOpacity, Image, FlatList, useWindowDimensions, Linking } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Ionicons } from "@expo/vector-icons"
import { usePopupBlocker } from "../../utils/popupGuards"
import { ageLabel, dateLabel, safeImageUrls } from "../../utils/poi/notices"
import { Button, Card, Banner, COLORS } from "./ui"
import { SafetyInfo, SafetyReportSheet, RemovalSheet } from "./PoiSafety"

export function ImageViewer({ urls, index, onClose }) {
  const { width, height } = useWindowDimensions(); const insets = useSafeAreaInsets()
  return (
    <Modal visible={index !== null} animationType="fade" transparent onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: "#000" }}>
        <FlatList data={urls} horizontal pagingEnabled initialScrollIndex={index || 0} getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })} keyExtractor={(u) => u}
          renderItem={({ item, index: i }) => <View style={{ width, height, justifyContent: "center" }}><Image source={{ uri: item }} accessibilityLabel={`Photo ${i + 1} of ${urls.length}`} resizeMode="contain" style={{ width, height: height * 0.8 }} /></View>} />
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close photo" onPress={onClose} style={{ position: "absolute", top: insets.top + 10, right: 16, width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(255,255,255,0.2)", alignItems: "center", justifyContent: "center" }}><Ionicons name="close" size={26} color="#fff" /></TouchableOpacity>
      </View>
    </Modal>
  )
}

export default function PoiDetail({ notice, onClose }) {
  const insets = useSafeAreaInsets(); const { width } = useWindowDimensions()
  const [viewer, setViewer] = useState(null), [sheet, setSheet] = useState(null)
  usePopupBlocker(!!notice)
  if (!notice) return null
  const wanted = notice.kind === "wanted", urls = safeImageUrls(notice)
  const row = (k, v) => (v ? <View style={{ flexDirection: "row", paddingVertical: 4 }}><Text style={{ width: 120, fontSize: 13, color: COLORS.muted }}>{k}</Text><Text style={{ flex: 1, fontSize: 14, color: COLORS.ink, fontWeight: "600" }}>{v}</Text></View> : null)
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: "#F5F7FA" }}>
        <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20, paddingBottom: 12, backgroundColor: "#fff", borderBottomWidth: 1, borderBottomColor: COLORS.line, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text accessibilityRole="header" numberOfLines={1} style={{ flex: 1, fontSize: 18, fontWeight: "800", color: COLORS.ink }}>{wanted ? "Official notice" : "Missing person"}</Text>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}><Ionicons name="close" size={26} color={COLORS.ink} /></TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 14 }}>
          {urls.length ? (
            <FlatList data={urls} horizontal showsHorizontalScrollIndicator={false} keyExtractor={(u) => u} style={{ flexGrow: 0 }}
              renderItem={({ item, index }) => <TouchableOpacity accessibilityRole="imagebutton" accessibilityLabel={`View photo ${index + 1} of ${urls.length} full screen`} onPress={() => setViewer(index)} style={{ marginRight: 10 }}><Image source={{ uri: item }} style={{ width: Math.min(width - 40, 280), height: 320, borderRadius: 18, backgroundColor: COLORS.line }} resizeMode="cover" /></TouchableOpacity>} />
          ) : <Card><Text style={{ fontSize: 13, color: COLORS.muted }}>No photo available.</Text></Card>}
          <View><Text accessibilityRole="header" style={{ fontSize: 24, fontWeight: "800", color: COLORS.ink }}>{notice.name}</Text>{notice.otherName ? <Text style={{ fontSize: 14, color: COLORS.muted }}>Also known as {notice.otherName}</Text> : null}</View>
          {wanted ? (
            <Card tone="warn"><Text style={{ fontSize: 14, fontWeight: "800", color: COLORS.ink }}>Issued by {notice.authority}</Text>
              {row("Official source", notice.officialSource)}{row("Reference", notice.reference)}{row("Verified", "Yes (by the issuing authority)")}{row("Notice date", notice.publishedAt?.toDate ? dateLabel(notice.publishedAt.toDate().toISOString().slice(0, 10)) : "")}
              {notice.summary ? <Text style={{ fontSize: 14, color: COLORS.ink, marginTop: 8, lineHeight: 20 }}>{notice.summary}</Text> : null}
              <Text style={{ fontSize: 12, color: COLORS.muted, marginTop: 8 }}>This is an official notice. It does not mean anyone is guilty. Do not investigate, pursue or confront anyone: contact the police.</Text></Card>
          ) : (
            <Card>{row("Age", ageLabel(notice))}{row("Gender", notice.gender)}{row("Last seen", `${dateLabel(notice.lastSeenDate)}${notice.lastSeenTime ? ` (${notice.lastSeenTime})` : ""}`)}{row("Township", notice.township)}{row("Area", notice.area)}
              {row("Height", notice.height)}{row("Build", notice.build)}{row("Hair", notice.hairColour)}{row("Eyes", notice.eyeColour)}{row("Features", notice.distinguishingFeatures)}{row("Clothing", notice.clothing)}{row("Police station", notice.policeStation)}{row("Case number", notice.policeReference)}
              {notice.circumstances ? <Text style={{ fontSize: 14, color: COLORS.ink, marginTop: 8, lineHeight: 20 }}>{notice.circumstances}</Text> : null}</Card>
          )}
          <SafetyInfo />
          <Button icon="lock-closed" label="Send private information" onPress={() => setSheet("safety")} />
          <Button kind="secondary" icon="shield-checkmark" label="Ask for this notice to be removed" onPress={() => setSheet("removal")} />
          <Text style={{ fontSize: 12, color: COLORS.muted }}>Information is sent privately to moderators. It is never shown on this page and is not shared with the person who posted the notice.</Text>
        </ScrollView>
        <ImageViewer urls={urls} index={viewer} onClose={() => setViewer(null)} />
        <SafetyReportSheet visible={sheet === "safety"} notice={notice} onClose={() => setSheet(null)} />
        <RemovalSheet visible={sheet === "removal"} notice={notice} onClose={() => setSheet(null)} />
      </View>
    </Modal>
  )
}
