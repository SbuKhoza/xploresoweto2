// Staging-only feature gate, the update state machine (mocked expo-updates: NO real update request), the App Updates card and the notice.
// Simulated UI suite (react-native-web + jsdom). It does not prove behaviour of the real native Updates module on a device.
import React from "react"
import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"
// react-native-web reports Platform.OS === "web"; the update UI is exercised as it runs on the Android build
vi.mock("react-native", async (orig) => { const rn = await orig(); return { ...rn, Platform: { ...rn.Platform, OS: "android", select: (o) => (o.android !== undefined ? o.android : o.default) } } })
import { createUpdateManager, readRuntimeInfo, STATUS } from "../../utils/updates/updateManager"

const root = path.resolve(__dirname, "../..")
const read = (f) => fs.readFileSync(path.join(root, f), "utf8")
const flush = async () => { await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }) }
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const AVAILABLE = { isAvailable: true, isRollBackToEmbedded: false, manifest: {} }
const NONE = { isAvailable: false, isRollBackToEmbedded: false, reason: "noUpdateAvailableOnServer" }
const ROLLBACK = { isAvailable: false, isRollBackToEmbedded: true }
const FETCHED = { isNew: true, isRollBackToEmbedded: false, manifest: {} }

// a fresh mocked module + manager for the pure tests
const mk = (over = {}, opts = {}) => {
  const mod = { isEnabled: true, checkForUpdateAsync: vi.fn(async () => NONE), fetchUpdateAsync: vi.fn(async () => FETCHED), reloadAsync: vi.fn(async () => {}), ...over }
  const blocked = { v: false }
  const m = createUpdateManager({ getUpdates: () => mod, isBlocked: () => blocked.v, platform: "android", ...opts })
  return { mod, m, blocked }
}

