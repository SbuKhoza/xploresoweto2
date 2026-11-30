// NetInfo stub: online unless a test sets globalThis.__NET
export default { fetch: async () => globalThis.__NET || { isConnected: true, isInternetReachable: true }, addEventListener: () => () => {} }
