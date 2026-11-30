"use strict"
// Dependency-free image validation and metadata removal for JPEG, PNG and still WebP. Nothing is re-encoded: the pixel data is kept byte for
// byte and every segment that can carry location, device, author, thumbnail or free text is dropped (EXIF/GPS, XMP, IPTC, ICC, comments,
// text chunks, trailing data after the end marker). The structure is parsed and checked, so a file whose extension or declared type says
// "image" but whose content is not a well-formed image (a script, an archive, a polyglot) is refused.
// LIMITATION (documented): without a re-encode, an image whose orientation lived only in EXIF is shown unrotated. The mobile picker bakes
// orientation into the pixels when it compresses; the server reports `orientationDropped` so a moderator can see it.
const { LIMITS } = require("./constants")

const fail = (code) => { const e = new Error(code); e.code = code; return e }
const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })()
const crc32 = (buf) => { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }

function checkSize(w, h) {
  if (!(w >= LIMITS.MIN_IMAGE_PX && h >= LIMITS.MIN_IMAGE_PX)) throw fail("image-too-small")
  if (w > LIMITS.MAX_IMAGE_PX || h > LIMITS.MAX_IMAGE_PX || w * h > LIMITS.MAX_IMAGE_PIXELS) throw fail("image-too-large")
}

// ---------------------------------------------------------------- JPEG
function exifOrientation(seg) { // seg = APP1 payload after the marker length
  try {
    if (seg.toString("latin1", 0, 6) !== "Exif\0\0") return 1
    const t = seg.subarray(6), le = t.toString("latin1", 0, 2) === "II"
    const u16 = (o) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o)), u32 = (o) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o))
    const ifd = u32(4), n = u16(ifd)
    for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; if (u16(e) === 0x0112) return u16(e + 8) }
  } catch { /* unreadable EXIF: treated as absent */ }
  return 1
}
function cleanJpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw fail("not-an-image")
  const out = [Buffer.from([0xff, 0xd8])]
  let i = 2, w = 0, h = 0, sawSOF = false, orientation = 1, sawSOS = false
  while (i < buf.length) {
    if (buf[i] !== 0xff) throw fail("corrupt-image")
    while (buf[i] === 0xff) i++ // fill bytes
    const m = buf[i++]
    if (m === 0xd9) { out.push(Buffer.from([0xff, 0xd9])); i = buf.length; break } // EOI: anything after it is discarded
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue
    if (i + 2 > buf.length) throw fail("corrupt-image")
    const len = buf.readUInt16BE(i)
    if (len < 2 || i + len > buf.length) throw fail("corrupt-image")
    const seg = buf.subarray(i + 2, i + len)
    const isSOF = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc
    if (isSOF) {
      if (seg.length < 6) throw fail("corrupt-image")
      h = seg.readUInt16BE(1); w = seg.readUInt16BE(3); sawSOF = true
      out.push(Buffer.from([0xff, m]), buf.subarray(i, i + len))
    } else if (m === 0xda) { // SOS: header, then entropy-coded data up to EOI (marker bytes inside are escaped or restart markers)
      if (!sawSOF) throw fail("corrupt-image")
      out.push(Buffer.from([0xff, m]), buf.subarray(i, i + len)); i += len
      let j = i
      while (j < buf.length) { if (buf[j] === 0xff && buf[j + 1] !== 0x00 && !(buf[j + 1] >= 0xd0 && buf[j + 1] <= 0xd7) && buf[j + 1] !== 0xff) break; j++ }
      out.push(buf.subarray(i, j)); i = j; sawSOS = true
      continue // the next marker (another scan or EOI) is handled by the loop
    } else if (m === 0xdb || m === 0xc4 || m === 0xdd) {
      out.push(Buffer.from([0xff, m]), buf.subarray(i, i + len)) // quantisation, Huffman tables, restart interval
    } else if (m === 0xe0 && seg.toString("latin1", 0, 5) === "JFIF\0" && len <= 16) {
      out.push(Buffer.from([0xff, m]), buf.subarray(i, i + len)) // bare JFIF header without a thumbnail
    } else if (m === 0xee && seg.toString("latin1", 0, 5) === "Adobe" && len === 14) {
      out.push(Buffer.from([0xff, m]), buf.subarray(i, i + len)) // colour-transform flag only
    } else if (m === 0xe1) { const o = exifOrientation(seg); if (o > 1) orientation = o } // dropped (EXIF/XMP)
    // every other APPn / COM segment is dropped
    i += len
  }
  if (!sawSOF || !sawSOS || out[out.length - 1].length !== 2 || out[out.length - 1][1] !== 0xd9) throw fail("corrupt-image")
  checkSize(w, h)
  return { type: "jpeg", ext: "jpg", contentType: "image/jpeg", width: w, height: h, data: Buffer.concat(out), orientationDropped: orientation !== 1 }
}

