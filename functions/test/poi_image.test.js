"use strict"
const { test } = require("node:test")
const assert = require("node:assert/strict")
const { sanitizeImage } = require("../src/poi/image")
const { makeJpeg, makePng, makeWebp } = require("./poi_helpers")
const has = (buf, s) => buf.includes(Buffer.from(s))
const SECRETS = ["GPS-SECRET", "XMP-AUTHOR-SECRET", "IPTC-SECRET", "COMMENT-SECRET", "TRAILING-SECRET", "PNG-AUTHOR-SECRET", "PNG-EXIF-GPS-SECRET", "AFTER-IEND-SECRET", "WEBP-EXIF-GPS-SECRET", "WEBP-XMP-SECRET"]

test("JPEG: EXIF/GPS, XMP, IPTC, comments, thumbnail and trailing data are removed; the picture data is untouched", () => {
  const src = makeJpeg(), out = sanitizeImage(src)
  assert.equal(out.type, "jpeg"); assert.equal(out.contentType, "image/jpeg"); assert.equal(out.width, 200); assert.equal(out.height, 150)
  for (const s of SECRETS) assert.ok(!has(out.data, s), `${s} must be gone`)
  assert.ok(has(src, "GPS-SECRET") && has(src, "TRAILING-SECRET"), "fixture really carried the secrets")
  assert.ok(out.data.length < src.length)
  assert.deepEqual([...out.data.subarray(out.data.length - 2)], [0xff, 0xd9])
  assert.ok(has(out.data, Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78]).toString("latin1")) || out.data.includes(Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78])), "scan data kept byte for byte")
  assert.ok(!out.data.includes(Buffer.from([0xff, 0xe1])), "no APP1 left")
})
test("JPEG: a dropped EXIF rotation is reported, a normal one is not; metadata-free input stays valid", () => {
  assert.equal(sanitizeImage(makeJpeg({ orientation: 6 })).orientationDropped, true)
  assert.equal(sanitizeImage(makeJpeg({ orientation: 1 })).orientationDropped, false)
  const clean = sanitizeImage(makeJpeg({ metadata: false, trailing: false })); assert.equal(sanitizeImage(clean.data).width, 200) // idempotent
})
test("PNG: text, EXIF and time chunks and data after IEND are removed; CRCs are verified", () => {
  const out = sanitizeImage(makePng())
  assert.equal(out.type, "png"); assert.equal(out.width, 100)
  for (const s of SECRETS) assert.ok(!has(out.data, s), s)
  for (const t of ["tEXt", "eXIf", "tIME"]) assert.ok(!has(out.data, t), t)
  const bad = makePng(); bad[40] ^= 0xff
  assert.throws(() => sanitizeImage(bad), /corrupt-image/)
})
test("WebP: EXIF and XMP chunks are removed and the header flags are cleared", () => {
  const out = sanitizeImage(makeWebp())
  assert.equal(out.type, "webp"); assert.equal(out.width, 120); assert.equal(out.height, 90)
  for (const s of SECRETS) assert.ok(!has(out.data, s), s)
  assert.ok(!has(out.data, "EXIF") && !has(out.data, "XMP "))
  assert.equal(out.data[20] & 0x2c, 0, "ICC/EXIF/XMP flags cleared")
  assert.equal(out.data.readUInt32LE(4), out.data.length - 8, "RIFF size is consistent")
})
test("content decides the type: scripts, archives, HTML and polyglots are refused whatever they are called", () => {
  for (const [name, buf] of [["html", Buffer.from("<html><script>alert(1)</script></html>".padEnd(64, " "))], ["zip", Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(64)])], ["pdf", Buffer.from("%PDF-1.4".padEnd(64, " "))], ["empty", Buffer.alloc(0)], ["short", Buffer.from([0xff, 0xd8])], ["gif", Buffer.from("GIF89a" + "x".repeat(60))], ["svg", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>".padEnd(64))]])
    assert.throws(() => sanitizeImage(buf), /not-an-image|corrupt/, name)
  assert.throws(() => sanitizeImage(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("<script>alert(1)</script>")])), /corrupt-image/)
})
test("truncated, oversized and tiny images are refused", () => {
  const j = makeJpeg(); assert.throws(() => sanitizeImage(j.subarray(0, j.length - 40)), /corrupt-image/)
  assert.throws(() => sanitizeImage(makeJpeg({ w: 20000, h: 20000 })), /image-too-large/)
  assert.throws(() => sanitizeImage(makeJpeg({ w: 10, h: 10 })), /image-too-small/)
  assert.throws(() => sanitizeImage(Buffer.alloc(5 * 1024 * 1024 + 1, 1)), /image-too-large/)
})
test("animated WebP is refused", () => {
  const w = makeWebp(); const anim = Buffer.concat([w, Buffer.from("ANIM\x06\0\0\0\0\0\0\0\0\0")]); anim.writeUInt32LE(anim.length - 8, 4)
  assert.throws(() => sanitizeImage(anim), /animated-image-not-allowed/)
})
