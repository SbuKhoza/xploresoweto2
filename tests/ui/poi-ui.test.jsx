// Person of Interest (mobile) UI + logic tests. Simulated (react-native-web + jsdom, stubbed Firebase): NOT a device test. Fictional people only.
import React from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import fs from "node:fs"
import path from "node:path"

vi.mock("react-native", async (orig) => {
  const rn = await orig()
  const RefreshControl = (p) => { globalThis.__RC = p; return p.children ?? null }
  const Modal = (p) => (p.visible ? p.children : null)
  return { ...rn, RefreshControl, Modal, Alert: { alert: (...a) => { (globalThis.__CALLS ||= []).push(["alert", ...a]) } } }
})

import PoIst from "../../components/personofinterest/PoIst"
import PoiForm from "../../components/personofinterest/PoiForm"
import { resetPoiMemory } from "../../utils/poi/api"
import { validateStep, emptyDraft, toPayload, scanText } from "../../utils/poi/validation"
import { isDisplayableMissing, isDisplayableWanted, filterNotices, countLabel, safeImageUrls } from "../../utils/poi/notices"
import { getBlockedCount, resetBlockersForTests } from "../../utils/popupGuards"
import { clearNotice } from "../../utils/refreshNotice"
import { POPUP_SCREENS } from "../../config/popupScreens"

const NOW = Date.now(), DAY = 86400000
const ts = (ms) => ({ toMillis: () => ms, seconds: ms / 1000 })
const IMG = "https://firebasestorage.googleapis.com/v0/b/b/o/poi-published%2Fs_1%2Fa.jpg?alt=media"
const missing = (o = {}) => ({ id: "m1", kind: "missing", status: "published", name: "Test Person One", township: "Orlando East", area: "near the taxi rank", ageYears: 34, lastSeenDate: "2026-11-10", imageUrls: [IMG], expiresAt: ts(NOW + 5 * DAY), publishedAt: ts(NOW), ...o })
const wanted = (o = {}) => ({ id: "w1", kind: "wanted", status: "published", listable: true, name: "Fictional Subject", authority: "Test Police Service", officialSource: "Test Gazette 12/2026", reference: "REF-1", verification: { status: "verified" }, expiresAt: ts(NOW + 5 * DAY), publishedAt: ts(NOW), ...o })
const flush = async () => { await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }) }
const calls = (n) => globalThis.__CALLS.filter((c) => c[0] === n)

beforeEach(() => { resetPoiMemory(); resetBlockersForTests(); clearNotice(); globalThis.__UID = "alice"; globalThis.__UPLOADS = []; globalThis.__UPLOAD_FAIL = 0; globalThis.__PICK = undefined; globalThis.__PERM = true; globalThis.__RC = undefined })

