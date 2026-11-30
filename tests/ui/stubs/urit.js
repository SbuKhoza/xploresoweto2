export const uriToBlob = async (uri) => ({ size: globalThis.__BLOB_SIZE ?? 1000, uri })
