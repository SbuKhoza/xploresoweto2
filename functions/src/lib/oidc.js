"use strict"
// Defence in depth for the one private HTTP function (poiSweep). Cloud Run IAM (roles/run.invoker) is the primary gate; this additionally verifies
// the Google-signed OIDC identity token itself, so a mistakenly public invoker binding would still not let an arbitrary caller run the sweep.
// No dependency: RS256 verification with node:crypto against Google's published certificates (cached for their max-age).
const crypto = require("node:crypto")
const CERTS_URL = "https://www.googleapis.com/oauth2/v1/certs"
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"]
let cache = { at: 0, certs: null }

async function googleCerts(fetchFn = globalThis.fetch, now = Date.now()) {
  if (cache.certs && now - cache.at < 3600000) return cache.certs
  const r = await fetchFn(CERTS_URL)
  if (!r.ok) throw new Error("certs-unavailable")
  cache = { at: now, certs: await r.json() }
  return cache.certs
}
const b64 = (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64")

// Returns the verified claims, or throws. expect: { email, audience } (audience is compared by origin so the cloudfunctions.net and run.app aliases both work).
async function verifyOidc(authHeader, { email, audienceOrigin, certs, now = Date.now() }) {
  const m = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(authHeader || "")
  if (!m) throw new Error("no-token")
  let header, claims
  try { header = JSON.parse(b64(m[1]).toString()); claims = JSON.parse(b64(m[2]).toString()) } catch { throw new Error("bad-token") }
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("bad-token")
  const pem = (certs || (await googleCerts()))[header.kid]
  if (!pem) throw new Error("unknown-key")
  const ok = crypto.verify("RSA-SHA256", Buffer.from(`${m[1]}.${m[2]}`), crypto.createPublicKey(pem), b64(m[3]))
  if (!ok) throw new Error("bad-signature")
  const t = Math.floor(now / 1000)
  if (!ISSUERS.includes(claims.iss) || typeof claims.exp !== "number" || claims.exp < t || (typeof claims.iat === "number" && claims.iat > t + 300)) throw new Error("bad-claims")
  if (claims.email_verified !== true || typeof claims.email !== "string" || claims.email.toLowerCase() !== String(email).toLowerCase()) throw new Error("wrong-identity")
  let origin; try { origin = new URL(claims.aud).origin } catch { throw new Error("bad-audience") }
  if (origin !== audienceOrigin) throw new Error("bad-audience")
  return claims
}
module.exports = { verifyOidc, googleCerts }