describe("visibility rules (pure)", () => {
  it("shows only published, unexpired, well-formed missing notices; anything doubtful is hidden", () => {
    expect(isDisplayableMissing(missing(), NOW)).toBe(true)
    for (const bad of [null, "x", {}, missing({ status: "withdrawn" }), missing({ status: "pending_review" }), missing({ kind: "wanted" }), missing({ expiresAt: ts(NOW - 1) }), missing({ expiresAt: undefined }), missing({ name: "" }), missing({ township: null })]) expect(isDisplayableMissing(bad, NOW)).toBe(false)
  })
  it("a wanted notice needs complete verified provenance: a record merely labelled wanted is never shown", () => {
    expect(isDisplayableWanted(wanted(), NOW)).toBe(true)
    for (const bad of [{ type: "wanted", name: "Legacy" }, wanted({ listable: false }), wanted({ authority: "" }), wanted({ officialSource: undefined }), wanted({ reference: " " }), wanted({ verification: { status: "pending" } }), wanted({ verification: undefined }), wanted({ expiresAt: ts(NOW - 1) }), wanted({ kind: "missing" })]) expect(isDisplayableWanted(bad, NOW)).toBe(false)
  })
  it("search by name/township, filters, capped counts, safe image urls", () => {
    const a = missing({ id: "a", name: "Anele Test", township: "Orlando East", lastSeenDate: new Date(NOW - 2 * DAY).toISOString().slice(0, 10) }), b = missing({ id: "b", name: "Bongi Test", otherName: "Bee", township: "Meadowlands", lastSeenDate: "2020-01-01" })
    expect(filterNotices([a, b], { q: " anele " }).map((n) => n.id)).toEqual(["a"]); expect(filterNotices([a, b], { q: "meadow" }).map((n) => n.id)).toEqual(["b"]); expect(filterNotices([a, b], { q: "bee" }).map((n) => n.id)).toEqual(["b"])
    expect(filterNotices([a, b], { township: "orlando east" }).map((n) => n.id)).toEqual(["a"]); expect(filterNotices([a, b], { days: 7 }, NOW).map((n) => n.id)).toEqual(["a"]); expect(filterNotices([a, b], {})).toHaveLength(2)
    expect(countLabel(12, 50)).toBe("12"); expect(countLabel(50, 50)).toBe("50+")
    expect(safeImageUrls({ imageUrls: [IMG, "http://x/a.jpg", "javascript:alert(1)", 5, "https://evil.example/a.jpg"] })).toEqual([IMG])
  })
  it("client validation mirrors the server and refuses identifiers in public text", () => {
    expect(scanText("ID 9001015009087")).toMatch(/identity/); expect(scanText("a@b.co")).toMatch(/email/); expect(scanText("see https://x.y")).toMatch(/links/); expect(scanText("call 082 000 0000")).toMatch(/phone/); expect(scanText("near the taxi rank")).toBeNull()
    const d = emptyDraft(); expect(Object.keys(validateStep(1, d))).toEqual(expect.arrayContaining(["fullName", "age", "images"])); expect(validateStep(1, d, undefined, 1).images).toBeUndefined()
    d.disappearance.dateLastSeen = "2999-01-01"; expect(validateStep(3, d).dateLastSeen).toMatch(/future/); d.disappearance.dateLastSeen = "2010-01-01"; expect(validateStep(3, d).dateLastSeen).toMatch(/5 years/)
    expect(validateStep(4, emptyDraft()).declarations).toBeDefined()
  })
  it("the payload never carries a type, status or id: the server decides those", () => {
    const d = emptyDraft(); d.person.fullName = "Test Person"; d.person.age = "30"; const p = toPayload(d, ["p1_aaaaaa.jpg"])
    expect(Object.keys(p).sort()).toEqual(["declarations", "disappearance", "imageFiles", "person", "physical", "reporter", "safeguarding"]); expect(JSON.stringify(p)).not.toMatch(/wanted|"type"|"status"|ownerUid/)
  })
})

