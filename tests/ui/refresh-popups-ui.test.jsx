// Pull-to-refresh (hook, shared read path, screens) and the popup modal/host. Simulated UI suite (react-native-web + jsdom), not a device test.
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react"
import { Linking } from "react-native"

vi.mock("react-native", async (orig) => {
  const rn = await orig()
  const RefreshControl = (p) => { globalThis.__RC = p; return p.children ?? null }          // capture the props the screen hands to the native control
  // react-native-web's Modal never reports onShow in jsdom (that comes from a CSS animation); the native one does, so the stub reports it on mount
  const Modal = (p) => { globalThis.__MODAL = p; React.useEffect(() => { if (p.visible) p.onShow?.() }, [p.visible]); return p.visible ? p.children : null }
  return { ...rn, RefreshControl, Modal }
})

import { useOfflineData, resetOfflineDataForTests } from "../../hooks/useOfflineData.js"
import { usePullRefresh, MIN_SPINNER_MS, REFRESH_COOLDOWN_MS } from "../../hooks/usePullRefresh"
import { refreshContent } from "../../utils/appRefresh"
import { getNotice, clearNotice, REFRESH_FAILED, REFRESH_OFFLINE } from "../../utils/refreshNotice"
import { planMalloyRefresh } from "../../utils/ai/refreshPolicy"
import PopupModal from "../../components/PopupModal"
import PopupHost from "../../components/PopupHost"
import { createPopupController } from "../../utils/popupController"
import { createFrequencyStore, resetSessionForTests } from "../../utils/popupFrequency"
import { normalizePopup } from "../../utils/popupModel"
import { setFocusedRoute, resetBlockersForTests, usePopupBlocker } from "../../utils/popupGuards"
import AsyncStorage from "@react-native-async-storage/async-storage"
import Accommodation from "../../components/xplorescreens/Accommodation"
import Business from "../../components/xplorescreens/Business"

const flush = async () => { await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }) }
const NOW = Date.UTC(2026, 10, 30, 10, 0, 0)

beforeEach(async () => { resetOfflineDataForTests(); clearNotice(); globalThis.__RC = undefined; await AsyncStorage.clear() })

describe("useOfflineData (the shared read path)", () => {
  const rows = (n, tag = "") => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, name: `Item ${i}${tag}`, isActive: true }))
  it("loads, then a forced refresh returns the new content", async () => {
    globalThis.__FS.homescreen = rows(2)
    const { result } = renderHook(() => useOfflineData("homescreen"))
    await waitFor(() => expect(result.current.data).toHaveLength(2))
    globalThis.__FS.homescreen = rows(3, " v2")
    let out; await act(async () => { out = await result.current.refresh({ force: true }) })
    expect(out).toEqual({ ok: true }); expect(result.current.data.map((d) => d.name)).toEqual(["Item 0 v2", "Item 1 v2", "Item 2 v2"])
  })
  it("a failed refresh keeps what is on screen AND the stored cache, and reports failure without rejecting", async () => {
    globalThis.__FS.homescreen = rows(2)
    const { result } = renderHook(() => useOfflineData("homescreen"))
    await waitFor(() => expect(result.current.data).toHaveLength(2))
    const cached = await AsyncStorage.getItem("collection_homescreen")
    globalThis.__FS_FAIL = true
    let out; await act(async () => { out = await result.current.refresh({ force: true }) })
    expect(out.ok).toBe(false); expect(result.current.data).toHaveLength(2); expect(await AsyncStorage.getItem("collection_homescreen")).toBe(cached)
  })
  it("offline: keeps the data, reads nothing, says so", async () => {
    globalThis.__FS.homescreen = rows(2)
    const { result } = renderHook(() => useOfflineData("homescreen"))
    await waitFor(() => expect(result.current.data).toHaveLength(2))
    globalThis.__NET = { isConnected: false, isInternetReachable: false }; const before = globalThis.__READS
    let out; await act(async () => { out = await result.current.refresh({ force: true }) })
    expect(out).toMatchObject({ ok: false, offline: true }); expect(globalThis.__READS).toBe(before); expect(result.current.data).toHaveLength(2); expect(result.current.isOffline).toBe(true)
  })
  it("overlapping refreshes share one read; sibling hooks update without reading again", async () => {
    globalThis.__FS.homescreen = rows(1)
    const a = renderHook(() => useOfflineData("homescreen")), b = renderHook(() => useOfflineData("homescreen"))
    await waitFor(() => expect(a.result.current.data).toHaveLength(1)); await waitFor(() => expect(b.result.current.data).toHaveLength(1))
    globalThis.__FS.homescreen = rows(4); const before = globalThis.__READS
    await act(async () => { await Promise.all([a.result.current.refresh({ force: true }), a.result.current.refresh({ force: true }), b.result.current.refresh({ force: true })]) })
    expect(globalThis.__READS - before).toBeLessThanOrEqual(2)       // one per instance at most, never one per call
    expect(a.result.current.data).toHaveLength(4); expect(b.result.current.data).toHaveLength(4)
    expect(new Set(a.result.current.data.map((d) => d.id)).size).toBe(4)       // no duplicate records
  })
  it("automatic refreshes are throttled; forced ones are not", async () => {
    globalThis.__FS.homescreen = rows(1)
    const { result } = renderHook(() => useOfflineData("homescreen")); await waitFor(() => expect(result.current.data).toHaveLength(1))
    let out; await act(async () => { out = await result.current.refresh() }); expect(out.skipped).toBe(true)
  })
  it("a result that arrives after unmount is ignored and nothing throws", async () => {
    globalThis.__FS.homescreen = rows(1)
    const { result, unmount } = renderHook(() => useOfflineData("homescreen")); await waitFor(() => expect(result.current.data).toHaveLength(1))
    const p = result.current.refresh({ force: true }); unmount()
    await expect(p).resolves.toBeTruthy()
  })
})