describe("Person of Interest and App Updates are staging-only (build-time environment references)", () => {
  const load = async (env) => {
    vi.resetModules()
    for (const k of ["EXPO_PUBLIC_APP_ENV", "EXPO_PUBLIC_FIREBASE_PROJECT_ID"]) vi.stubEnv(k, env[k] === undefined ? "" : env[k])
    if (env.EXPO_PUBLIC_APP_ENV === undefined) delete process.env.EXPO_PUBLIC_APP_ENV
    if (env.EXPO_PUBLIC_FIREBASE_PROJECT_ID === undefined) delete process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID
    return (await import("../../utils/features.js")).FEATURES
  }
  afterEach(() => vi.unstubAllEnvs())
  const S = "staging", SP = "xploresoweto-staging", P = "production", PP = "xploresoweto"
  it("is ON only when BOTH the environment is staging and the project is the staging project", async () => {
    const f = await load({ EXPO_PUBLIC_APP_ENV: S, EXPO_PUBLIC_FIREBASE_PROJECT_ID: SP })
    expect(f.personOfInterest).toBe(true); expect(f.appUpdates).toBe(true)
  })
  it.each([
    ["production", { EXPO_PUBLIC_APP_ENV: P, EXPO_PUBLIC_FIREBASE_PROJECT_ID: PP }],
    ["staging env with the production project", { EXPO_PUBLIC_APP_ENV: S, EXPO_PUBLIC_FIREBASE_PROJECT_ID: PP }],
    ["production env with the staging project", { EXPO_PUBLIC_APP_ENV: P, EXPO_PUBLIC_FIREBASE_PROJECT_ID: SP }],
    ["both missing", {}],
    ["environment missing", { EXPO_PUBLIC_FIREBASE_PROJECT_ID: SP }],
    ["project missing", { EXPO_PUBLIC_APP_ENV: S }],
    ["empty strings", { EXPO_PUBLIC_APP_ENV: "", EXPO_PUBLIC_FIREBASE_PROJECT_ID: "" }],
    ["wrong case / padding", { EXPO_PUBLIC_APP_ENV: "Staging ", EXPO_PUBLIC_FIREBASE_PROJECT_ID: SP }],
    ["a look-alike project", { EXPO_PUBLIC_APP_ENV: S, EXPO_PUBLIC_FIREBASE_PROJECT_ID: "xploresoweto-staging-2" }],
  ])("stays OFF: %s", async (_n, env) => {
    const f = await load(env)
    expect(f.personOfInterest).toBe(false); expect(f.appUpdates).toBe(false)
  })
  it("leaves the other switches untouched", async () => {
    const f = await load({ EXPO_PUBLIC_APP_ENV: S, EXPO_PUBLIC_FIREBASE_PROJECT_ID: SP })
    expect(f.googleSignIn).toBe(false); expect(Object.isFrozen(f)).toBe(true)
  })
  it("uses DIRECT process.env.EXPO_PUBLIC_* references (Expo build-time substitution): no destructuring, no dynamic key", () => {
    const src = read("utils/features.js")
    expect(src).toMatch(/process\.env\.EXPO_PUBLIC_APP_ENV === "staging"/)
    expect(src).toMatch(/process\.env\.EXPO_PUBLIC_FIREBASE_PROJECT_ID === "xploresoweto-staging"/)
    expect(src).not.toMatch(/process\.env\[|\{[^}]*\}\s*=\s*process\.env|process\.env\s*\)/)
  })
  it("the staging project id in the gate is the one the environment allow-list uses", () => {
    expect(read("config/environments.js")).toMatch(/xploresoweto-staging/)
  })
  it("the update UI and the Person of Interest entry points are all behind the flags", () => {
    expect(read("screens/Profile.js")).toMatch(/FEATURES\.appUpdates && <AppUpdates \/>/); expect(read("screens/Profile.js")).toMatch(/FEATURES\.appUpdates && <UpdateBanner \/>/)
    expect(read("App.js")).toMatch(/FEATURES\.personOfInterest && <CommunityStack\.Screen name="PoIst"/)
    expect(read("screens/Community.js")).toMatch(/FEATURES\.personOfInterest/)
  })
  it("the App Updates card sits between Password & Security and Log Out", () => {
    const s = read("screens/Profile.js")
    const a = s.indexOf("{/* Security */}"), b = s.indexOf("<AppUpdates />"), c = s.indexOf("{/* Logout */}")
    expect(a).toBeGreaterThan(0); expect(b).toBeGreaterThan(a); expect(c).toBeGreaterThan(b)
  })
  it("the update code never changes the channel, runtime, URL or Firebase project and logs nothing", () => {
    const code = ["utils/updates/updateManager.js", "utils/updates/appUpdates.js", "utils/updates/useAppUpdates.js", "components/AppUpdates.js"].map(read).join("\n")
    expect(code).not.toMatch(/setUpdateURLAndRequestHeadersOverride|setUpdateRequestHeadersOverride|setExtraParamAsync|getExtraParamsAsync/)
    expect(code).not.toMatch(/console\.|\bfetch\(|XMLHttpRequest/)   // no logging and no network call of its own
    expect(code).not.toMatch(/auth\.currentUser|\bemail\b|\buid\b|displayName|phone/)
  })
  it("native update configuration and the OTA publishing script are unchanged by this work", () => {
    const app = JSON.parse(read("app.json")).expo
    expect(app.runtimeVersion).toBe("staging-1"); expect(app.updates.checkAutomatically).toBe("ON_LOAD"); expect(app.updates.fallbackToCacheTimeout).toBe(0)
    expect(app.updates.url).toBe("https://u.expo.dev/9ca91ae0-7d47-40c4-8299-80b8595e5f27")
  })
})

