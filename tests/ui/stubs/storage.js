// Records uploads in globalThis.__UPLOADS; globalThis.__UPLOAD_FAIL (a number) makes the Nth upload (1-based) fail. No download URL function exists on purpose: the app must never request one for private photos.
export const ref = (_s, path) => ({ fullPath: path })
export const uploadBytesResumable = (r, blob, meta) => {
  const n = (globalThis.__UPLOADS ||= []).length + 1
  const handlers = {}
  const task = { on: (_e, next, err, done) => { handlers.next = next; handlers.err = err; handlers.done = done; setTimeout(() => {
    if (globalThis.__UPLOAD_FAIL === n) { err(Object.assign(new Error("network"), { code: "storage/retry-limit-exceeded" })); return }
    globalThis.__UPLOADS.push({ path: r.fullPath, contentType: meta?.contentType, size: blob?.size }); next({ bytesTransferred: 1, totalBytes: 1 }); done()
  }, 0) } }
  return task
}
