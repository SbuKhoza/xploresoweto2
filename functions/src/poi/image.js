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
  let i = 2, w = 0, h = 0, sawSOF = false, orientation = 1, sawSOS = false, segs = 0, scans = 0, entropy = 0
  while (i < buf.length) {
    if (++segs > LIMITS.MAX_IMAGE_CHUNKS) throw fail("corrupt-image") // bounded work: a flood of tiny segments is refused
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
      if (sawSOF || m > 0xc2) throw fail("corrupt-image") // one frame header only; baseline, extended and progressive Huffman are the supported kinds
      if (seg.length < 6) throw fail("corrupt-image")
      const nc = seg[5]
      if ((seg[0] !== 8 && !(seg[0] === 12 && m === 0xc1)) || ![1, 3, 4].includes(nc) || seg.length !== 6 + 3 * nc) throw fail("corrupt-image")
      for (let k = 0; k < nc; k++) { const hv = seg[7 + 3 * k], tq = seg[8 + 3 * k]; if ((hv >> 4) < 1 || (hv >> 4) > 4 || (hv & 15) < 1 || (hv & 15) > 4 || tq > 3) throw fail("corrupt-image") }
      h = seg.readUInt16BE(1); w = seg.readUInt16BE(3); sawSOF = true
      out.push(Buffer.from([0xff, m]), buf.subarray(i, i + len))
    } else if (m === 0xda) { // SOS: header, then entropy-coded data up to EOI (marker bytes inside are escaped or restart markers)
      if (!sawSOF || ++scans > 64) throw fail("corrupt-image")
      if (seg.length < 1 || seg[0] < 1 || seg[0] > 4 || seg.length !== 4 + 2 * seg[0]) throw fail("corrupt-image")
      out.push(Buffer.from([0xff, m]), buf.subarray(i, i + len)); i += len
      let j = i
      while (j < buf.length) { if (buf[j] === 0xff && buf[j + 1] !== 0x00 && !(buf[j + 1] >= 0xd0 && buf[j + 1] <= 0xd7) && buf[j + 1] !== 0xff) break; j++ }
      if (j === i) throw fail("corrupt-image") // a scan with no entropy-coded data
      entropy += j - i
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
  // Declared dimensions must be plausible for the amount of image data: every 8x8 luma block costs at least one bit of Huffman data.
  if (entropy * 8 < Math.ceil(w / 8) * Math.ceil(h / 8)) throw fail("corrupt-image")
  return { type: "jpeg", ext: "jpg", contentType: "image/jpeg", width: w, height: h, data: Buffer.concat(out), orientationDropped: orientation !== 1 }
}