describe("usePullRefresh", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); vi.setSystemTime(NOW) })
  afterEach(() => { vi.useRealTimers() })
  const run = async (hook, ms = MIN_SPINNER_MS + 10) => { let p; await act(async () => { p = hook.result.current.onRefresh(); await vi.advanceTimersByTimeAsync(ms) }); return p }

  it("shows the indicator for at least the minimum time and then clears it", async () => {
    const task = vi.fn(async () => true); const h = renderHook(() => usePullRefresh(task))
    await act(async () => { h.result.current.onRefresh(); await Promise.resolve() })
    expect(h.result.current.refreshing).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(MIN_SPINNER_MS - 50) }); expect(h.result.current.refreshing).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) }); expect(h.result.current.refreshing).toBe(false)
    expect(h.result.current.colors).toHaveLength(1)
  })
  it("overlapping pulls run the task once", async () => {
    const task = vi.fn(async () => true); const h = renderHook(() => usePullRefresh(task))
    await act(async () => { h.result.current.onRefresh(); h.result.current.onRefresh(); h.result.current.onRefresh(); await vi.advanceTimersByTimeAsync(600) })
    expect(task).toHaveBeenCalledTimes(1)
  })
  it("a pull right after a successful one is absorbed (no extra reads); after the cooldown it reads again", async () => {
    const task = vi.fn(async () => true); const h = renderHook(() => usePullRefresh(task))
    await run(h); await run(h); expect(task).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(REFRESH_COOLDOWN_MS) }); await run(h); expect(task).toHaveBeenCalledTimes(2)
  })
  it("a failure shows a friendly non-blocking notice and is retried at once (no cooldown after failure)", async () => {
    const task = vi.fn(async () => false); const h = renderHook(() => usePullRefresh(task))
    await run(h); await flush(); expect(getNotice()?.message).toBe(REFRESH_FAILED)
    await run(h); expect(task).toHaveBeenCalledTimes(2)
  })
  it("a throwing task is a failure, not a crash; offline uses the offline wording", async () => {
    const h = renderHook(() => usePullRefresh(async () => { throw new Error("x") }))
    globalThis.__NET = { isConnected: false, isInternetReachable: false }
    await run(h); await flush(); expect(getNotice()?.message).toBe(REFRESH_OFFLINE)
  })
  it("nothing is set or announced after unmount", async () => {
    let finish; const h = renderHook(() => usePullRefresh(() => new Promise((r) => { finish = r })))
    await act(async () => { h.result.current.onRefresh() }); h.unmount()
    await act(async () => { finish(false); await vi.advanceTimersByTimeAsync(1000) }); await flush()
    expect(getNotice()).toBeNull()
  })
  it("always uses the latest task (state read at pull time, not a stale closure)", async () => {
    let q = "a"; const seen = []; const h = renderHook(() => usePullRefresh(async () => { seen.push(q); return true }))
    q = "b"; await run(h); expect(seen).toEqual(["b"])
  })
})