// ---------------------------------------------------------------- PNG
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_KEEP = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"])
function cleanPng(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) throw fail("not-an-image")
  const out = [PNG_SIG]
  let i = 8, w = 0, h = 0, idat = 0, ended = false, first = true
  while (i + 12 <= buf.length) {
    const len = buf.readUInt32BE(i), type = buf.toString("latin1", i + 4, i + 8)
    if (len > buf.length || i + 12 + len > buf.length) throw fail("corrupt-image")
    const body = buf.subarray(i + 8, i + 8 + len), crc = buf.readUInt32BE(i + 8 + len)
    if (first && type !== "IHDR") throw fail("corrupt-image")
    if (crc32(buf.subarray(i + 4, i + 8 + len)) !== crc) throw fail("corrupt-image")
    if (type === "IHDR") { if (len !== 13) throw fail("corrupt-image"); w = body.readUInt32BE(0); h = body.readUInt32BE(4); first = false }
    if (PNG_KEEP.has(type)) out.push(buf.subarray(i, i + 12 + len))
    if (type === "IDAT") idat++
    i += 12 + len
    if (type === "IEND") { ended = true; break } // anything after IEND is discarded
  }
  if (!ended || idat === 0 || !w) throw fail("corrupt-image")
  checkSize(w, h)
  return { type: "png", ext: "png", contentType: "image/png", width: w, height: h, data: Buffer.concat(out), orientationDropped: false }
}

// ---------------------------------------------------------------- WebP (still images)
function cleanWebp(buf) {
  if (buf.length < 20 || buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WEBP") throw fail("not-an-image")
  const riffLen = buf.readUInt32LE(4)
  if (riffLen + 8 > buf.length || riffLen < 12) throw fail("corrupt-image")
  const end = riffLen + 8
  const chunks = []
  for (let i = 12; i < end;) {
    if (i + 8 > end) throw fail("corrupt-image")
    const type = buf.toString("latin1", i, i + 4), len = buf.readUInt32LE(i + 4), padded = len + (len & 1)
    if (i + 8 + padded > end) throw fail("corrupt-image")
    chunks.push({ type, body: buf.subarray(i + 8, i + 8 + len), len })
    i += 8 + padded
  }
  if (!chunks.length) throw fail("corrupt-image")
  if (chunks.some((c) => c.type === "ANIM" || c.type === "ANMF")) throw fail("animated-image-not-allowed")
  const img = chunks.find((c) => c.type === "VP8 " || c.type === "VP8L")
  if (!img) throw fail("corrupt-image")
  let w, h
  if (img.type === "VP8 ") {
    if (img.body.length < 10 || img.body[3] !== 0x9d || img.body[4] !== 0x01 || img.body[5] !== 0x2a) throw fail("corrupt-image")
    w = img.body.readUInt16LE(6) & 0x3fff; h = img.body.readUInt16LE(8) & 0x3fff
  } else {
    if (img.body.length < 5 || img.body[0] !== 0x2f) throw fail("corrupt-image")
    const b = img.body.readUInt32LE(1); w = (b & 0x3fff) + 1; h = ((b >>> 14) & 0x3fff) + 1
  }
  checkSize(w, h)
  const keep = chunks.filter((c) => ["VP8X", "ALPH", "VP8 ", "VP8L"].includes(c.type)).map((c) => {
    if (c.type === "VP8X") { const b = Buffer.from(c.body); b[0] = b[0] & ~(0x20 | 0x08 | 0x04 | 0x02); return { ...c, body: b } } // clear ICC, EXIF, XMP and animation flags
    return c
  })
  const parts = keep.map((c) => { const hd = Buffer.alloc(8); hd.write(c.type, 0, "latin1"); hd.writeUInt32LE(c.len, 4); return Buffer.concat([hd, c.body, c.len & 1 ? Buffer.from([0]) : Buffer.alloc(0)]) })
  const payload = Buffer.concat([Buffer.from("WEBP", "latin1"), ...parts])
  const head = Buffer.alloc(8); head.write("RIFF", 0, "latin1"); head.writeUInt32LE(payload.length, 4)
  return { type: "webp", ext: "webp", contentType: "image/webp", width: w, height: h, data: Buffer.concat([head, payload]), orientationDropped: false }
}

// The type is decided from the CONTENT, never from the file name or the declared content type.
function sanitizeImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) throw fail("not-an-image")
  if (buf.length > LIMITS.MAX_IMAGE_BYTES) throw fail("image-too-large")
  if (buf[0] === 0xff && buf[1] === 0xd8) return cleanJpeg(buf)
  if (buf.subarray(0, 8).equals(PNG_SIG)) return cleanPng(buf)
  if (buf.toString("latin1", 0, 4) === "RIFF") return cleanWebp(buf)
  throw fail("not-an-image")
}
module.exports = { sanitizeImage, crc32 }
