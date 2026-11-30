export const db = { __db: true }
// currentUser follows globalThis.__UID so a test can sign in and out
export const auth = { get currentUser() { return globalThis.__UID ? { uid: globalThis.__UID } : null } }
export const storage = { __storage: true }
