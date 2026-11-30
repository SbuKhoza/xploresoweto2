// Popup engine: model, frequency, config cache, controller (state machine + timers). Pure logic, fake timers; no device.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import path from "node:path"
import { normalizePopup, pickPopup, comparePopups, isInWindow, targetsScreen, toMs } from "../../utils/popupModel"
import { createFrequencyStore, johannesburgDay, resetSessionForTests } from "../../utils/popupFrequency"
import { createPopupConfig, TTL_MS, FORCE_MIN_INTERVAL_MS, MAX_STALE_MS, CONFIG_KEY } from "../../utils/popupConfig"
import { createPopupController, SETTLE_MS, COOLDOWN_MS, PREPARE_TIMEOUT_MS, PRESENT_TIMEOUT_MS } from "../../utils/popupController"
import { getFocusedRouteName } from "../../utils/popupGuards"
import { POPUP_SCREEN_IDS, POPUP_SCREENS, screenIdForRoute, isPopupScreenId } from "../../config/popupScreens"

const memStore = () => { const m = new Map(); return { getItem: async (k) => m.get(k) ?? null, setItem: async (k, v) => { m.set(k, v) }, removeItem: async (k) => { m.delete(k) }, m } }
const NOW = Date.UTC(2026, 10, 30, 10, 0, 0)       // 2026-11-30 12:00 SAST
const raw = (o = {}) => ({ name: "n", title: "Hello", isActive: true, targetScreens: ["home"], priority: 10, frequency: "daily", autoDismiss: true, displayDurationSeconds: 5, showCountdown: false, createdAt: NOW - 1000, ...o })
const pop = (o = {}, id = "p1") => normalizePopup(raw(o), id)
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }

describe("contract", () => {
  it("is pinned: the app and the CMS must carry the identical file", () => {
    const text = readFileSync(path.resolve(__dirname, "../../config/popupScreens.js"), "utf8")
    expect(createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex")).toBe("baf6cf6ee5ed0282f7c4476a5eca44790407ca6e5f95f8607cfc5bb51a354f66")
  })
  it("has stable unique ids, none for Emergency, and maps routes both ways", () => {
    expect(new Set(POPUP_SCREEN_IDS).size).toBe(POPUP_SCREEN_IDS.length)
    expect(POPUP_SCREEN_IDS).toHaveLength(17)
    expect(POPUP_SCREEN_IDS).not.toContain("emergency")
    expect(screenIdForRoute("Emergency")).toBeNull()
    expect(screenIdForRoute("Home")).toBe("home")
    expect(screenIdForRoute("constructor")).toBeNull()
    for (const s of POPUP_SCREENS) expect(screenIdForRoute(s.route)).toBe(s.id)
  })
})

describe("model: normalisation", () => {
  it("drops unknown screen ids and never treats them as all screens", () => {
    expect(pop({ targetScreens: ["nope"] })).toBeNull()
    expect(pop({ targetScreens: [] })).toBeNull()
    expect(pop({ targetScreens: ["nope", "news"] }).targetScreens).toEqual(["news"])
    expect(pop({ targetScreens: undefined })).toBeNull()
    expect(targetsScreen(pop({ targetScreens: ["news"] }), "home")).toBe(false)
    expect(targetsScreen(pop({ targetScreens: ["news"] }), "unknown")).toBe(false)
    expect(targetsScreen(pop({ targetScreens: ["news"] }), undefined)).toBe(false)
  })
  it("allScreens targets exactly the known screens", () => {
    const p = pop({ allScreens: true, targetScreens: [] })
    expect(p.targetScreens).toEqual([...POPUP_SCREEN_IDS])
    expect(targetsScreen(p, "restaurants")).toBe(true)
    expect(targetsScreen(p, "emergency")).toBe(false)
  })
  const base = { title: "", description: "", imageUrl: "", externalUrl: "" }
  it.each([
    ["heading only", { title: "H" }, true],
    ["text only", { description: "T" }, true],
    ["image only", { imageUrl: "https://x.test/a.png" }, true],
    ["heading + text", { title: "H", description: "T" }, true],
    ["image + heading + text", { title: "H", description: "T", imageUrl: "https://x.test/a.png" }, true],
    ["URL only (nothing to show)", { externalUrl: "https://x.test" }, false],
    ["nothing", {}, false],
  ])("content combination: %s", (_n, o, ok) => { expect(!!pop({ ...base, ...o })).toBe(ok) })
  it("button and link depend on a valid URL", () => {
    expect(pop({ externalUrl: "https://example.com/x" }).externalUrl).toBe("https://example.com/x")
    for (const bad of ["javascript:alert(1)", "ftp://x.test", "example.com", "https://", "https://u:p@x.test", "https://a b.test", "data:text/html,hi", "", null, 5])
      expect(pop({ externalUrl: bad }).externalUrl).toBe("")
  })
  it("invalid image URLs are dropped (heading-less image-only becomes unusable)", () => {
    expect(pop({ title: "", imageUrl: "javascript:x" })).toBeNull()
    expect(pop({ imageUrl: "javascript:x" }).imageUrl).toBe("")
  })
  it("duration: whole seconds 1..300 for auto mode, otherwise manual; countdown only in auto mode", () => {
    expect(pop({ displayDurationSeconds: 1 })).toMatchObject({ autoDismiss: true, durationSeconds: 1 })
    expect(pop({ displayDurationSeconds: 300 })).toMatchObject({ autoDismiss: true, durationSeconds: 300 })
    for (const d of [0, -5, 301, 2.5, "10", NaN, null, undefined]) expect(pop({ displayDurationSeconds: d })).toMatchObject({ autoDismiss: false, durationSeconds: null, showCountdown: false })
    expect(pop({ autoDismiss: false })).toMatchObject({ autoDismiss: false, showCountdown: false })
    expect(pop({ showCountdown: true }).showCountdown).toBe(true)
    expect(pop({ autoDismiss: false, showCountdown: true }).showCountdown).toBe(false)
  })
  it("bounds, defaults and plain text", () => {
    const p = pop({ priority: 999, frequency: "weird", buttonText: "", description: "x".repeat(900), title: "y".repeat(200) })
    expect(p).toMatchObject({ priority: 100, frequency: "daily", buttonText: "Learn more" })
    expect(p.description).toHaveLength(600); expect(p.title).toHaveLength(80)
    expect(pop({ priority: -3 }).priority).toBe(0)
    expect(pop({ description: "<b>hi</b>" }).description).toBe("<b>hi</b>")     // kept as literal text; the modal renders <Text>, never HTML
  })
  it("never throws on garbage", () => {
    for (const g of [null, undefined, 5, "x", [], {}, { targetScreens: {} }]) expect(() => normalizePopup(g, "id")).not.toThrow()
    expect(normalizePopup(raw(), "")).toBeNull()
  })
  it("reads Firestore timestamps in several shapes", () => {
    expect(toMs({ toMillis: () => 5 })).toBe(5); expect(toMs({ seconds: 2, nanoseconds: 5e6 })).toBe(2005)
    expect(toMs(new Date(7))).toBe(7); expect(toMs("nope")).toBeNull(); expect(toMs(undefined)).toBeNull()
  })
})

describe("model: scheduling, status and priority", () => {
  it("shows only active, started, not-expired campaigns", () => {
    expect(isInWindow(pop(), NOW)).toBe(true)
    expect(isInWindow(pop({ isActive: false }), NOW)).toBe(false)
    expect(isInWindow(pop({ startAt: NOW + 1 }), NOW)).toBe(false)       // scheduled
    expect(isInWindow(pop({ startAt: NOW }), NOW)).toBe(true)
    expect(isInWindow(pop({ endAt: NOW }), NOW)).toBe(false)             // expired exactly at end
    expect(isInWindow(pop({ endAt: NOW - 1 }), NOW)).toBe(false)
    expect(isInWindow(pop({ startAt: NOW - 10, endAt: NOW + 10 }), NOW)).toBe(true)
  })
  it("higher priority wins; ties go to the older campaign, then id; order never depends on read order", () => {
    const a = pop({ priority: 5, createdAt: 100 }, "a"), b = pop({ priority: 50, createdAt: 900 }, "b")
    const c = pop({ priority: 50, createdAt: 100 }, "c"), d = pop({ priority: 50, createdAt: 100 }, "d")
    const ctx = { now: NOW, screenId: "home", canShow: () => true, shownThisVisit: new Set() }
    for (const list of [[a, b, c, d], [d, c, b, a], [b, d, a, c]]) expect(pickPopup(list, ctx).id).toBe("c")
    expect([a, b, c, d].sort(comparePopups).map((x) => x.id)).toEqual(["c", "d", "b", "a"])
  })
  it("skips campaigns already shown this visit or refused by frequency", () => {
    const a = pop({ priority: 9 }, "a"), b = pop({ priority: 1 }, "b")
    expect(pickPopup([a, b], { now: NOW, screenId: "home", canShow: () => true, shownThisVisit: new Set(["a"]) }).id).toBe("b")
    expect(pickPopup([a, b], { now: NOW, screenId: "home", canShow: (p) => p.id !== "a", shownThisVisit: new Set() }).id).toBe("b")
    expect(pickPopup([a], { now: NOW, screenId: "news", canShow: () => true, shownThisVisit: new Set() })).toBeNull()
  })
})

describe("frequency", () => {
  beforeEach(() => resetSessionForTests())
  it("Johannesburg calendar day boundaries (UTC+2)", () => {
    expect(johannesburgDay(Date.UTC(2026, 10, 29, 21, 59, 59))).toBe("2026-11-29")
    expect(johannesburgDay(Date.UTC(2026, 10, 29, 22, 0, 0))).toBe("2026-11-30")
    expect(johannesburgDay(Date.UTC(2026, 10, 30, 21, 59, 59))).toBe("2026-11-30")
    expect(johannesburgDay(Date.UTC(2026, 10, 30, 22, 0, 0))).toBe("2026-12-01")
  })
  it("daily (default): once per SAST day, again the next day, across screens (keyed by campaign)", async () => {
    let t = Date.UTC(2026, 10, 30, 8, 0); const f = createFrequencyStore({ storage: memStore(), now: () => t }); await f.load("u")
    const p = pop({ frequency: "daily", allScreens: true })
    expect(f.canShow(p, "u")).toBe(true); await f.recordShown(p, "u")
    expect(f.canShow(p, "u")).toBe(false)
    t = Date.UTC(2026, 10, 30, 21, 59); expect(f.canShow(p, "u")).toBe(false)
    t = Date.UTC(2026, 10, 30, 22, 0); expect(f.canShow(p, "u")).toBe(true)
  })
  it("install: once, survives a restart; lost only with app data", async () => {
    const s = memStore(); const f1 = createFrequencyStore({ storage: s, now: () => NOW }); await f1.load("u")
    const p = pop({ frequency: "install" }); await f1.recordShown(p, "u")
    const f2 = createFrequencyStore({ storage: s, now: () => NOW + 400e3 * 24 * 3600 / 400 * 30 }); await f2.load("u")   // a fresh process, 30 days later
    expect(f2.canShow(p, "u")).toBe(false)
    expect(createFrequencyStore({ storage: memStore(), now: () => NOW }).canShow(p, "u")).toBe(true)                      // data cleared
  })
  it("session: once per process, not persisted; visit: always allowed", async () => {
    const s = memStore(); const f = createFrequencyStore({ storage: s, now: () => NOW }); await f.load("u")
    const ps = pop({ frequency: "session" }), pv = pop({ frequency: "visit" }, "v")
    await f.recordShown(ps, "u"); await f.recordShown(pv, "u")
    expect(f.canShow(ps, "u")).toBe(false); expect(f.canShow(pv, "u")).toBe(true)
    expect(s.m.size).toBe(0)
    resetSessionForTests(); expect(f.canShow(ps, "u")).toBe(true)          // a new JS process
  })
  it("history is per user", async () => {
    const f = createFrequencyStore({ storage: memStore(), now: () => NOW }); await f.load("a"); await f.load("b")
    const p = pop({ frequency: "install" }); await f.recordShown(p, "a")
    expect(f.canShow(p, "a")).toBe(false); expect(f.canShow(p, "b")).toBe(true)
  })
  it("editing a campaign (same id, new content) does not reset its history", async () => {
    const f = createFrequencyStore({ storage: memStore(), now: () => NOW }); await f.load("u")
    await f.recordShown(pop({ frequency: "install", title: "v1" }), "u")
    expect(f.canShow(pop({ frequency: "install", title: "v2 edited" }), "u")).toBe(false)
  })
  it("is bounded to 100 records, dropping the oldest", async () => {
    let t = NOW; const s = memStore(); const f = createFrequencyStore({ storage: s, now: () => t }); await f.load("u")
    for (let i = 0; i < 130; i++) { t += 1000; await f.recordShown(pop({ frequency: "install" }, `c${i}`), "u") }
    const saved = JSON.parse(s.m.get("popup_freq_v1:u"))
    expect(Object.keys(saved)).toHaveLength(100); expect(saved.c129).toBeTruthy(); expect(saved.c0).toBeUndefined()
  })
  it("corrupt storage is treated as empty; a failing write does not throw", async () => {
    const s = memStore(); s.m.set("popup_freq_v1:u", "{not json"); const f = createFrequencyStore({ storage: s, now: () => NOW }); await f.load("u")
    const p = pop({ frequency: "install" }); expect(f.canShow(p, "u")).toBe(true)
    s.setItem = async () => { throw new Error("disk full") }
    await expect(f.recordShown(p, "u")).resolves.toBeUndefined()
  })
})

describe("config cache", () => {
  const rows = (n, o = {}) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, ...raw(o) }))
  it("reads once, shares an in-flight read, and honours the TTL", async () => {
    let t = NOW; const fetchDocs = vi.fn(async () => rows(2)); const c = createPopupConfig({ fetchDocs, storage: memStore(), now: () => t })
    const [a, b] = await Promise.all([c.refresh(), c.refresh()])
    expect(fetchDocs).toHaveBeenCalledTimes(1); expect(a).toEqual(b); expect(c.getItems()).toHaveLength(2)
    t += TTL_MS - 1; expect(await c.refresh()).toMatchObject({ skipped: true }); expect(fetchDocs).toHaveBeenCalledTimes(1)
    t += 2; await c.refresh(); expect(fetchDocs).toHaveBeenCalledTimes(2)
  })
  it("force respects the minimum interval", async () => {
    let t = NOW; const fetchDocs = vi.fn(async () => rows(1)); const c = createPopupConfig({ fetchDocs, storage: memStore(), now: () => t })
    await c.refresh(); t += FORCE_MIN_INTERVAL_MS - 1; await c.refresh({ force: true }); expect(fetchDocs).toHaveBeenCalledTimes(1)
    t += 2; await c.refresh({ force: true }); expect(fetchDocs).toHaveBeenCalledTimes(2)
  })
  it("a failed read keeps the previous campaigns and never rejects", async () => {
    let t = NOW, fail = false; const c = createPopupConfig({ fetchDocs: async () => { if (fail) throw new Error("x"); return rows(2) }, storage: memStore(), now: () => t })
    await c.refresh(); fail = true; t += TTL_MS + 1
    expect(await c.refresh()).toEqual({ ok: false }); expect(c.getItems()).toHaveLength(2)
  })
  it("loads from the persisted cache, and ignores a cache older than 24 h", async () => {
    const s = memStore(); let t = NOW
    const c1 = createPopupConfig({ fetchDocs: async () => rows(1), storage: s, now: () => t }); await c1.refresh()
    const c2 = createPopupConfig({ fetchDocs: async () => { throw new Error("offline") }, storage: s, now: () => t + 1000 }); await c2.init()
    expect(c2.getItems()).toHaveLength(1)
    t += MAX_STALE_MS + 1; const c3 = createPopupConfig({ fetchDocs: async () => { throw new Error("offline") }, storage: s, now: () => t }); await c3.init()
    expect(c3.getItems()).toEqual([])                         // a campaign switched off in the CMS cannot linger forever offline
    expect(s.m.get(CONFIG_KEY)).toBeTruthy()
  })
  it("is bounded to 50 campaigns and drops unusable documents", async () => {
    const c = createPopupConfig({ fetchDocs: async () => [...rows(80), { id: "bad", ...raw({ targetScreens: ["zzz"] }) }], storage: memStore(), now: () => NOW })
    await c.refresh(); expect(c.getItems()).toHaveLength(50)
  })
  it("the real query asks for isActive == true with a limit of 50", async () => {
    const { popupConfig } = await import("../../utils/popupConfig")
    globalThis.__FS = { popups: [{ id: "x", ...raw() }] }
    await popupConfig.refresh({ force: true })
    expect(globalThis.__QUERIES).toEqual(expect.arrayContaining([["where", "isActive", "==", true], ["limit", 50]]))
  })
  it("a corrupt cache file is ignored", async () => {
    const s = memStore(); s.m.set(CONFIG_KEY, "{{"); const c = createPopupConfig({ fetchDocs: async () => [], storage: s, now: () => NOW }); await c.init(); expect(c.getItems()).toEqual([])
  })
})

