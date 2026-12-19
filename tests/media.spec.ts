import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildFallbackGradient, clampAccentColor } from '../src/client/color.ts'
import {
  BLOB_STORE,
  MEDIA_DB_NAME,
  MEDIA_DB_VERSION,
  deleteBlob,
  deleteBlobs,
  getBlob,
  listBlobKeys,
  newBlobKey,
  pruneUnusedBlobs,
  putBlob,
} from '../src/client/media-db.ts'
import {
  ACCEPTED_MEDIA_MIME,
  MAX_MEDIA_BYTES,
  MAX_MEDIA_PIXELS,
  detectAnimatedImage,
  ensureBlurCacheForMedia,
  importLocalMediaFile,
  importRemoteMediaUrl,
  recommendInitialOverrides,
  renderOffscreenBlurBlob,
  renderPosterAndThumb,
  sampleBitmapStats,
} from '../src/client/media-pipeline.ts'
import { BUILTIN_WALLPAPER_IDS, BUILTIN_WALLPAPER_KEYS, type ThemeMedia } from '../src/theme-schema.ts'

// ---------------------------------------------------------------------------
// Synthetic media builders
// ---------------------------------------------------------------------------

function bytesFrom(text: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff
  return out
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0
  for (const part of parts) total += part.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function u32be(value: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff])
}

function u32le(value: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff])
}

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function pngChunk(type: string, data: Uint8Array = new Uint8Array()): Uint8Array<ArrayBuffer> {
  // CRC bytes are zero: the sniffer only reads chunk lengths and FourCCs.
  return concatBytes(u32be(data.length), bytesFrom(type), data, new Uint8Array(4))
}

function makePng(options: { animated?: boolean; actlAfterIdat?: boolean } = {}): Uint8Array<ArrayBuffer> {
  const ihdr = pngChunk('IHDR', new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]))
  const actl = pngChunk('acTL', new Uint8Array([0, 0, 0, 2, 0, 0, 0, 0]))
  const idat = pngChunk('IDAT', new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01]))
  const iend = pngChunk('IEND')
  if (options.animated === true) {
    return options.actlAfterIdat === true
      ? concatBytes(PNG_SIGNATURE, ihdr, idat, actl, iend)
      : concatBytes(PNG_SIGNATURE, ihdr, actl, idat, iend)
  }
  return concatBytes(PNG_SIGNATURE, ihdr, idat, iend)
}

function webpChunk(fourcc: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const pad = data.length % 2 === 1 ? new Uint8Array(1) : new Uint8Array(0)
  return concatBytes(bytesFrom(fourcc), u32le(data.length), data, pad)
}

function makeWebp(options: { anim?: boolean; vp8xFlags?: number } = {}): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = []
  if (options.vp8xFlags !== undefined) {
    chunks.push(webpChunk('VP8X', new Uint8Array([options.vp8xFlags, 0, 0, 0, 0, 0, 0, 0, 0, 0])))
  }
  if (options.anim === true) {
    chunks.push(webpChunk('ANIM', new Uint8Array([0, 0, 0, 0, 0, 0])))
  }
  chunks.push(webpChunk('VP8 ', new Uint8Array([1, 2, 3, 4, 5, 6])))
  const body = concatBytes(...chunks)
  return concatBytes(bytesFrom('RIFF'), u32le(4 + body.length), bytesFrom('WEBP'), body)
}

function gifImageBlock(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([
    0x2c,
    0,
    0,
    0,
    0,
    1,
    0,
    1,
    0,
    0, // descriptor: 1x1, no local color table
    0x02, // LZW minimum code size
    0x02,
    0x4c,
    0x01, // one data sub-block
    0x00, // block terminator
  ])
}

function gifGraphicControl(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00])
}

function makeGif(options: { frames?: number; controls?: number } = {}): Uint8Array<ArrayBuffer> {
  const frames = options.frames ?? 1
  const controls = options.controls ?? 0
  const parts: Uint8Array[] = [
    bytesFrom('GIF89a'),
    new Uint8Array([1, 0, 1, 0, 0x00, 0, 0]), // logical screen descriptor, no global color table
  ]
  for (let frame = 0; frame < frames; frame += 1) {
    for (let control = 0; control < controls; control += 1) parts.push(gifGraphicControl())
    parts.push(gifImageBlock())
  }
  parts.push(new Uint8Array([0x3b]))
  return concatBytes(...parts)
}

// ---------------------------------------------------------------------------
// Fake canvas / bitmap / video environment
// ---------------------------------------------------------------------------

const GRID = 24

interface FakeCanvasDraw {
  width: number
  height: number
  filter: string
  args: number[]
}

interface FakeContext2D {
  filter: string
  imageSmoothingEnabled: boolean
  imageSmoothingQuality: string
  drawImage: (...args: unknown[]) => void
  getImageData: (x: number, y: number, width: number, height: number) => {
    data: Uint8ClampedArray
    width: number
    height: number
  }
}