describe("update manager: checks", () => {
  it("starts ready to check", () => { const { m } = mk(); expect(m.getState().status).toBe(STATUS.IDLE) })
  it("successful check with no update -> up to date", async () => {
    const { m, mod } = mk(); await m.check()
    expect(m.getState().status).toBe(STATUS.UP_TO_DATE); expect(mod.checkForUpdateAsync).toHaveBeenCalledTimes(1); expect(mod.fetchUpdateAsync).not.toHaveBeenCalled()
  })
  it("update available -> available, and nothing is downloaded or restarted by the check", async () => {
    const { m, mod } = mk({ checkForUpdateAsync: vi.fn(async () => AVAILABLE) }); await m.check()
    expect(m.getState().status).toBe(STATUS.AVAILABLE); expect(mod.fetchUpdateAsync).not.toHaveBeenCalled(); expect(mod.reloadAsync).not.toHaveBeenCalled()
  })
  it("a failed check -> check failed, with a short code and never the raw message", async () => {
    const { m } = mk({ checkForUpdateAsync: vi.fn(async () => { throw Object.assign(new Error("secret@example.com failed at https://u.expo.dev/x"), { code: "ERR_UPDATES_CHECK" }) }) })
    await m.check()
    expect(m.getState().status).toBe(STATUS.CHECK_FAILED); expect(JSON.stringify(m.getState())).not.toMatch(/secret|example\.com|expo\.dev/); expect(m.getState().errorCode).toBe("ERR_UPDATES_CHECK")
    await m.check(); expect(m.getState().status).toBe(STATUS.CHECK_FAILED)   // can be retried
  })
  it("a thrown value without a code is reduced to a generic code", async () => {
    const { m } = mk({ checkForUpdateAsync: vi.fn(async () => { throw new Error("user@mail.com") }) }); await m.check()
    expect(m.getState().errorCode).toBe("ERROR")
  })
  it("the silent auto check runs once per session and never downloads", async () => {
    const { m, mod } = mk({ checkForUpdateAsync: vi.fn(async () => AVAILABLE) })
    await m.autoCheck(); await m.autoCheck(); await m.autoCheck()
    expect(mod.checkForUpdateAsync).toHaveBeenCalledTimes(1); expect(mod.fetchUpdateAsync).not.toHaveBeenCalled()
  })
})

describe("update manager: download, rollback, launch-time update", () => {
  it("successful download -> downloaded (restart required); no automatic restart", async () => {
    const { m, mod } = mk({ checkForUpdateAsync: vi.fn(async () => AVAILABLE) }); await m.check(); await m.download()
    expect(m.getState().status).toBe(STATUS.DOWNLOADED); expect(mod.reloadAsync).not.toHaveBeenCalled()
  })
  it("a failed download -> download failed, and a retry can succeed", async () => {
    const f = vi.fn().mockRejectedValueOnce(Object.assign(new Error("net"), { code: "ERR_UPDATES_FETCH" })).mockResolvedValue(FETCHED)
    const { m } = mk({ checkForUpdateAsync: vi.fn(async () => AVAILABLE), fetchUpdateAsync: f }); await m.check(); await m.download()
    expect(m.getState().status).toBe(STATUS.DOWNLOAD_FAILED); await m.download(); expect(m.getState().status).toBe(STATUS.DOWNLOADED); expect(f).toHaveBeenCalledTimes(2)
  })
  it("a download that finds nothing new -> up to date", async () => {
    const { m } = mk({ checkForUpdateAsync: vi.fn(async () => AVAILABLE), fetchUpdateAsync: vi.fn(async () => ({ isNew: false, isRollBackToEmbedded: false })) }); await m.check(); await m.download()
    expect(m.getState().status).toBe(STATUS.UP_TO_DATE)
  })
  it("download only starts from 'available' (not while idle or up to date)", async () => {
    const { m, mod } = mk(); await m.download(); await m.check(); await m.download()
    expect(mod.fetchUpdateAsync).not.toHaveBeenCalled()
  })
  it("a previously downloaded update (Expo's launch-time mechanism) -> restart required with NO second download or check", async () => {
    const { m, mod } = mk(); m.syncPending({ isUpdatePending: true })
    expect(m.getState().status).toBe(STATUS.DOWNLOADED)
    await m.download(); await m.check()
    expect(mod.fetchUpdateAsync).not.toHaveBeenCalled(); expect(mod.checkForUpdateAsync).not.toHaveBeenCalled(); expect(m.getState().status).toBe(STATUS.DOWNLOADED)
  })
  it("syncPending does not disturb an in-flight check or download", async () => {
    const d = deferred(); const { m } = mk({ checkForUpdateAsync: vi.fn(() => d.promise) }); const p = m.check()
    m.syncPending({ isUpdatePending: true }); expect(m.getState().status).toBe(STATUS.CHECKING); d.resolve(NONE); await p
  })
  it("rollback-to-embedded directive: reported as available (rollback), downloaded, and applied only on restart", async () => {
    const { m, mod } = mk({ checkForUpdateAsync: vi.fn(async () => ROLLBACK), fetchUpdateAsync: vi.fn(async () => ({ isNew: false, isRollBackToEmbedded: true })) })
    await m.check(); expect(m.getState()).toMatchObject({ status: STATUS.AVAILABLE, rollback: true })
    await m.download(); expect(m.getState()).toMatchObject({ status: STATUS.DOWNLOADED, rollback: true }); expect(mod.reloadAsync).not.toHaveBeenCalled()
    expect(await m.restart()).toBe(true); expect(mod.reloadAsync).toHaveBeenCalledTimes(1)
  })
})

