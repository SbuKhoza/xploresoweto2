import { refreshPopupConfig } from "./popupConfig"

const succeeded = (r) => !(r === false || r?.ok === false)

/**
 * Runs a screen's refresh tasks together (they read different things) and also refreshes the popup configuration.
 * Resolves true only if every screen task succeeded; the popup refresh is best-effort (it has its own read limits) and never fails the screen.
 * A task is `() => Promise<boolean | {ok:boolean}>`; a rejected task counts as a failure.
 */
export const refreshContent = async (...tasks) => {
  const popup = refreshPopupConfig({ force: true })
  const results = await Promise.allSettled(tasks.filter(Boolean).map((t) => Promise.resolve().then(t)))
  await popup
  return results.every((r) => r.status === "fulfilled" && succeeded(r.value))
}
