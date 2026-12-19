/**
 * Media import pipeline for `dsh-custom-theme`.
 *
 * Turns user-selected image / animated image / video files into `ThemeMedia`
 * descriptors backed by IndexedDB, pre-renders static caches (poster, library
 * thumbnail, blurred `contain-blur` backdrop), and derives smart initial
 * overrides. Every browser-only capability (`createImageBitmap`, canvas,
 * `<video>`) is used best-effort so imports still succeed in jsdom / headless
 * environments where those APIs are unavailable.
 */
import type { MediaKind, ThemeMedia, VisualOverrides } from '../theme-schema.ts'
import { buildFallbackGradient, clampAccentColor } from './color.ts'
import { deleteBlobs, getBlob, putBlob } from './media-db.ts'

/** Hard size cap for locally stored media (matches the IndexedDB budget). */
export const MAX_MEDIA_BYTES = 200 * 1024 * 1024
export const MAX_MEDIA_PIXELS = 100_000_000

/** Comma-separated MIME allow-list; suitable for `<input accept={...}>`. */
export const ACCEPTED_MEDIA_MIME =
  'image/jpeg,image/png,image/webp,image/gif,image/avif,image/apng,video/mp4,video/webm,video/ogg,video/quicktime'

const ACCEPTED_MEDIA_MIME_SET: ReadonlySet<string> = new Set(ACCEPTED_MEDIA_MIME.split(','))

/** Result of importing one local file or remote URL. */
export interface PreparedMediaResult {
  media: ThemeMedia
  recommendedOverrides: VisualOverrides
  suggestedName: string
}

const STATS_GRID = 24
const DARK_LUMINANCE_THRESHOLD = 0.38
const HUE_BUCKET_COUNT = 12
const MIN_ACCENT_SATURATION = 0.15
const MIN_ACCENT_VALUE = 0.08
const BLUR_CACHE_MAX_EDGE = 480
const BLUR_RADIUS_PX = 24
const POSTER_MAX_EDGE = 1920
const THUMB_MAX_EDGE = 320
const VIDEO_FRAME_TIMEOUT_MS = 3000
const REMOTE_FETCH_TIMEOUT_MS = 15000
const CONTAIN_BLUR_MAX_ASPECT = 1.15
const PORTRAIT_TOP_ANCHOR_ASPECT = 0.7

const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(['mp4', 'm4v', 'webm', 'ogv', 'ogg', 'mov'])
const ANIMATED_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['gif', 'webp', 'apng'])
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  apng: 'image/apng',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogg: 'video/ogg',
  ogv: 'video/ogg',
  mov: 'video/quicktime',
}

// ---------------------------------------------------------------------------
// Small byte helpers (content sniffing never trusts the file extension)
// ---------------------------------------------------------------------------

function normalizeMime(mime: string): string {
  const [base] = mime.split(';')
  return (base ?? '').trim().toLowerCase()
}

function byteAt(bytes: Uint8Array, index: number): number {
  return bytes[index] ?? 0
}

function readUint32Be(bytes: Uint8Array, offset: number): number {
  return (
    ((byteAt(bytes, offset) << 24) |
      (byteAt(bytes, offset + 1) << 16) |
      (byteAt(bytes, offset + 2) << 8) |
      byteAt(bytes, offset + 3)) >>>
    0
  )
}

function readUint32Le(bytes: Uint8Array, offset: number): number {
  return (
    (byteAt(bytes, offset) |
      (byteAt(bytes, offset + 1) << 8) |
      (byteAt(bytes, offset + 2) << 16) |
      (byteAt(bytes, offset + 3) << 24)) >>>
    0
  )
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let text = ''
  for (let i = 0; i < length; i += 1) {
    text += String.fromCharCode(byteAt(bytes, offset + i))
  }
  return text
}

/** Index of `text` in `bytes` at or after `from`, or `-1` when absent. */
function indexOfAscii(bytes: Uint8Array, text: string, from: number): number {
  const last = bytes.length - text.length
  for (let i = Math.max(0, from); i <= last; i += 1) {
    if (bytes[i] !== text.charCodeAt(0)) continue
    let matched = true
    for (let j = 1; j < text.length; j += 1) {
      if (bytes[i + j] !== text.charCodeAt(j)) {
        matched = false
        break
      }
    }
    if (matched) return i
  }
  return -1
}

function isGifHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 6 &&
    byteAt(bytes, 0) === 0x47 &&
    byteAt(bytes, 1) === 0x49 &&
    byteAt(bytes, 2) === 0x46 &&
    byteAt(bytes, 3) === 0x38 &&
    (byteAt(bytes, 4) === 0x37 || byteAt(bytes, 4) === 0x39) &&
    byteAt(bytes, 5) === 0x61
  )
}

function isWebpHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    asciiAt(bytes, 0, 4) === 'RIFF' &&
    asciiAt(bytes, 8, 4) === 'WEBP'
  )
}

function isPngHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    byteAt(bytes, 0) === 0x89 &&
    byteAt(bytes, 1) === 0x50 &&
    byteAt(bytes, 2) === 0x4e &&
    byteAt(bytes, 3) === 0x47 &&
    byteAt(bytes, 4) === 0x0d &&
    byteAt(bytes, 5) === 0x0a &&
    byteAt(bytes, 6) === 0x1a &&
    byteAt(bytes, 7) === 0x0a
  )
}

function isJpegHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && byteAt(bytes, 0) === 0xff && byteAt(bytes, 1) === 0xd8 && byteAt(bytes, 2) === 0xff
}

function hasIsoBmffBrand(bytes: Uint8Array, brands: readonly string[]): boolean {
  return bytes.length >= 12 && asciiAt(bytes, 4, 4) === 'ftyp' && brands.includes(asciiAt(bytes, 8, 4))
}

function hasValidMediaHeader(bytes: Uint8Array, mime: string): boolean {
  switch (mime) {
    case 'image/jpeg': return isJpegHeader(bytes)
    case 'image/png':
    case 'image/apng': return isPngHeader(bytes)
    case 'image/gif': return isGifHeader(bytes)
    case 'image/webp': return isWebpHeader(bytes)
    case 'image/avif': return hasIsoBmffBrand(bytes, ['avif', 'avis'])
    case 'video/mp4': return hasIsoBmffBrand(bytes, ['isom', 'iso2', 'mp41', 'mp42', 'M4V ', 'avc1'])
    case 'video/quicktime': return hasIsoBmffBrand(bytes, ['qt  '])
    case 'video/webm': return bytes.length >= 4 && byteAt(bytes, 0) === 0x1a && byteAt(bytes, 1) === 0x45 && byteAt(bytes, 2) === 0xdf && byteAt(bytes, 3) === 0xa3
    case 'video/ogg': return asciiAt(bytes, 0, 4) === 'OggS'
    default: return false
  }
}

function assertPngDimensionsWithinBudget(bytes: Uint8Array): void {
  if (!isPngHeader(bytes)) return
  if (asciiAt(bytes, 12, 4) !== 'IHDR' || bytes.length < 24) {
    throw new Error('Image content is not a valid PNG container.')
  }
  const width = readUint32Be(bytes, 16)
  const height = readUint32Be(bytes, 20)
  if (width === 0 || height === 0 || width * height > MAX_MEDIA_PIXELS) {
    throw new Error(`Image dimensions exceed the ${MAX_MEDIA_PIXELS.toLocaleString()} pixel limit.`)
  }
}

function assertDecodedDimensionsWithinBudget(width: number, height: number): void {
  if (width <= 0 || height <= 0 || width * height > MAX_MEDIA_PIXELS) {
    throw new Error(`Decoded media dimensions exceed the ${MAX_MEDIA_PIXELS.toLocaleString()} pixel limit.`)
  }
}

// ---------------------------------------------------------------------------
// Animated image detection
// ---------------------------------------------------------------------------

interface GifScan {
  parsed: boolean
  frames: number
  controls: number
}

/** Walk GIF blocks properly so compressed pixel data is never miscounted. */
function scanGifBlocks(bytes: Uint8Array): GifScan {
  const result: GifScan = { parsed: false, frames: 0, controls: 0 }
  if (bytes.length < 13) return result

  const skipSubBlocks = (start: number): number => {
    let cursor = start
    while (cursor < bytes.length) {
      const size = byteAt(bytes, cursor)
      cursor += 1
      if (size === 0) return cursor
      cursor += size
    }
    return -1
  }

  let pos = 13 // 6-byte signature + 7-byte logical screen descriptor
  const screenFlags = byteAt(bytes, 10)
  if ((screenFlags & 0x80) !== 0) {
    pos += 3 * (1 << ((screenFlags & 0x07) + 1))
  }

  while (pos < bytes.length) {
    const marker = byteAt(bytes, pos)
    if (marker === 0x3b) {
      result.parsed = true
      return result
    }
    if (marker === 0x21) {
      if (byteAt(bytes, pos + 1) === 0xf9) result.controls += 1
      const next = skipSubBlocks(pos + 2)
      if (next < 0) return result
      pos = next
      continue
    }
    if (marker === 0x2c) {
      result.frames += 1
      if (pos + 10 > bytes.length) return result
      const imageFlags = byteAt(bytes, pos + 9)
      let cursor = pos + 10
      if ((imageFlags & 0x80) !== 0) {
        cursor += 3 * (1 << ((imageFlags & 0x07) + 1))
      }
      cursor += 1 // LZW minimum code size
      const next = skipSubBlocks(cursor)
      if (next < 0) return result
      pos = next
      continue
    }
    return result
  }
  return result
}

