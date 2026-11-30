// globalThis.__PICK = assets returned by the next pick; globalThis.__PERM = false denies the permission.
export const requestMediaLibraryPermissionsAsync = async () => ({ granted: globalThis.__PERM !== false })
export const launchImageLibraryAsync = async (opts) => { (globalThis.__CALLS ||= []).push(["pick", opts]); return { canceled: !globalThis.__PICK, assets: globalThis.__PICK || [] } }
export const MediaTypeOptions = { Images: "Images" }