let fakeCanvasDraws: FakeCanvasDraw[] = []
let fakeCanvasPixels: Uint8ClampedArray = new Uint8ClampedArray(GRID * GRID * 4)

class FakeOffscreenCanvas {
  width: number
  height: number

  constructor(width: number, height: number) {
    this.width = width
    this.height = height
  }

  getContext(): FakeContext2D {
    const ctx: FakeContext2D = {
      filter: 'none',
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
      drawImage: (...args: unknown[]): void => {
        fakeCanvasDraws.push({
          width: this.width,
          height: this.height,
          filter: ctx.filter,
          args: args.filter((arg): arg is number => typeof arg === 'number'),
        })
      },
      getImageData: (_x: number, _y: number, width: number, height: number) => ({
        data: fakeCanvasPixels,
        width,
        height,
      }),
    }
    return ctx
  }

  async convertToBlob(options?: { type?: string; quality?: number }): Promise<Blob> {
    const type = options?.type ?? 'image/png'
    return new Blob([`fake:${this.width}x${this.height}:${type}`], { type })
  }
}

function fillPixels(r: number, g: number, b: number, a = 255): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(GRID * GRID * 4)
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = r
    pixels[i + 1] = g
    pixels[i + 2] = b
    pixels[i + 3] = a
  }
  return pixels
}

function installFakeCanvas(pixels: Uint8ClampedArray = fillPixels(100, 0, 0)): void {
  fakeCanvasDraws = []
  fakeCanvasPixels = pixels
  vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas)
}

function installFakeBitmap(width = 1600, height = 900): { width: number; height: number; close: ReturnType<typeof vi.fn> } {
  const bitmap = { width, height, close: vi.fn() }
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => bitmap),
  )
  return bitmap
}

class FakeVideoElement extends EventTarget {
  videoWidth = 1280
  videoHeight = 720
  preload = ''
  muted = false
  playsInline = false
  src = ''
  private loaded = false
  load = vi.fn(() => {
    if (this.loaded) return
    this.loaded = true
    queueMicrotask(() => {
      this.dispatchEvent(new Event('loadeddata'))
    })
  })

  removeAttribute(name: string): void {
    if (name === 'src') this.src = ''
  }
}

function deleteMediaDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(MEDIA_DB_NAME)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error ?? new Error('Failed to delete the media database'))
    request.onblocked = () => reject(new Error('Deleting the media database was blocked'))
  })
}

beforeEach(async () => {
  await deleteMediaDatabase()
  fakeCanvasDraws = []
  fakeCanvasPixels = fillPixels(100, 0, 0)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fakeCanvasDraws = []
})

// ---------------------------------------------------------------------------
// media-db.ts
// ---------------------------------------------------------------------------

