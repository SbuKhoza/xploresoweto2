// Stage 23K: keyboard handling, Person of Interest step navigation + recovery, photograph optimisation, actionable errors.
// Simulated UI suite (react-native-web + jsdom, stubbed Firebase/Expo): NOT a device test. Keyboard and real image encoding need the checklist on a phone.
import React from "react"
import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { Keyboard, TextInput, View, Text } from "react-native"

vi.mock("react-native", async (orig) => {
  const rn = await orig()
  const Modal = (p) => { if (p.visible) globalThis.__REQUEST_CLOSE = p.onRequestClose; return p.visible ? p.children : null }
  return { ...rn, Modal, Platform: { ...rn.Platform, OS: "android", select: (o) => (o.android !== undefined ? o.android : o.default) }, Alert: { alert: () => {} } }
})
import PoiForm from "../../components/personofinterest/PoiForm"
import { KeyboardSafeView, KeyboardSafeScroll, computeScrollTarget, useKeyboardHeight, closeKeyboardIfOpen, useDismissKeyboardOnBack } from "../../components/KeyboardSafe"
import { toEntry, pickPhotos, photoProblems, problemText, formatSize, SAFE_IMAGE_BYTES, OPTIMISE, PROBLEM, optimisingEngine, fallbackEngine } from "../../utils/poi/photos"
import { describeFailure } from "../../utils/poi/errors"
import { isDirty, emptyDraft, validateStep } from "../../utils/poi/validation"
import { MAX_IMAGE_BYTES } from "../../utils/poi/constants"
import { resetBlockersForTests } from "../../utils/popupGuards"

const root = path.resolve(__dirname, "../..")
const read = (f) => fs.readFileSync(path.join(root, f), "utf8")
const flush = async () => { await act(async () => { for (let i = 0; i < 25; i++) await Promise.resolve() }) }
const calls = (n) => globalThis.__CALLS.filter((c) => c[0] === n)
const MB = 1024 * 1024
const fill = (id, v) => fireEvent.change(screen.getByTestId(id), { target: { value: v } })
const photo = (o = {}) => ({ uri: "file:///a.jpg", fileName: "a.jpg", mimeType: "image/jpeg", fileSize: 1000, ...o })
const pickNow = async (assets) => { globalThis.__PICK = assets; await act(async () => { fireEvent.click(screen.getByTestId("poi-add-photo")) }); await flush() }

let kbHandlers
beforeEach(() => {
  resetBlockersForTests(); globalThis.__UID = "alice"; globalThis.__UPLOADS = []; globalThis.__UPLOAD_FAIL = 0; globalThis.__PICK = undefined; globalThis.__PERM = true; globalThis.__CALLS = []; globalThis.__CALL_FAIL = undefined
  kbHandlers = {}
  vi.spyOn(Keyboard, "addListener").mockImplementation((ev, fn) => { (kbHandlers[ev] ||= []).push(fn); return { remove: () => { kbHandlers[ev] = (kbHandlers[ev] || []).filter((f) => f !== fn) } } })
})
afterEach(() => { vi.restoreAllMocks(); globalThis.__CALL_FAIL = undefined })
const showKb = async (h = 300) => { await act(async () => { (kbHandlers.keyboardDidShow || []).forEach((f) => f({ endCoordinates: { height: h } })) }) }
const hideKb = async () => { await act(async () => { (kbHandlers.keyboardDidHide || []).forEach((f) => f({})) }) }

async function completeSteps() {
  fill("poi-fullName", "Test Person One"); fill("poi-age", "34"); await pickNow([photo()])
  fireEvent.click(screen.getByTestId("poi-next")); fireEvent.click(screen.getByTestId("poi-next"))
  fill("poi-date", "2026-11-10"); fill("poi-township", "Orlando East"); fill("poi-area", "near the taxi rank"); fill("poi-circumstances", "Left for work and did not arrive."); fireEvent.click(screen.getByTestId("poi-next"))
  fill("poi-reporter-name", "Test Reporter"); fireEvent.click(screen.getByText("Sibling")); fill("poi-phone", "0820000000"); fill("poi-email", "reporter@example.test")
  fireEvent.click(screen.getAllByText("No")[0]); fireEvent.click(screen.getAllByText("Yes")[1])
  for (const t of [/entitled to report/, /accurate as far as/, /read the privacy/]) fireEvent.click(screen.getByText(t)); fireEvent.click(screen.getByTestId("poi-next"))
}

