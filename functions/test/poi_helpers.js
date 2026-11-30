"use strict"
// Synthetic, fictional test images and report payloads. No real person, photograph or identifier appears anywhere in the PoI tests.
const zlib = require("node:zlib")
const { crc32 } = require("../src/poi/image")
const { setup, req, makeSuperAdmin, T0 } = require("./helpers")

const seg = (m, body) => { const l = Buffer.alloc(2); l.writeUInt16BE(body.length + 2); return Buffer.concat([Buffer.from([0xff, m]), l, body]) }
function exifWithOrientation(o, secret = "GPS-SECRET-LAT-26.2") {
  const t = Buffer.alloc(8 + 2 + 12 + 4); t.write("MM", 0, "latin1"); t.writeUInt16BE(42, 2); t.writeUInt32BE(8, 4); t.writeUInt16BE(1, 8); t.writeUInt16BE(0x0112, 10); t.writeUInt16BE(3, 12); t.writeUInt32BE(1, 14); t.writeUInt16BE(o, 18)
  return Buffer.concat([Buffer.from("Exif\0\0", "latin1"), t, Buffer.from(secret)])
}
function makeJpeg({ w = 200, h = 150, metadata = true, orientation = 1, trailing = true } = {}) {
  const sof = Buffer.alloc(15); sof[0] = 8; sof.writeUInt16BE(h, 1); sof.writeUInt16BE(w, 3); sof[5] = 3; sof.set([1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1], 6)
  const parts = [Buffer.from([0xff, 0xd8])]
  if (metadata) parts.push(seg(0xe0, Buffer.concat([Buffer.from("JFIF\0", "latin1"), Buffer.alloc(30, 7)])), seg(0xe1, exifWithOrientation(orientation)), seg(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0XMP-AUTHOR-SECRET")), seg(0xed, Buffer.from("Photoshop 3.0\0IPTC-SECRET")), seg(0xfe, Buffer.from("COMMENT-SECRET")))
  parts.push(seg(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 3)])), seg(0xc0, sof), seg(0xc4, Buffer.concat([Buffer.from([0x00]), Buffer.alloc(16), Buffer.from([0])])))
  parts.push(seg(0xda, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0])), Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78]), Buffer.alloc(Math.ceil((Math.ceil(w / 8) * Math.ceil(h / 8)) / 8), 0x11), Buffer.from([0xff, 0xd9]))
  if (trailing) parts.push(Buffer.from("TRAILING-SECRET-DATA"))
  return Buffer.concat(parts)
}
const pngChunk = (type, body) => { const l = Buffer.alloc(4); l.writeUInt32BE(body.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "latin1"), body]))); return Buffer.concat([l, Buffer.from(type, "latin1"), body, c]) }
function makePng({ w = 100, h = 100, metadata = true } = {}) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  const raw = Buffer.alloc((w * 3 + 1) * h)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk("IHDR", ihdr), ...(metadata ? [pngChunk("tEXt", Buffer.from("Author\0PNG-AUTHOR-SECRET")), pngChunk("eXIf", Buffer.from("PNG-EXIF-GPS-SECRET")), pngChunk("tIME", Buffer.alloc(7))] : []), pngChunk("IDAT", zlib.deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0)), Buffer.from("AFTER-IEND-SECRET")])
}
function makeWebp({ w = 120, h = 90, metadata = true } = {}) {
  const chunk = (t, b) => { const hd = Buffer.alloc(8); hd.write(t, 0, "latin1"); hd.writeUInt32LE(b.length, 4); return Buffer.concat([hd, b, b.length & 1 ? Buffer.from([0]) : Buffer.alloc(0)]) }
  const vp8x = Buffer.alloc(10); vp8x[0] = metadata ? 0x28 : 0; vp8x.writeUIntLE(w - 1, 4, 3); vp8x.writeUIntLE(h - 1, 7, 3)
  const vp8 = Buffer.alloc(20); vp8[3] = 0x9d; vp8[4] = 0x01; vp8[5] = 0x2a; vp8.writeUInt16LE(w, 6); vp8.writeUInt16LE(h, 8)
  const body = Buffer.concat([Buffer.from("WEBP"), chunk("VP8X", vp8x), chunk("VP8 ", vp8), ...(metadata ? [chunk("EXIF", Buffer.from("WEBP-EXIF-GPS-SECRET")), chunk("XMP ", Buffer.from("WEBP-XMP-SECRET"))] : [])])
  const hd = Buffer.alloc(8); hd.write("RIFF", 0, "latin1"); hd.writeUInt32LE(body.length, 4)
  return Buffer.concat([hd, body])
}

