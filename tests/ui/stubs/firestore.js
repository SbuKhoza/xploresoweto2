// In-memory Firestore for screen tests. Data: globalThis.__FS[collection] = [{ id, ...fields }]. Only reads are supported.
// A document may contain ANY shape (that is the point of these tests); it is handed to the app exactly as stored.
const snap = (rows) => ({ docs: rows.map((r) => ({ id: r.id, data: () => { const { id, ...rest } = r; return rest } })), forEach(fn) { this.docs.forEach(fn) }, size: rows.length })
export const collection = (_db, name) => ({ __col: name })
export const query = (q) => q
export const where = (...a) => { (globalThis.__QUERIES ||= []).push(["where", ...a]); return {} }
export const limit = (n) => { (globalThis.__QUERIES ||= []).push(["limit", n]); return {} }
export const orderBy = () => ({})
export const doc = (_db, c, id) => ({ __col: c, __id: id })
// __READS counts reads; __FS_FAIL makes every read fail (to test that screens keep what they have)
export const getDocs = async (q) => { globalThis.__READS = (globalThis.__READS || 0) + 1; if (globalThis.__FS_FAIL) throw new Error("network"); return snap(globalThis.__FS?.[q.__col] || []) }
export const getDoc = async (ref) => { const r = (globalThis.__FS?.[ref.__col] || []).find((x) => x.id === ref.__id); return { exists: () => !!r, data: () => r } }
export const addDoc = async () => ({ id: "x" })
export const updateDoc = async (ref, data) => { globalThis.__CALLS?.push(["updateDoc", `${ref.__col}/${ref.__id}`, data]) }