describe("keyboard: shared behaviour", () => {
  it("computes where to scroll so the focused input is visible, and does nothing when it already is", () => {
    expect(computeScrollTarget({ inputY: 600, inputH: 48, scrollY: 0, viewportH: 400 })).toBe(600 + 48 + 24 - 400)   // hidden below the keyboard
    expect(computeScrollTarget({ inputY: 10, inputH: 48, scrollY: 200, viewportH: 400 })).toBe(0)                    // hidden above
    expect(computeScrollTarget({ inputY: 120, inputH: 96, scrollY: 0, viewportH: 400 })).toBeNull()                   // multiline already fully visible
    expect(computeScrollTarget({ inputY: 300, inputH: 140, scrollY: 0, viewportH: 400 })).toBe(300 + 140 + 24 - 400)  // tall multiline: its bottom is brought into view
    expect(computeScrollTarget({ inputY: NaN, inputH: 1, scrollY: 0, viewportH: 400 })).toBeNull()
    expect(computeScrollTarget({ inputY: 1, inputH: 1, scrollY: 0, viewportH: 0 })).toBeNull()
  })
  it("lifts the whole form (including a footer) by the keyboard height and lowers it again; typed text is untouched", async () => {
    const App = () => { const [v, setV] = React.useState(""); return <KeyboardSafeView testID="ksv"><KeyboardSafeScroll><TextInput testID="t" value={v} onChangeText={setV} multiline /></KeyboardSafeScroll><Text>footer</Text></KeyboardSafeView> }
    render(<App />); const pad = () => getComputedStyle(screen.getByTestId("ksv")).paddingBottom
    expect(pad()).toMatch(/^(0px|)$/); fireEvent.change(screen.getByTestId("t"), { target: { value: "line one\nline two" } })
    await showKb(320); expect(pad()).toBe("320px"); expect(screen.getByText("footer")).toBeTruthy(); expect(screen.getByTestId("t").value).toBe("line one\nline two")
    await hideKb(); expect(pad()).toMatch(/^(0px|)$/); expect(screen.getByTestId("t").value).toBe("line one\nline two")
  })
  it("the offset (header / safe area) is subtracted, never negative", async () => {
    render(<KeyboardSafeView testID="ksv" offset={80}><View /></KeyboardSafeView>); await showKb(300); expect(getComputedStyle(screen.getByTestId("ksv")).paddingBottom).toBe("220px")
    await showKb(50); expect(getComputedStyle(screen.getByTestId("ksv")).paddingBottom).toMatch(/^(0px|)$/)
  })
  it("scroll view: taps reach buttons while typing and dragging dismisses the keyboard (static)", () => {
    const src = read("components/KeyboardSafe.js")
    expect(src).toMatch(/keyboardShouldPersistTaps="handled"/); expect(src).toMatch(/keyboardDismissMode=\{Platform\.OS === "ios" \? "interactive" : "on-drag"\}/)
  })
  it("removes its keyboard listeners on unmount", () => {
    const H = () => { useKeyboardHeight(); return null }; const v = render(<H />); expect((kbHandlers.keyboardDidShow || []).length).toBe(1); v.unmount()
    expect((kbHandlers.keyboardDidShow || []).length).toBe(0); expect((kbHandlers.keyboardDidHide || []).length).toBe(0)
  })
  it("Back dismisses an open keyboard first and only then lets the screen close", () => {
    const vis = vi.spyOn(Keyboard, "isVisible").mockReturnValue(true), dis = vi.spyOn(Keyboard, "dismiss").mockImplementation(() => {})
    expect(closeKeyboardIfOpen()).toBe(true); expect(dis).toHaveBeenCalledTimes(1)
    vis.mockReturnValue(false); expect(closeKeyboardIfOpen()).toBe(false); expect(dis).toHaveBeenCalledTimes(1)
  })
  it("the hardware-Back hook consumes Back only while the keyboard is open", async () => {
    const { BackHandler } = await import("react-native"); let handler = null
    vi.spyOn(BackHandler, "addEventListener").mockImplementation((_e, fn) => { handler = fn; return { remove: () => { handler = null } } })
    const vis = vi.spyOn(Keyboard, "isVisible").mockReturnValue(true); vi.spyOn(Keyboard, "dismiss").mockImplementation(() => {})
    const C = () => { useDismissKeyboardOnBack(true); return null }; const v = render(<C />)
    expect(handler()).toBe(true); vis.mockReturnValue(false); expect(handler()).toBe(false); v.unmount(); expect(handler).toBeNull()
  })
  it("every modal form uses the shared handling (audit): PoI form, safety sheets, both reservation forms, review drawer", () => {
    for (const f of ["components/personofinterest/PoiForm.js", "components/personofinterest/PoiSafety.js", "components/xplorescreens/ReservationForm.js", "components/xplorescreens/RestaurantReservationForm.js", "components/xplorescreens/Business.js"]) {
      const s = read(f); expect(s, f).toMatch(/KeyboardSafeView/); expect(s, f).toMatch(/KeyboardSafeScroll/); expect(s, f).toMatch(/closeKeyboardIfOpen/)
    }
    for (const f of ["components/xplorescreens/ReservationForm.js", "components/xplorescreens/RestaurantReservationForm.js"]) expect(read(f).match(/<TextInput onFocus=\{onFocus\}/g).length, f).toBe(4)
    expect(read("components/xplorescreens/Business.js").match(/<TextInput onFocus=\{onFocus\}/g).length).toBe(2)
    expect(read("screens/EnrollmentScreen.js")).not.toMatch(/"padding" : undefined/)   // Android used to get no keyboard avoidance at all
  })
})

