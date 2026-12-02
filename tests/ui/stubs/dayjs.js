// Minimal dayjs stand-in for the simulated UI suite (the real package is an app dependency, not installed in tests/ui).
export default (d) => ({ format: () => (d ? "Jan 2026" : ""), isValid: () => true, toDate: () => new Date(d || 0) })