function isAnimatedGif(bytes: Uint8Array): boolean {
  const strict = scanGifBlocks(bytes)
  if (strict.parsed) return strict.frames >= 2 || strict.controls >= 2
  // Truncated / synthetic buffers: fall back to counting frame markers after
  // the 6-byte header, as specified for lightweight sniffing.
  let frames = 0
  let controls = 0
  for (let i = 6; i < bytes.length; i += 1) {
    if (bytes[i] === 0x2c) frames += 1
    else if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9) controls += 1
  }
  return frames >= 2 || controls >= 2
}

interface WebpScan {
  parsed: boolean
  animated: boolean
}

function scanWebpChunks(bytes: Uint8Array): WebpScan {
  let pos = 12
  while (pos + 8 <= bytes.length) {
    const fourcc = asciiAt(bytes, pos, 4)
    const size = readUint32Le(bytes, pos + 4)
    const dataStart = pos + 8
    if (fourcc === 'ANIM') return { parsed: true, animated: true }
    if (fourcc === 'VP8X') {
      if (dataStart >= bytes.length) return { parsed: false, animated: false }
      if ((byteAt(bytes, dataStart) & 0x02) !== 0) return { parsed: true, animated: true }
    }
    const next = dataStart + size + (size % 2)
    if (next <= pos || next > bytes.length) return { parsed: false, animated: false }
    pos = next
  }
  return { parsed: pos === bytes.length, animated: false }
}

function hasAnimatedWebpMarkers(bytes: Uint8Array): boolean {
  if (indexOfAscii(bytes, 'ANIM', 12) >= 0) return true
  let from = 12
  for (;;) {
    const index = indexOfAscii(bytes, 'VP8X', from)
    if (index < 0) return false
    // FourCC (4) + chunk size (4) + VP8X flags byte (1)
    if ((byteAt(bytes, index + 8) & 0x02) !== 0) return true
    from = index + 4
  }
}

function isAnimatedWebp(bytes: Uint8Array): boolean {
  const scan = scanWebpChunks(bytes)
  if (scan.parsed) return scan.animated
  return hasAnimatedWebpMarkers(bytes)
}

function isApng(bytes: Uint8Array): boolean {
  let pos = 8
  let endedCleanly = false
  while (pos + 8 <= bytes.length) {
    const length = readUint32Be(bytes, pos)
    const type = asciiAt(bytes, pos + 4, 4)
    // Per the APNG spec, `acTL` must appear before the first `IDAT`.
    if (type === 'acTL') return true
    if (type === 'IDAT') return false
    if (type === 'IEND') {
      endedCleanly = true
      break
    }
    const next = pos + 12 + length
    if (next <= pos || next > bytes.length) break
    pos = next
  }
  if (endedCleanly) return false
  // Malformed / synthetic buffers: fall back to marker order.
  const actl = indexOfAscii(bytes, 'acTL', 8)
  if (actl < 0) return false
  const idat = indexOfAscii(bytes, 'IDAT', 8)
  return idat < 0 || actl < idat
}

/**
 * Content-sniff animated images. Detects multi-frame GIFs, animated WebP
 * (`ANIM` chunk or the VP8X animation flag), and APNG (`acTL` before `IDAT`).
 * `image/apng` is always treated as animated.
 */
export function detectAnimatedImage(bytes: Uint8Array, mime: string): boolean {
  if (normalizeMime(mime) === 'image/apng') return true
  if (bytes.length === 0) return false
  if (isGifHeader(bytes)) return isAnimatedGif(bytes)
  if (isWebpHeader(bytes)) return isAnimatedWebp(bytes)
  if (isPngHeader(bytes)) return isApng(bytes)
  return false
}

// ---------------------------------------------------------------------------
// Smart initial overrides
// ---------------------------------------------------------------------------

/**
 * Suggest non-intrusive overrides for a freshly imported asset.
 *
 * - Wide landscape (aspect >= 1.15): `cover` fills the viewport naturally.
 * - Portrait / square (aspect < 1.15): `contain-blur` avoids cropping faces.
 * - Tall portraits (aspect < 0.7): anchor to the `top` so the subject's head
 *   and upper body stay in frame.
 *
 * Never touches color scheme binding or scrims: host theme choice stays intact.
 */