// ---------------------------------------------------------------- PNG
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_KEEP = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"])
const PNG_DEPTHS = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
const PNG_SAMPLES = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
function cleanPng(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) throw fail("not-an-image")
  const out = [PNG_SIG]
  let i = 8, w = 0, h = 0, idat = 0, idatBytes = 0, ended = false, first = true, chunks = 0, idatState = 0, plte = false, ct = -1, depth = 0, interlace = 0, zlibOk = true
  while (i + 12 <= buf.length) {
    if (++chunks > LIMITS.MAX_IMAGE_CHUNKS) throw fail("corrupt-image") // bounded work
    const len = buf.readUInt32BE(i), type = buf.toString("latin1", i + 4, i + 8)
    if (len > buf.length || i + 12 + len > buf.length) throw fail("corrupt-image")
    const body = buf.subarray(i + 8, i + 8 + len), crc = buf.readUInt32BE(i + 8 + len)
    if (first && type !== "IHDR") throw fail("corrupt-image")
    if (crc32(buf.subarray(i + 4, i + 8 + len)) !== crc) throw fail("corrupt-image")
    if (type === "IHDR") {
      if (!first || len !== 13) throw fail("corrupt-image")
      w = body.readUInt32BE(0); h = body.readUInt32BE(4); depth = body[8]; ct = body[9]; interlace = body[12]
      if (!w || !h || w > 0x7fffffff || h > 0x7fffffff || !PNG_DEPTHS[ct] || !PNG_DEPTHS[ct].includes(depth) || body[10] !== 0 || body[11] !== 0 || interlace > 1) throw fail("corrupt-image")
      first = false
    }
    if (type === "PLTE") { if (plte || idat || ct === 0 || ct === 4 || !len || len % 3 || len > 768) throw fail("corrupt-image"); plte = true }
    if (type === "IDAT") {
      if (idatState === 2) throw fail("corrupt-image") // IDAT chunks must be contiguous
      if (idatState === 0) { if (len < 2) throw fail("corrupt-image"); zlibOk = (body[0] & 0x0f) === 8 && (body[0] >> 4) <= 7 && ((body[0] << 8) | body[1]) % 31 === 0 && !(body[1] & 0x20) }
      idatState = 1; idat++; idatBytes += len
    } else if (idatState === 1) idatState = 2
    if (type === "IEND" && len !== 0) throw fail("corrupt-image")
    if (PNG_KEEP.has(type)) out.push(buf.subarray(i, i + 12 + len))
    i += 12 + len
    if (type === "IEND") { ended = true; break } // anything after IEND is discarded
  }
  if (!ended || idat === 0 || !w || !zlibOk || (ct === 3 && !plte)) throw fail("corrupt-image")
  checkSize(w, h)
  // Declared dimensions must be plausible for the compressed size: deflate cannot expand more than ~1032:1.
  const rowBytes = Math.ceil((w * PNG_SAMPLES[ct] * depth) / 8), raw = h * (rowBytes + (interlace ? 0 : 1))
  if (idatBytes * 1032 < raw) throw fail("corrupt-image")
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
    if (chunks.length >= LIMITS.MAX_IMAGE_CHUNKS) throw fail("corrupt-image") // bounded work
    if (i + 8 > end) throw fail("corrupt-image")
    const type = buf.toString("latin1", i, i + 4), len = buf.readUInt32LE(i + 4), padded = len + (len & 1)
    if (i + 8 + padded > end) throw fail("corrupt-image")
    chunks.push({ type, body: buf.subarray(i + 8, i + 8 + len), len })
    i += 8 + padded
  }
  if (!chunks.length) throw fail("corrupt-image")
  if (chunks.some((c) => c.type === "ANIM" || c.type === "ANMF")) throw fail("animated-image-not-allowed")
  const imgs = chunks.filter((c) => c.type === "VP8 " || c.type === "VP8L")
  if (imgs.length !== 1 || chunks.filter((c) => c.type === "VP8X").length > 1 || chunks.filter((c) => c.type === "ALPH").length > 1) throw fail("corrupt-image")
  const img = imgs[0]
  let w, h
  if (img.type === "VP8 ") {
    if (img.body.length < 10 || (img.body[0] & 1) !== 0 || img.body[3] !== 0x9d || img.body[4] !== 0x01 || img.body[5] !== 0x2a) throw fail("corrupt-image") // key frame only
    w = img.body.readUInt16LE(6) & 0x3fff; h = img.body.readUInt16LE(8) & 0x3fff
  } else {
    if (img.body.length < 5 || img.body[0] !== 0x2f) throw fail("corrupt-image")
    const b = img.body.readUInt32LE(1); w = (b & 0x3fff) + 1; h = ((b >>> 14) & 0x3fff) + 1
    if (b >>> 29 !== 0) throw fail("corrupt-image") // VP8L version must be 0
  }
  const x = chunks.find((c) => c.type === "VP8X")
  if (x) { // the canvas declared in the extended header must match the image it wraps
    if (x.body.length !== 10 || x.body.readUIntLE(4, 3) + 1 !== w || x.body.readUIntLE(7, 3) + 1 !== h) throw fail("corrupt-image")
  }
  checkSize(w, h)
  const minBytes = img.type === "VP8 " ? Math.ceil((Math.ceil(w / 16) * Math.ceil(h / 16)) / 8) : Math.ceil((w * h) / 4096 / 8) // 1 bit per macroblock / per 4096-pixel copy: a generous floor
  if (img.len < minBytes) throw fail("corrupt-image")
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