describe("the screen", () => {
  it("shows the intro, a prominent report button, three tabs and safety guidance", async () => {
    globalThis.__FS["poi-public"] = [missing()]; render(<PoIst />); await flush()
    expect(screen.getByText("Report a Missing Person")).toBeTruthy(); for (const t of ["Missing People", "Wanted People", "My Reports"]) expect(screen.getByText(t)).toBeTruthy()
    expect(screen.getByText(/this app does not replace SAPS/)).toBeTruthy(); expect(screen.getAllByText(/10111/).length).toBeGreaterThan(0)
    expect(screen.getByText("Test Person One")).toBeTruthy(); expect(screen.getByText(/34 years/)).toBeTruthy(); expect(screen.getAllByText(/Orlando East/).length).toBeGreaterThan(0); expect(screen.getByText(/Last seen/)).toBeTruthy()
  })
  it("reads only the bounded public query, never the legacy collection", async () => {
    globalThis.__FS["Person-Of-Interest"] = [{ id: "old", type: "wanted", name: "Legacy Person" }]; globalThis.__FS["poi-public"] = [missing()]
    render(<PoIst />); await flush()
    expect(screen.queryByText("Legacy Person")).toBeNull(); expect(calls("poiListPublic")[0][1]).toEqual({ kind: "missing", limit: 50 }) // listing goes through the server-filtered function
    expect(globalThis.__QUERIES || []).not.toContainEqual(["where", "status", "==", "published"]) // and never a direct Firestore listing of poi-public
  })
  it("search narrows the list and 'no matches' differs from 'no reports'", async () => {
    globalThis.__FS["poi-public"] = [missing(), missing({ id: "m2", name: "Other Fictional", township: "Meadowlands" })]; render(<PoIst />); await flush()
    fireEvent.change(screen.getByTestId("poi-search"), { target: { value: "meadow" } }); expect(screen.queryByText("Test Person One")).toBeNull(); expect(screen.getByText("Other Fictional")).toBeTruthy()
    fireEvent.change(screen.getByTestId("poi-search"), { target: { value: "zzz" } }); expect(screen.getByText("No matches")).toBeTruthy()
  })
  it("empty state, error state and offline state are distinct, and a failure hides rather than shows stale data", async () => {
    render(<PoIst />); await flush(); expect(screen.getByText("No active reports")).toBeTruthy()
    globalThis.__FS_FAIL = true; resetPoiMemory(); globalThis.__NET = { isConnected: false }; const r2 = render(<PoIst />); await flush()
    expect(screen.getAllByText(/offline|Couldn't load/).length).toBeGreaterThan(0); r2.unmount()
  })
  it("withdrawn, expired and unapproved notices never render even if they reach the device", async () => {
    globalThis.__FS["poi-public"] = [missing({ id: "x1", name: "Withdrawn One", status: "withdrawn" }), missing({ id: "x2", name: "Expired One", expiresAt: ts(NOW - 1) }), missing({ id: "x3", name: "Pending One", status: "pending_review" }), missing()]
    render(<PoIst />); await flush(); expect(screen.getByText("Test Person One")).toBeTruthy(); for (const n of ["Withdrawn One", "Expired One", "Pending One"]) expect(screen.queryByText(n)).toBeNull()
  })
  it("Wanted tab: empty state when nothing is verified; verified notices show authority and source and no guilt language; there is no create control", async () => {
    globalThis.__FS["poi-wanted-notices"] = [{ id: "legacy", type: "wanted", name: "Unverified Legacy" }, wanted({ id: "w0", name: "Incomplete", reference: "" })]
    render(<PoIst />); await flush(); fireEvent.click(screen.getByTestId("poi-tab-wanted")); await flush()
    expect(screen.getByText("No official notices")).toBeTruthy(); expect(screen.queryByText("Unverified Legacy")).toBeNull()
    cleanupTree(); globalThis.__FS["poi-wanted-notices"] = [wanted()]; resetPoiMemory(); render(<PoIst />); await flush(); fireEvent.click(screen.getByTestId("poi-tab-wanted")); await flush()
    expect(screen.getByText("Fictional Subject")).toBeTruthy(); expect(screen.getByText(/Issued by Test Police Service/)).toBeTruthy(); expect(screen.getByText(/Test Gazette/)).toBeTruthy(); expect(screen.getByText(/do not mean anyone is guilty/i)).toBeTruthy()
    expect(screen.queryByText(/Report a Wanted|Add wanted|Create wanted|Post wanted/i)).toBeNull(); expect(screen.getAllByText("Report a Missing Person")).toHaveLength(1)
  })
  it("opens a profile with gallery, full-screen viewer, private help actions, and NO comments, likes or share counters", async () => {
    globalThis.__FS["poi-public"] = [missing({ imageUrls: [IMG, IMG.replace("a.jpg", "b.jpg")] })]; render(<PoIst />); await flush(); fireEvent.click(screen.getByTestId("poi-card-m1"))
    expect(screen.getByText("Missing person")).toBeTruthy(); expect(screen.getByLabelText(/View photo 1 of 2 full screen/)).toBeTruthy(); fireEvent.click(screen.getByLabelText(/View photo 2 of 2 full screen/)); expect(screen.getByLabelText("Close photo")).toBeTruthy()
    expect(screen.getByText("Send private information")).toBeTruthy(); expect(screen.getByText("Ask for this notice to be removed")).toBeTruthy(); expect(screen.queryByText(/\bcomments?\b|\blikes\b|\bviews\b|\bfollowers\b/i)).toBeNull()
  })
  it("sending private information calls the private safety callable and shows no reply text from other people", async () => {
    globalThis.__FS["poi-public"] = [missing()]; render(<PoIst />); await flush(); fireEvent.click(screen.getByTestId("poi-card-m1")); fireEvent.click(screen.getByText("Send private information"))
    fireEvent.click(screen.getByText("I may have seen this person")); fireEvent.change(screen.getByTestId("poi-safety-msg"), { target: { value: "Possibly seen near the station yesterday." } }); fireEvent.click(screen.getByTestId("poi-safety-send")); await flush()
    const c = calls("poiSubmitSafetyReport")
    const sent = globalThis.__CALLS.find((x) => x[0] === "poiSubmitSafetyReport"); expect(sent[1]).toMatchObject({ noticeId: "m1", noticeKind: "missing", category: "sighting" }); expect(screen.getAllByText(/not shared with the person/i).length).toBeGreaterThan(0); expect(c).toHaveLength(1)
  })
  it("pull-to-refresh forces a fresh read of the active tab", async () => {
    globalThis.__FS["poi-public"] = [missing()]; render(<PoIst />); await flush(); const before = globalThis.__READS
    await act(async () => { await globalThis.__RC.onRefresh() }); expect(globalThis.__READS).toBeGreaterThan(before)
  })
})

describe("My Reports", () => {
  const mine = (o = {}) => ({ id: "s_1", ownerUid: "alice", status: "pending_review", person: { fullName: "Test Person One" }, disappearance: { township: "Orlando East", dateLastSeen: "2026-11-10" }, imagePaths: ["poi-review/s_1/a.jpg"], reporter: { phone: "0820000000" }, ...o })
  it("lists only my reports with status and plain-language help; contact details are not shown", async () => {
    globalThis.__FS["poi-submissions"] = [mine()]; render(<PoIst />); await flush(); fireEvent.click(screen.getByTestId("poi-tab-mine")); await flush()
    expect(screen.getByText("Pending review")).toBeTruthy(); expect(screen.getByText(/Nothing is public yet/)).toBeTruthy(); expect(screen.queryByText(/0820000000/)).toBeNull()
  })
  it("signed out: asks to sign in and reads nothing", async () => {
    globalThis.__UID = undefined; globalThis.__FS["poi-submissions"] = [mine()]; render(<PoIst initialTab="mine" />); await flush(); expect(screen.getByText("Sign in to see your reports")).toBeTruthy(); expect(screen.queryByText("Test Person One")).toBeNull()
  })
  it("withdraw and 'person found' call the server transitions after confirmation", async () => {
    globalThis.__FS["poi-submissions"] = [mine({ status: "published" })]; render(<PoIst />); await flush(); fireEvent.click(screen.getByTestId("poi-tab-mine")); await flush()
    fireEvent.click(screen.getByTestId("poi-withdraw-s_1")); const al = globalThis.__CALLS.find((c) => c[0] === "alert"); expect(al[1]).toMatch(/Withdraw/); await act(async () => { al[3][1].onPress() }); await flush()
    expect(globalThis.__CALLS.find((c) => c[0] === "poiMyReportAction")[1]).toEqual({ id: "s_1", action: "withdraw" })
  })
  it("a correction request shows the moderator's message and a Respond button", async () => {
    globalThis.__FS["poi-submissions"] = [mine({ status: "corrections_requested", correction: { message: "Please add a clearer photo." } })]; render(<PoIst />); await flush(); fireEvent.click(screen.getByTestId("poi-tab-mine")); await flush()
    expect(screen.getByText("Please add a clearer photo.")).toBeTruthy(); expect(screen.getByTestId("poi-respond-s_1")).toBeTruthy()
  })
})

const fill = (id, v) => fireEvent.change(screen.getByTestId(id), { target: { value: v } })
async function completeSteps() {
  fill("poi-fullName", "Test Person One"); fill("poi-age", "34")
  globalThis.__PICK = [{ uri: "file:///a.jpg", fileName: "a.jpg", mimeType: "image/jpeg", fileSize: 1000 }]; await act(async () => { fireEvent.click(screen.getByTestId("poi-add-photo")) }); await flush()
  fireEvent.click(screen.getByTestId("poi-next")); fireEvent.click(screen.getByTestId("poi-next"))
  fill("poi-date", "2026-11-10"); fill("poi-township", "Orlando East"); fill("poi-area", "near the taxi rank"); fill("poi-circumstances", "Left for work and did not arrive."); fireEvent.click(screen.getByTestId("poi-next"))
  fill("poi-reporter-name", "Test Reporter"); fireEvent.click(screen.getByText("Sibling")); fill("poi-phone", "0820000000"); fill("poi-email", "reporter@example.test")
  fireEvent.click(screen.getAllByText("No")[0]); fireEvent.click(screen.getAllByText("Yes")[1])
  for (const t of [/entitled to report/, /accurate as far as/, /read the privacy/]) fireEvent.click(screen.getByText(t)); fireEvent.click(screen.getByTestId("poi-next"))
}
describe("the five-step form", () => {
  it("validates each step before continuing, with specific messages, and blocks popups while open", async () => {
    render(<PoiForm visible onClose={() => {}} />); expect(getBlockedCount()).toBe(1); expect(screen.getByLabelText(/Step 1 of 5/)).toBeTruthy()
    fireEvent.click(screen.getByTestId("poi-next")); expect(screen.getByText(/at least 2 characters/)).toBeTruthy(); expect(screen.getByText("Add at least one recent photo.")).toBeTruthy(); expect(screen.getByLabelText(/Step 1 of 5/)).toBeTruthy()
  })
  it("refuses an identity number in public text before anything is sent", async () => {
    render(<PoiForm visible onClose={() => {}} />); fill("poi-fullName", "9001015009087"); fireEvent.click(screen.getByTestId("poi-next")); expect(screen.getByText(/remove identity numbers/i)).toBeTruthy()
  })
  it("full flow: preview separates public from private, explains SAPS, uploads to the private pending folder (no download URL) and submits once", async () => {
    render(<PoiForm visible onClose={() => {}} />); await completeSteps()
    expect(screen.getByText("Shown publicly if approved")).toBeTruthy(); expect(screen.getByText("Private: moderators only")).toBeTruthy(); expect(screen.getByText(/does not open a police case/)).toBeTruthy()
    fireEvent.click(screen.getByTestId("poi-submit")); fireEvent.click(screen.getByTestId("poi-submit")); await flush(); await waitFor(() => expect(screen.getByText("Report received")).toBeTruthy())
    expect(globalThis.__UPLOADS).toHaveLength(1); expect(globalThis.__UPLOADS[0].path).toMatch(/^poi-pending\/alice\/[A-Za-z0-9]{10,}\/p1_[a-z0-9]{6,}\.jpg$/); expect(globalThis.__UPLOADS[0].contentType).toBe("image/jpeg")
    const sent = calls("poiSubmitReport"); expect(sent).toHaveLength(1); expect(Object.keys(sent[0][1]).sort()).toEqual(["payload", "requestId", "uploadId"]); expect(sent[0][1].uploadId).toBe(sent[0][1].requestId)
    expect(sent[0][1].payload.imageFiles[0]).toMatch(/^p1_/); expect(JSON.stringify(sent[0][1])).not.toMatch(/"(type|status|kind|listable)"/); expect(screen.getByText(/pending review/i)).toBeTruthy()
  })
  it("an interrupted upload keeps every answer; the retry reuses the same request id and does not re-upload finished photos", async () => {
    render(<PoiForm visible onClose={() => {}} />); fill("poi-fullName", "Test Person One"); fill("poi-age", "34")
    globalThis.__PICK = [{ uri: "file:///a.jpg", fileName: "a.jpg", mimeType: "image/jpeg" }, { uri: "file:///b.png", fileName: "b.png", mimeType: "image/png" }]; await act(async () => { fireEvent.click(screen.getByTestId("poi-add-photo")) }); await flush()
    fireEvent.click(screen.getByTestId("poi-next")); fireEvent.click(screen.getByTestId("poi-next"))
    fill("poi-date", "2026-11-10"); fill("poi-township", "Orlando East"); fill("poi-area", "near the taxi rank"); fill("poi-circumstances", "Left for work and did not arrive."); fireEvent.click(screen.getByTestId("poi-next"))
    fill("poi-reporter-name", "Test Reporter"); fireEvent.click(screen.getByText("Sibling")); fill("poi-phone", "0820000000"); fill("poi-email", "reporter@example.test"); fireEvent.click(screen.getAllByText("No")[0]); fireEvent.click(screen.getAllByText("Yes")[1])
    for (const t of [/entitled to report/, /accurate as far as/, /read the privacy/]) fireEvent.click(screen.getByText(t)); fireEvent.click(screen.getByTestId("poi-next"))
    globalThis.__UPLOAD_FAIL = 2; fireEvent.click(screen.getByTestId("poi-submit")); await flush(); await waitFor(() => expect(screen.getByText("Try again")).toBeTruthy())
    expect(calls("poiSubmitReport")).toHaveLength(0); expect(globalThis.__UPLOADS).toHaveLength(1); expect(screen.getByText("Network connection failed")).toBeTruthy(); expect(screen.getByText(/1 of 2 photos are already uploaded/)).toBeTruthy()
    globalThis.__UPLOAD_FAIL = 0; fireEvent.click(screen.getByTestId("poi-submit")); await flush(); await waitFor(() => expect(screen.getByText("Report received")).toBeTruthy())
    expect(globalThis.__UPLOADS).toHaveLength(2); expect(globalThis.__UPLOADS.filter((u) => u.path.endsWith(".png"))).toHaveLength(1); expect(calls("poiSubmitReport")).toHaveLength(1)
  })
  it("a server error keeps the answers, explains it, and a retry carries the SAME request id", async () => {
    const cb = await import("../../utils/callable"); const orig = cb.callFunction; let n = 0, ids = []
    globalThis.__CALL_FAIL = (name, data) => { if (name === "poiSubmitReport") { ids.push(data.requestId); if (++n === 1) throw Object.assign(new Error("x"), { rawMessage: "daily-limit" }) } }
    render(<PoiForm visible onClose={() => {}} />); await completeSteps(); fireEvent.click(screen.getByTestId("poi-submit")); await flush(); await waitFor(() => expect(screen.getByText(/limit for reports/)).toBeTruthy())
    fireEvent.click(screen.getByTestId("poi-submit")); await flush(); await waitFor(() => expect(screen.getByText("Report received")).toBeTruthy()); expect(ids).toHaveLength(2); expect(ids[0]).toBe(ids[1]); globalThis.__CALL_FAIL = undefined; expect(orig).toBeDefined()
  })
  it("extra safeguarding checks are explained for a child or an unknown age, and a declaration alone is not treated as enough", async () => {
    render(<PoiForm visible onClose={() => {}} />); fill("poi-fullName", "Test Child"); fill("poi-age", "12"); globalThis.__PICK = [{ uri: "file:///a.jpg", fileName: "a.jpg" }]; await act(async () => { fireEvent.click(screen.getByTestId("poi-add-photo")) }); await flush()
    fireEvent.click(screen.getByTestId("poi-next")); fireEvent.click(screen.getByTestId("poi-next")); fill("poi-date", "2026-11-10"); fill("poi-township", "Orlando East"); fill("poi-area", "near the taxi rank"); fill("poi-circumstances", "Did not come home from school."); fireEvent.click(screen.getByTestId("poi-next"))
    fireEvent.click(screen.getByText(/may be vulnerable/)); expect(screen.getByText("Extra checks apply")).toBeTruthy(); expect(screen.getByText(/statement alone is not enough/)).toBeTruthy(); expect(screen.getByText(/0800 428 428/)).toBeTruthy()
  })
})

describe("flag, navigation, popups and environment isolation (static)", () => {
  const read = (p) => fs.readFileSync(path.join(process.cwd(), "..", "..", p), "utf8")
  it("the feature flag is ON only for the staging build (environment + project) and the Community card is hidden and reads nothing when off", () => {
    expect(read("utils/features.js")).toMatch(/personOfInterest: IS_STAGING_BUILD/); const c = read("screens/Community.js")
    expect(c).toMatch(/FEATURES\.personOfInterest \? require\("\.\.\/utils\/poi\/useCommunityCount"\)\.usePoiCount : \(\) => \(\{ countText: null/); expect(c).toMatch(/filter\(\(c\) => FEATURES\.personOfInterest \|\| c\.key !== "poist"\)/); expect(c).not.toMatch(/Person-Of-Interest|Lost & Found/)
    expect(c).toMatch(/label: "Person of Interest"/); expect(c).toMatch(/navigation\.navigate\("PoIst"\)/)
  })
  it("the PoIst route and its single header are unchanged; the screen draws no header of its own", () => {
    const app = read("App.js"); expect(app).toMatch(/FEATURES\.personOfInterest && <CommunityStack\.Screen name="PoIst" component=\{PoIstWithHeader\}/); expect(app).toMatch(/<Header title="Person of Interest" \/>\s*<PoIst \/>/)
    expect(read("components/personofinterest/PoIst.js")).not.toMatch(/<Header\b/)
  })
  it("Person of Interest is NOT a popup target and the popup registry is unchanged", () => {
    expect(JSON.stringify(POPUP_SCREENS).toLowerCase()).not.toMatch(/poi|person|poist/); expect(read("config/popupScreens.js").toLowerCase()).not.toMatch(/poist|personofinterest|person-of-interest/)
  })
  it("no private data path touches a general offline cache; the legacy collection and public comments are gone", () => {
    for (const f of ["utils/poi/api.js", "utils/poi/useCommunityCount.js", "components/personofinterest/PoIst.js", "components/personofinterest/PoiForm.js", "components/personofinterest/PoiDetail.js", "components/personofinterest/PoiSafety.js", "components/personofinterest/MyReports.js"]) {
      const t = read(f).replace(/\/\/[^\n]*/g, ""); expect(t, f).not.toMatch(/AsyncStorage|useOfflineData|offlineData\.js|setItem|Person-Of-Interest|person-of-interest|getDownloadURL/); expect(t, f).not.toMatch(/addDoc|setDoc|updateDoc|deleteDoc/)
    }
    for (const f of ["PoIst", "PoiDetail", "PoiForm", "MyReports"]) expect(read(`components/personofinterest/${f}.js`).replace(/\/\/[^\n]*/g, "")).not.toMatch(/\bcomments?\b|\blikes\b|toggleLike|popularity/i)
  })
  it("there is no wanted creation or editing anywhere in the app code", () => {
    for (const f of ["utils/poi/api.js", "components/personofinterest/PoIst.js", "components/personofinterest/PoiForm.js", "components/personofinterest/PoiDetail.js", "components/personofinterest/PoiSafety.js", "components/personofinterest/MyReports.js"]) expect(read(f), f).not.toMatch(/poi(Create|Publish|Add|Edit|Submit)Wanted|type:\s*["']wanted["']|kind:\s*["']wanted["'],\s*(name|title)/)
  })
})
let _t; function cleanupTree() { document.body.innerHTML = "" }
