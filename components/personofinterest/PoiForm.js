// Five-step missing-person report. Private by design: the draft lives in component state only (never AsyncStorage). A submission is idempotent (one requestId per
// deliberate submission, reused on retry), photos go to the person's private pending folder, and nothing becomes public until a moderator approves it.
import React, { useCallback, useMemo, useRef, useState } from "react"
import { Modal, View, Text, ScrollView, TouchableOpacity, Image } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Ionicons } from "@expo/vector-icons"
import * as ImagePicker from "expo-image-picker"
import { auth } from "../../Firebase/config"
import { usePopupBlocker } from "../../utils/popupGuards"
import { newRequestId } from "../../utils/requestId"
import { emptyDraft, validateStep, toPayload, requiresSafeguarding, isDirty } from "../../utils/poi/validation"
import { pickPhotos, formatSize, problemText, photoProblems } from "../../utils/poi/photos"
import { describeFailure } from "../../utils/poi/errors"
import { KeyboardSafeView, KeyboardSafeScroll, closeKeyboardIfOpen } from "../KeyboardSafe"
import { uploadPending, submitReport, updateReport } from "../../utils/poi/api"
import { MAX_IMAGES, RELATIONSHIPS, GENDERS, BUILDS, TIMES, PRIVACY_NOTICE, PUBLIC_FIELD_LABELS, PRIVATE_FIELD_LABELS, POLICE_CONTACTS } from "../../utils/poi/constants"
import { ageLabel } from "../../utils/poi/notices"
import { Button, Chip, Field, Choice, Card, Banner, COLORS } from "./ui"