export function recommendInitialOverrides(meta: {
  width: number
  height: number
  isDark: boolean
  kind: MediaKind
}): VisualOverrides {
  const { width, height } = meta
  if (!(width > 0) || !(height > 0)) return {}
  const aspect = width / height
  if (aspect >= CONTAIN_BLUR_MAX_ASPECT) {
    return { tilingMode: 'cover', anchor: 'center' }
  }
  return {
    tilingMode: 'contain-blur',
    anchor: aspect < PORTRAIT_TOP_ANCHOR_ASPECT ? 'top' : 'center',
  }
}

// ---------------------------------------------------------------------------
// Canvas helpers
// ---------------------------------------------------------------------------

type Canvas2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
type DrawableCanvas = HTMLCanvasElement | OffscreenCanvas

interface CanvasSurface {
  canvas: DrawableCanvas
  ctx: Canvas2D
}

function createCanvasSurface(width: number, height: number): CanvasSurface | null {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const canvas = new OffscreenCanvas(w, h)
      const ctx = canvas.getContext('2d')
      if (ctx !== null) return { canvas, ctx }
    } catch {
      // Fall through to a DOM canvas.
    }
  }
  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (ctx !== null) return { canvas, ctx }
    } catch {
      return null
    }
  }
  return null
}

function encodeOnce(canvas: DrawableCanvas, type: string, quality: number): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas) {
    return canvas.convertToBlob({ type, quality }).catch(() => null)
  }
  return new Promise((resolve) => {
    try {
      ;(canvas as HTMLCanvasElement).toBlob((blob) => resolve(blob), type, quality)
    } catch {
      resolve(null)
    }
  })
}

async function encodeCanvasBlob(canvas: DrawableCanvas, quality: number): Promise<Blob | null> {
  const candidates = ['image/webp', 'image/jpeg', 'image/png'] as const
  for (const type of candidates) {
    const blob = await encodeOnce(canvas, type, quality)
    if (blob !== null && blob.size > 0) return blob
  }
  return null
}

/** Cover-fit `source` into the target canvas plus a transparent-free bleed margin. */
function drawCoverWithBleed(
  ctx: Canvas2D,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
  bleed: number,
): void {
  const areaWidth = targetWidth + bleed * 2
  const areaHeight = targetHeight + bleed * 2
  const scale = Math.max(areaWidth / sourceWidth, areaHeight / sourceHeight)
  const drawWidth = sourceWidth * scale
  const drawHeight = sourceHeight * scale
  const dx = -bleed + (areaWidth - drawWidth) / 2
  const dy = -bleed + (areaHeight - drawHeight) / 2
  ctx.drawImage(source, dx, dy, drawWidth, drawHeight)
}

/**
 * Sample a 24x24 grid of `bitmap` for perceived luminance (ITU-R BT.601,
 * `< 0.38` means dark) and a hue-bucketed, saturation-weighted dominant accent
 * clamped through `clampAccentColor`. Returns empty values when canvas is
 * unavailable.
 */
