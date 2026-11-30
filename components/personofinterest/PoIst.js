// Person of Interest (redesigned). The route and the header are supplied by App.js (PoIstWithHeader), so this screen draws NO header of its own.
//  * Missing People: sanitised, moderator-approved notices from `poi-public` (read-only for the app).
//  * Wanted People: READ-ONLY official notices from `poi-wanted-notices`, shown only with complete verified provenance. There is NO way to create or edit one here.
//  * My Reports: the person's own (private) reports.
// The original implementation (public comments, free-form posting, public contact details) is replaced. See docs/poi/ARCHITECTURE.md.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, Text, ScrollView, TouchableOpacity, Image, TextInput, RefreshControl, ActivityIndicator } from "react-native"
import { Ionicons } from "@expo/vector-icons"
import { auth } from "../../Firebase/config"
import { usePullRefresh } from "../../hooks/usePullRefresh"
import { refreshContent } from "../../utils/appRefresh"
import { isOnline } from "../../utils/offlineData"
import { loadNotices, loadMyReports, loadReportDraft } from "../../utils/poi/api"
import { filterNotices, townshipsOf, ageLabel, dateLabel, safeImageUrls, countLabel } from "../../utils/poi/notices"
import { PAGE_LIMIT } from "../../utils/poi/constants"
import { Button, Chip, Card, Banner, COLORS } from "./ui"
import { SafetyInfo } from "./PoiSafety"
import PoiForm from "./PoiForm"
import PoiDetail from "./PoiDetail"
import MyReports from "./MyReports"

const TABS = [["missing", "Missing People"], ["wanted", "Wanted People"], ["mine", "My Reports"]]