const STEPS = ["Person", "Description", "Last seen", "You", "Review"]
export default function PoiForm({ visible, onClose, onSubmitted, editing = null }) {
  const insets = useSafeAreaInsets()
  usePopupBlocker(!!visible) // no promotional popup interrupts a report
  const [step, setStep] = useState(1)
  const [draft, setDraft] = useState(() => (editing ? editing.draft : emptyDraft()))
  const [errors, setErrors] = useState({})
  const [phase, setPhase] = useState("edit") // edit | uploading | sending | done
  const [progress, setProgress] = useState(0)
  const [failure, setFailure] = useState(null)   // { kind, title, message, step, action } from describeFailure
  const [reached, setReached] = useState(1)       // furthest step opened: completed steps stay tappable
  const [confirmClose, setConfirmClose] = useState(false)
  const initial = useRef(null); if (initial.current === null) initial.current = JSON.parse(JSON.stringify(editing ? editing.draft : emptyDraft()))
  const [keep, setKeep] = useState(editing ? editing.keepImages : [])
  const [result, setResult] = useState(null)
  const requestId = useRef(newRequestId())      // one id per deliberate submission; reused on every retry so the server never creates a second report
  const inFlight = useRef(false)
  const upd = (section, patch) => setDraft((d) => ({ ...d, [section]: { ...d[section], ...patch } }))
  const safeguarding = useMemo(() => requiresSafeguarding(draft), [draft])
  const existing = keep.length
  const uploadedCount = draft.images.filter((im) => im.state === "uploaded").length

  const busyNow = () => inFlight.current
  const go = (n) => { if (busyNow()) return; setErrors({}); setConfirmClose(false); setStep(n); setReached((r) => Math.max(r, n)) }
  const next = () => { const e = validateStep(step, draft, undefined, existing); setErrors(e); if (!Object.keys(e).length) go(step + 1) }
  // Back (Android hardware Back and the Close icon): close the keyboard first; then step back; only on the first step ask before throwing away what was entered.
  const requestClose = () => {
    if (busyNow()) return
    if (closeKeyboardIfOpen()) return
    if (step > 1) { go(step - 1); return }
    if (isDirty({ ...draft, images: draft.images }, initial.current) && !confirmClose) { setConfirmClose(true); return }
    onClose?.()
  }
  const reviewErrors = useCallback(() => { for (const s of [1, 2, 3, 4]) { const e = validateStep(s, draft, undefined, existing); if (Object.keys(e).length) return { s, e } } return null }, [draft, existing])

  const pick = async (replaceIndex = null) => {
    if (busyNow()) return
    const room = replaceIndex === null ? MAX_IMAGES - draft.images.length - existing : 1
    if (room <= 0) { setErrors({ images: `You can add up to ${MAX_IMAGES} photos.` }); return }
    const r = await pickPhotos(room, { ImagePicker })
    if (r.canceled) return
    if (r.error) { setErrors({ images: r.error }); return }
    if (!r.items.length) return
    setDraft((d) => ({ ...d, images: replaceIndex === null ? [...d.images, ...r.items] : d.images.map((im, k) => (k === replaceIndex ? r.items[0] : im)) }))
    setErrors({}); setFailure((f) => (f && f.step === 1 ? null : f))
  }
  const removeImage = (i) => { if (busyNow()) return; setDraft((d) => ({ ...d, images: d.images.filter((_, k) => k !== i) })); setErrors({}) }

  const submit = async () => {
    if (inFlight.current) return // a double tap can never send twice
    const bad = reviewErrors()
    if (bad) { setErrors(bad.e); setStep(bad.s); setFailure({ kind: "check", title: `Please check step ${bad.s}: ${STEPS[bad.s - 1]}`, message: "Something needs your attention before this can be sent.", step: bad.s, action: "fix-step" }); return }
    const probs = photoProblems(draft.images)   // final size/type validation BEFORE anything is uploaded
    if (probs.length) { setErrors({ images: "One or more photos need attention. Replace or remove them." }); setStep(1); setFailure({ kind: "photo-invalid", title: "A photo needs attention", message: `Photo ${probs[0].index + 1} cannot be sent. Replace it or remove it.`, step: 1, action: "fix-step" }); return }
    const uid = auth?.currentUser?.uid; if (!uid) { setFailure(describeFailure(Object.assign(new Error("Please sign in to submit a report."), { code: "unauthenticated" }))); return }
    inFlight.current = true; setFailure(null); setPhase("uploading"); setProgress(0)
    let where = "upload"
    try {
      const names = await uploadPending(uid, requestId.current, draft.images, {
        onProgress: setProgress,
        onUploaded: (i, name) => setDraft((d) => ({ ...d, images: d.images.map((im, k) => (k === i ? { ...im, state: "uploaded", name } : im)) })), // a retry skips finished uploads
      })
      where = "send"; setPhase("sending")
      const payload = toPayload(draft, names)
      const res = editing ? await updateReport(editing.id, requestId.current, payload, keep) : await submitReport(requestId.current, payload)   // SAME request id on every retry
      setResult(res); setPhase("done"); onSubmitted?.(res)
    } catch (e) { setPhase("edit"); setFailure(describeFailure(e, where)) } finally { inFlight.current = false }
  }

  const header = (
    <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20, paddingBottom: 12, backgroundColor: "#fff", borderBottomWidth: 1, borderBottomColor: COLORS.line }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text accessibilityRole="header" style={{ fontSize: 18, fontWeight: "800", color: COLORS.ink }}>{editing ? "Update your report" : "Report a missing person"}</Text>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Close" onPress={requestClose} disabled={phase === "uploading" || phase === "sending"} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}><Ionicons name="close" size={26} color={COLORS.ink} /></TouchableOpacity>
      </View>
      {phase !== "done" ? (
        <View accessibilityLabel={`Step ${step} of 5: ${STEPS[step - 1]}`} style={{ flexDirection: "row", marginTop: 12 }}>
          {STEPS.map((s, i) => { const n = i + 1, can = n <= reached && n !== step && phase === "edit"; return (
            <TouchableOpacity key={s} disabled={!can} onPress={() => go(n)} accessibilityRole="button" accessibilityLabel={can ? `Go to step ${n}: ${s}` : `Step ${n}: ${s}`} accessibilityState={{ selected: n === step, disabled: !can }} hitSlop={{ top: 8, bottom: 8 }}
              style={{ flex: 1, marginRight: i < 4 ? 6 : 0 }}><View style={{ height: 5, borderRadius: 3, backgroundColor: n <= step ? COLORS.brand : n <= reached ? "#F3B58C" : COLORS.line }} /><Text style={{ fontSize: 10, marginTop: 4, color: n === step ? COLORS.ink : COLORS.muted, fontWeight: n === step ? "800" : "500" }}>{s}</Text></TouchableOpacity>) })}
        </View>
      ) : null}
    </View>
  )

  if (phase === "done") {
    return (
      <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
        <View style={{ flex: 1, backgroundColor: "#F5F7FA" }}>{header}
          <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }}>
            <Card><View style={{ alignItems: "center" }}><Ionicons name="checkmark-circle" size={56} color={COLORS.ok} /><Text accessibilityRole="header" style={{ fontSize: 20, fontWeight: "800", color: COLORS.ink, marginTop: 8 }}>{result?.revisionPending ? "Changes sent for review" : "Report received"}</Text>
              <Text style={{ fontSize: 14, color: COLORS.ink, textAlign: "center", lineHeight: 21, marginTop: 6 }}>{result?.revisionPending ? "Your changes will be checked by a moderator. The published notice stays as it is until they approve." : "Your report is pending review. Nothing is public yet. A moderator will check it and may contact you or ask for corrections."}</Text></View></Card>
            <Banner tone="warn" icon="alert-circle" title="Please report to the police">This does not open a police case. Report the disappearance to SAPS now, at any police station or on 10111.</Banner>
            <Button label="View My Reports" onPress={() => onClose?.("mine")} /><Button kind="secondary" label="Done" onPress={() => onClose?.()} />
          </ScrollView>
        </View>
      </Modal>
    )
  }
  const busy = phase === "uploading" || phase === "sending"
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={requestClose}>
      <KeyboardSafeView style={{ backgroundColor: "#F5F7FA" }}>
        {header}
        <KeyboardSafeScroll contentContainerStyle={{ padding: 20, paddingBottom: 40 }}>
          {step === 1 && <StepPerson draft={draft} upd={upd} errors={errors} pick={pick} removeImage={removeImage} existing={existing} keep={keep} setKeep={setKeep} busy={busy} />}
          {step === 2 && <StepPhysical draft={draft} upd={upd} errors={errors} />}
          {step === 3 && <StepSeen draft={draft} upd={upd} errors={errors} />}
          {step === 4 && <StepReporter draft={draft} upd={upd} errors={errors} safeguarding={safeguarding} />}
          {step === 5 && <StepReview draft={draft} safeguarding={safeguarding} existing={existing} edit={go} busy={busy} />}
          {confirmClose ? <View style={{ marginTop: 12 }}><Banner tone="warn" icon="alert-circle" title="Discard this report?">What you entered and the photos you chose will be lost.</Banner><View style={{ flexDirection: "row", gap: 10, marginTop: 10 }}><View style={{ flex: 1 }}><Button kind="secondary" label="Keep editing" onPress={() => setConfirmClose(false)} /></View><View style={{ flex: 1 }}><Button label="Discard" onPress={() => onClose?.()} /></View></View></View> : null}
          {failure ? <View accessibilityLiveRegion="polite" style={{ marginTop: 12 }}><Banner tone="warn" icon="warning" title={failure.title || "Not sent yet"}>{failure.message}{uploadedCount > 0 && failure.kind !== "check" ? ` ${uploadedCount} of ${draft.images.length} photos are already uploaded.` : ""}</Banner>
            {failure.step ? <View style={{ marginTop: 8 }}><Button kind="secondary" label={`Go to step ${failure.step}: ${STEPS[failure.step - 1]}`} onPress={() => { setFailure((f) => (f ? { ...f, step: null } : f)); go(failure.step) }} /></View> : null}</View> : null}
          {busy ? <Card style={{ marginTop: 12 }}><Text accessibilityLiveRegion="polite" style={{ fontSize: 13, fontWeight: "700", color: COLORS.ink }}>{phase === "uploading" ? `Uploading photos… ${Math.round(progress * 100)}%` : "Sending your report…"}</Text><View style={{ height: 6, borderRadius: 3, backgroundColor: COLORS.line, marginTop: 8 }}><View style={{ height: 6, borderRadius: 3, width: `${Math.round((phase === "sending" ? 1 : progress) * 100)}%`, backgroundColor: COLORS.brand }} /></View></Card> : null}
          <View style={{ flexDirection: "row", gap: 10, marginTop: 18 }}>
            {step > 1 ? <View style={{ flex: 1 }}><Button kind="secondary" label="Back" onPress={() => go(step - 1)} disabled={busy} /></View> : null}
            <View style={{ flex: 2 }}>{step < 5 ? <Button label="Continue" onPress={next} testID="poi-next" /> : <Button label={failure ? "Try again" : editing ? "Send for review" : "Submit for review"} onPress={submit} busy={busy} testID="poi-submit" />}</View>
          </View>
        </KeyboardSafeScroll>
      </KeyboardSafeView>
    </Modal>
  )
}

