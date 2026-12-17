/**
 * Pure color math for `dsh-custom-theme`.
 *
 * No DOM, no storage, no imports: safe to use from the token engine, the media
 * palette extractor, the DOM applier, and Vitest under the `node` environment.
 * Every hex string that leaves this module is lowercase `#rrggbb`.
 */

export interface Rgb {
  r: number
  g: number
  b: number
}

export interface Hsl {
  /** Hue in degrees, `[0, 360)`. */
  h: number
  /** Saturation, `[0, 1]`. */
  s: number
  /** Lightness, `[0, 1]`. */
  l: number
}

export const DEFAULT_ACCENT_LIGHT = '#2563eb'
export const DEFAULT_ACCENT_DARK = '#60a5fa'

/** Mode base surfaces used to verify extracted-accent legibility. */
export const ACCENT_BASE_LIGHT = '#ffffff'
export const ACCENT_BASE_DARK = '#151517'

/** Minimum WCAG contrast for an accent against its mode base surface. */
export const MIN_ACCENT_CONTRAST = 4.5

/** Luminance below which white ink out-contrasts black ink (WCAG crossover). */
const DARK_LUMINANCE_CROSSOVER = 0.179

const HEX_SHORT_RE = /^#[0-9a-f]{3}$/i
const HEX_FULL_RE = /^#[0-9a-f]{6}$/i

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function clamp01(value: number): number {
  return clamp(Number.isFinite(value) ? value : 0, 0, 1)
}

function roundChannel(value: number): number {
  return clamp(Math.round(Number.isFinite(value) ? value : 0), 0, 255)
}

/** True when `value` is a `#rgb` or `#rrggbb` hex color. */
export function isHexColor(value: string): boolean {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return HEX_SHORT_RE.test(trimmed) || HEX_FULL_RE.test(trimmed)
}

/** Parse `#rgb` / `#rrggbb` (a leading `#` is optional) into 0-255 channels. Invalid input yields black. */
export function parseHex(hex: string): Rgb {
  const clean = typeof hex === 'string' ? hex.trim().replace(/^#/, '') : ''
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return {
      r: Number.parseInt(clean[0]! + clean[0]!, 16),
      g: Number.parseInt(clean[1]! + clean[1]!, 16),
      b: Number.parseInt(clean[2]! + clean[2]!, 16),
    }
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return {
      r: Number.parseInt(clean.slice(0, 2), 16),
      g: Number.parseInt(clean.slice(2, 4), 16),
      b: Number.parseInt(clean.slice(4, 6), 16),
    }
  }
  return { r: 0, g: 0, b: 0 }
}

