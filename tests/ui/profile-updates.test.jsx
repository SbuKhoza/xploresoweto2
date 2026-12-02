// Profile integration (simulated UI): the App Updates card appears in staging between Password & Security and Log Out, is absent otherwise,
// and an unsaved edit or a typed password blocks the notice and a restart.
import React from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"

vi.mock("react-native", async (orig) => { const rn = await orig(); return { ...rn, Platform: { ...rn.Platform, OS: "android", select: (o) => (o.android !== undefined ? o.android : o.default) } } })
vi.mock("../../Firebase/authService", () => ({ logoutUser: vi.fn(), validatePassword: () => ({ minLength: false, hasNumber: false, hasSpecialChar: false, isValid: false }) }))
vi.mock("../../utils/enrollment", () => ({ useEnrollment: () => ({ status: "done", user: { uid: "u1" } }) }))
vi.mock("../../components/StatusBarScrim", () => ({ useScrimScrollProps: () => ({}) }))
vi.mock("../../components/KasiPicker", () => ({ default: () => null }))

const flush = async () => { await act(async () => { for (let i = 0; i < 15; i++) await Promise.resolve() }) }
const load = async (env) => {
  vi.resetModules()
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  globalThis.__UID = "u1"; globalThis.__FS = { users: [{ id: "u1", name: "Test Person", phone: "0110000000", city: "Orlando", email: "t@example.test" }] }
  globalThis.__UPDATES = { check: { isAvailable: true, isRollBackToEmbedded: false } }; globalThis.__UPDATES_CALLS = []
  const Profile = (await import("../../screens/Profile")).default
  const g = await import("../../utils/popupGuards"); g.resetBlockersForTests()
  const { appUpdates } = await import("../../utils/updates/appUpdates").catch(() => ({ appUpdates: null }))
  return { Profile, appUpdates }
}
afterEach(() => { vi.unstubAllEnvs(); globalThis.__UID = undefined; globalThis.__UPDATES = undefined })
const STAGING = { EXPO_PUBLIC_APP_ENV: "staging", EXPO_PUBLIC_FIREBASE_PROJECT_ID: "xploresoweto-staging" }

describe("Profile + App Updates", () => {
  it("staging: the card renders (with the update notice) and sits between Password & Security and Log Out", async () => {
    const { Profile } = await load(STAGING)
    const { container } = render(<Profile />); await flush()
    const text = container.textContent
    const a = text.indexOf("Password & Security"), b = text.indexOf("App Updates"), c = text.indexOf("Log Out")
    expect(a).toBeGreaterThan(-1); expect(b).toBeGreaterThan(a); expect(c).toBeGreaterThan(b)
    expect(screen.getByText("Update available")).toBeTruthy(); expect(screen.getByRole("alert")).toBeTruthy()
  })
  it("production and missing environment: no card, no notice, and expo-updates is never touched", async () => {
    for (const env of [{ EXPO_PUBLIC_APP_ENV: "production", EXPO_PUBLIC_FIREBASE_PROJECT_ID: "xploresoweto" }, { EXPO_PUBLIC_APP_ENV: "", EXPO_PUBLIC_FIREBASE_PROJECT_ID: "" }]) {
      const { Profile } = await load(env)
      const { container, unmount } = render(<Profile />); await flush()
      expect(container.textContent).not.toMatch(/App Updates/); expect(screen.queryByRole("alert")).toBeNull(); expect(globalThis.__UPDATES_CALLS).toEqual([])
      unmount(); vi.unstubAllEnvs()
    }
  })
  it("an unsaved profile edit hides the notice and blocks a restart", async () => {
    const { Profile, appUpdates } = await load(STAGING)
    const { container } = render(<Profile />); await flush()
    fireEvent.click(screen.getAllByRole("button", { name: "Update now" })[0]); await flush()
    expect(screen.getAllByRole("button", { name: "Restart now" }).length).toBeGreaterThan(0)
    const name = container.querySelector("input[placeholder=\"Your full name\"]"); expect(name).toBeTruthy()
    fireEvent.change(name, { target: { value: "Changed Name" } }); await flush()
    expect(screen.queryByRole("alert")).toBeNull()
    fireEvent.click(screen.getAllByRole("button", { name: "Restart now" })[0]); await flush()
    expect(globalThis.__UPDATES_CALLS).not.toContain("reload"); expect(appUpdates.getState().restartBlocked).toBe(true)
  })
})