function StepPerson({ draft, upd, errors, pick, removeImage, existing, keep, setKeep, busy }) {
  const p = draft.person
  return (<View>
    <Banner title="Before you start">If someone is in danger now, call 10111. You can report to the police at any time; you don't need to wait.</Banner>
    <View style={{ height: 14 }} />
    <Field label="Full name" value={p.fullName} onChangeText={(v) => upd("person", { fullName: v })} error={errors.fullName} maxLength={80} testID="poi-fullName" autoCapitalize="words" />
    <Field label="Nickname or other known name (optional)" value={p.otherName} onChangeText={(v) => upd("person", { otherName: v })} error={errors.otherName} maxLength={80} />
    <Text style={{ fontSize: 13, fontWeight: "800", color: COLORS.ink, marginBottom: 8 }}>Age</Text>
    <View style={{ flexDirection: "row", marginBottom: 8 }}><Chip label="I know the age" active={p.ageKnown} onPress={() => upd("person", { ageKnown: true })} /><Chip label="I don’t know" active={!p.ageKnown} onPress={() => upd("person", { ageKnown: false })} /></View>
    {p.ageKnown ? <Field label="Age in years" value={p.age} onChangeText={(v) => upd("person", { age: v.replace(/\D/g, "") })} keyboardType="number-pad" maxLength={3} error={errors.age} testID="poi-age" /> : <Field label="Approximate age (optional)" value={p.ageApprox} onChangeText={(v) => upd("person", { ageApprox: v })} placeholder="e.g. about 15" error={errors.ageApprox} hint="Leave empty if you aren't sure. Moderators take extra care when the age is unknown." />}
    <Choice label="Gender (optional)" options={GENDERS} value={p.gender} onChange={(v) => upd("person", { gender: v })} />
    <Text style={{ fontSize: 13, fontWeight: "800", color: COLORS.ink, marginBottom: 6 }}>Recent photos (up to {MAX_IMAGES})</Text>
    <Text style={{ fontSize: 12, color: COLORS.muted, marginBottom: 8 }}>Photos stay private until a moderator approves them. Location data in photos is removed.</Text>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {keep.map((p2, i) => <TouchableOpacity key={p2} accessibilityRole="button" accessibilityLabel={`Remove existing photo ${i + 1}`} onPress={() => setKeep(keep.filter((x) => x !== p2))} style={{ width: 84, height: 84, borderRadius: 14, backgroundColor: "#E8F3F6", alignItems: "center", justifyContent: "center" }}><Ionicons name="image" size={22} color={COLORS.teal} /><Text style={{ fontSize: 10, color: COLORS.teal }}>Kept · tap to remove</Text></TouchableOpacity>)}
      {draft.images.map((im, i) => <PhotoTile key={im.id || im.uri + i} im={im} i={i} busy={busy} pick={pick} removeImage={removeImage} />)}
      {draft.images.length + existing < MAX_IMAGES ? <TouchableOpacity testID="poi-add-photo" accessibilityRole="button" accessibilityLabel="Add photos" onPress={() => pick(null)} style={{ width: 84, height: 84, borderRadius: 14, borderWidth: 1.5, borderStyle: "dashed", borderColor: COLORS.brand, alignItems: "center", justifyContent: "center" }}><Ionicons name="camera" size={24} color={COLORS.brand} /><Text style={{ fontSize: 11, color: COLORS.brand, fontWeight: "700" }}>Add</Text></TouchableOpacity> : null}
    </View>
    {errors.images ? <Text accessibilityRole="alert" style={{ color: COLORS.danger, fontSize: 12, marginTop: 6 }}>{errors.images}</Text> : null}
  </View>)
}
// One selected photograph: preview, size, status, and Replace / Remove. A photo with a problem is never hidden: it shows the reason here.
function PhotoTile({ im, i, busy, pick, removeImage }) {
  const problem = problemText(im)
  return (
    <View style={{ width: problem ? "100%" : 112, marginBottom: 6 }} testID={`poi-photo-${i}`}>
      <View style={{ flexDirection: problem ? "row" : "column", alignItems: problem ? "center" : "flex-start" }}>
        <View style={{ width: 84, height: 84 }}>
          <Image source={{ uri: im.uri }} accessibilityLabel={`Photo ${i + 1}`} style={{ width: 84, height: 84, borderRadius: 14, borderWidth: problem ? 2 : 0, borderColor: COLORS.danger }} />
          {im.state === "uploaded" ? <Ionicons name="checkmark-circle" size={18} color={COLORS.ok} style={{ position: "absolute", bottom: 4, left: 4 }} /> : null}
        </View>
        <View style={{ marginLeft: problem ? 12 : 0, marginTop: problem ? 0 : 4, flex: problem ? 1 : 0 }}>
          <Text accessibilityLabel={`Photo ${i + 1} size ${formatSize(im.size)}`} style={{ fontSize: 11, color: COLORS.muted }}>{formatSize(im.size)}{im.state === "uploaded" ? " · uploaded" : im.optimised && !problem ? " · optimised" : ""}</Text>
          {problem ? <Text accessibilityRole="alert" style={{ fontSize: 12, color: COLORS.danger, marginTop: 2 }}>{problem}</Text> : null}
          <View style={{ flexDirection: "row", marginTop: 2 }}>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Replace photo ${i + 1}`} disabled={busy} onPress={() => pick(i)} hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }} style={{ paddingVertical: 4, paddingRight: 12 }}><Text style={{ fontSize: 12, fontWeight: "800", color: COLORS.teal }}>Replace</Text></TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Remove photo ${i + 1}`} disabled={busy} onPress={() => removeImage(i)} hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }} style={{ paddingVertical: 4 }}><Text style={{ fontSize: 12, fontWeight: "800", color: COLORS.danger }}>Remove</Text></TouchableOpacity>
          </View>
        </View>
      </View>
    </View>
  )
}
function StepPhysical({ draft, upd, errors }) {
  const x = draft.physical, u = (k) => (v) => upd("physical", { [k]: v })
  return (<View>
    <Banner>Leave anything you don't know empty. Please don't guess.</Banner><View style={{ height: 14 }} />
    <Field label="Approximate height (optional)" value={x.height} onChangeText={u("height")} placeholder="e.g. about 1.6 m" error={errors.height} />
    <Choice label="Build (optional)" options={BUILDS} value={x.build} onChange={u("build")} />
    <Field label="Hair colour (optional)" value={x.hairColour} onChangeText={u("hairColour")} error={errors.hairColour} />
    <Field label="Eye colour (optional)" value={x.eyeColour} onChangeText={u("eyeColour")} error={errors.eyeColour} />
    <Field label="Distinguishing features (optional)" value={x.distinguishingFeatures} onChangeText={u("distinguishingFeatures")} multiline maxLength={300} error={errors.distinguishingFeatures} hint="Scars, tattoos, glasses. Don't include medical conditions." />
    <Field label="Clothing last worn (optional)" value={x.clothing} onChangeText={u("clothing")} multiline maxLength={200} error={errors.clothing} />
  </View>)
}
const todayYmd = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` }
function StepSeen({ draft, upd, errors }) {
  const x = draft.disappearance, u = (k) => (v) => upd("disappearance", { [k]: v })
  return (<View>
    <Banner tone="warn" icon="shield-checkmark" title="Keep it general">Don't give exact home addresses, live locations, ID numbers or medical details. Use the township and a general area such as “near the taxi rank”.</Banner><View style={{ height: 14 }} />
    <Field label="Date last seen (YYYY-MM-DD)" value={x.dateLastSeen} onChangeText={u("dateLastSeen")} placeholder={todayYmd()} keyboardType="numbers-and-punctuation" maxLength={10} error={errors.dateLastSeen} testID="poi-date" />
    <Choice label="Approximate time (optional)" options={TIMES} value={x.timeOfDay} onChange={u("timeOfDay")} />
    <Field label="Township" value={x.township} onChangeText={u("township")} error={errors.township} maxLength={60} testID="poi-township" autoCapitalize="words" />
    <Field label="General area last seen" value={x.area} onChangeText={u("area")} error={errors.area} maxLength={100} placeholder="e.g. near the taxi rank" testID="poi-area" />
    <Field label="What happened" value={x.circumstances} onChangeText={u("circumstances")} multiline maxLength={800} error={errors.circumstances} hint="A moderator may shorten or edit this before it is published." testID="poi-circumstances" />
    <Field label="Police station (optional)" value={x.policeStation} onChangeText={u("policeStation")} error={errors.policeStation} />
    <Field label="Police case number (optional)" value={x.policeReference} onChangeText={u("policeReference")} error={errors.policeReference} hint="Only shown publicly if a moderator approves it." maxLength={40} />
  </View>)
}
function StepReporter({ draft, upd, errors, safeguarding }) {
  const r = draft.reporter, s = draft.safeguarding, c = draft.declarations
  const yn = [["yes", "Yes"], ["no", "No"], ["unsure", "Not sure"]]
  return (<View>
    <Banner icon="lock-closed" title="Private to moderators">Your name, phone and email are never shown publicly.</Banner><View style={{ height: 14 }} />
    <Field label="Your full name" value={r.name} onChangeText={(v) => upd("reporter", { name: v })} error={errors.reporterName} maxLength={80} testID="poi-reporter-name" />
    <Choice label="Your relationship to the person" options={RELATIONSHIPS} value={r.relationship} onChange={(v) => upd("reporter", { relationship: v })} error={errors.relationship} />
    <Field label="Phone number" value={r.phone} onChangeText={(v) => upd("reporter", { phone: v })} keyboardType="phone-pad" error={errors.phone} maxLength={20} testID="poi-phone" />
    <Field label="Email address" value={r.email} onChangeText={(v) => upd("reporter", { email: v })} keyboardType="email-address" autoCapitalize="none" error={errors.email} maxLength={120} testID="poi-email" />
    <Text style={{ fontSize: 15, fontWeight: "800", color: COLORS.ink, marginVertical: 8 }}>Safety checks</Text>
    <Choice label="Could the person be under 18?" options={yn} value={s.possiblyUnder18} onChange={(v) => upd("safeguarding", { possiblyUnder18: v })} error={errors.possiblyUnder18} />
    <Choice label="Have you reported this to the police?" options={yn} value={s.reportedToPolice} onChange={(v) => upd("safeguarding", { reportedToPolice: v })} error={errors.reportedToPolice} />
    <Chip label="The person may be vulnerable (e.g. needs care or support)" active={s.vulnerable} onPress={() => upd("safeguarding", { vulnerable: !s.vulnerable })} />
    <Chip label="Publishing could put someone at risk (abuse, stalking or a custody dispute)" active={s.safetyConcerns} onPress={() => upd("safeguarding", { safetyConcerns: !s.safetyConcerns })} />
    {safeguarding ? <Banner tone="warn" icon="shield" title="Extra checks apply">A moderator will check with the police or a guardian before anything is published. Your statement alone is not enough to publish a child or vulnerable person's details. If this is about domestic abuse or stalking, call the GBV Command Centre on 0800 428 428.</Banner> : null}
    <Text style={{ fontSize: 15, fontWeight: "800", color: COLORS.ink, marginVertical: 8 }}>Declarations</Text>
    <Decl on={c.authority} set={(v) => upd("declarations", { authority: v })}>I am entitled to report this person missing and to share this information.</Decl>
    <Decl on={c.accuracy} set={(v) => upd("declarations", { accuracy: v })}>The information I gave is accurate as far as I know.</Decl>
    <Decl on={c.privacyNotice} set={(v) => upd("declarations", { privacyNotice: v })}>I have read the privacy and publication notice on the next screen.</Decl>
    {errors.declarations ? <Text accessibilityRole="alert" style={{ color: COLORS.danger, fontSize: 12 }}>{errors.declarations}</Text> : null}
  </View>)
}
const Decl = ({ on, set, children }) => (
  <TouchableOpacity accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={() => set(!on)} style={{ flexDirection: "row", alignItems: "flex-start", paddingVertical: 8 }}>
    <Ionicons name={on ? "checkbox" : "square-outline"} size={24} color={on ? COLORS.brand : COLORS.muted} style={{ marginRight: 10 }} /><Text style={{ flex: 1, fontSize: 14, color: COLORS.ink, lineHeight: 20 }}>{children}</Text>
  </TouchableOpacity>
)
function StepReview({ draft, safeguarding, existing, edit, busy }) {
  const p = draft.person, x = draft.disappearance, ph = draft.physical, r = draft.reporter
  const row = (k, v) => (v ? <Text style={{ fontSize: 13, color: COLORS.ink, marginTop: 3 }}><Text style={{ fontWeight: "800" }}>{k}: </Text>{v}</Text> : null)
  const Edit = ({ step, label }) => <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Edit ${label}`} disabled={busy} onPress={() => edit(step)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} style={{ paddingVertical: 4, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1, borderColor: COLORS.line, backgroundColor: "#fff", marginLeft: 6 }}><Text style={{ fontSize: 12, fontWeight: "800", color: COLORS.teal }}>Edit {label}</Text></TouchableOpacity>
  return (<View style={{ gap: 12 }}>
    <Card tone="info"><Text style={{ fontSize: 14, fontWeight: "800", color: COLORS.ink, marginBottom: 4 }}>Shown publicly if approved</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", marginBottom: 4 }}><Edit step={1} label="person & photos" /><Edit step={2} label="description" /><Edit step={3} label="last seen" /></View>
      {row("Name", p.fullName)}{row("Also known as", p.otherName)}{row("Age", ageLabel({ ageYears: p.ageKnown && p.age !== "" ? Number(p.age) : null, ageText: p.ageApprox }))}{row("Gender", p.gender)}
      {row("Height", ph.height)}{row("Build", ph.build)}{row("Hair", ph.hairColour)}{row("Eyes", ph.eyeColour)}{row("Features", ph.distinguishingFeatures)}{row("Clothing", ph.clothing)}
      {row("Last seen", `${x.dateLastSeen}${x.timeOfDay ? ` (${x.timeOfDay})` : ""}`)}{row("Township", x.township)}{row("Area", x.area)}{row("What happened", x.circumstances)}{row("Police station", x.policeStation)}
      {row("Photos", `${draft.images.length + existing} (${draft.images.map((im) => formatSize(im.size)).join(", ")})`)}
      <Text style={{ fontSize: 12, color: COLORS.muted, marginTop: 8 }}>Public list: {PUBLIC_FIELD_LABELS.join("; ")}.</Text></Card>
    <Card><Text style={{ fontSize: 14, fontWeight: "800", color: COLORS.ink, marginBottom: 4 }}>Private: moderators only</Text>
      <View style={{ flexDirection: "row", marginBottom: 4 }}><Edit step={4} label="your details" /></View>
      {row("Your name", r.name)}{row("Phone", r.phone)}{row("Email", r.email)}{row("Police case number", x.policeReference)}
      <Text style={{ fontSize: 12, color: COLORS.muted, marginTop: 8 }}>{PRIVATE_FIELD_LABELS.join("; ")}.</Text></Card>
    <Banner tone="warn" icon="alert-circle" title="This does not open a police case">Submitting here does not report the disappearance to the police. Please report to SAPS promptly: call 10111 or go to your nearest police station.</Banner>
    {safeguarding ? <Banner icon="shield" title="Extra safeguarding checks">Because of your answers, a moderator will carry out additional checks before publishing.</Banner> : null}
    <Card><Text style={{ fontSize: 13, color: COLORS.ink, lineHeight: 19 }}>{PRIVACY_NOTICE}</Text></Card>
    <Text style={{ fontSize: 12, color: COLORS.muted }}>Need help now? {POLICE_CONTACTS.map((c) => `${c.label} ${c.display || c.number}`).join(" · ")}</Text>
  </View>)
}