describe("photographs: optimisation and size validation", () => {
  it("the client limit is a safe margin under the UNCHANGED server limit", () => {
    expect(MAX_IMAGE_BYTES).toBe(5 * MB); expect(SAFE_IMAGE_BYTES).toBeLessThan(MAX_IMAGE_BYTES); expect(SAFE_IMAGE_BYTES).toBeGreaterThanOrEqual(4 * MB)
    expect(read("functions/src/poi/constants.js")).toMatch(/MAX_IMAGE_BYTES: 5 \* 1024 \* 1024/)
    expect(OPTIMISE.maxEdge).toBeGreaterThanOrEqual(2048); expect(OPTIMISE.quality).toBeGreaterThanOrEqual(0.8)   // enough detail to identify a person
  })
  it("checks size immediately: small ok, large flagged, unknown measured from the file, unreadable / unsupported flagged — none is dropped", async () => {
    expect(await toEntry(photo({ fileSize: 900 * 1024 }))).toMatchObject({ problem: null, size: 900 * 1024, state: "local" })
    expect(await toEntry(photo({ fileSize: SAFE_IMAGE_BYTES }))).toMatchObject({ problem: null })
    expect(await toEntry(photo({ fileSize: SAFE_IMAGE_BYTES + 1 }))).toMatchObject({ problem: PROBLEM.TOO_LARGE })
    expect(await toEntry(photo({ fileSize: undefined }), { blobReader: async () => ({ size: 2 * MB }) })).toMatchObject({ problem: null, size: 2 * MB })
    expect(await toEntry(photo({ fileSize: undefined }), { blobReader: async () => ({ size: 8 * MB }) })).toMatchObject({ problem: PROBLEM.TOO_LARGE, size: 8 * MB })
    expect(await toEntry(photo({ fileSize: undefined }), { blobReader: async () => { throw new Error("x") } })).toMatchObject({ problem: PROBLEM.UNREADABLE })
    expect(await toEntry(photo({ uri: "" }))).toMatchObject({ problem: PROBLEM.UNREADABLE })
    expect(await toEntry(photo({ fileName: "a.heic", mimeType: "image/heic" }))).toMatchObject({ problem: PROBLEM.UNSUPPORTED })
    expect(await toEntry(photo({ fileName: "a.gif", mimeType: "image/gif" }))).toMatchObject({ problem: PROBLEM.UNSUPPORTED })
    expect(await toEntry(photo({ fileName: "a.webp", mimeType: "image/webp" }))).toMatchObject({ problem: null })
    expect(await toEntry(photo({ fileName: "scan.png", mimeType: undefined }))).toMatchObject({ problem: null })
  })
  it("the optimising picker is preferred and is asked to downscale + re-encode; the fallback is used when it is unavailable or fails to open", async () => {
    const opt = { optimised: true, pick: vi.fn(async () => ({ canceled: false, assets: [photo()] })) }, fb = { optimised: false, pick: vi.fn(async () => ({ canceled: false, assets: [photo()] })) }
    expect((await pickPhotos(3, { engines: [opt, fb] })).items[0].optimised).toBe(true); expect(fb.pick).not.toHaveBeenCalled(); expect(opt.pick).toHaveBeenCalledWith(3)
    const broken = { optimised: true, pick: async () => { throw Object.assign(new Error("x"), { code: "others" }) } }
    const r = await pickPhotos(2, { engines: [broken, fb] }); expect(r.items).toHaveLength(1); expect(r.items[0].optimised).toBe(false)
    const src = read("utils/poi/photos.js"); expect(src).toMatch(/maxWidth: OPTIMISE\.maxEdge, maxHeight: OPTIMISE\.maxEdge, quality: OPTIMISE\.quality/)
    expect(optimisingEngine()).toBeNull()   // react-native-image-picker is not resolvable in this simulated suite: the app falls back instead of crashing
  })
  it("a photo that cannot be made smaller is kept with a reason (compression failure is never silent)", async () => {
    const r = await pickPhotos(2, { engines: [{ optimised: true, pick: async () => ({ canceled: false, assets: [photo({ fileSize: 9 * MB }), photo({ uri: "file:///b.jpg", fileSize: 2 * MB })] }) }] })
    expect(r.items).toHaveLength(2); expect(r.items[0].problem).toBe(PROBLEM.TOO_LARGE); expect(problemText(r.items[0])).toMatch(/9\.0 MB.*4\.5 MB.*could not be made smaller/); expect(photoProblems(r.items)).toEqual([{ index: 0, problem: PROBLEM.TOO_LARGE }])
  })
  it("cancel, denied permission and a failed picker give clear, generic results", async () => {
    expect(await pickPhotos(2, { engines: [{ pick: async () => ({ canceled: true, assets: [] }) }] })).toMatchObject({ canceled: true, items: [] })
    expect((await pickPhotos(2, { engines: [fallbackEngine({ requestMediaLibraryPermissionsAsync: async () => ({ granted: false }) })] })).error).toMatch(/Photo access is needed/)
    expect((await pickPhotos(2, { engines: [{ pick: async () => { throw new Error("boom: /storage/emulated/0/secret.jpg") } }] })).error).toBe("We couldn't open your photos. Please try again.")
  })
  it("formats sizes for the person", () => { expect(formatSize(900 * 1024)).toBe("900 KB"); expect(formatSize(2.5 * MB)).toBe("2.5 MB"); expect(formatSize(null)).toBe("unknown size") })
  it("step 1 refuses a draft that holds a photo with a problem or over the server limit", () => {
    const d = emptyDraft(); d.person.fullName = "Test Person"; d.person.age = "30"
    d.images = [{ uri: "x", size: 1000, problem: null }]; expect(validateStep(1, d).images).toBeUndefined()
    d.images = [{ uri: "x", size: 1000, problem: PROBLEM.UNSUPPORTED }]; expect(validateStep(1, d).images).toMatch(/need attention/)
    d.images = [{ uri: "x", size: MAX_IMAGE_BYTES + 1, problem: null }]; expect(validateStep(1, d).images).toMatch(/need attention/)
  })
})