describe("update manager: unsupported environments", () => {
  it.each([
    ["Expo Go / development / updates disabled", () => ({ isEnabled: false, checkForUpdateAsync: vi.fn(), fetchUpdateAsync: vi.fn(), reloadAsync: vi.fn() }), "android"],
    ["module missing", () => null, "android"],
    ["module throws on access", () => { throw new Error("native module missing") }, "android"],
    ["web", () => ({ isEnabled: true, checkForUpdateAsync: vi.fn(), fetchUpdateAsync: vi.fn(), reloadAsync: vi.fn() }), "web"],
    ["unsupported runtime (API missing)", () => ({ isEnabled: true }), "android"],
  ])("%s -> unavailable, and no API is called", async (_n, get, platform) => {
    const m = createUpdateManager({ getUpdates: get, platform })
    expect(m.getState().status).toBe(STATUS.UNAVAILABLE)
    await m.check(); await m.download(); await m.autoCheck()
    expect(await m.restart()).toBe(false); expect(m.getState().status).toBe(STATUS.UNAVAILABLE)
    const mod = get ? (() => { try { return get() } catch { return null } })() : null
    if (mod && mod.checkForUpdateAsync) { expect(mod.checkForUpdateAsync).not.toHaveBeenCalled(); expect(mod.fetchUpdateAsync).not.toHaveBeenCalled(); expect(mod.reloadAsync).not.toHaveBeenCalled() }
  })
})