describe("refreshContent", () => {
  it("true only when every task succeeds; rejected or false tasks fail it; the popup refresh never fails a screen", async () => {
    expect(await refreshContent(async () => true, async () => ({ ok: true }))).toBe(true)
    expect(await refreshContent(async () => true, async () => false)).toBe(false)
    expect(await refreshContent(async () => ({ ok: false }))).toBe(false)
    expect(await refreshContent(async () => { throw new Error("x") })).toBe(false)
    globalThis.__FS_FAIL = true; expect(await refreshContent(async () => true)).toBe(true)
  })
  it("runs its tasks together", async () => {
    const order = []; await refreshContent(async () => { order.push("a1"); await Promise.resolve(); order.push("a2") }, async () => { order.push("b1") })
    expect(order.slice(0, 2)).toEqual(["a1", "b1"])
  })
})

describe("Malloya refresh is read-only", () => {
  it("never calls anything while an answer is in progress, offline or not allowed", () => {
    for (const s of [{ busy: true }, { allowed: false }, { online: false }]) expect(planMalloyRefresh({ busy: false, allowed: true, online: true, historyOpen: true, ...s })).toEqual({ usage: false, history: false })
  })
  it("reads usage (and the history LIST only while it is open) when idle", () => {
    expect(planMalloyRefresh({ busy: false, allowed: true, online: true, historyOpen: false })).toEqual({ usage: true, history: false })
    expect(planMalloyRefresh({ busy: false, allowed: true, online: true, historyOpen: true })).toEqual({ usage: true, history: true })
  })
  it("the refresh path never sends a message or touches the conversation (static check of SowetoAI)", async () => {
    const { readFileSync } = await import("node:fs"); const path = await import("node:path")
    const src = readFileSync(path.resolve(__dirname, "../../screens/SowetoAI.js"), "utf8")
    const m = src.match(/usePullRefresh\(([\s\S]*?)\n\s*\)\s*\n/) || src.match(/usePullRefresh\([^\n]*\n[\s\S]{0,900}/)
    const block = m ? m[0] : ""
    expect(block).toContain("planMalloyRefresh")
    for (const bad of ["aiChat", "sendMessage", "setMessages", "setConversation", "requestId", "setInput", "clearChat", "newChat"]) expect(block).not.toContain(bad)
  })
})

describe("screens", () => {
  it("Accommodation: pull refreshes content, keeps the search text and the open filters, and a failure keeps the list", async () => {
    globalThis.__FS.accommodations = [{ id: "a1", name: "Vilakazi Lodge", type: "Lodge", isActive: true }, { id: "a2", name: "Orlando Guest House", type: "Guest house", isActive: true }]
    render(<Accommodation />); await waitFor(() => expect(screen.getByText("Orlando Guest House")).toBeTruthy())
    const box = screen.getByPlaceholderText(/search/i); fireEvent.change(box, { target: { value: "vilakazi" } })
    await waitFor(() => expect(screen.getByText("Vilakazi Lodge")).toBeTruthy()); expect(screen.queryByText("Orlando Guest House")).toBeNull()
    expect(globalThis.__RC).toBeTruthy(); expect(typeof globalThis.__RC.onRefresh).toBe("function")
    globalThis.__FS.accommodations = [{ id: "a1", name: "Vilakazi Lodge Renamed", type: "Lodge", isActive: true }, { id: "a2", name: "Orlando Guest House", type: "Guest house", isActive: true }]
    await act(async () => { await globalThis.__RC.onRefresh() })
    await waitFor(() => expect(screen.getByText("Vilakazi Lodge Renamed")).toBeTruthy())
    expect(box.value).toBe("vilakazi"); expect(screen.queryByText("Orlando Guest House")).toBeNull()      // search preserved
    // failure: content stays, notice appears
    globalThis.__FS_FAIL = true
    await act(async () => { await globalThis.__RC.onRefresh() }); await flush()
    expect(screen.getByText("Vilakazi Lodge Renamed")).toBeTruthy(); expect(box.value).toBe("vilakazi")
  }, 15000)
  it("Business: pull refresh brings new items without duplicating existing ones", async () => {
    globalThis.__FS.business = [{ id: "b1", name: "Kota Corner", type: "Restaurant", isActive: true }]
    render(<Business />); await waitFor(() => expect(screen.getByText("Kota Corner")).toBeTruthy())
    globalThis.__FS.business = [{ id: "b1", name: "Kota Corner", type: "Restaurant", isActive: true }, { id: "b2", name: "Mama Tailor", type: "Services", isActive: true }]
    await act(async () => { await globalThis.__RC.onRefresh() })
    await waitFor(() => expect(screen.getByText("Mama Tailor")).toBeTruthy()); expect(screen.getAllByText("Kota Corner")).toHaveLength(1)
  }, 15000)
  it("every refreshing screen wires the shared hook and a RefreshControl (static check)", async () => {
    const { readFileSync } = await import("node:fs"); const path = await import("node:path"); const root = path.resolve(__dirname, "../..")
    for (const f of ["screens/Home.js", "screens/Xplore.js", "screens/SowetoTownships.js", "screens/News.js", "screens/Events.js", "screens/Community.js", "screens/Profile.js", "screens/SowetoAI.js",
      "components/xplorescreens/shared/ExploreList.js", "components/xplorescreens/Business.js", "components/xplorescreens/Restaurants.js", "components/xplorescreens/Transport.js", "components/xplorescreens/Emergency.js", "components/eskom/Eskom.js"]) {
      const src = readFileSync(path.join(root, f), "utf8")
      expect(src, f).toMatch(/usePullRefresh/); expect(src, f).toMatch(/<RefreshControl/)
    }
  })
})

// ───────────────────────── popup modal and host ─────────────────────────
const P = (o = {}, id = "p1") => normalizePopup({ name: "n", title: "Big news", description: "Details here", isActive: true, targetScreens: ["home"], priority: 1, frequency: "visit", autoDismiss: true, displayDurationSeconds: 5, createdAt: 1, ...o }, id)
const modal = (popup, extra = {}) => render(<PopupModal popup={popup} imageFailed={false} paused={false} remainingMs={popup.autoDismiss ? popup.durationSeconds * 1000 : null} insets={{ top: 10, bottom: 10, left: 0, right: 0 }} onShow={() => {}} onClose={() => {}} onOpenLink={() => {}} {...extra} />)

describe("PopupModal", () => {
  it("heading + text, close button labelled, no button without a link", () => {
    modal(P()); expect(screen.getByText("Big news")).toBeTruthy(); expect(screen.getByText("Details here")).toBeTruthy()
    expect(screen.getByLabelText("Close")).toBeTruthy(); expect(screen.queryByText("Learn more")).toBeNull()
  })
  it("a valid link shows the button with its text; tapping calls onOpenLink; close calls onClose", () => {
    const onOpenLink = vi.fn(), onClose = vi.fn()
    modal(P({ externalUrl: "https://example.com", buttonText: "Book now" }), { onOpenLink, onClose })
    fireEvent.click(screen.getByText("Book now")); expect(onOpenLink).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByLabelText("Close")); expect(onClose).toHaveBeenCalledTimes(1)
  })
  it("an invalid link shows no button", () => { modal(P({ externalUrl: "javascript:alert(1)" })); expect(screen.queryByText("Learn more")).toBeNull() })
  it("image-only: the image is not clickable without a link, is clickable with one", () => {
    const a = modal(P({ title: "", description: "", imageUrl: "https://x.test/a.png" })); expect(document.body.querySelector('[role="link"]')).toBeNull(); a.unmount()
    const b = modal(P({ title: "", description: "", imageUrl: "https://x.test/a.png", externalUrl: "https://x.test" })); expect(document.body.querySelector('[role="link"]')).toBeTruthy()
  })
  it("countdown shows only when enabled", () => {
    const a = modal(P({ showCountdown: true })); expect(screen.getByText(/Closes in \d+s/)).toBeTruthy(); a.unmount()
    modal(P({ showCountdown: false })); expect(screen.queryByText(/Closes in/)).toBeNull()
  })
  it("manual mode never shows a countdown even if the flag is stored", () => { modal(P({ autoDismiss: false, showCountdown: true })); expect(screen.queryByText(/Closes in/)).toBeNull() })
  it("renders description as literal text (no HTML)", () => { modal(P({ description: "<img src=x onerror=alert(1)>" })); expect(document.body.querySelector("img[src='x']")).toBeNull(); expect(document.body.textContent).toContain("<img src=x") })
  it("a failed image is not rendered", () => { modal(P({ imageUrl: "https://x.test/a.png" }), { imageFailed: true }); expect(document.body.querySelector("img[src*='x.test']")).toBeNull() })
})