const NoticeCard = ({ n, onPress }) => {
  const img = safeImageUrls(n)[0], wanted = n.kind === "wanted"
  return (
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${n.name}. ${wanted ? `Official notice from ${n.authority}` : `${ageLabel(n)}, last seen ${n.township}`}`} testID={`poi-card-${n.id}`}
      activeOpacity={0.88} onPress={onPress} style={{ flexDirection: "row", backgroundColor: "#fff", borderRadius: 18, borderWidth: 1, borderColor: COLORS.line, overflow: "hidden" }}>
      {img ? <Image source={{ uri: img }} accessibilityIgnoresInvertColors style={{ width: 104, height: 124, backgroundColor: COLORS.line }} /> : <View style={{ width: 104, height: 124, backgroundColor: "#EEF2F6", alignItems: "center", justifyContent: "center" }}><Ionicons name="person" size={36} color="#A7B3C2" /></View>}
      <View style={{ flex: 1, padding: 12 }}>
        <Text numberOfLines={1} style={{ fontSize: 16, fontWeight: "800", color: COLORS.ink }}>{n.name}</Text>
        {wanted ? (<>
          <Text numberOfLines={2} style={{ fontSize: 12, fontWeight: "700", color: "#8A5300", marginTop: 4 }}>Issued by {n.authority}</Text>
          <Text numberOfLines={1} style={{ fontSize: 12, color: COLORS.muted, marginTop: 2 }}>Source: {n.officialSource}</Text><Text numberOfLines={1} style={{ fontSize: 12, color: COLORS.muted }}>Ref: {n.reference}</Text>
        </>) : (<>
          <Text style={{ fontSize: 13, color: COLORS.ink, marginTop: 3 }}>{ageLabel(n)}</Text>
          <Text numberOfLines={1} style={{ fontSize: 13, color: COLORS.muted, marginTop: 3 }}><Ionicons name="location" size={12} color={COLORS.brand} /> {n.area ? `${n.area}, ` : ""}{n.township}</Text>
          <Text style={{ fontSize: 12, color: COLORS.muted, marginTop: 2 }}>Last seen {dateLabel(n.lastSeenDate)}</Text>
        </>)}
      </View>
      <View style={{ justifyContent: "center", paddingRight: 10 }}><Ionicons name="chevron-forward" size={18} color="#C0C4D6" /></View>
    </TouchableOpacity>
  )
}

export default function PoIst({ initialTab = "missing" }) {
  const [tab, setTab] = useState(initialTab)
  const [state, setState] = useState({ missing: { status: "loading" }, wanted: { status: "idle" }, mine: { status: "idle" } })
  const [q, setQ] = useState(""), [township, setTownship] = useState(""), [days, setDays] = useState(0)
  const [formOpen, setFormOpen] = useState(false), [formKey, setFormKey] = useState(0), [editing, setEditing] = useState(null), [detail, setDetail] = useState(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const set = useCallback((k, v) => { if (mounted.current) setState((s) => ({ ...s, [k]: v })) }, [])

  const load = useCallback(async (kind, { force = false } = {}) => {
    try {
      if (kind === "mine") {
        if (!auth?.currentUser) { set("mine", { status: "signedout" }); return true }
        set("mine", { status: "loading", items: undefined }); const items = await loadMyReports(); set("mine", { status: "ready", items }); return true
      }
      const r = await loadNotices(kind, { force })
      set(kind, { status: "ready", items: r.items, capped: r.capped, stale: r.stale }); return true
    } catch {
      const online = await isOnline().catch(() => false)
      setState((s) => ({ ...s, [kind]: { ...(s[kind].items ? s[kind] : {}), status: s[kind].items && kind === "mine" ? "ready" : online ? "error" : "offline", items: kind === "mine" ? s[kind].items : undefined } }))
      return false
    }
  }, [set])

  useEffect(() => { load("missing") }, [load])
  useEffect(() => { if (state[tab].status === "idle") load(tab) }, [tab]) // eslint-disable-line react-hooks/exhaustive-deps
  const pull = usePullRefresh(() => refreshContent(() => load(tab, { force: true })))

  const cur = state[tab], items = cur.items || []
  const list = useMemo(() => (tab === "mine" ? [] : filterNotices(items, { q, township, days })), [items, q, township, days, tab])
  const townships = useMemo(() => townshipsOf(items), [items])

  const startReport = () => { if (!auth?.currentUser) { setTab("mine"); set("mine", { status: "signedout" }); return } setEditing(null); setFormOpen(true) }
  const respond = async (r) => { try { const full = await loadReportDraft(r.id); setEditing({ id: r.id, ...full }); setFormOpen(true) } catch { /* the list still shows; try again */ } }
  const closeForm = (to) => { setFormOpen(false); setEditing(null); setFormKey((k) => k + 1); load("mine"); if (to === "mine") setTab("mine") }

  const empty = (title, body) => <Card style={{ alignItems: "center", paddingVertical: 28 }}><Ionicons name="shield-checkmark" size={34} color={COLORS.teal} /><Text style={{ fontSize: 15, fontWeight: "800", color: COLORS.ink, marginTop: 8 }}>{title}</Text><Text style={{ fontSize: 13, color: COLORS.muted, textAlign: "center", marginTop: 4, lineHeight: 19 }}>{body}</Text></Card>
  return (
    <View style={{ flex: 1, backgroundColor: "#F5F7FA" }}>
      <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 120, gap: 14 }} keyboardShouldPersistTaps="handled" refreshControl={<RefreshControl {...pull} />}>
        <Card tone="info"><View style={{ flexDirection: "row" }}><Ionicons name="people" size={24} color={COLORS.teal} style={{ marginRight: 10 }} /><View style={{ flex: 1 }}>
          <Text accessibilityRole="header" style={{ fontSize: 17, fontWeight: "800", color: COLORS.ink }}>Looking out for each other</Text>
          <Text style={{ fontSize: 13, color: COLORS.ink, lineHeight: 19, marginTop: 3 }}>Every report is checked by a moderator before it is shown. Always tell the police first: this app does not replace SAPS.</Text></View></View></Card>
        <Button icon="add-circle" label="Report a Missing Person" onPress={startReport} testID="poi-report" />

        <View accessibilityRole="tablist" style={{ flexDirection: "row", backgroundColor: "#fff", borderRadius: 16, padding: 4, borderWidth: 1, borderColor: COLORS.line }}>
          {TABS.map(([k, l]) => <TouchableOpacity key={k} accessibilityRole="tab" accessibilityState={{ selected: tab === k }} testID={`poi-tab-${k}`} onPress={() => setTab(k)} style={{ flex: 1, minHeight: 44, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: tab === k ? COLORS.teal : "transparent" }}><Text style={{ fontSize: 12.5, fontWeight: "800", color: tab === k ? "#fff" : COLORS.ink }}>{l}</Text></TouchableOpacity>)}
        </View>

        {tab !== "mine" && cur.status === "ready" ? (<>
          <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: "#fff", borderRadius: 14, borderWidth: 1, borderColor: COLORS.line, paddingHorizontal: 12 }}>
            <Ionicons name="search" size={18} color={COLORS.muted} /><TextInput testID="poi-search" accessibilityLabel="Search by name or township" value={q} onChangeText={setQ} placeholder="Search by name or township" placeholderTextColor="#8A97A8" style={{ flex: 1, minHeight: 46, paddingHorizontal: 10, fontSize: 15, color: COLORS.ink }} />
            {q ? <TouchableOpacity accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => setQ("")}><Ionicons name="close-circle" size={18} color={COLORS.muted} /></TouchableOpacity> : null}
          </View>
          {tab === "missing" && items.length ? (<View style={{ flexDirection: "row", flexWrap: "wrap" }}>
            <Chip label="Any time" active={!days} onPress={() => setDays(0)} /><Chip label="Last 7 days" active={days === 7} onPress={() => setDays(days === 7 ? 0 : 7)} /><Chip label="Last 30 days" active={days === 30} onPress={() => setDays(days === 30 ? 0 : 30)} />
            {townships.slice(0, 12).map((t) => <Chip key={t} label={t} active={township === t} onPress={() => setTownship(township === t ? "" : t)} />)}
          </View>) : null}
        </>) : null}

        {cur.status === "loading" ? <View accessibilityLabel="Loading" style={{ paddingVertical: 40 }}><ActivityIndicator color={COLORS.brand} /></View> : null}
        {cur.status === "offline" ? <Banner tone="warn" icon="cloud-offline" title="You're offline">We can't check for current notices without a connection, so none are shown. Pull down to try again. In an emergency call 10111.</Banner> : null}
        {cur.status === "error" ? <Banner tone="warn" icon="alert-circle" title="Couldn't load">Something went wrong. Pull down to try again.</Banner> : null}
        {cur.status === "signedout" ? empty("Sign in to see your reports", "Reports are private to your account.") : null}
        {cur.stale ? <Text style={{ fontSize: 12, color: COLORS.muted }}>Couldn't refresh just now. Showing recently loaded notices.</Text> : null}

        {tab === "missing" && cur.status === "ready" ? (list.length ? (<>
          <Text accessibilityLiveRegion="polite" style={{ fontSize: 12, color: COLORS.muted }}>{items.length >= PAGE_LIMIT && !q && !township && !days ? `Showing the latest ${PAGE_LIMIT}` : `${list.length} ${list.length === 1 ? "person" : "people"}`}</Text>
          {list.map((n) => <NoticeCard key={n.id} n={n} onPress={() => setDetail(n)} />)}</>)
          : items.length ? empty("No matches", "Try a different name or township.") : empty("No active reports", "There are no missing-person notices right now. If someone is missing, tell the police first, then use Report a Missing Person.")) : null}

        {tab === "wanted" && cur.status === "ready" ? (<>
          <Banner icon="information-circle" title="Official notices only">These notices are issued by the police or another official authority. They do not mean anyone is guilty. Never investigate, pursue or confront anyone: call the police.</Banner>
          {list.length ? list.map((n) => <NoticeCard key={n.id} n={n} onPress={() => setDetail(n)} />) : items.length ? empty("No matches", "Try a different name.") : empty("No official notices", "No verified official notices are listed right now.")}</>) : null}

        {tab === "mine" && cur.status === "ready" ? (items.length ? <MyReports reports={items} onChanged={() => load("mine")} onRespond={respond} /> : empty("No reports yet", "Reports you submit appear here with their status. Only you can see them.")) : null}

        <SafetyInfo />
      </ScrollView>
      <PoiForm key={`${formKey}-${editing ? editing.id : "new"}`} visible={formOpen} onClose={closeForm} editing={editing} onSubmitted={() => load("mine")} />
      <PoiDetail notice={detail} onClose={() => setDetail(null)} />
    </View>
  )
}
export const poiCountLabel = countLabel