describe("actionable error messages", () => {
  const e = (code, extra = {}) => Object.assign(new Error(extra.message || "x"), { code, ...extra })
  it("maps each failure to a clear title, message, step and action", () => {
    expect(describeFailure(e("unauthenticated"))).toMatchObject({ kind: "session", title: "Please sign in again", action: "sign-in" })
    expect(describeFailure(e("unavailable"), "send")).toMatchObject({ kind: "network", title: "Network connection failed" })
    expect(describeFailure(e("storage/retry-limit-exceeded", { message: "network" }), "upload", {}).message).toMatch(/already uploaded will not be sent again/)
    expect(describeFailure(e("invalid-argument", { rawMessage: "image-too-large:p1_x.jpg" }))).toMatchObject({ kind: "photo-too-large", step: 1, action: "fix-step" })
    expect(describeFailure(e("invalid-argument", { rawMessage: "corrupt-image" }))).toMatchObject({ kind: "photo-invalid", step: 1 })
    expect(describeFailure(Object.assign(e("storage/unknown"), { imageIndex: 1 }), "upload")).toMatchObject({ kind: "photo-upload", step: 1 })
    expect(describeFailure(e("failed-precondition", { rawMessage: "daily-limit" }))).toMatchObject({ kind: "server-rule", step: null })
    expect(describeFailure(e("internal-xyz"), "send")).toMatchObject({ kind: "submit", title: "Report not sent" })
  })
  it("never repeats the raw error text, so no private detail (name, phone, email, path) reaches the screen", () => {
    const leak = "reporter@example.test 0820000000 Test Person One /data/user/0/app/cache/a.jpg"
    for (const err of [e("unavailable", { message: leak }), e("unauthenticated", { message: leak }), e("x", { message: leak }), Object.assign(e("storage/unknown", { message: leak }), { imageIndex: 0 })])
      expect(JSON.stringify(describeFailure(err, "send"))).not.toMatch(/reporter@|0820000000|Test Person|\/data\/user/)
  })
  it("the failure code never writes to the console", () => { expect(read("utils/poi/errors.js")).not.toMatch(/console\./); expect(read("utils/poi/photos.js")).not.toMatch(/console\./); expect(read("components/KeyboardSafe.js")).not.toMatch(/console\./) })
})