// A complete, valid, fictional report payload.
const report = (o = {}) => ({
  person: { fullName: "Test Person One", otherName: "Testy", ageKnown: true, age: 34, gender: "female", ...(o.person || {}) },
  physical: { height: "about 1.6 m", build: "medium", hairColour: "black", eyeColour: "brown", distinguishingFeatures: "small scar on left hand", clothing: "blue jacket, grey trousers", ...(o.physical || {}) },
  disappearance: { dateLastSeen: "2026-11-10", timeOfDay: "afternoon", township: "Orlando East", area: "near the taxi rank", circumstances: "Left for work and did not arrive.", policeStation: "Orlando SAPS", policeReference: "CAS 123/11/2026", ...(o.disappearance || {}) },
  reporter: { name: "Test Reporter", relationship: "sibling", phone: "0820000000", email: "reporter@example.test", ...(o.reporter || {}) },
  safeguarding: { possiblyUnder18: "no", vulnerable: false, safetyConcerns: false, reportedToPolice: "yes", ...(o.safeguarding || {}) },
  declarations: { authority: true, accuracy: true, privacyNotice: true },
  imageFiles: o.imageFiles || ["photo_one.jpg"],
})
const PRIVATE_MARKERS = ["0820000000", "reporter@example.test", "Test Reporter"]

function poiEnv({ enabled = true } = {}) {
  const env = setup()
  const sa = makeSuperAdmin(env, "root")
  env.addUser("alice"); env.addUser("bob"); env.addUser("ed", { customClaims: { editor: true } })
  env.seed("platform-editors/ed", { uid: "ed", role: "editor", active: true })
  if (enabled) env.seed("poi-config/settings", { submissionsEnabled: true })
  env.upload = (uid, uploadId, name, buf = makeJpeg()) => env.bucket.put(`poi-pending/${uid}/${uploadId}/${name}`, buf)
  env.submit = async (poi, uid = "alice", rid = "request-0001", o = {}) => {
    env.upload(uid, rid, (o.imageFiles || ["photo_one.jpg"])[0])
    return poi.poiSubmitReport(req(uid, { requestId: rid, payload: report(o) }))
  }
  return { env, sa }
}
// Review calls are version-bound. Most flow tests just want "the current version", so this fills expectedVersion / expectedRevisionId from the stored
// document when a test did not set them (the tests that exercise STALE requests pass explicit values, which are never overridden).
function autoBind(poi) {
  const fb = require("../src/lib/firebase"), orig = poi.poiAdminReview
  poi.poiAdminReview = async (request) => {
    const d = request.data || {}
    if (["record_checks", "approve", "approve_revision", "reject_revision"].includes(d.action) && d.id) {
      const s = await fb.db().collection("poi-submissions").doc(d.id).get()
      if (s.exists) {
        const x = s.data(), data = { ...d }
        if (data.expectedVersion === undefined && d.action !== "reject_revision") data.expectedVersion = x.version || 1
        if (data.expectedRevisionId === undefined && x.status === "published" && x.pendingRevision && d.action !== "approve") data.expectedRevisionId = x.pendingRevision.revisionId
        if (data.expectedRevisionId === undefined && d.action === "approve") { /* original approval */ }
        return orig({ ...request, data })
      }
    }
    return orig(request)
  }
  return orig
}
module.exports = { autoBind, makeJpeg, makePng, makeWebp, report, PRIVATE_MARKERS, poiEnv, exifWithOrientation, seg, T0 }
