// Safety information, official contacts, and the two PRIVATE forms that replace public comments: a safety report (tip/sighting/concern) and a removal request.
// Neither is ever shown to the person who posted the notice; they go to moderators only.
import React, { useRef, useState } from "react"
import { Modal, View, Text, ScrollView, TouchableOpacity, Linking } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Ionicons } from "@expo/vector-icons"
import { usePopupBlocker } from "../../utils/popupGuards"
import { newRequestId } from "../../utils/requestId"
import { sendSafetyReport, sendRemovalRequest } from "../../utils/poi/api"
import { scanText } from "../../utils/poi/validation"
import { POLICE_CONTACTS, SAFETY_GUIDANCE, SAFETY_CATEGORIES, REMOVAL_RELATIONSHIPS, REMOVAL_REASONS } from "../../utils/poi/constants"
import { Button, Card, Banner, Field, Choice, COLORS } from "./ui"
import { KeyboardSafeView, KeyboardSafeScroll, closeKeyboardIfOpen } from "../KeyboardSafe"

export const SafetyInfo = () => (
  <Card tone="info">
    <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: "800", color: COLORS.ink, marginBottom: 6 }}>Stay safe, help safely</Text>
    {SAFETY_GUIDANCE.map((t) => <View key={t} style={{ flexDirection: "row", marginTop: 4 }}><Text style={{ color: COLORS.teal, marginRight: 6 }}>•</Text><Text style={{ flex: 1, fontSize: 13, color: COLORS.ink, lineHeight: 19 }}>{t}</Text></View>)}
    <Text style={{ fontSize: 13, fontWeight: "800", color: COLORS.ink, marginTop: 10, marginBottom: 4 }}>Official contacts</Text>
    {POLICE_CONTACTS.map((c) => (
      <TouchableOpacity key={c.key} accessibilityRole="button" accessibilityLabel={`Call ${c.label} on ${c.display || c.number}`} onPress={() => Linking.openURL(`tel:${c.number}`).catch(() => {})}
        style={{ flexDirection: "row", alignItems: "center", minHeight: 44 }}>
        <Ionicons name="call" size={18} color={COLORS.brand} style={{ marginRight: 10 }} />
        <View style={{ flex: 1 }}><Text style={{ fontSize: 14, fontWeight: "700", color: COLORS.ink }}>{c.label} · {c.display || c.number}</Text><Text style={{ fontSize: 12, color: COLORS.muted }}>{c.note}</Text></View>
      </TouchableOpacity>
    ))}
  </Card>
)

const Sheet = ({ visible, title, onClose, busy, children }) => {
  const insets = useSafeAreaInsets()
  usePopupBlocker(!!visible)
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={() => { if (!busy && !closeKeyboardIfOpen()) onClose() }}>
      <KeyboardSafeView style={{ backgroundColor: "#F5F7FA" }}>
        <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20, paddingBottom: 12, backgroundColor: "#fff", borderBottomWidth: 1, borderBottomColor: COLORS.line, flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text accessibilityRole="header" style={{ fontSize: 18, fontWeight: "800", color: COLORS.ink }}>{title}</Text>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close" disabled={busy} onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}><Ionicons name="close" size={26} color={COLORS.ink} /></TouchableOpacity>
        </View>
        <KeyboardSafeScroll contentContainerStyle={{ padding: 20, paddingBottom: 40 }}>{children}</KeyboardSafeScroll>
      </KeyboardSafeView>
    </Modal>
  )
}
const errMsg = (e) => ({ "daily-limit": "You've reached today's limit. Please try again tomorrow, or call the police.", "notice-not-found": "This notice is no longer available.", "email-not-verified": "Please verify your email address first." }[e?.rawMessage] || e?.message || "That could not be sent. Please try again.")

