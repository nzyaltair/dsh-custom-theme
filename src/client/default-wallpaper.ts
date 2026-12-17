/**
 * Built-in default wallpaper asset loader for `dsh-custom-theme`.
 *
 * The raw WebP bytes are inlined at build time by `tsdown.standalone.config.ts`
 * (and read from disk in Vitest via `vitest.config.ts`) so every bundled
 * starter wallpaper works offline with zero network requests and never touches
 * `localStorage`.
 */
import { BUILTIN_WALLPAPER_KEYS, type BuiltinWallpaperId } from '../theme-schema.ts'
import * as chatgptAsset from './assets/chatgpt.webp'
import * as claudeAsset from './assets/claude.webp'
import * as deepseekAsset from './assets/deepseek.webp'
import * as geminiAsset from './assets/gemini.webp'

interface BundledImageAsset {
  readonly mimeType: string
  readonly base64: string
}

const ASSETS_BY_KEY: Readonly<Record<string, BundledImageAsset>> = {
  [BUILTIN_WALLPAPER_KEYS.deepseek]: deepseekAsset,
  [BUILTIN_WALLPAPER_KEYS.chatgpt]: chatgptAsset,
  [BUILTIN_WALLPAPER_KEYS.claude]: claudeAsset,
  [BUILTIN_WALLPAPER_KEYS.gemini]: geminiAsset,
}

const cachedBlobs = new Map<string, Blob>()

function decodeBase64(encoded: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const binary = atob(encoded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  }
  const bufferCtor = (globalThis as { Buffer?: { from(input: string, encoding: string): Uint8Array } }).Buffer
  if (bufferCtor !== undefined) {
    const raw = bufferCtor.from(encoded, 'base64')
    const bytes = new Uint8Array(raw.byteLength)
    bytes.set(raw)
    return bytes
  }
  return new Uint8Array(0)
}

/** Check whether `key` refers to a built-in bundled wallpaper blob. */
export function isBuiltinWallpaperKey(key: string): boolean {
  return Object.hasOwn(ASSETS_BY_KEY, key)
}

/** Lazily materialize and cache a built-in wallpaper `Blob` by its blob key. */
export function getBuiltinWallpaperBlob(key: string): Blob | null {
  const existing = cachedBlobs.get(key)
  if (existing !== undefined) return existing
  const asset = ASSETS_BY_KEY[key]
  if (asset === undefined) return null
  const blob = new Blob([decodeBase64(asset.base64)], { type: asset.mimeType })
  cachedBlobs.set(key, blob)
  return blob
}

/** Convenience lookup by built-in wallpaper id. */
export function getBuiltinWallpaperBlobById(id: BuiltinWallpaperId): Blob {
  return getBuiltinWallpaperBlob(BUILTIN_WALLPAPER_KEYS[id])!
}