export function sampleBitmapStats(bitmap: ImageBitmap): { isDark: boolean; dominantAccent: string } {
  let surface: CanvasSurface | null
  try {
    surface = createCanvasSurface(STATS_GRID, STATS_GRID)
  } catch {
    surface = null
  }
  if (surface === null) return { isDark: false, dominantAccent: '' }

  try {
    const { ctx } = surface
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(bitmap, 0, 0, STATS_GRID, STATS_GRID)
    const { data } = ctx.getImageData(0, 0, STATS_GRID, STATS_GRID)

    const bucketWeight = new Array<number>(HUE_BUCKET_COUNT).fill(0)
    const bucketR = new Array<number>(HUE_BUCKET_COUNT).fill(0)
    const bucketG = new Array<number>(HUE_BUCKET_COUNT).fill(0)
    const bucketB = new Array<number>(HUE_BUCKET_COUNT).fill(0)

    let totalLuma = 0
    let opaqueWeight = 0
    let sumR = 0
    let sumG = 0
    let sumB = 0

    for (let i = 0; i + 3 < data.length; i += 4) {
      const r = data[i] ?? 0
      const g = data[i + 1] ?? 0
      const b = data[i + 2] ?? 0
      const a = data[i + 3] ?? 0
      if (a < 16) continue
      const alpha = a / 255
      opaqueWeight += alpha
      totalLuma += ((0.299 * r + 0.587 * g + 0.114 * b) / 255) * alpha
      sumR += r * alpha
      sumG += g * alpha
      sumB += b * alpha

      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      const delta = max - min
      if (delta === 0 || max === 0) continue
      const saturation = delta / max
      const value = max / 255
      if (saturation < MIN_ACCENT_SATURATION || value < MIN_ACCENT_VALUE) continue

      let hue: number
      if (max === r) hue = ((g - b) / delta) % 6
      else if (max === g) hue = (b - r) / delta + 2
      else hue = (r - g) / delta + 4
      let degrees = hue * 60
      if (degrees < 0) degrees += 360
      const bucketIndex = Math.min(HUE_BUCKET_COUNT - 1, Math.floor((degrees / 360) * HUE_BUCKET_COUNT))
      const weight = saturation * (0.25 + 0.75 * value) * alpha
      bucketWeight[bucketIndex] = (bucketWeight[bucketIndex] ?? 0) + weight
      bucketR[bucketIndex] = (bucketR[bucketIndex] ?? 0) + r * weight
      bucketG[bucketIndex] = (bucketG[bucketIndex] ?? 0) + g * weight
      bucketB[bucketIndex] = (bucketB[bucketIndex] ?? 0) + b * weight
    }

    const isDark = opaqueWeight > 0 && totalLuma / opaqueWeight < DARK_LUMINANCE_THRESHOLD
    if (opaqueWeight <= 0) return { isDark: false, dominantAccent: '' }

    let bestBucket = -1
    let bestWeight = 0
    for (let i = 0; i < HUE_BUCKET_COUNT; i += 1) {
      const weight = bucketWeight[i] ?? 0
      if (weight > bestWeight) {
        bestWeight = weight
        bestBucket = i
      }
    }

    let accentR: number
    let accentG: number
    let accentB: number
    if (bestBucket >= 0 && bestWeight > 0) {
      accentR = (bucketR[bestBucket] ?? 0) / bestWeight
      accentG = (bucketG[bestBucket] ?? 0) / bestWeight
      accentB = (bucketB[bestBucket] ?? 0) / bestWeight
    } else {
      accentR = sumR / opaqueWeight
      accentG = sumG / opaqueWeight
      accentB = sumB / opaqueWeight
    }

    const rawHex = rgbToHex(accentR, accentG, accentB)
    return {
      isDark,
      dominantAccent: clampAccentColor(rawHex, isDark ? 'dark' : 'light'),
    }
  } catch {
    return { isDark: false, dominantAccent: '' }
  }
}

