// "My Reports": the signed-in person's own reports (private; owner-only rule; never cached on disk). Actions are server-validated transitions.
import React, { useState } from "react"
import { View, Text, Alert } from "react-native"
import { STATUS_LABEL, STATUS_HELP } from "../../utils/poi/constants"
import { dateLabel } from "../../utils/poi/notices"
import { reportAction } from "../../utils/poi/api"
import { Button, Card, COLORS } from "./ui"

const TONE = { published: COLORS.ok, pending_review: COLORS.teal, corrections_requested: "#B26A00", rejected: COLORS.danger, resolved: COLORS.muted, withdrawn: COLORS.muted, expired: COLORS.muted, resolution_requested: "#B26A00" }

export default function MyReports({ reports, onChanged, onRespond }) {
  const [busy, setBusy] = useState(null)
  const act = async (r, action) => {
    if (busy) return
    setBusy(r.id + action)
    try { await reportAction(r.id, action); onChanged?.() } catch (e) { Alert.alert("Couldn't update", e?.message || "Please try again.") } finally { setBusy(null) }
  }
  const confirm = (r, action, title, msg) => Alert.alert(title, msg, [{ text: "Cancel", style: "cancel" }, { text: "Yes", style: "destructive", onPress: () => act(r, action) }])
  return (
    <View style={{ gap: 12 }}>
      {reports.map((r) => (
        <Card key={r.id}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text numberOfLines={1} style={{ flex: 1, fontSize: 16, fontWeight: "800", color: COLORS.ink }}>{r.name || "Report"}</Text>
            <View style={{ backgroundColor: "#F0F3F7", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 }}><Text accessibilityLabel={`Status: ${STATUS_LABEL[r.status] || r.status}`} style={{ fontSize: 11, fontWeight: "800", color: TONE[r.status] || COLORS.muted }}>{STATUS_LABEL[r.status] || "Unknown"}</Text></View>
          </View>
          <Text style={{ fontSize: 12, color: COLORS.muted, marginTop: 2 }}>{r.township}{r.lastSeen ? ` · last seen ${dateLabel(r.lastSeen)}` : ""} · {r.photos} photo{r.photos === 1 ? "" : "s"}</Text>
          <Text style={{ fontSize: 13, color: COLORS.ink, marginTop: 8, lineHeight: 19 }}>{STATUS_HELP[r.status] || ""}</Text>
          {r.revisionPending ? <Text style={{ fontSize: 12, color: "#B26A00", marginTop: 4 }}>Your changes are waiting for a moderator. The public notice is unchanged until then.</Text> : null}
          {r.correction ? <Card tone="warn" style={{ marginTop: 8 }}><Text style={{ fontSize: 13, fontWeight: "800", color: COLORS.ink }}>Moderator's request</Text><Text style={{ fontSize: 13, color: COLORS.ink, marginTop: 2 }}>{r.correction}</Text></Card> : null}
          {r.rejection ? <Text style={{ fontSize: 13, color: COLORS.ink, marginTop: 8 }}>Reason: {r.rejection}</Text> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
            {r.status === "corrections_requested" ? <Button label="Respond" onPress={() => onRespond?.(r)} testID={`poi-respond-${r.id}`} /> : null}
            {r.status === "published" ? <Button kind="secondary" label="Edit details" onPress={() => onRespond?.(r)} /> : null}
            {r.status === "published" ? <Button kind="secondary" label="Person found" busy={busy === r.id + "request_resolution"} onPress={() => confirm(r, "request_resolution", "Mark as found?", "The notice is hidden straight away while a moderator confirms.")} testID={`poi-resolve-${r.id}`} /> : null}
            {["pending_review", "corrections_requested", "published", "resolution_requested"].includes(r.status) ? <Button kind="secondary" label="Withdraw" busy={busy === r.id + "withdraw"} onPress={() => confirm(r, "withdraw", "Withdraw this report?", "It will be removed from the public list immediately.")} testID={`poi-withdraw-${r.id}`} /> : null}
          </View>
        </Card>
      ))}
    </View>
  )
}