describe("controller", () => {
  const make = async ({ items = [pop()], frequency, uid = "u" } = {}) => {
    const freq = frequency || createFrequencyStore({ storage: memStore(), now: () => Date.now() })
    const config = { getItems: () => items, set: (v) => { items = v } }
    const c = createPopupController({ config, frequency: freq, now: () => Date.now() })
    const tick = async (ms) => { await vi.advanceTimersByTimeAsync(ms) }
    await c.setUser(uid)
    return { c, freq, config, tick, set: (v) => { items = v } }
  }
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); resetSessionForTests() })
  afterEach(() => { vi.useRealTimers() })
  const toVisible = async (h) => {
    h.c.setScreen("home"); await h.tick(SETTLE_MS)
    expect(h.c.getState().phase).toBe("preparing"); const { token } = h.c.getState()
    h.c.ready(token); expect(h.c.getState().phase).toBe("presenting"); h.c.shown(token); return token
  }

  it("waits for the screen to settle, then prepares, presents, and only then records", async () => {
    const h = await make({ items: [pop({ frequency: "install" })] })
    h.c.setScreen("home"); await h.tick(SETTLE_MS - 1); expect(h.c.getState().phase).toBe("idle")
    await h.tick(1); expect(h.c.getState().phase).toBe("preparing")
    const { token } = h.c.getState(); h.c.ready(token); expect(h.c.getState().phase).toBe("presenting")
    expect(h.freq.canShow(h.c.getState().popup, "u")).toBe(true)              // presenting is not yet recorded
    h.c.shown(token); expect(h.c.getState().phase).toBe("visible"); await flush()
    expect(h.freq.canShow(h.c.getState().popup, "u")).toBe(false)
  })
  it("auto mode: closes after exactly 5 seconds (timer starts when visible, not before)", async () => {
    const h = await make(); await toVisible(h)
    await h.tick(4999); expect(h.c.getState().phase).toBe("visible")
    await h.tick(1); expect(h.c.getState().phase).toBe("idle")
  })
  it("the timer does not start while the image is still being prepared", async () => {
    const h = await make({ items: [pop({ imageUrl: "https://x.test/a.png" })] })
    h.c.setScreen("home"); await h.tick(SETTLE_MS); await h.tick(4000)
    expect(h.c.getState().phase).toBe("preparing")                           // 4 s of loading consumed none of the 5 s
    const { token } = h.c.getState(); h.c.ready(token); h.c.shown(token)
    await h.tick(4999); expect(h.c.getState().phase).toBe("visible"); await h.tick(1); expect(h.c.getState().phase).toBe("idle")
  })
  it("custom duration (e.g. 17 s) is honoured; manual mode never closes by itself", async () => {
    const a = await make({ items: [pop({ displayDurationSeconds: 17 })] }); await toVisible(a)
    await a.tick(16999); expect(a.c.getState().phase).toBe("visible"); await a.tick(1); expect(a.c.getState().phase).toBe("idle")
    const m = await make({ items: [pop({ autoDismiss: false })] }); await toVisible(m)
    await m.tick(3600e3); expect(m.c.getState().phase).toBe("visible")
    m.c.dismiss("user"); expect(m.c.getState().phase).toBe("idle")
  })
  it("manual dismissal clears the timer: nothing fires later", async () => {
    const h = await make(); await toVisible(h); h.c.dismiss("user")
    expect(vi.getTimerCount()).toBeLessThanOrEqual(1)                         // only the next evaluation may remain
    await h.tick(10e3); expect(h.c.getState().phase).toBe("idle")
  })
  it("background pauses the countdown and resumes with the remaining time", async () => {
    const h = await make({ items: [pop({ displayDurationSeconds: 10 })] }); await toVisible(h)
    await h.tick(3000); h.c.setAppActive(false); expect(h.c.getState()).toMatchObject({ paused: true, remainingMs: 7000 })
    await h.tick(60e3); expect(h.c.getState().phase).toBe("visible")          // time in the background does not count
    h.c.setAppActive(true); await h.tick(6999); expect(h.c.getState().phase).toBe("visible")
    await h.tick(1); expect(h.c.getState().phase).toBe("idle")
  })
  it("a popup that becomes visible while the app is in the background starts paused", async () => {
    const h = await make(); h.c.setScreen("home"); await h.tick(SETTLE_MS); const { token } = h.c.getState(); h.c.ready(token)
    h.c.setAppActive(false)                                                   // backgrounded while presenting (nothing should run)
    h.c.shown(token); await h.tick(30e3)
    expect(h.c.getState().phase).toBe("visible")
  })
  it("navigation dismisses it and a stale timer cannot dismiss the next popup", async () => {
    const a = pop({ displayDurationSeconds: 5, targetScreens: ["home"], priority: 9 }, "a")
    const b = pop({ displayDurationSeconds: 60, targetScreens: ["news"], priority: 1 }, "b")
    const h = await make({ items: [a, b] }); await toVisible(h)
    await h.tick(2000); h.c.setScreen("news"); expect(h.c.getState().phase).toBe("idle")
    await h.tick(COOLDOWN_MS); await h.tick(SETTLE_MS)
    expect(h.c.getState().popup?.id).toBe("b"); const tb = h.c.getState().token; h.c.ready(tb); h.c.shown(tb)
    await h.tick(10e3); expect(h.c.getState()).toMatchObject({ phase: "visible" })   // a's old 5 s timer did not close b
    h.c.dismiss("user")
  })
  it("stale tokens are ignored by ready/shown", async () => {
    const h = await make(); h.c.setScreen("home"); await h.tick(SETTLE_MS); const { token } = h.c.getState()
    h.c.ready(token + 99); expect(h.c.getState().phase).toBe("preparing")
    h.c.ready(token); h.c.shown(token + 99); expect(h.c.getState().phase).toBe("presenting")
    h.c.shown(token); h.c.shown(token); expect(h.c.getState().phase).toBe("visible")
  })
  it("one at a time: nothing else is shown until the first closes, then a cooldown applies", async () => {
    const a = pop({ priority: 9 }, "a"), b = pop({ priority: 1 }, "b")
    const h = await make({ items: [a, b] }); await toVisible(h)
    expect(h.c.getState().popup.id).toBe("a")
    h.c.onConfig(); await h.tick(5000 - 1); expect(h.c.getState()).toMatchObject({ phase: "visible" })
    await h.tick(1); expect(h.c.getState().phase).toBe("idle")
    await h.tick(COOLDOWN_MS - 1000); expect(h.c.getState().phase).toBe("idle")  // cooldown after a visible popup
    await h.tick(2000); expect(h.c.getState()).toMatchObject({ phase: "preparing" }); expect(h.c.getState().popup.id).toBe("b")
  })
  it("the same campaign is not shown twice in one visit, even with 'visit' frequency", async () => {
    const h = await make({ items: [pop({ frequency: "visit" })] }); await toVisible(h); h.c.dismiss("user")
    await h.tick(COOLDOWN_MS + SETTLE_MS + 5000); expect(h.c.getState().phase).toBe("idle")
    h.c.setScreen("news"); h.c.setScreen("home"); await h.tick(SETTLE_MS + 1); expect(h.c.getState().phase).toBe("preparing")   // a new arrival
  })
  it("a refresh (new config) does not restart the timer of the popup on screen", async () => {
    const h = await make({ items: [pop({ displayDurationSeconds: 10 })] }); await toVisible(h)
    await h.tick(6000); h.c.onConfig(); h.c.onConfig()
    await h.tick(3999); expect(h.c.getState().phase).toBe("visible"); await h.tick(1); expect(h.c.getState().phase).toBe("idle")
  })
  it("a refresh does not bypass frequency", async () => {
    const h = await make({ items: [pop({ frequency: "daily" })] }); await toVisible(h); await flush(); h.c.dismiss("user")
    h.c.onConfig(); h.c.setScreen("news"); h.c.setScreen("home"); await h.tick(COOLDOWN_MS + SETTLE_MS + 10)
    expect(h.c.getState().phase).toBe("idle")
  })
  it("deactivated or expired while on screen: closed on the next config; a never-visible one is never shown", async () => {
    const h = await make({ items: [pop({ autoDismiss: false })] }); await toVisible(h)
    h.set([pop({ autoDismiss: false, isActive: false })]); h.c.onConfig(); expect(h.c.getState().phase).toBe("idle")
    h.set([pop({ endAt: Date.now() - 1 })]); h.c.setScreen("news"); h.c.setScreen("home"); await h.tick(COOLDOWN_MS + SETTLE_MS + 10); expect(h.c.getState().phase).toBe("idle")
  })
  it("becoming ineligible while preparing aborts without recording", async () => {
    const h = await make({ items: [pop({ frequency: "install" })] }); h.c.setScreen("home"); await h.tick(SETTLE_MS)
    const { token } = h.c.getState(); h.set([pop({ isActive: false })]); h.c.ready(token); await flush()
    expect(h.c.getState().phase).toBe("idle"); expect(h.freq.canShow(pop({ frequency: "install" }), "u")).toBe(true)
  })
  it("image failure: shows without the image when there is text; skips an image-only campaign", async () => {
    const text = await make({ items: [pop({ imageUrl: "https://x.test/a.png" })] }); text.c.setScreen("home"); await text.tick(SETTLE_MS)
    text.c.ready(text.c.getState().token, { imageOk: false }); expect(text.c.getState()).toMatchObject({ phase: "presenting", imageFailed: true })
    const img = await make({ items: [pop({ title: "", imageUrl: "https://x.test/a.png" })] }); img.c.setScreen("home"); await img.tick(SETTLE_MS)
    img.c.ready(img.c.getState().token, { imageOk: false }); expect(img.c.getState().phase).toBe("idle")
  })
  it("image timeout (6 s) falls back; an image that never loads cannot hold the queue", async () => {
    const h = await make({ items: [pop({ imageUrl: "https://x.test/a.png" })] }); h.c.setScreen("home"); await h.tick(SETTLE_MS)
    await h.tick(PREPARE_TIMEOUT_MS - 1); expect(h.c.getState().phase).toBe("preparing")
    await h.tick(1); expect(h.c.getState()).toMatchObject({ phase: "presenting", imageFailed: true })
  })
  it("a modal that never reports onShow is dropped and nothing is recorded", async () => {
    const h = await make({ items: [pop({ frequency: "install" })] }); h.c.setScreen("home"); await h.tick(SETTLE_MS); h.c.ready(h.c.getState().token)
    await h.tick(PRESENT_TIMEOUT_MS); expect(h.c.getState().phase).toBe("idle"); await flush()
    expect(h.freq.canShow(pop({ frequency: "install" }), "u")).toBe(true)
  })
  it("safe deferral: blockers (auth, forms, Malloya answering, sheets) hold popups and release them afterwards", async () => {
    const h = await make(); h.c.setBlocked(1); h.c.setScreen("home"); await h.tick(SETTLE_MS * 3)
    expect(h.c.getState().phase).toBe("idle")
    h.c.setBlocked(0); await h.tick(SETTLE_MS); expect(h.c.getState().phase).toBe("preparing")
    h.c.setBlocked(2); expect(h.c.getState().phase).toBe("idle")              // appeared mid-preparation: abandoned, not shown
  })
  it("a blocker appearing while visible does not tear the popup down; and the timer still stops cleanly", async () => {
    const h = await make({ items: [pop({ autoDismiss: false })] }); await toVisible(h); h.c.setBlocked(1)
    expect(h.c.getState().phase).toBe("visible"); h.c.dismiss("user"); h.c.setBlocked(0)
  })
  it("nothing shows on an unmapped screen or before the user's history has loaded", async () => {
    const h = await make(); h.c.setScreen(null); await h.tick(10e3); expect(h.c.getState().phase).toBe("idle")
    const slow = { load: () => new Promise(() => {}), canShow: () => true, recordShown: async () => {} }
    const g = createPopupController({ config: { getItems: () => [pop()] }, frequency: slow, now: () => Date.now() }); g.setUser("u"); g.setScreen("home")
    await vi.advanceTimersByTimeAsync(10e3); expect(g.getState().phase).toBe("idle")
  })
  it("destroy and sign-out leave no timers behind", async () => {
    const h = await make(); await toVisible(h); h.c.setScreen(null); h.c.dismiss("unmount"); h.c.destroy()
    expect(vi.getTimerCount()).toBe(0)
  })
  it("switching user closes what is showing and uses that person's history", async () => {
    const h = await make({ items: [pop({ frequency: "install", autoDismiss: false })] }); await toVisible(h); await flush()
    await h.c.setUser("other"); expect(h.c.getState().phase).toBe("idle")
    h.c.setScreen("news"); h.c.setScreen("home"); await h.tick(SETTLE_MS); expect(h.c.getState().phase).toBe("preparing")   // another person has not seen it
  })
})

describe("navigation focus", () => {
  it("finds the deepest focused route through nested navigators", () => {
    const state = { index: 1, routes: [{ name: "A" }, { name: "Main", state: { index: 0, routes: [{ name: "Tabs", state: { index: 2, routes: [{ name: "x" }, { name: "y" }, { name: "Restaurants" }] } }] } }] }
    expect(getFocusedRouteName(state)).toBe("Restaurants")
    expect(getFocusedRouteName(undefined)).toBeNull(); expect(getFocusedRouteName({})).toBeNull()
    expect(getFocusedRouteName({ routes: [{ name: "Home" }, { name: "News" }] })).toBe("News")
    expect(isPopupScreenId(screenIdForRoute(getFocusedRouteName(state)))).toBe(true)
  })
})