describe('media-db', () => {
  it('exposes the documented database constants', () => {
    expect(MEDIA_DB_NAME).toBe('dsh-custom-theme-assets')
    expect(MEDIA_DB_VERSION).toBe(1)
    expect(BLOB_STORE).toBe('blobs')
  })

  it('creates the database with the blobs object store', async () => {
    const key = await putBlob(new Blob(['hello'], { type: 'text/plain' }), 'probe')
    expect(key).toBe('probe')

    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(MEDIA_DB_NAME, MEDIA_DB_VERSION)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error('open failed'))
    })
    try {
      expect(db.version).toBe(MEDIA_DB_VERSION)
      expect(db.objectStoreNames.contains(BLOB_STORE)).toBe(true)
    } finally {
      db.close()
    }
  })

  it('reports a blocked database upgrade instead of waiting forever', async () => {
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      const request = {} as IDBOpenDBRequest
      queueMicrotask(() => request.onblocked?.(new Event('blocked') as IDBVersionChangeEvent))
      return request
    })
    await expect(putBlob(new Blob(['asset']))).rejects.toThrow(/upgrade is blocked/i)
  })

  it('putBlob resolves with the key and getBlob round-trips the blob', async () => {
    const blob = new Blob(['wallpaper-bytes'], { type: 'image/png' })
    const key = await putBlob(blob)
    expect(key).not.toBe('')

    const stored = await getBlob(key)
    expect(stored).not.toBeNull()
    expect(stored?.type).toBe('image/png')
    expect(await stored?.text()).toBe('wallpaper-bytes')

    const customKey = await putBlob(new Blob(['second']), 'custom-key')
    expect(customKey).toBe('custom-key')
    const custom = await getBlob('custom-key')
    expect(custom).not.toBeNull()
    expect(await custom!.text()).toBe('second')
  })

  it('getBlob returns null for empty and missing keys', async () => {
    expect(await getBlob('')).toBeNull()
    expect(await getBlob('missing')).toBeNull()
    await putBlob(new Blob(['x']), 'present')
    expect(await getBlob('')).toBeNull()
    expect(await getBlob('missing')).toBeNull()
  })

  it('newBlobKey returns unique, non-empty keys', () => {
    const keys = new Set(Array.from({ length: 20 }, () => newBlobKey()))
    expect(keys.size).toBe(20)
    for (const key of keys) {
      expect(key).toMatch(/^media-/)
    }
  })

  it('deleteBlob and deleteBlobs remove entries; deleteBlobs uses one transaction', async () => {
    await putBlob(new Blob(['a']), 'a')
    await putBlob(new Blob(['b']), 'b')
    await putBlob(new Blob(['c']), 'c')

    await deleteBlob('')
    await deleteBlob('missing')
    await deleteBlob('a')
    expect(await getBlob('a')).toBeNull()
    expect(await getBlob('b')).not.toBeNull()

    await deleteBlobs([])
    expect((await listBlobKeys()).sort()).toEqual(['b', 'c'])

    const transactionSpy = vi.spyOn(IDBDatabase.prototype, 'transaction')
    await deleteBlobs(['b', 'c', 'b', ''])
    expect(transactionSpy).toHaveBeenCalledTimes(1)
    transactionSpy.mockRestore()
    expect(await listBlobKeys()).toEqual([])
  })

  it('listBlobKeys returns every stored key', async () => {
    expect(await listBlobKeys()).toEqual([])
    await putBlob(new Blob(['1']), 'one')
    await putBlob(new Blob(['2']), 'two')
    expect((await listBlobKeys()).sort()).toEqual(['one', 'two'])
  })

  it('pruneUnusedBlobs removes only unlisted keys and reports the count', async () => {
    await putBlob(new Blob(['1']), 'keep-original')
    await putBlob(new Blob(['2']), 'keep-thumb')
    await putBlob(new Blob(['3']), 'orphan-a')
    await putBlob(new Blob(['4']), 'orphan-b')

    const deleted = await pruneUnusedBlobs(new Set(['keep-original', 'keep-thumb']))
    expect(deleted).toBe(2)
    expect((await listBlobKeys()).sort()).toEqual(['keep-original', 'keep-thumb'])

    expect(await pruneUnusedBlobs(new Set(['keep-original', 'keep-thumb']))).toBe(0)
    expect(await pruneUnusedBlobs(new Set())).toBe(2)
    expect(await listBlobKeys()).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// detectAnimatedImage
// ---------------------------------------------------------------------------

describe('detectAnimatedImage', () => {
  it('distinguishes static PNG from APNG', () => {
    expect(detectAnimatedImage(makePng(), 'image/png')).toBe(false)
    expect(detectAnimatedImage(makePng({ animated: true }), 'image/png')).toBe(true)
    expect(detectAnimatedImage(makePng({ animated: true, actlAfterIdat: true }), 'image/png')).toBe(false)
    expect(detectAnimatedImage(makePng(), 'image/apng')).toBe(true)
    expect(detectAnimatedImage(new Uint8Array(), 'image/apng')).toBe(true)
    expect(detectAnimatedImage(new Uint8Array(), 'image/png')).toBe(false)
  })

  it('distinguishes static WebP from animated WebP (ANIM chunk or VP8X flag)', () => {
    expect(detectAnimatedImage(makeWebp(), 'image/webp')).toBe(false)
    expect(detectAnimatedImage(makeWebp({ vp8xFlags: 0x10 }), 'image/webp')).toBe(false)
    expect(detectAnimatedImage(makeWebp({ anim: true }), 'image/webp')).toBe(true)
    expect(detectAnimatedImage(makeWebp({ vp8xFlags: 0x02 }), 'image/webp')).toBe(true)
    expect(detectAnimatedImage(makeWebp({ vp8xFlags: 0x12, anim: true }), 'image/webp')).toBe(true)
  })

  it('distinguishes single-frame GIFs from multi-frame GIFs', () => {
    expect(detectAnimatedImage(makeGif({ frames: 1 }), 'image/gif')).toBe(false)
    expect(detectAnimatedImage(makeGif({ frames: 1, controls: 1 }), 'image/gif')).toBe(false)
    expect(detectAnimatedImage(makeGif({ frames: 2 }), 'image/gif')).toBe(true)
    expect(detectAnimatedImage(makeGif({ frames: 2, controls: 1 }), 'image/gif')).toBe(true)
    expect(detectAnimatedImage(makeGif({ frames: 1, controls: 2 }), 'image/gif')).toBe(true)
  })

  it('counts raw frame markers for truncated synthetic GIF buffers', () => {
    const twoMarkers = concatBytes(bytesFrom('GIF89a'), new Uint8Array([0x2c, 0x2c]))
    expect(detectAnimatedImage(twoMarkers, 'image/gif')).toBe(true)
    const twoControls = concatBytes(bytesFrom('GIF89a'), new Uint8Array([0x21, 0xf9, 0x00, 0x21, 0xf9, 0x00]))
    expect(detectAnimatedImage(twoControls, 'image/gif')).toBe(true)
    const oneMarker = concatBytes(bytesFrom('GIF89a'), new Uint8Array([0x2c, 0x00, 0x00]))
    expect(detectAnimatedImage(oneMarker, 'image/gif')).toBe(false)
  })

  it('returns false for unrelated bytes', () => {
    expect(detectAnimatedImage(bytesFrom('plain text, not media'), 'image/png')).toBe(false)
    expect(detectAnimatedImage(new Uint8Array([1, 2, 3, 4, 5]), 'video/mp4')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// recommendInitialOverrides
// ---------------------------------------------------------------------------

describe('recommendInitialOverrides', () => {
  it('uses cover for wide landscape media', () => {
    expect(recommendInitialOverrides({ width: 1920, height: 1080, isDark: true, kind: 'image' })).toEqual({
      tilingMode: 'cover',
      anchor: 'center',
    })
    expect(recommendInitialOverrides({ width: 1150, height: 1000, isDark: false, kind: 'video' })).toEqual({
      tilingMode: 'cover',
      anchor: 'center',
    })
  })

  it('uses contain-blur for portrait and near-square media, anchoring tall portraits to the top', () => {
    expect(recommendInitialOverrides({ width: 600, height: 1200, isDark: true, kind: 'image' })).toEqual({
      tilingMode: 'contain-blur',
      anchor: 'top',
    })
    expect(recommendInitialOverrides({ width: 700, height: 1000, isDark: false, kind: 'image' })).toEqual({
      tilingMode: 'contain-blur',
      anchor: 'center',
    })
    expect(recommendInitialOverrides({ width: 1000, height: 1000, isDark: false, kind: 'animated-image' })).toEqual({
      tilingMode: 'contain-blur',
      anchor: 'center',
    })
  })

  it('returns no overrides when dimensions are unknown', () => {
    expect(recommendInitialOverrides({ width: 0, height: 0, isDark: false, kind: 'image' })).toEqual({})
    expect(recommendInitialOverrides({ width: 100, height: 0, isDark: true, kind: 'video' })).toEqual({})
    expect(recommendInitialOverrides({ width: -1, height: 100, isDark: true, kind: 'video' })).toEqual({})
  })
})

// ---------------------------------------------------------------------------
// sampleBitmapStats
// ---------------------------------------------------------------------------

describe('sampleBitmapStats', () => {
  it('returns empty stats when canvas is unavailable', () => {
    const bitmap = { width: 100, height: 100 } as unknown as ImageBitmap
    expect(sampleBitmapStats(bitmap)).toEqual({ isDark: false, dominantAccent: '' })
  })

  it('detects a dark image and clamps the saturation-weighted dominant accent', () => {
    installFakeCanvas(fillPixels(100, 0, 0))
    const stats = sampleBitmapStats({ width: 100, height: 100 } as unknown as ImageBitmap)
    expect(stats.isDark).toBe(true)
    expect(stats.dominantAccent).toBe(clampAccentColor('#640000', 'dark'))
  })

  it('detects a light image', () => {
    installFakeCanvas(fillPixels(200, 230, 250))
    const stats = sampleBitmapStats({ width: 100, height: 100 } as unknown as ImageBitmap)
    expect(stats.isDark).toBe(false)
    expect(stats.dominantAccent).toBe(clampAccentColor('#c8e6fa', 'light'))
  })

  it('picks the most saturated hue bucket over neutral pixels', () => {
    const pixels = new Uint8ClampedArray(GRID * GRID * 4)
    for (let i = 0; i < pixels.length; i += 4) {
      const pixelIndex = i / 4
      const isGreen = pixelIndex % 3 === 0
      pixels[i] = isGreen ? 20 : 128
      pixels[i + 1] = isGreen ? 200 : 128
      pixels[i + 2] = isGreen ? 40 : 128
      pixels[i + 3] = 255
    }
    installFakeCanvas(pixels)
    const stats = sampleBitmapStats({ width: 100, height: 100 } as unknown as ImageBitmap)
    expect(stats.isDark).toBe(false)
    expect(stats.dominantAccent).toBe(clampAccentColor('#14c828', 'light'))
  })

  it('ignores fully transparent pixels', () => {
    installFakeCanvas(fillPixels(0, 0, 0, 0))
    const stats = sampleBitmapStats({ width: 100, height: 100 } as unknown as ImageBitmap)
    expect(stats).toEqual({ isDark: false, dominantAccent: '' })
  })
})

// ---------------------------------------------------------------------------
// Offscreen cache rendering
// ---------------------------------------------------------------------------

describe('offscreen cache rendering', () => {
  it('returns null safely when no canvas implementation exists', async () => {
    const source = { width: 1600, height: 900 } as unknown as CanvasImageSource
    expect(await renderOffscreenBlurBlob(source, 1600, 900)).toBeNull()
    expect(await renderPosterAndThumb(source, 1600, 900)).toEqual({ posterBlob: null, thumbBlob: null })
    expect(await renderOffscreenBlurBlob(source, 0, 0)).toBeNull()
    expect(await renderPosterAndThumb(source, 0, 0)).toEqual({ posterBlob: null, thumbBlob: null })
  })

  it('caps blur cache at 480px, poster at 1920px and thumb at 320px', async () => {
    installFakeCanvas()
    const source = { width: 4000, height: 3000 } as unknown as CanvasImageSource

    const blurBlob = await renderOffscreenBlurBlob(source, 4000, 3000)
    expect(blurBlob).not.toBeNull()
    expect(await blurBlob!.text()).toBe('fake:480x360:image/webp')
    const blurDraw = fakeCanvasDraws.find((draw) => draw.filter === 'blur(24px)')
    expect(blurDraw).toBeDefined()
    expect(blurDraw?.width).toBe(480)
    expect(blurDraw?.height).toBe(360)
    expect(blurDraw?.args).toHaveLength(4)
    // Margin bleed draws beyond the top-left canvas edges so blurred edges stay opaque.
    expect(blurDraw!.args[0]!).toBeLessThan(0)
    expect(blurDraw!.args[1]!).toBeLessThan(0)
    expect(blurDraw!.args[2]!).toBeGreaterThan(480)
    expect(blurDraw!.args[3]!).toBeGreaterThan(360)

    fakeCanvasDraws = []
    const { posterBlob, thumbBlob } = await renderPosterAndThumb(source, 4000, 3000)
    expect(await posterBlob?.text()).toBe('fake:1920x1440:image/webp')
    expect(await thumbBlob?.text()).toBe('fake:320x240:image/webp')
    expect(fakeCanvasDraws).toHaveLength(2)
    expect(fakeCanvasDraws.every((draw) => draw.filter === 'none')).toBe(true)
    expect(fakeCanvasDraws.map((draw) => `${draw.width}x${draw.height}`).sort()).toEqual(['1920x1440', '320x240'])
  })

  it('does not upscale small sources', async () => {
    installFakeCanvas()
    const source = { width: 200, height: 100 } as unknown as CanvasImageSource
    const { posterBlob, thumbBlob } = await renderPosterAndThumb(source, 200, 100)
    expect(await posterBlob?.text()).toBe('fake:200x100:image/webp')
    expect(await thumbBlob?.text()).toBe('fake:200x100:image/webp')
  })
})

// ---------------------------------------------------------------------------
// importLocalMediaFile
// ---------------------------------------------------------------------------

describe('importLocalMediaFile', () => {
  it('exposes the accepted MIME allow-list and size cap', () => {
    expect(ACCEPTED_MEDIA_MIME).toBe(
      'image/jpeg,image/png,image/webp,image/gif,image/avif,image/apng,video/mp4,video/webm,video/ogg,video/quicktime',
    )
    expect(MAX_MEDIA_BYTES).toBe(200 * 1024 * 1024)
  })

  it('rejects empty or unsupported MIME types, empty files and oversized files', async () => {
    await expect(importLocalMediaFile(new File(['x'], 'notes.txt', { type: 'text/plain' }))).rejects.toThrow(
      /Unsupported media type/i,
    )
    await expect(importLocalMediaFile(new File(['x'], 'unknown.png', { type: '' }))).rejects.toThrow(
      /Unsupported media type/i,
    )
    await expect(importLocalMediaFile(new File([], 'empty.png', { type: 'image/png' }))).rejects.toThrow(/empty/i)

    const oversized = {
      name: 'huge.png',
      type: 'image/png',
      size: MAX_MEDIA_BYTES + 1,
      arrayBuffer: async () => new ArrayBuffer(0),
    } as unknown as File
    await expect(importLocalMediaFile(oversized)).rejects.toThrow(/200 MB limit/i)

    expect(await listBlobKeys()).toEqual([])
  })

  it('rejects mismatched media signatures and oversized PNG dimensions before storing blobs', async () => {
    await expect(importLocalMediaFile(new File(['not a png'], 'fake.png', { type: 'image/png' })))
      .rejects.toThrow(/does not match/i)
    const oversizedPng = makePng()
    oversizedPng.set(u32be(MAX_MEDIA_PIXELS + 1), 16)
    await expect(importLocalMediaFile(new File([oversizedPng], 'huge.png', { type: 'image/png' })))
      .rejects.toThrow(/pixel limit/i)
    expect(await listBlobKeys()).toEqual([])
  })

  it('imports a static image, samples stats and generates thumb + blur caches', async () => {
    installFakeCanvas(fillPixels(100, 0, 0))
    const bitmap = installFakeBitmap(1600, 900)
    const png = makePng()
    const file = new File([png], 'My Wallpaper.PNG', { type: 'image/png' })
    const result = await importLocalMediaFile(file)

    expect(result.suggestedName).toBe('My Wallpaper')
    expect(result.recommendedOverrides).toEqual({ tilingMode: 'cover', anchor: 'center' })
    expect(result.media).toMatchObject({
      kind: 'image',
      remoteUrl: '',
      width: 1600,
      height: 900,
      isDark: true,
      dominantAccent: clampAccentColor('#640000', 'dark'),
      fallbackGradient: buildFallbackGradient(clampAccentColor('#640000', 'dark'), true),
      posterKey: '',
    })
    expect(result.media.blobKey).not.toBe('')
    expect(result.media.thumbKey).not.toBe('')
    expect(result.media.blurCacheKey).not.toBe('')

    const original = await getBlob(result.media.blobKey)
    expect(original).not.toBeNull()
    expect(new Uint8Array(await original!.arrayBuffer())).toEqual(png)
    const thumb = await getBlob(result.media.thumbKey)
    expect(thumb).not.toBeNull()
    expect(await thumb!.text()).toBe('fake:320x180:image/webp')
    const blur = await getBlob(result.media.blurCacheKey)
    expect(blur).not.toBeNull()
    expect(await blur!.text()).toBe('fake:480x270:image/webp')
    expect(bitmap.close).toHaveBeenCalledTimes(1)
    expect((await listBlobKeys()).sort()).toEqual(
      [result.media.blobKey, result.media.thumbKey, result.media.blurCacheKey].sort(),
    )
  })

  it('keeps animated GIF bytes intact and stores a first-frame poster', async () => {
    installFakeCanvas(fillPixels(100, 0, 0))
    installFakeBitmap(600, 1200)
    const gif = makeGif({ frames: 2, controls: 1 })
    const file = new File([gif], 'Looping.gif', { type: 'image/gif' })
    const result = await importLocalMediaFile(file)

    expect(result.suggestedName).toBe('Looping')
    expect(result.media.kind).toBe('animated-image')
    expect(result.media.width).toBe(600)
    expect(result.media.height).toBe(1200)
    expect(result.media.isDark).toBe(true)
    expect(result.recommendedOverrides).toEqual({ tilingMode: 'contain-blur', anchor: 'top' })
    expect(result.media.posterKey).not.toBe('')
    expect(result.media.thumbKey).not.toBe('')
    expect(result.media.blurCacheKey).not.toBe('')

    const stored = await getBlob(result.media.blobKey)
    expect(stored).not.toBeNull()
    expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(gif)
    const poster = await getBlob(result.media.posterKey)
    expect(poster).not.toBeNull()
    expect(await poster!.text()).toBe('fake:600x1200:image/webp')
    expect((await listBlobKeys()).sort()).toEqual(
      [result.media.blobKey, result.media.posterKey, result.media.thumbKey, result.media.blurCacheKey].sort(),
    )
  })

  it('classifies image/apng and animated WebP as animated images, static WebP as image', async () => {
    installFakeCanvas()
    installFakeBitmap(800, 600)

    const apng = await importLocalMediaFile(new File([makePng()], 'still-name.apng', { type: 'image/apng' }))
    expect(apng.media.kind).toBe('animated-image')
    expect(apng.media.posterKey).not.toBe('')
    expect(apng.suggestedName).toBe('still-name')

    const animatedWebp = await importLocalMediaFile(
      new File([makeWebp({ anim: true })], 'anim.webp', { type: 'image/webp' }),
    )
    expect(animatedWebp.media.kind).toBe('animated-image')
    expect(animatedWebp.media.posterKey).not.toBe('')

    const staticWebp = await importLocalMediaFile(new File([makeWebp()], 'static.webp', { type: 'image/webp' }))
    expect(staticWebp.media.kind).toBe('image')
    expect(staticWebp.media.posterKey).toBe('')
  })

  it('stores a video blob without hanging when no DOM video element is available', async () => {
    expect(typeof document).toBe('undefined')
    const video = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])
    const file = new File([video], 'Clip Name.MP4', { type: 'video/mp4' })
    const started = Date.now()
    const result = await importLocalMediaFile(file)
    expect(Date.now() - started).toBeLessThan(1000)

    expect(result.suggestedName).toBe('Clip Name')
    expect(result.media).toMatchObject({
      kind: 'video',
      remoteUrl: '',
      posterKey: '',
      thumbKey: '',
      blurCacheKey: '',
      width: 0,
      height: 0,
      isDark: false,
      dominantAccent: '',
      fallbackGradient: buildFallbackGradient('', false),
    })
    expect(result.recommendedOverrides).toEqual({})

    const stored = await getBlob(result.media.blobKey)
    expect(stored).not.toBeNull()
    expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(video)
    expect(await listBlobKeys()).toEqual([result.media.blobKey])
  })

  it('extracts the first video frame when a DOM video element is available', async () => {
    installFakeCanvas(fillPixels(100, 0, 0))
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fake-video')
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const videos: FakeVideoElement[] = []
    vi.stubGlobal('document', {
      createElement: vi.fn((tag: string) => {
        expect(tag).toBe('video')
        const video = new FakeVideoElement()
        videos.push(video)
        return video
      }),
    })

    const file = new File([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x93, 0x42, 0x82, 0x88])], 'Motion.webm', {
      type: 'video/webm',
    })
    const result = await importLocalMediaFile(file)

    expect(result.suggestedName).toBe('Motion')
    expect(result.media).toMatchObject({
      kind: 'video',
      width: 1280,
      height: 720,
      isDark: true,
      dominantAccent: clampAccentColor('#640000', 'dark'),
      fallbackGradient: buildFallbackGradient(clampAccentColor('#640000', 'dark'), true),
    })
    expect(result.media.posterKey).not.toBe('')
    expect(result.media.thumbKey).not.toBe('')
    expect(result.media.blurCacheKey).not.toBe('')
    expect(result.recommendedOverrides).toEqual({ tilingMode: 'cover', anchor: 'center' })

    const poster = await getBlob(result.media.posterKey)
    expect(await poster!.text()).toBe('fake:1280x720:image/webp')
    const thumb = await getBlob(result.media.thumbKey)
    expect(await thumb!.text()).toBe('fake:320x180:image/webp')
    const blur = await getBlob(result.media.blurCacheKey)
    expect(await blur!.text()).toBe('fake:480x270:image/webp')

    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake-video')
    expect(videos).toHaveLength(1)
    expect(videos[0]!.src).toBe('')
    expect((await listBlobKeys()).sort()).toEqual(
      [result.media.blobKey, result.media.posterKey, result.media.thumbKey, result.media.blurCacheKey].sort(),
    )
  })
})

// ---------------------------------------------------------------------------
// importRemoteMediaUrl
// ---------------------------------------------------------------------------

describe('importRemoteMediaUrl', () => {
  it('caches a CORS-fetchable remote image locally and keeps remoteUrl', async () => {
    installFakeCanvas()
    installFakeBitmap(1600, 900)
    const png = makePng()
    const fetchMock = vi.fn(
      async () => new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const url = 'https://cdn.example.com/wallpapers/aurora.png'

    const result = await importRemoteMediaUrl(url)

    expect(fetchMock).toHaveBeenCalledWith(url, expect.objectContaining({ mode: 'cors' }))
    expect(result.media.kind).toBe('image')
    expect(result.media.remoteUrl).toBe(url)
    expect(result.media.blobKey).not.toBe('')
    expect(result.media.width).toBe(1600)
    expect(result.media.height).toBe(900)
    expect(result.suggestedName).toBe('aurora')
    expect(result.recommendedOverrides).toEqual({ tilingMode: 'cover', anchor: 'center' })

    const stored = await getBlob(result.media.blobKey)
    expect(stored).not.toBeNull()
    expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(png)
  })

  it('falls back to remote-hosted media when fetch is blocked (CORS)', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', fetchMock)
    const url = 'https://cdn.example.com/animated/loop.gif?token=1'

    const result = await importRemoteMediaUrl(url)

    expect(result.media).toMatchObject({
      kind: 'animated-image',
      blobKey: '',
      remoteUrl: url,
      blurCacheKey: '',
      posterKey: '',
      thumbKey: '',
      width: 0,
      height: 0,
      isDark: false,
      dominantAccent: '',
    })
    expect(result.media.fallbackGradient).toBe(buildFallbackGradient('', false))
    expect(result.suggestedName).toBe('loop')
    expect(result.recommendedOverrides).toEqual({})
    expect(await listBlobKeys()).toEqual([])
  })

  it('guesses the remote media kind from the URL extension', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('CORS blocked')
      }),
    )
    const cases: Array<[string, string]> = [
      ['https://cdn.example.com/a.webp', 'animated-image'],
      ['https://cdn.example.com/a.apng', 'animated-image'],
      ['https://cdn.example.com/a.gif', 'animated-image'],
      ['https://cdn.example.com/a.mp4', 'video'],
      ['https://cdn.example.com/a.webm', 'video'],
      ['https://cdn.example.com/a.mov', 'video'],
      ['https://cdn.example.com/a.jpg', 'image'],
      ['https://cdn.example.com/a', 'image'],
    ]
    for (const [url, kind] of cases) {
      const result = await importRemoteMediaUrl(url)
      expect(result.media.kind).toBe(kind)
      expect(result.media.remoteUrl).toBe(url)
      expect(result.media.blobKey).toBe('')
    }
  })

  it('falls back to remote-hosted media when the response is not ok', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('missing', { status: 404 })),
    )
    const url = 'https://cdn.example.com/wallpapers/lost.png'
    const result = await importRemoteMediaUrl(url)
    expect(result.media.blobKey).toBe('')
    expect(result.media.remoteUrl).toBe(url)
    expect(result.media.kind).toBe('image')
    expect(result.media.fallbackGradient).toBe(buildFallbackGradient('', false))
  })

  it('falls back when the fetched blob is not an accepted media type', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('<html>nope</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      ),
    )
    const url = 'https://cdn.example.com/login.png'
    const result = await importRemoteMediaUrl(url)
    expect(result.media.blobKey).toBe('')
    expect(result.media.kind).toBe('image')
    expect(result.media.remoteUrl).toBe(url)
    expect(await listBlobKeys()).toEqual([])
  })

  it('rejects invalid and non-http(s) URLs without fetching', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(importRemoteMediaUrl('')).rejects.toThrow(/empty/i)
    await expect(importRemoteMediaUrl('   ')).rejects.toThrow(/empty/i)
    await expect(importRemoteMediaUrl('not a url')).rejects.toThrow(/Invalid media URL/i)
    await expect(importRemoteMediaUrl('ftp://example.com/a.png')).rejects.toThrow(/http/i)
    await expect(importRemoteMediaUrl('javascript:alert(1)')).rejects.toThrow(/http/i)
    await expect(importRemoteMediaUrl('file:///C:/wallpaper.png')).rejects.toThrow(/http/i)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses to cache a response whose declared length exceeds the media budget', async () => {
    const cancel = vi.fn(async () => undefined)
    const fetchMock = vi.fn(async () => ({
      ok: true,
      headers: new Headers({
        'content-type': 'image/png',
        'content-length': String(MAX_MEDIA_BYTES + 1),
      }),
      body: { cancel },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const url = 'https://cdn.example.com/huge.png'
    const result = await importRemoteMediaUrl(url)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(result.media.blobKey).toBe('')
    expect(result.media.remoteUrl).toBe(url)
    expect(await listBlobKeys()).toEqual([])
  })

  it('cancels a streamed response as soon as it crosses the media budget', async () => {
    const cancel = vi.fn(async () => undefined)
    const releaseLock = vi.fn()
    const fetchMock = vi.fn(async () => ({
      ok: true,
      headers: new Headers({ 'content-type': 'image/png' }),
      body: {
        getReader: () => ({
          read: async () => ({ done: false, value: { byteLength: MAX_MEDIA_BYTES + 1 } }),
          cancel,
          releaseLock,
        }),
      },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await importRemoteMediaUrl('https://cdn.example.com/lying-length.png')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(releaseLock).toHaveBeenCalledTimes(1)
    expect(result.media.blobKey).toBe('')
    expect(await listBlobKeys()).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// ensureBlurCacheForMedia
// ---------------------------------------------------------------------------

describe('ensureBlurCacheForMedia', () => {
  function baseMedia(overrides: Partial<ThemeMedia> = {}): ThemeMedia {
    return {
      kind: 'image',
      blobKey: '',
      remoteUrl: '',
      blurCacheKey: '',
      posterKey: '',
      thumbKey: '',
      width: 1600,
      height: 900,
      isDark: false,
      dominantAccent: '',
      fallbackGradient: '',
      ...overrides,
    }
  }

  it('returns media unchanged when a cache exists, media is remote, or the blob is missing', async () => {
    const withCache = baseMedia({ blurCacheKey: 'cached', blobKey: 'blob' })
    expect(await ensureBlurCacheForMedia(withCache)).toBe(withCache)

    const remote = baseMedia({ blobKey: '', remoteUrl: 'https://cdn.example.com/a.png' })
    expect(await ensureBlurCacheForMedia(remote)).toBe(remote)

    const missing = baseMedia({ blobKey: 'does-not-exist' })
    expect(await ensureBlurCacheForMedia(missing)).toBe(missing)
  })

  it('renders and stores a blur cache for an existing local image', async () => {
    installFakeCanvas()
    installFakeBitmap(1600, 900)
    const blobKey = await putBlob(new Blob([makePng()], { type: 'image/png' }))
    const media = baseMedia({ blobKey })

    const updated = await ensureBlurCacheForMedia(media)

    expect(updated).not.toBe(media)
    expect(updated.blurCacheKey).not.toBe('')
    expect(updated.blobKey).toBe(blobKey)
    expect(updated.kind).toBe('image')
    const blurBlob = await getBlob(updated.blurCacheKey)
    expect(blurBlob).not.toBeNull()
    expect(await blurBlob!.text()).toBe('fake:480x270:image/webp')
    const blurDraw = fakeCanvasDraws.find((draw) => draw.filter === 'blur(24px)')
    expect(blurDraw).toBeDefined()
    expect(blurDraw?.width).toBe(480)
    expect(blurDraw?.height).toBe(270)
    expect((await listBlobKeys()).sort()).toEqual([blobKey, updated.blurCacheKey].sort())
  })

  it('returns media unchanged when bitmap decoding is unavailable', async () => {
    const blobKey = await putBlob(new Blob([makePng()], { type: 'image/png' }))
    const media = baseMedia({ blobKey })
    expect(await ensureBlurCacheForMedia(media)).toBe(media)
    expect(await listBlobKeys()).toEqual([blobKey])
  })

  it('materializes all four built-in starter wallpaper blobs as WebP and caches them in IndexedDB', async () => {
    for (const id of BUILTIN_WALLPAPER_IDS) {
      const key = BUILTIN_WALLPAPER_KEYS[id]
      const blob = await getBlob(key)
      expect(blob, `missing built-in blob for ${id}`).not.toBeNull()
      expect(blob!.type).toBe('image/webp')
      expect(blob!.size).toBeGreaterThan(10_000)
      const header = new Uint8Array(await blob!.slice(0, 12).arrayBuffer())
      expect(String.fromCharCode(...header.slice(0, 4))).toBe('RIFF')
      expect(String.fromCharCode(...header.slice(8, 12))).toBe('WEBP')
    }
  })
})