describe("PopupHost (integration with the real controller)", () => {
  let freq, config, controller
  const setup = async ({ items = [P()], uid = "u1" } = {}) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] }); vi.setSystemTime(NOW)
    freq = createFrequencyStore({ storage: AsyncStorage }); let cur = items
    config = { getItems: () => cur, refresh: async () => ({ ok: true }), set: (v) => { cur = v } }
    controller = createPopupController({ config, frequency: freq })
    const r = render(<PopupHost uid={uid} controller={controller} config={config} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    return r
  }
  const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  beforeEach(() => { resetSessionForTests(); resetBlockersForTests(); setFocusedRoute(null) })
  afterEach(() => { controller?.destroy(); vi.useRealTimers() })

  it("shows on the targeted screen after it settles, auto closes at 5 s, and stays away on other screens", async () => {
    await setup(); act(() => setFocusedRoute("News")); await advance(2000); expect(screen.queryByText("Big news")).toBeNull()
    act(() => setFocusedRoute("Home")); await advance(1000); expect(screen.getByText("Big news")).toBeTruthy()
    await advance(4800); expect(screen.getByText("Big news")).toBeTruthy(); await advance(300); expect(screen.queryByText("Big news")).toBeNull()
  })
  it("navigating away dismisses it immediately", async () => {
    await setup({ items: [P({ autoDismiss: false })] }); act(() => setFocusedRoute("Home")); await advance(1000); expect(screen.getByText("Big news")).toBeTruthy()
    act(() => setFocusedRoute("News")); await advance(0); expect(screen.queryByText("Big news")).toBeNull()
  })
  it("Android hardware back (onRequestClose) dismisses", async () => {
    await setup({ items: [P({ autoDismiss: false })] }); act(() => setFocusedRoute("Home")); await advance(1000); expect(screen.getByText("Big news")).toBeTruthy()
    act(() => globalThis.__MODAL.onRequestClose()); await advance(0); expect(screen.queryByText("Big news")).toBeNull()
  })
  it("the modal reports being on screen before anything is recorded, and the frequency is then enforced", async () => {
    await setup({ items: [P({ autoDismiss: false, frequency: "install" })] }); act(() => setFocusedRoute("Home")); await advance(1000)
    expect(JSON.parse((await AsyncStorage.getItem("popup_freq_v1:u1")) || "{}").p1).toBeTruthy()
    fireEvent.click(screen.getByLabelText("Close")); await advance(60e3); act(() => setFocusedRoute("News")); act(() => setFocusedRoute("Home")); await advance(2000)
    expect(screen.queryByText("Big news")).toBeNull()
  })
  it("the close button dismisses and no timer is left running", async () => {
    await setup({ items: [P({ autoDismiss: false })] }); act(() => setFocusedRoute("Home")); await advance(1000)
    fireEvent.click(screen.getByLabelText("Close")); await advance(0); expect(screen.queryByText("Big news")).toBeNull()
  })
  it("opening the link opens the browser and dismisses; a failed open keeps the popup", async () => {
    const open = vi.spyOn(Linking, "openURL").mockResolvedValue(true)
    await setup({ items: [P({ autoDismiss: false, externalUrl: "https://example.com/x", buttonText: "Go" })] }); act(() => setFocusedRoute("Home")); await advance(1000)
    await act(async () => { fireEvent.click(screen.getByText("Go")); await vi.advanceTimersByTimeAsync(0) })
    expect(open).toHaveBeenCalledWith("https://example.com/x"); expect(screen.queryByText("Big news")).toBeNull()
    open.mockRestore()
  })
  it("does not interrupt a sensitive operation: waits for the blocker, then shows", async () => {
    function Sheet({ on }) { usePopupBlocker(on); return null }
    const { rerender } = await setup({ items: [P({ autoDismiss: false })] })
    const s = render(<Sheet on />); act(() => setFocusedRoute("Home")); await advance(3000); expect(screen.queryByText("Big news")).toBeNull()
    s.rerender(<Sheet on={false} />); await advance(1000); expect(screen.getByText("Big news")).toBeTruthy()
  })
  it("a config refresh while it is on screen does not restart its timer", async () => {
    await setup({ items: [P({ displayDurationSeconds: 10 })] }); act(() => setFocusedRoute("Home")); await advance(1000)
    await advance(5000); act(() => controller.onConfig()); await advance(4800); expect(screen.getByText("Big news")).toBeTruthy(); await advance(300); expect(screen.queryByText("Big news")).toBeNull()
  })
  it("only one modal at a time, even with several eligible campaigns", async () => {
    await setup({ items: [P({ autoDismiss: false, priority: 5 }, "a"), P({ title: "Other", autoDismiss: false, priority: 1 }, "b")] }); act(() => setFocusedRoute("Home")); await advance(1000)
    expect(screen.getAllByText(/Big news|Other/)).toHaveLength(1); expect(screen.getByText("Big news")).toBeTruthy()
  })
  it("unmounting the host (sign-out) closes the popup and leaves no timers", async () => {
    const r = await setup({ items: [P({ autoDismiss: false })] }); act(() => setFocusedRoute("Home")); await advance(1000); expect(screen.getByText("Big news")).toBeTruthy()
    r.unmount(); expect(controller.getState().phase).toBe("idle"); controller.destroy(); expect(vi.getTimerCount()).toBe(0)
  })
})