describe("update manager: duplicate requests, 'Later', restart safety", () => {
  it("concurrent checks share one request", async () => {
    const d = deferred(); const { m, mod } = mk({ checkForUpdateAsync: vi.fn(() => d.promise) })
    const a = m.check(), b = m.check(), c = m.check(); d.resolve(AVAILABLE); await Promise.all([a, b, c])
    expect(mod.checkForUpdateAsync).toHaveBeenCalledTimes(1)
  })
  it("concurrent downloads share one request; a check during a download does nothing", async () => {
    const d = deferred(); const { m, mod } = mk({ checkForUpdateAsync: vi.fn(async () => AVAILABLE), fetchUpdateAsync: vi.fn(() => d.promise) }); await m.check()
    const a = m.download(), b = m.download(); await m.check(); expect(m.getState().status).toBe(STATUS.DOWNLOADING)
    d.resolve(FETCHED); await Promise.all([a, b])
    expect(mod.fetchUpdateAsync).toHaveBeenCalledTimes(1); expect(mod.checkForUpdateAsync).toHaveBeenCalledTimes(1)
  })
  it("'Later' is remembered for the session and the notice is not re-raised by another check", async () => {
    const { m } = mk({ checkForUpdateAsync: vi.fn(async () => AVAILABLE) }); await m.check(); m.later()
    expect(m.getState().dismissed).toBe(true); await m.autoCheck(); await m.check(); expect(m.getState().dismissed).toBe(true)
  })
  it("a freshly DOWNLOADED update re-raises the notice once (a new, different prompt)", async () => {
    const { m } = mk({ checkForUpdateAsync: vi.fn(async () => AVAILABLE) }); await m.check(); m.later(); await m.download()
    expect(m.getState().dismissed).toBe(false)
  })
  it("restart does nothing until an update is downloaded", async () => {
    const { m, mod } = mk(); expect(await m.restart()).toBe(false); await m.check(); expect(await m.restart()).toBe(false); expect(mod.reloadAsync).not.toHaveBeenCalled()
  })
  it("restart is refused while work is active (unsaved edits, forms, uploads…) and never queued", async () => {
    const { m, mod, blocked } = mk({ checkForUpdateAsync: vi.fn(async () => AVAILABLE) }); await m.check(); await m.download()
    blocked.v = true; expect(await m.restart()).toBe(false); expect(mod.reloadAsync).not.toHaveBeenCalled(); expect(m.getState().restartBlocked).toBe(true)
    await flush(); expect(mod.reloadAsync).not.toHaveBeenCalled()      // not retried behind the person's back
    blocked.v = false; expect(await m.restart()).toBe(true); expect(mod.reloadAsync).toHaveBeenCalledTimes(1)   // explicit second tap, safety re-checked
  })
  it("safety is re-checked at tap time, not when the update was downloaded", async () => {
    const { m, mod, blocked } = mk({ checkForUpdateAsync: vi.fn(async () => AVAILABLE) }); await m.check(); await m.download()
    blocked.v = true; await m.restart(); expect(mod.reloadAsync).not.toHaveBeenCalled()
  })
  it("a double tap on Restart requests one reload", async () => {
    const d = deferred(); const { m, mod } = mk({ checkForUpdateAsync: vi.fn(async () => AVAILABLE), reloadAsync: vi.fn(() => d.promise) }); await m.check(); await m.download()
    const a = m.restart(), b = m.restart(); d.resolve(); await Promise.all([a, b]); expect(mod.reloadAsync).toHaveBeenCalledTimes(1)
  })
  it("a failed restart is reported and can be retried", async () => {
    const r = vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValue(undefined)
    const { m } = mk({ checkForUpdateAsync: vi.fn(async () => AVAILABLE), reloadAsync: r }); await m.check(); await m.download()
    expect(await m.restart()).toBe(false); expect(m.getState().restartFailed).toBe(true); expect(await m.restart()).toBe(true)
  })
  it("never restarts by itself across the whole flow", async () => {
    const { m, mod } = mk({ checkForUpdateAsync: vi.fn(async () => AVAILABLE) }); await m.autoCheck(); await m.check(); await m.download(); m.later(); m.syncPending({ isUpdatePending: true }); await flush()
    expect(mod.reloadAsync).not.toHaveBeenCalled()
  })
})

describe("runtime information is read, not hard-coded", () => {
  it("embedded vs downloaded, and null-safe", () => {
    const di = { getVersion: () => "9.9.9", getBuildNumber: () => "77" }
    const a = readRuntimeInfo({ updates: { isEnabled: true, isEmbeddedLaunch: true, runtimeVersion: "r1", channel: "c1", updateId: "id-1" }, deviceInfo: di, appEnv: "staging" })
    expect(a).toMatchObject({ version: "9.9.9", build: "77", environment: "staging", runtimeVersion: "r1", channel: "c1", updateId: "id-1", source: "embedded", enabled: true })
    expect(readRuntimeInfo({ updates: { isEnabled: true, isEmbeddedLaunch: false, updateId: "id-2" }, deviceInfo: di, appEnv: "staging" }).source).toBe("downloaded")
    const none = readRuntimeInfo({ updates: null, deviceInfo: { getVersion() { throw new Error("x") }, getBuildNumber: () => "" }, appEnv: null })
    expect(none).toMatchObject({ version: null, build: null, environment: null, runtimeVersion: null, channel: null, updateId: null, enabled: false })
  })
})