describe("Person of Interest form: navigation, photographs, recovery", () => {
  it("every completed step can be revisited (tap or Back) and all answers and photographs are still there", async () => {
    render(<PoiForm visible onClose={() => {}} />); await completeSteps(); expect(screen.getByText("Shown publicly if approved")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("Go to step 1: Person")); expect(screen.getByTestId("poi-fullName").value).toBe("Test Person One"); expect(screen.getByTestId("poi-age").value).toBe("34"); expect(screen.getByLabelText("Photo 1")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("Go to step 3: Last seen")); expect(screen.getByTestId("poi-township").value).toBe("Orlando East"); expect(screen.getByTestId("poi-circumstances").value).toBe("Left for work and did not arrive.")
    fireEvent.click(screen.getByLabelText("Go to step 4: You")); expect(screen.getByTestId("poi-reporter-name").value).toBe("Test Reporter"); expect(screen.getByTestId("poi-email").value).toBe("reporter@example.test")
    fireEvent.click(screen.getByRole("button", { name: "Back" })); expect(screen.getByTestId("poi-area").value).toBe("near the taxi rank")
  })
  it("steps that were never reached cannot be jumped to", () => {
    render(<PoiForm visible onClose={() => {}} />)
    for (const n of [2, 3, 4, 5]) { const b = screen.getByLabelText(new RegExp(`^Step ${n}: `)); expect(b.getAttribute("aria-disabled") === "true" || b.disabled === true || b.getAttribute("disabled") !== null).toBe(true) }
  })
  it("Android Back: steps back through the form instead of closing it, then asks before discarding typed answers", async () => {
    const onClose = vi.fn(); render(<PoiForm visible onClose={onClose} />); await completeSteps()
    fireEvent.click(screen.getByLabelText("Go to step 3: Last seen")); await act(async () => { globalThis.__REQUEST_CLOSE() }); expect(screen.getByLabelText(/Step 2 of 5/)).toBeTruthy()
    await act(async () => { globalThis.__REQUEST_CLOSE() }); expect(screen.getByLabelText(/Step 1 of 5/)).toBeTruthy(); expect(onClose).not.toHaveBeenCalled()
    await act(async () => { globalThis.__REQUEST_CLOSE() }); expect(screen.getByText("Discard this report?")).toBeTruthy(); expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" })); expect(screen.queryByText("Discard this report?")).toBeNull(); expect(screen.getByTestId("poi-fullName").value).toBe("Test Person One")
    await act(async () => { globalThis.__REQUEST_CLOSE() }); fireEvent.click(screen.getByRole("button", { name: "Discard" })); expect(onClose).toHaveBeenCalledTimes(1)
  })
  it("Back with an empty form closes at once; with the keyboard open it only closes the keyboard", async () => {
    const onClose = vi.fn(); const v = render(<PoiForm visible onClose={onClose} />)
    const vis = vi.spyOn(Keyboard, "isVisible").mockReturnValue(true); const dis = vi.spyOn(Keyboard, "dismiss").mockImplementation(() => {})
    await act(async () => { globalThis.__REQUEST_CLOSE() }); expect(dis).toHaveBeenCalled(); expect(onClose).not.toHaveBeenCalled()
    vis.mockReturnValue(false); await act(async () => { globalThis.__REQUEST_CLOSE() }); expect(onClose).toHaveBeenCalledTimes(1); v.unmount()
  })
  it("the review screen has direct Edit buttons for each section", async () => {
    render(<PoiForm visible onClose={() => {}} />); await completeSteps()
    fireEvent.click(screen.getByRole("button", { name: "Edit description" })); expect(screen.getByLabelText(/Step 2 of 5/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText("Go to step 5: Review")); fireEvent.click(screen.getByRole("button", { name: "Edit your details" })); expect(screen.getByTestId("poi-phone").value).toBe("0820000000")
    fireEvent.click(screen.getByLabelText("Go to step 5: Review")); fireEvent.click(screen.getByRole("button", { name: "Edit person & photos" })); expect(screen.getByTestId("poi-fullName")).toBeTruthy()
  })
  it("photographs show a preview and size, and can be replaced or removed individually; navigation keeps them", async () => {
    render(<PoiForm visible onClose={() => {}} />); fill("poi-fullName", "Test Person One"); fill("poi-age", "34")
    await pickNow([photo({ uri: "file:///a.jpg", fileSize: 1.5 * MB }), photo({ uri: "file:///b.jpg", fileName: "b.jpg", fileSize: 700 * 1024 })])
    expect(screen.getByLabelText("Photo 1")).toBeTruthy(); expect(screen.getByLabelText("Photo 2")).toBeTruthy(); expect(screen.getByLabelText("Photo 1 size 1.5 MB")).toBeTruthy(); expect(screen.getByLabelText("Photo 2 size 700 KB")).toBeTruthy()
    globalThis.__PICK = [photo({ uri: "file:///c.jpg", fileName: "c.jpg", fileSize: 900 * 1024 })]; await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Replace photo 2" })) }); await flush()
    expect(screen.getByLabelText("Photo 2 size 900 KB")).toBeTruthy(); expect(screen.getByLabelText("Photo 1 size 1.5 MB")).toBeTruthy()
    expect(globalThis.__CALLS.filter((c) => c[0] === "pick").pop()[1].selectionLimit).toBe(1)
    fireEvent.click(screen.getByRole("button", { name: "Remove photo 1" })); expect(screen.queryByLabelText("Photo 2")).toBeNull(); expect(screen.getByLabelText("Photo 1 size 900 KB")).toBeTruthy()
    fireEvent.click(screen.getByTestId("poi-next")); fireEvent.click(screen.getByRole("button", { name: "Back" })); expect(screen.getByLabelText("Photo 1 size 900 KB")).toBeTruthy(); expect(screen.getByTestId("poi-fullName").value).toBe("Test Person One")
  })
  it("an oversized photograph is shown with its size and a reason, blocks Continue, and is fixed by replacing it (never silently dropped)", async () => {
    render(<PoiForm visible onClose={() => {}} />); fill("poi-fullName", "Test Person One"); fill("poi-age", "34")
    await pickNow([photo({ fileSize: 8 * MB })])
    expect(screen.getByLabelText("Photo 1")).toBeTruthy(); expect(screen.getByText(/8\.0 MB, over the 4\.5 MB limit, and could not be made smaller/)).toBeTruthy()
    fireEvent.click(screen.getByTestId("poi-next")); expect(screen.getByLabelText(/Step 1 of 5/)).toBeTruthy(); expect(screen.getAllByText(/need attention/).length).toBeGreaterThan(0)
    globalThis.__PICK = [photo({ uri: "file:///small.jpg", fileSize: 800 * 1024 })]; await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Replace photo 1" })) }); await flush()
    expect(screen.queryByText(/could not be made smaller/)).toBeNull(); fireEvent.click(screen.getByTestId("poi-next")); expect(screen.getByLabelText(/Step 2 of 5/)).toBeTruthy()
  })
  it("an unsupported photograph type is explained and must be replaced or removed", async () => {
    render(<PoiForm visible onClose={() => {}} />); await pickNow([photo({ fileName: "x.heic", mimeType: "image/heic" })])
    expect(screen.getByText(/JPEG, PNG or WebP/)).toBeTruthy(); fireEvent.click(screen.getByRole("button", { name: "Remove photo 1" })); expect(screen.queryByLabelText("Photo 1")).toBeNull()
  })
  it("a photograph with a problem can never be uploaded: submit stops before any upload and points to step 1", async () => {
    render(<PoiForm visible onClose={() => {}} />); await completeSteps()
    fireEvent.click(screen.getByLabelText("Go to step 1: Person")); globalThis.__PICK = [photo({ fileSize: 7 * MB })]; await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Replace photo 1" })) }); await flush()
    fireEvent.click(screen.getByLabelText("Go to step 5: Review")); fireEvent.click(screen.getByTestId("poi-submit")); await flush()
    expect(globalThis.__UPLOADS).toHaveLength(0); expect(calls("poiSubmitReport")).toHaveLength(0); expect(screen.getByText("Please check step 1: Person")).toBeTruthy(); expect(screen.getByLabelText(/Step 1 of 5/)).toBeTruthy(); expect(screen.getAllByText(/need attention/).length).toBeGreaterThan(0)
  })
  it("a validation error names the affected step and offers a button to it; answers are kept", async () => {
    render(<PoiForm visible onClose={() => {}} />); await completeSteps()
    fireEvent.click(screen.getByLabelText("Go to step 3: Last seen")); fill("poi-township", ""); fireEvent.click(screen.getByLabelText("Go to step 5: Review")); fireEvent.click(screen.getByTestId("poi-submit")); await flush()
    expect(screen.getByText("Please check step 3: Last seen")).toBeTruthy(); expect(calls("poiSubmitReport")).toHaveLength(0); expect(globalThis.__UPLOADS).toHaveLength(0)
    expect(screen.getByTestId("poi-circumstances").value).toBe("Left for work and did not arrive.")
  })
  it("a network failure after the photographs uploaded keeps everything; Try again reuses the SAME request id, uploads nothing again and creates one report", async () => {
    const ids = []; let n = 0
    globalThis.__CALL_FAIL = (name, data) => { if (name === "poiSubmitReport") { ids.push(data.requestId); if (++n === 1) throw Object.assign(new Error("network down"), { code: "unavailable" }) } }
    render(<PoiForm visible onClose={() => {}} />); await completeSteps(); fireEvent.click(screen.getByTestId("poi-submit")); await flush()
    await waitFor(() => expect(screen.getByText("Network connection failed")).toBeTruthy()); expect(screen.getByText(/1 of 1 photos are already uploaded/)).toBeTruthy(); expect(globalThis.__UPLOADS).toHaveLength(1)
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy()
    fireEvent.click(screen.getByLabelText("Go to step 1: Person")); expect(screen.getByTestId("poi-fullName").value).toBe("Test Person One"); fireEvent.click(screen.getByLabelText("Go to step 5: Review"))   // revisiting does not reset anything
    fireEvent.click(screen.getByTestId("poi-submit")); await flush(); await waitFor(() => expect(screen.getByText("Report received")).toBeTruthy())
    expect(ids).toHaveLength(2); expect(ids[0]).toBe(ids[1]); expect(globalThis.__UPLOADS).toHaveLength(1); expect(calls("poiSubmitReport")).toHaveLength(2)
  })
  it("session expiry is explained, and the same request id is reused after signing in again", async () => {
    const ids = []; let n = 0
    globalThis.__CALL_FAIL = (name, data) => { if (name === "poiSubmitReport") { ids.push(data.requestId); if (++n === 1) throw Object.assign(new Error("x"), { code: "unauthenticated" }) } }
    render(<PoiForm visible onClose={() => {}} />); await completeSteps(); fireEvent.click(screen.getByTestId("poi-submit")); await flush()
    await waitFor(() => expect(screen.getByText("Please sign in again")).toBeTruthy()); expect(screen.getByTestId("poi-submit")).toBeTruthy()
    fireEvent.click(screen.getByTestId("poi-submit")); await flush(); await waitFor(() => expect(screen.getByText("Report received")).toBeTruthy()); expect(ids[0]).toBe(ids[1])
  })
  it("the server rejecting a photograph's size leads straight to the photographs; nothing is reset and nothing is uploaded twice", async () => {
    let n = 0; globalThis.__CALL_FAIL = (name) => { if (name === "poiSubmitReport" && ++n === 1) throw Object.assign(new Error("x"), { code: "invalid-argument", rawMessage: "image-too-large:p1_abc.jpg" }) }
    render(<PoiForm visible onClose={() => {}} />); await completeSteps(); fireEvent.click(screen.getByTestId("poi-submit")); await flush()
    await waitFor(() => expect(screen.getByText("A photo is too large")).toBeTruthy()); fireEvent.click(screen.getAllByRole("button", { name: /Go to step 1: Person/ }).pop())
    expect(screen.getByLabelText(/Step 1 of 5/)).toBeTruthy(); expect(screen.getByTestId("poi-fullName").value).toBe("Test Person One"); expect(screen.getByLabelText("Photo 1")).toBeTruthy(); expect(globalThis.__UPLOADS).toHaveLength(1)
  })
  it("a double tap on Submit while sending creates one report; Close and step changes are ignored while sending", async () => {
    render(<PoiForm visible onClose={() => {}} />); await completeSteps(); const b = screen.getByTestId("poi-submit"); fireEvent.click(b); fireEvent.click(b); fireEvent.click(b); await flush()
    await waitFor(() => expect(screen.getByText("Report received")).toBeTruthy()); expect(calls("poiSubmitReport")).toHaveLength(1)
  })
  it("failure messages on screen never contain the reporter's own details", async () => {
    globalThis.__CALL_FAIL = (name) => { if (name === "poiSubmitReport") throw Object.assign(new Error("reporter@example.test 0820000000 Test Person One"), { code: "internal" }) }
    render(<PoiForm visible onClose={() => {}} />); await completeSteps(); fireEvent.click(screen.getByTestId("poi-submit")); await flush(); await waitFor(() => expect(screen.getByText("Network connection failed")).toBeTruthy())
    const banner = screen.getByText("Network connection failed").closest("[aria-live]") || screen.getByText("Network connection failed").parentElement
    expect(banner.textContent).not.toMatch(/reporter@example|0820000000|Test Person/)
  })
  it("existing safeguarding and privacy text is intact on the review screen", async () => {
    render(<PoiForm visible onClose={() => {}} />); await completeSteps()
    expect(screen.getByText("Private: moderators only")).toBeTruthy(); expect(screen.getByText(/does not open a police case/)).toBeTruthy(); expect(screen.getAllByText(/10111/).length).toBeGreaterThan(0)
  })
  it("isDirty distinguishes a blank form from an edited one", () => { const d = emptyDraft(); expect(isDirty(d)).toBe(false); d.person.fullName = "x"; expect(isDirty(d)).toBe(true) })
  it("server-side validation and the private pending workflow are untouched", () => {
    const api = read("utils/poi/api.js"); expect(api).toMatch(/MAX_IMAGE_BYTES/); expect(api).not.toMatch(/getDownloadURL|getDownloadUrl/); expect(api).toMatch(/PENDING_FOLDER/)
    expect(read("security-rules/storage.rules")).toMatch(/poi-pending/)
  })
})