/** Format channels (clamped and rounded) as lowercase `#rrggbb`. */
export function formatHex(rgb: Rgb): string {
  const toHex = (channel: number): string => roundChannel(channel).toString(16).padStart(2, '0')
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`
}

/**
 * Linear interpolation in sRGB space: `amount = 0` returns `from`, `amount = 1`
 * returns `to`. `amount` is clamped to `[0, 1]`.
 */
export function mixHex(from: string, to: string, amount: number): string {
  const t = clamp01(amount)
  const a = parseHex(from)
  const b = parseHex(to)
  return formatHex({
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  })
}

/**
 * Convert a color to a CSS `rgba(...)` string with the given alpha (clamped to
 * `[0, 1]`). `'transparent'` short-circuits to `'transparent'` so background
 * punch-outs never turn into `rgba(NaN, NaN, NaN, a)`. Non-hex inputs are
 * returned untouched.
 */
export function withAlpha(color: string, alpha: number): string {
  if (typeof color !== 'string') return color
  if (color.trim().toLowerCase() === 'transparent') return 'transparent'
  if (!isHexColor(color)) return color
  const { r, g, b } = parseHex(color)
  const a = clamp01(alpha)
  const rounded = Math.round(a * 10000) / 10000
  return `rgba(${r}, ${g}, ${b}, ${rounded})`
}

function linearizeChannel(channel: number): number {
  const c = clamp(channel, 0, 255) / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

/** WCAG 2.1 relative luminance, `[0, 1]`. */
export function relativeLuminance(hex: string): number {
  const { r, g, b } = parseHex(hex)
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b)
}

/**
 * True when the color is dark enough that white text out-contrasts black text
 * (relative luminance below the WCAG crossover point).
 */
export function isDarkColor(hex: string): boolean {
  return relativeLuminance(hex) < DARK_LUMINANCE_CROSSOVER
}

/** WCAG 2.1 contrast ratio between two hex colors, in `[1, 21]`. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  const lighter = Math.max(la, lb)
  const darker = Math.min(la, lb)
  return (lighter + 0.05) / (darker + 0.05)
}

/** Convert sRGB channels (`0-255`) to HSL with `h` in degrees and `s` / `l` in `[0, 1]`. */
export function rgbToHsl(rgb: Rgb): Hsl {
  const r = clamp(rgb.r, 0, 255) / 255
  const g = clamp(rgb.g, 0, 255) / 255
  const b = clamp(rgb.b, 0, 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l }
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h: number
  if (max === r) {
    h = (g - b) / d + (g < b ? 6 : 0)
  } else if (max === g) {
    h = (b - r) / d + 2
  } else {
    h = (r - g) / d + 4
  }
  h *= 60
  return { h, s, l }
}

function hueToChannel(p: number, q: number, t: number): number {
  let tt = t
  if (tt < 0) tt += 1
  if (tt > 1) tt -= 1
  if (tt < 1 / 6) return p + (q - p) * 6 * tt
  if (tt < 1 / 2) return q
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
  return p
}

/**
 * Convert HSL (`h` in degrees, `s` / `l` in `[0, 1]`) to lowercase `#rrggbb`.
 * Hue wraps; saturation and lightness clamp.
 */
export function hslToHex(h: number, s: number, l: number): string {
  const hue = ((Number.isFinite(h) ? h : 0) % 360 + 360) % 360
  const sat = clamp01(s)
  const light = clamp01(l)
  if (sat === 0) {
    const gray = Math.round(light * 255)
    return formatHex({ r: gray, g: gray, b: gray })
  }
  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat
  const p = 2 * light - q
  const t = hue / 360
  return formatHex({
    r: hueToChannel(p, q, t + 1 / 3) * 255,
    g: hueToChannel(p, q, t) * 255,
    b: hueToChannel(p, q, t - 1 / 3) * 255,
  })
}

/**
 * Clamp an extracted wallpaper accent so it stays vivid but legible:
 * - light mode: S in `[0.25, 0.72]`, L in `[0.28, 0.52]`, base `#ffffff`
 * - dark mode: S in `[0.30, 0.75]`, L in `[0.55, 0.78]`, base `#151517`
 *
 * When the clamped result still misses WCAG 4.5:1 against the mode base, the
 * lightness is stepped (down in light mode, up in dark mode) until it passes.
 * Invalid input falls back to the mode's default accent before clamping.
 */
export function clampAccentColor(hex: string, mode: 'light' | 'dark' = 'light'): string {
  const isDark = mode === 'dark'
  const fallback = isDark ? DEFAULT_ACCENT_DARK : DEFAULT_ACCENT_LIGHT
  const source = isHexColor(hex) ? hex : fallback
  const { h, s: rawS, l: rawL } = rgbToHsl(parseHex(source))
  const s = clamp(rawS, isDark ? 0.3 : 0.25, isDark ? 0.75 : 0.72)
  let l = clamp(rawL, isDark ? 0.55 : 0.28, isDark ? 0.78 : 0.52)
  const base = isDark ? ACCENT_BASE_DARK : ACCENT_BASE_LIGHT
  const step = isDark ? 0.01 : -0.01
  let candidate = hslToHex(h, s, l)
  let guard = 0
  while (contrastRatio(candidate, base) < MIN_ACCENT_CONTRAST && guard < 100) {
    const next = clamp(l + step, 0, 1)
    if (next === l) break
    l = next
    candidate = hslToHex(h, s, l)
    guard += 1
  }
  return candidate
}

function ensureReadableInk(candidates: string[], backgrounds: string[], minRatio: number): string {
  for (const candidate of candidates) {
    if (backgrounds.every((bg) => contrastRatio(candidate, bg) >= minRatio)) return candidate
  }
  // Mathematically one of pure white / pure black maximizes worst-case contrast.
  const worstCase = (ink: string): number => Math.min(...backgrounds.map((bg) => contrastRatio(ink, bg)))
  return worstCase('#ffffff') >= worstCase('#000000') ? '#ffffff' : '#000000'
}

export interface DerivedPalette {
  accent: string
  background: string
  panel: string
  input: string
  border: string
  text: string
}

/**
 * Derive a complete, contrast-safe palette from one accent color.
 *
 * Surrounding surfaces are tinted with the clamped accent hue: low-luminance
 * steps for dark mode (`L ≈ 0.10 / 0.15 / 0.19`) and high-luminance steps for
 * light mode (`L ≈ 0.98 / 0.945 / 0.99`). The returned text color is guaranteed
 * to reach WCAG 7:1 against both `background` and `panel`, falling back to
 * `#f3f4f6` (dark) / `#111827` (light) and then pure white / black if needed.
 */
export function derivePaletteFromAccent(accentHex: string, isDark: boolean): DerivedPalette {
  const accent = clampAccentColor(accentHex, isDark ? 'dark' : 'light')
  const { h } = rgbToHsl(parseHex(accent))
  const background = isDark ? hslToHex(h, 0.12, 0.1) : hslToHex(h, 0.16, 0.98)
  const panel = isDark ? hslToHex(h, 0.1, 0.15) : hslToHex(h, 0.12, 0.945)
  const input = isDark ? hslToHex(h, 0.1, 0.19) : hslToHex(h, 0.08, 0.99)
  const border = isDark ? hslToHex(h, 0.1, 0.3) : hslToHex(h, 0.1, 0.84)
  const derivedText = isDark ? hslToHex(h, 0.1, 0.96) : hslToHex(h, 0.12, 0.1)
  const fallbackText = isDark ? '#f3f4f6' : '#111827'
  const text = ensureReadableInk(
    [derivedText, fallbackText, isDark ? '#ffffff' : '#000000'],
    [background, panel],
    7,
  )
  return { accent, background, panel, input, border, text }
}

/**
 * Build a clean two-stop CSS `linear-gradient(135deg, ...)` for offline / media
 * error fallbacks. Missing or invalid accents fall back to the default blue.
 */
export function buildFallbackGradient(accentHex?: string, isDark = false): string {
  const dark = isDark === true
  const source = accentHex !== undefined && isHexColor(accentHex)
    ? accentHex
    : dark
      ? DEFAULT_ACCENT_DARK
      : DEFAULT_ACCENT_LIGHT
  const accent = clampAccentColor(source, dark ? 'dark' : 'light')
  const { h, s, l } = rgbToHsl(parseHex(accent))
  const start = dark
    ? hslToHex(h, clamp(s * 0.75, 0.2, 0.7), clamp(l + 0.12, 0.55, 0.86))
    : hslToHex(h, clamp(s * 0.6, 0.2, 0.65), clamp(l + 0.28, 0.72, 0.9))
  const end = dark
    ? hslToHex(h, clamp(s * 0.85, 0.25, 0.8), clamp(l - 0.32, 0.08, 0.28))
    : hslToHex(h, clamp(s * 0.85, 0.25, 0.8), clamp(l - 0.1, 0.32, 0.62))
  return `linear-gradient(135deg, ${start} 0%, ${end} 100%)`
}