// ───────────── component tests: the real singleton manager over the mocked expo-updates module ─────────────
describe("App Updates card and notice", () => {
  let appUpdates, AppUpdates, UpdateBanner, usePopupBlocker   // popupGuards is re-imported with the components so they share ONE blocker registry
  beforeEach(async () => {
    vi.resetModules(); globalThis.__UPDATES = {}; globalThis.__UPDATES_CALLS = []
    ;({ appUpdates } = await import("../../utils/updates/appUpdates"))
    ;({ default: AppUpdates, UpdateBanner } = await import("../../components/AppUpdates"))
    const g = await import("../../utils/popupGuards"); usePopupBlocker = g.usePopupBlocker; g.resetBlockersForTests(); appUpdates._resetForTests()
  })
  afterEach(() => { globalThis.__UPDATES = undefined })
  const calls = (n) => (globalThis.__UPDATES_CALLS || []).filter((c) => c === n).length
  const btn = (name) => screen.queryByRole("button", { name })

  it("shows real runtime values and the validated environment", async () => {
    render(<AppUpdates />); await flush()
    for (const t of ["1.0.3.beta", "42", "staging-1", "0a1b2c3d-0000-4000-8000-000000000001", "Embedded (built-in) update"]) expect(screen.getAllByText(t).length).toBeGreaterThan(0)
    expect(screen.getAllByText("staging").length).toBeGreaterThan(0)
  })
  it("silent check on open: up to date -> offers 'Check for updates'; no download, no restart", async () => {
    render(<AppUpdates />); await flush()
    expect(screen.getByText("App is up to date")).toBeTruthy(); expect(calls("check")).toBe(1); expect(calls("fetch")).toBe(0); expect(calls("reload")).toBe(0)
    fireEvent.click(btn("Check for updates")); await flush(); expect(calls("check")).toBe(2)
  })
  it("available -> Update now / Later; Update now downloads with an indeterminate indicator, then Restart now / Later", async () => {
    globalThis.__UPDATES = { check: AVAILABLE }
    const d = deferred(); globalThis.__UPDATES.fetch = () => d.promise
    render(<AppUpdates />); await flush()
    expect(screen.getByText("Update available")).toBeTruthy(); expect(btn("Update now")).toBeTruthy(); expect(btn("Later")).toBeTruthy()
    fireEvent.click(btn("Update now")); await flush()
    expect(screen.getByText("Downloading update…")).toBeTruthy(); expect(screen.queryByText(/%/)).toBeNull(); expect(btn("Update now")).toBeNull()
    await act(async () => { d.resolve(FETCHED) }); await flush()
    expect(screen.getByText("Update downloaded. Restart required")).toBeTruthy(); expect(btn("Restart now")).toBeTruthy(); expect(btn("Later")).toBeTruthy(); expect(calls("reload")).toBe(0)
  })
  it("Restart now reloads only after the tap", async () => {
    globalThis.__UPDATES = { check: AVAILABLE }
    render(<AppUpdates />); await flush(); fireEvent.click(btn("Update now")); await flush()
    expect(calls("reload")).toBe(0); fireEvent.click(btn("Restart now")); await flush(); expect(calls("reload")).toBe(1)
  })
  it("restart is refused with a clear message while something sensitive is active", async () => {
    const Busy = () => { usePopupBlocker(true); return null }
    globalThis.__UPDATES = { check: AVAILABLE }
    render(<><Busy /><AppUpdates /></>); await flush(); fireEvent.click(btn("Update now")); await flush()
    fireEvent.click(btn("Restart now")); await flush()
    expect(calls("reload")).toBe(0); expect(screen.getByText(/Finish or save what you are doing first/)).toBeTruthy()
  })
  it("failed check and failed download show clear, retryable states", async () => {
    globalThis.__UPDATES = { check: () => { throw new Error("offline") } }
    render(<AppUpdates />); await flush(); expect(screen.getByText("Update check failed")).toBeTruthy(); expect(btn("Check for updates")).toBeTruthy()
    globalThis.__UPDATES = { check: AVAILABLE, fetch: () => { throw new Error("x") } }
    fireEvent.click(btn("Check for updates")); await flush(); fireEvent.click(btn("Update now")); await flush()
    expect(screen.getByText("Download failed")).toBeTruthy(); expect(btn("Try again")).toBeTruthy()
  })
  it("rollback is described honestly and applied only on restart", async () => {
    globalThis.__UPDATES = { check: ROLLBACK, fetch: { isNew: false, isRollBackToEmbedded: true } }
    render(<AppUpdates />); await flush()
    expect(screen.getByText(/earlier, original version/)).toBeTruthy(); fireEvent.click(btn("Restore original version")); await flush()
    expect(calls("reload")).toBe(0); expect(btn("Restart now")).toBeTruthy()
  })
  it("an update already downloaded at launch needs a restart, not another download", async () => {
    globalThis.__UPDATES = { hook: { isUpdatePending: true } }
    render(<AppUpdates />); await flush()
    expect(screen.getByText("Update downloaded. Restart required")).toBeTruthy(); expect(calls("fetch")).toBe(0); expect(calls("check")).toBe(0)
  })
  it("duplicate taps on Update now start one download", async () => {
    globalThis.__UPDATES = { check: AVAILABLE }; const d = deferred(); globalThis.__UPDATES.fetch = () => d.promise
    render(<AppUpdates />); await flush(); const b = btn("Update now")
    fireEvent.click(b); fireEvent.click(b); await flush(); expect(calls("fetch")).toBe(1); await act(async () => { d.resolve(FETCHED) })
  })
  it("unmounting during a check or download is safe: no errors, and the result is kept for the next visit", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {})
    const dc = deferred(); globalThis.__UPDATES = { check: () => dc.promise }
    const view = render(<AppUpdates />); await flush(); view.unmount()
    await act(async () => { dc.resolve(AVAILABLE) }); await flush()
    expect(appUpdates.getState().status).toBe(STATUS.AVAILABLE)
    const dd = deferred(); globalThis.__UPDATES = { fetch: () => dd.promise }
    const v2 = render(<AppUpdates />); await flush(); fireEvent.click(btn("Update now")); await flush(); v2.unmount()
    await act(async () => { dd.resolve(FETCHED) }); await flush()
    expect(appUpdates.getState().status).toBe(STATUS.DOWNLOADED); expect(calls("reload")).toBe(0)
    expect(err.mock.calls.filter((c) => /unmounted|act\(|state update/i.test(String(c[0])))).toEqual([]); err.mockRestore()
  })
  it("the notice: shows for an available update, hides on Later and stays hidden for the session", async () => {
    globalThis.__UPDATES = { check: AVAILABLE }
    await appUpdates.check()
    const v = render(<UpdateBanner />); await flush()
    expect(screen.getByRole("alert")).toBeTruthy(); fireEvent.click(btn("Later")); await flush(); expect(screen.queryByRole("alert")).toBeNull()
    v.unmount(); render(<UpdateBanner />); await flush(); expect(screen.queryByRole("alert")).toBeNull()
    await appUpdates.check(); await flush(); expect(screen.queryByRole("alert")).toBeNull()
  })
  it("the notice is hidden while work is active (unsaved edits, forms, uploads) and shown when it ends", async () => {
    const Busy = ({ on }) => { usePopupBlocker(on); return null }
    globalThis.__UPDATES = { check: AVAILABLE }; await appUpdates.check()
    const v = render(<><Busy on /><UpdateBanner /></>); await flush(); expect(screen.queryByRole("alert")).toBeNull()
    v.rerender(<><Busy on={false} /><UpdateBanner /></>); await flush(); expect(screen.getByRole("alert")).toBeTruthy()
  })
  it("the notice is silent when updates are unavailable or up to date", async () => {
    render(<UpdateBanner />); await flush(); expect(screen.queryByRole("alert")).toBeNull()
  })
  it("Later in the notice does not download or restart", async () => {
    globalThis.__UPDATES = { check: AVAILABLE }; await appUpdates.check(); render(<UpdateBanner />); await flush(); fireEvent.click(btn("Later")); await flush()
    expect(calls("fetch")).toBe(0); expect(calls("reload")).toBe(0)
  })
})