function channelHex(value: number): string {
  const clamped = Math.min(255, Math.max(0, Math.round(value)))
  return clamped.toString(16).padStart(2, '0')
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${channelHex(r)}${channelHex(g)}${channelHex(b)}`
}

// ---------------------------------------------------------------------------
// Offscreen caches
// ---------------------------------------------------------------------------

/**
 * Pre-render a small static blurred backdrop for `contain-blur` tiling.
 * Output is capped at 480px on its longest edge; drawing with a bleed margin
 * keeps the blurred edges opaque. Returns `null` when canvas is unavailable.
 */
export async function renderOffscreenBlurBlob(
  source: CanvasImageSource,
  width: number,
  height: number,
): Promise<Blob | null> {
  if (!(width > 0) || !(height > 0)) return null
  const scale = Math.min(1, BLUR_CACHE_MAX_EDGE / Math.max(width, height))
  const targetWidth = Math.max(1, Math.round(width * scale))
  const targetHeight = Math.max(1, Math.round(height * scale))
  const surface = createCanvasSurface(targetWidth, targetHeight)
  if (surface === null) return null

  try {
    const { ctx } = surface
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'medium'
    ctx.filter = `blur(${BLUR_RADIUS_PX}px)`
    const bleed = Math.max(32, Math.ceil(Math.min(targetWidth, targetHeight) * 0.12))
    drawCoverWithBleed(ctx, source, width, height, targetWidth, targetHeight, bleed)
    ctx.filter = 'none'
    return await encodeCanvasBlob(surface.canvas, 0.82)
  } catch {
    return null
  }
}

async function renderScaledBlob(
  source: CanvasImageSource,
  width: number,
  height: number,
  maxEdge: number,
  quality: number,
): Promise<Blob | null> {
  if (!(width > 0) || !(height > 0)) return null
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  const targetWidth = Math.max(1, Math.round(width * scale))
  const targetHeight = Math.max(1, Math.round(height * scale))
  const surface = createCanvasSurface(targetWidth, targetHeight)
  if (surface === null) return null

  try {
    const { ctx } = surface
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, 0, 0, targetWidth, targetHeight)
    return await encodeCanvasBlob(surface.canvas, quality)
  } catch {
    return null
  }
}

/** Render the static first-frame poster (<=1920px edge) and card thumbnail (<=320px edge). */
export async function renderPosterAndThumb(
  source: CanvasImageSource,
  width: number,
  height: number,
): Promise<{ posterBlob: Blob | null; thumbBlob: Blob | null }> {
  const [posterBlob, thumbBlob] = await Promise.all([
    renderScaledBlob(source, width, height, POSTER_MAX_EDGE, 0.86),
    renderScaledBlob(source, width, height, THUMB_MAX_EDGE, 0.82),
  ])
  return { posterBlob, thumbBlob }
}

// ---------------------------------------------------------------------------
// Bitmap / video frame helpers
// ---------------------------------------------------------------------------

async function decodeBitmap(blob: Blob): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap !== 'function') return null
  try {
    return await createImageBitmap(blob)
  } catch {
    return null
  }
}

function closeBitmap(bitmap: ImageBitmap): void {
  if (typeof bitmap.close === 'function') bitmap.close()
}

interface VideoFrameHandle {
  source: CanvasImageSource
  width: number
  height: number
  cleanup: () => void
}

/**
 * Best-effort first-frame extraction through a detached `<video>` element.
 * Resolves `null` immediately without a DOM and after a short timeout when the
 * codec cannot be decoded, so imports never hang.
 */
function extractVideoFirstFrame(blob: Blob): Promise<VideoFrameHandle | null> {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    let settled = false
    let objectUrl = ''
    let video: HTMLVideoElement | null = null
    let timer: ReturnType<typeof setTimeout> | null = null

    function cleanupVideo(): void {
      if (video !== null) {
        video.removeEventListener('loadeddata', onReady)
        video.removeEventListener('error', onError)
        try {
          video.removeAttribute('src')
          if (typeof video.load === 'function') video.load()
        } catch {
          // Detached / fake media elements may not implement load().
        }
        video = null
      }
      if (objectUrl !== '') {
        try {
          URL.revokeObjectURL(objectUrl)
        } catch {
          // Ignore revoke failures from synthetic URL implementations.
        }
        objectUrl = ''
      }
    }

    function finish(handle: VideoFrameHandle | null): void {
      if (settled) return
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (handle === null) {
        cleanupVideo()
        resolve(null)
        return
      }
      if (video !== null) {
        video.removeEventListener('loadeddata', onReady)
        video.removeEventListener('error', onError)
      }
      resolve(handle)
    }

    function onReady(): void {
      if (video === null) return
      const width = video.videoWidth
      const height = video.videoHeight
      if (!(width > 0) || !(height > 0)) {
        finish(null)
        return
      }
      const readyVideo = video
      finish({
        source: readyVideo,
        width,
        height,
        cleanup: cleanupVideo,
      })
    }

    function onError(): void {
      finish(null)
    }

    try {
      video = document.createElement('video')
      video.preload = 'auto'
      video.muted = true
      video.playsInline = true
      video.addEventListener('loadeddata', onReady)
      video.addEventListener('error', onError)
      objectUrl = URL.createObjectURL(blob)
      video.src = objectUrl
      if (typeof video.load === 'function') video.load()
      timer = setTimeout(() => finish(null), VIDEO_FRAME_TIMEOUT_MS)
    } catch {
      finish(null)
    }
  })
}

// ---------------------------------------------------------------------------
// Naming helpers
// ---------------------------------------------------------------------------

function stripExtension(name: string): string {
  const trimmed = name.trim()
  const lastDot = trimmed.lastIndexOf('.')
  if (lastDot > 0) return trimmed.slice(0, lastDot).trim()
  return trimmed
}

function suggestNameFromFileName(fileName: string): string {
  const stripped = stripExtension(fileName)
  return stripped === '' ? 'Untitled Media' : stripped
}

function fileNameFromUrl(url: URL): string {
  const segments = url.pathname.split('/').filter((segment) => segment !== '')
  const last = segments.length > 0 ? (segments[segments.length - 1] ?? '') : ''
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

function suggestNameFromUrl(url: URL): string {
  const stripped = stripExtension(fileNameFromUrl(url))
  if (stripped !== '') return stripped
  const host = url.hostname.replace(/^www\./, '')
  return host === '' ? 'Remote Media' : host
}

function extensionFromPath(pathname: string): string {
  const last = pathname.split('/').pop() ?? ''
  const dot = last.lastIndexOf('.')
  return dot > 0 ? last.slice(dot + 1).toLowerCase() : ''
}

function guessKindFromUrl(url: URL): MediaKind {
  const extension = extensionFromPath(url.pathname)
  if (VIDEO_EXTENSIONS.has(extension)) return 'video'
  if (ANIMATED_IMAGE_EXTENSIONS.has(extension)) return 'animated-image'
  return 'image'
}

// ---------------------------------------------------------------------------
// Local import
// ---------------------------------------------------------------------------

/**
 * Validate, store, and inspect a user-selected media file.
 *
 * The original bytes are always stored untouched (animated GIF/WebP/APNG are
 * never re-encoded). Bitmap decoding and cache rendering are best-effort:
 * when unavailable the media still imports with zeroed dimensions and empty
 * cache keys. Rejects empty/unsupported MIME types, zero-byte files, and
 * files over {@link MAX_MEDIA_BYTES}.
 */
export async function importLocalMediaFile(file: File): Promise<PreparedMediaResult> {
  const mime = normalizeMime(file.type)
  if (mime === '' || !ACCEPTED_MEDIA_MIME_SET.has(mime)) {
    throw new Error(`Unsupported media type: ${file.type === '' ? '(empty)' : file.type}`)
  }
  if (file.size > MAX_MEDIA_BYTES) {
    throw new Error(`Media file exceeds the ${MAX_MEDIA_BYTES / (1024 * 1024)} MB limit.`)
  }
  if (file.size === 0) {
    throw new Error('Media file is empty.')
  }

  const bytes = new Uint8Array(await file.slice(0, Math.min(file.size, 64 * 1024 * 1024)).arrayBuffer())
  if (!hasValidMediaHeader(bytes, mime)) {
    throw new Error('Media content does not match its declared type.')
  }

  const isVideo = mime.startsWith('video/')
  let kind: MediaKind
  if (isVideo) {
    kind = 'video'
  } else {
    assertPngDimensionsWithinBudget(bytes)
    kind = detectAnimatedImage(bytes, mime) ? 'animated-image' : 'image'
  }

  const blobKey = await putBlob(file)
  const createdKeys: string[] = [blobKey]

  const storeCache = async (blob: Blob | null): Promise<string> => {
    if (blob === null || blob.size === 0) return ''
    try {
      const key = await putBlob(blob)
      createdKeys.push(key)
      return key
    } catch {
      return ''
    }
  }

  try {
    let width = 0
    let height = 0
    let isDark = false
    let dominantAccent = ''
    let blurCacheKey = ''
    let posterKey = ''
    let thumbKey = ''

    if (isVideo) {
      const frame = await extractVideoFirstFrame(file)
      if (frame !== null) {
        try {
          width = frame.width
          height = frame.height
          assertDecodedDimensionsWithinBudget(width, height)
          const stats = sampleBitmapStats(frame.source as unknown as ImageBitmap)
          isDark = stats.isDark
          dominantAccent = stats.dominantAccent
          const rendered = await renderPosterAndThumb(frame.source, width, height)
          posterKey = await storeCache(rendered.posterBlob)
          thumbKey = await storeCache(rendered.thumbBlob)
          const blurBlob = await renderOffscreenBlurBlob(frame.source, width, height)
          blurCacheKey = await storeCache(blurBlob)
        } finally {
          frame.cleanup()
        }
      }
    } else {
      const bitmap = await decodeBitmap(file)
      if (bitmap !== null) {
        try {
          width = bitmap.width
          height = bitmap.height
          assertDecodedDimensionsWithinBudget(width, height)
          const stats = sampleBitmapStats(bitmap)
          isDark = stats.isDark
          dominantAccent = stats.dominantAccent
          const rendered = await renderPosterAndThumb(bitmap, width, height)
          thumbKey = await storeCache(rendered.thumbBlob)
          // Animated images freeze to their static first frame when paused.
          if (kind === 'animated-image') posterKey = await storeCache(rendered.posterBlob)
          const blurBlob = await renderOffscreenBlurBlob(bitmap, width, height)
          blurCacheKey = await storeCache(blurBlob)
        } finally {
          closeBitmap(bitmap)
        }
      }
    }

    const media: ThemeMedia = {
      kind,
      blobKey,
      remoteUrl: '',
      blurCacheKey,
      posterKey,
      thumbKey,
      width,
      height,
      isDark,
      dominantAccent,
      fallbackGradient: buildFallbackGradient(dominantAccent, isDark),
    }
    return {
      media,
      recommendedOverrides: recommendInitialOverrides({ width, height, isDark, kind }),
      suggestedName: suggestNameFromFileName(file.name),
    }
  } catch (error) {
    await deleteBlobs(createdKeys).catch(() => undefined)
    throw error
  }
}

// ---------------------------------------------------------------------------
// Remote import
// ---------------------------------------------------------------------------

function buildRemoteFallback(parsed: URL, sourceUrl: string): PreparedMediaResult {
  const kind = guessKindFromUrl(parsed)
  const media: ThemeMedia = {
    kind,
    blobKey: '',
    remoteUrl: sourceUrl,
    blurCacheKey: '',
    posterKey: '',
    thumbKey: '',
    width: 0,
    height: 0,
    isDark: false,
    dominantAccent: '',
    fallbackGradient: buildFallbackGradient('', false),
  }
  return {
    media,
    recommendedOverrides: recommendInitialOverrides({ width: 0, height: 0, isDark: false, kind }),
    suggestedName: suggestNameFromUrl(parsed),
  }
}

/**
 * Import an http(s) media URL.
 *
 * Tries a CORS fetch and caches the bytes locally through
 * {@link importLocalMediaFile} (keeping `remoteUrl` set as a fallback). When
 * CORS, the network, or the response blocks caching, resolves with a
 * remote-hosted `ThemeMedia` (`blobKey: ''`, `remoteUrl` set) instead of
 * failing, so remote wallpapers still work. Invalid / non-http(s) URLs reject.
 */
export async function importRemoteMediaUrl(url: string): Promise<PreparedMediaResult> {
  const raw = url.trim()
  if (raw === '') throw new Error('Media URL is empty.')
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('Invalid media URL.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https media URLs are supported.')
  }

  if (typeof fetch === 'function') {
    const controller = typeof AbortController === 'function' ? new AbortController() : undefined
    const timer = controller === undefined ? undefined : setTimeout(() => controller.abort(), REMOTE_FETCH_TIMEOUT_MS)
    try {
      const response = await fetch(parsed.href, {
        mode: 'cors',
        ...(controller === undefined ? {} : { signal: controller.signal }),
      })
      if (response.ok) {
        const fetched = await readRemoteBlobWithinLimit(response, MAX_MEDIA_BYTES)
        const declaredMime = fetched === null ? '' : normalizeMime(fetched.type)
        const extensionMime = MIME_BY_EXTENSION[extensionFromPath(parsed.pathname)] ?? ''
        const effectiveMime =
          declaredMime === '' || declaredMime === 'application/octet-stream' ? extensionMime : declaredMime
        if (
          fetched !== null &&
          ACCEPTED_MEDIA_MIME_SET.has(effectiveMime) &&
          fetched.size > 0 &&
          fetched.size <= MAX_MEDIA_BYTES
        ) {
          const fileName = fileNameFromUrl(parsed) || 'remote-media'
          const file = new File([fetched], fileName, { type: effectiveMime })
          const prepared = await importLocalMediaFile(file)
          return {
            ...prepared,
            media: { ...prepared.media, remoteUrl: raw },
          }
        }
      }
    } catch {
      // CORS / network / decode failure: degrade to remote-hosted media below.
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
  return buildRemoteFallback(parsed, raw)
}

/**
 * Read a fetch response into a Blob without ever buffering more than `limit`
 * bytes. The Content-Length header is only a hint: streams that lie about (or
 * omit) their size are counted chunk by chunk and cancelled once over budget.
 * Returns `null` when the body is empty or exceeds the budget.
 */
async function readRemoteBlobWithinLimit(response: Response, limit: number): Promise<Blob | null> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  const mime = normalizeMime(response.headers.get('content-type') ?? '')
  if (response.body === null) {
    const blob = await response.blob()
    if (blob.size === 0 || blob.size > limit) return null
    return new Blob([blob], { type: mime || blob.type })
  }
  const reader = response.body.getReader()
  const chunks: BlobPart[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value === undefined) continue
      total += value.byteLength
      if (total > limit) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(value as unknown as BlobPart)
    }
  } finally {
    reader.releaseLock()
  }
  if (total === 0) return null
  return new Blob(chunks, { type: mime || 'application/octet-stream' })
}

// ---------------------------------------------------------------------------
// Lazy blur cache
// ---------------------------------------------------------------------------

/**
 * Ensure a locally stored still image has a pre-rendered `contain-blur` cache.
 * Returns `media` unchanged when a cache key already exists, the media is
 * remote-hosted, the blob is missing, or decoding/rendering is unavailable.
 */
export async function ensureBlurCacheForMedia(media: ThemeMedia): Promise<ThemeMedia> {
  if (media.blurCacheKey !== '' || media.blobKey === '') return media
  const blob = await getBlob(media.blobKey)
  if (blob === null) return media
  const bitmap = await decodeBitmap(blob)
  if (bitmap === null) return media
  try {
    const width = bitmap.width > 0 ? bitmap.width : media.width
    const height = bitmap.height > 0 ? bitmap.height : media.height
    const blurBlob = await renderOffscreenBlurBlob(bitmap, width, height)
    if (blurBlob === null || blurBlob.size === 0) return media
    const key = await putBlob(blurBlob)
    return { ...media, blurCacheKey: key }
  } catch {
    return media
  } finally {
    closeBitmap(bitmap)
  }
}