export function SafetyReportSheet({ visible, notice, onClose }) {
  const [cat, setCat] = useState(""), [msg, setMsg] = useState(""), [phone, setPhone] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState(null), [done, setDone] = useState(false)
  const rid = useRef(newRequestId())
  const send = async () => {
    if (busy) return
    if (!cat) return setErr("Choose what this is about.")
    if (msg.trim().length < 10) return setErr("Please write a little more (at least 10 characters).")
    setBusy(true); setErr(null)
    try { await sendSafetyReport({ requestId: rid.current, noticeId: notice.id, noticeKind: notice.kind === "wanted" ? "wanted" : "missing", category: cat, message: msg.trim(), ...(phone.trim() ? { contactPhone: phone.trim() } : {}) }); setDone(true) } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet visible={visible} title="Send private information" onClose={onClose} busy={busy}>
      {done ? (<View style={{ gap: 12 }}><Banner icon="checkmark-circle" title="Thank you">Your message went to our moderators privately. It is not published and is not shared with the person who posted the notice. We cannot reply to every message. If someone is in danger, call 10111.</Banner><Button label="Done" onPress={onClose} /></View>) : (<View>
        <Banner tone="warn" icon="alert-circle" title="Don't approach anyone">If you think you've seen this person, don't approach, follow or confront them. Call the police on 10111 or Crime Stop on 08600 10111.</Banner><View style={{ height: 14 }} />
        <Choice label="What is this about?" options={SAFETY_CATEGORIES} value={cat} onChange={setCat} />
        <Field label="What would you like to tell us?" value={msg} onChangeText={setMsg} multiline maxLength={1000} hint="Where and when. Don't include other people's private details." testID="poi-safety-msg" />
        <Field label="Phone number (optional)" value={phone} onChangeText={setPhone} keyboardType="phone-pad" maxLength={20} hint="Only if you're happy for a moderator or the police to call you." />
        {err ? <Text accessibilityRole="alert" style={{ color: COLORS.danger, marginBottom: 8 }}>{err}</Text> : null}
        <Button label="Send privately" onPress={send} busy={busy} testID="poi-safety-send" />
      </View>)}
    </Sheet>
  )
}

export function RemovalSheet({ visible, notice, onClose }) {
  const [rel, setRel] = useState(""), [why, setWhy] = useState(""), [details, setDetails] = useState(""), [phone, setPhone] = useState(""), [email, setEmail] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState(null), [done, setDone] = useState(false)
  const rid = useRef(newRequestId())
  const send = async () => {
    if (busy) return
    if (!rel || !why) return setErr("Please answer both questions.")
    if (details.trim().length < 5) return setErr("Please tell us a little more.")
    if (!phone.trim() && !email.trim()) return setErr("Add a phone number or email so we can check who you are.")
    const bad = scanText(details); if (bad && !/phone/.test(bad)) return setErr(bad)
    setBusy(true); setErr(null)
    try { await sendRemovalRequest({ requestId: rid.current, noticeId: notice.id, noticeKind: notice.kind === "wanted" ? "wanted" : "missing", relationship: rel, reason: why, details: details.trim(), ...(phone.trim() ? { contactPhone: phone.trim() } : {}), ...(email.trim() ? { contactEmail: email.trim() } : {}) }); setDone(true) } catch (e) { setErr(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <Sheet visible={visible} title="Ask for removal" onClose={onClose} busy={busy}>
      {done ? (<View style={{ gap: 12 }}><Banner icon="checkmark-circle" title="Request received">A moderator will review this as a priority. If you are in danger, call 10111.</Banner><Button label="Done" onPress={onClose} /></View>) : (<View>
        <Banner icon="shield-checkmark" title="Removal requests are treated as urgent">If you are the person shown, or you represent them, tell us and we'll review it quickly.</Banner><View style={{ height: 14 }} />
        <Choice label="Who are you?" options={REMOVAL_RELATIONSHIPS} value={rel} onChange={setRel} />
        <Choice label="Why should it be removed?" options={REMOVAL_REASONS} value={why} onChange={setWhy} />
        <Field label="Details" value={details} onChangeText={setDetails} multiline maxLength={1000} testID="poi-removal-details" />
        <Field label="Phone number" value={phone} onChangeText={setPhone} keyboardType="phone-pad" maxLength={20} />
        <Field label="Email (optional)" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" maxLength={120} />
        {err ? <Text accessibilityRole="alert" style={{ color: COLORS.danger, marginBottom: 8 }}>{err}</Text> : null}
        <Button label="Send request" onPress={send} busy={busy} testID="poi-removal-send" />
      </View>)}
    </Sheet>
  )
}
