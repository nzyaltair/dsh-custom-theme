import { describe, expect, it } from 'vitest'
import {
  ACCENT_BASE_DARK,
  ACCENT_BASE_LIGHT,
  DEFAULT_ACCENT_DARK,
  DEFAULT_ACCENT_LIGHT,
  buildFallbackGradient,
  clampAccentColor,
  contrastRatio,
  derivePaletteFromAccent,
  formatHex,
  hslToHex,
  isDarkColor,
  isHexColor,
  mixHex,
  parseHex,
  relativeLuminance,
  rgbToHsl,
  withAlpha,
} from '../src/client/color.ts'
import {
  BUBBLE_SELECTION_MIN_CONTRAST,
  BUBBLE_TEXT_MIN_CONTRAST,
  DARK_PRESETS,
  LIGHT_PRESETS,
  OVERRIDE_SOURCE,
  STOCK_EMPHASIS_ALPHA,
  a11yLabelStep,
  accentOnInk,
  bubbleInk,
  buildTokenOverrides,
  composerButtonColors,
  onInk,
  primaryButtonInk,
  selectionColors,
} from '../src/client/tokens.ts'
import {
  CODE_ALPHA_FLOOR_VALUE,
  DEFAULT_MODE_PALETTE,
  DEFAULT_PERFORMANCE_CONFIG,
  DEFAULT_WORKSPACE_STATE,
  EMPTY_MEDIA,
  STOCK_VISUAL_SETTINGS,
  THEME_COLOR_ROLES,
  type ModePalette,
  type ResolvedThemeSnapshot,
  type ThemeColorRole,
  type ThemeMedia,
  type ThemeWorkspaceState,
  type VisualSettings,
  resolveActiveSnapshot,
} from '../src/theme-schema.ts'

const HEX_RE = /^#[0-9a-f]{6}$/
const RGBA_RE = /^rgba\(\d+, \d+, \d+, [0-9.]+\)$/

function rgbaAlpha(value: string): number | null {
  const match = /^rgba\(\d+, \d+, \d+, ([0-9.]+)\)$/.exec(value)
  return match ? Number(match[1]) : null
}

function rgbaChannels(value: string): [number, number, number] | null {
  const match = /^rgba\((\d+), (\d+), (\d+), [0-9.]+\)$/.exec(value)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

const accentOnly: SnapshotVisualInput = { light: { accent: '#2563eb' } }

type SnapshotVisualInput = Partial<Omit<VisualSettings, 'light' | 'dark'>> & {
  light?: Partial<ModePalette>
  dark?: Partial<ModePalette>
}

function makeSnapshot(options: {
  visuals?: SnapshotVisualInput
  media?: Partial<ThemeMedia>
  hasMedia?: boolean
} = {}): ResolvedThemeSnapshot {
  const { light = {}, dark = {}, ...scalar } = options.visuals ?? {}
  const media: ThemeMedia = { ...EMPTY_MEDIA, ...(options.media ?? {}) }
  return {
    visuals: {
      ...STOCK_VISUAL_SETTINGS,
      ...scalar,
      light: { ...DEFAULT_MODE_PALETTE, ...light },
      dark: { ...DEFAULT_MODE_PALETTE, ...dark },
    },
    media,
    performance: { ...DEFAULT_PERFORMANCE_CONFIG },
    profileId: null,
    hasMedia: options.hasMedia ?? media.kind !== 'none',
  }
}

function workspaceSnapshot(
  visuals: Partial<VisualSettings>,
  performance: Partial<typeof DEFAULT_PERFORMANCE_CONFIG> = {},
): ResolvedThemeSnapshot {
  const state: ThemeWorkspaceState = {
    ...DEFAULT_WORKSPACE_STATE,
    globalDefaults: {
      ...STOCK_VISUAL_SETTINGS,
      light: { ...DEFAULT_MODE_PALETTE },
      dark: { ...DEFAULT_MODE_PALETTE },
      ...visuals,
    },
    performance: { ...DEFAULT_PERFORMANCE_CONFIG, ...performance },
  }
  return resolveActiveSnapshot(state)
}

const ACCENT_SWATCHES = [
  '#ff0000',
  '#00ff00',
  '#0000ff',
  '#ffff00',
  '#00ffff',
  '#ff00ff',
  '#ffffff',
  '#000000',
  '#808080',
  '#2563eb',
  '#d97757',
  '#0f9f6e',
  '#8b5cf6',
]

describe('color math', () => {
  it('recognizes only #rgb and #rrggbb hex colors', () => {
    for (const valid of ['#fff', '#FFF', '#a1b2c3', '#A1B2C3', '  #abc  ']) {
      expect(isHexColor(valid), valid).toBe(true)
    }
    for (const invalid of ['fff', '#ffff', '#gggggg', '', 'rgb(1, 2, 3)', '#1234567', '#12345g', 'transparent']) {
      expect(isHexColor(invalid), invalid).toBe(false)
    }
  })

  it('parses #rgb / #rrggbb and tolerates a missing hash', () => {
    expect(parseHex('#ff8000')).toEqual({ r: 255, g: 128, b: 0 })
    expect(parseHex('#abc')).toEqual({ r: 170, g: 187, b: 204 })
    expect(parseHex('ff8000')).toEqual({ r: 255, g: 128, b: 0 })
    expect(parseHex('  #0F0  ')).toEqual({ r: 0, g: 255, b: 0 })
    expect(parseHex('not-a-color')).toEqual({ r: 0, g: 0, b: 0 })
  })

  it('formats channels clamped, rounded and lowercase', () => {
    expect(formatHex({ r: 255, g: 0, b: 128 })).toBe('#ff0080')
    expect(formatHex({ r: 300, g: -4, b: 15.6 })).toBe('#ff0010')
    expect(formatHex({ r: Number.NaN, g: Number.POSITIVE_INFINITY, b: 0 })).toBe('#000000')
  })

  it('mixes linearly from the first color to the second and clamps amount', () => {
    expect(mixHex('#000000', '#ffffff', 0)).toBe('#000000')
    expect(mixHex('#000000', '#ffffff', 1)).toBe('#ffffff')
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080')
    expect(mixHex('#ff0000', '#0000ff', 0.5)).toBe('#800080')
    expect(mixHex('#000000', '#ffffff', -3)).toBe('#000000')
    expect(mixHex('#000000', '#ffffff', 4)).toBe('#ffffff')
    expect(mixHex('#ff0000', '#00ff00', 0.25)).toBe('#bf4000')
  })

  it('withAlpha produces rgba and short-circuits transparent', () => {
    expect(withAlpha('#ff8000', 0.5)).toBe('rgba(255, 128, 0, 0.5)')
    expect(withAlpha('#abc', 0.25)).toBe('rgba(170, 187, 204, 0.25)')
    expect(withAlpha('#ff8000', 2)).toBe('rgba(255, 128, 0, 1)')
    expect(withAlpha('#ff8000', -1)).toBe('rgba(255, 128, 0, 0)')
    expect(withAlpha('#ff8000', 0)).toBe('rgba(255, 128, 0, 0)')
    expect(withAlpha('#ffffff', 0.123456)).toBe('rgba(255, 255, 255, 0.1235)')
    expect(withAlpha('transparent', 0.3)).toBe('transparent')
    expect(withAlpha('transparent', 1)).toBe('transparent')
    expect(withAlpha('TRANSPARENT', 0)).toBe('transparent')
    expect(withAlpha('  transparent  ', 0.5)).toBe('transparent')
    expect(withAlpha('var(--dsw-alias-bg-base)', 0.5)).toBe('var(--dsw-alias-bg-base)')
    expect(withAlpha('transparent', 0.3)).not.toContain('NaN')
  })

  it('computes WCAG relative luminance and contrast ratio', () => {
    expect(relativeLuminance('#000000')).toBe(0)
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 10)
    expect(relativeLuminance('#808080')).toBeCloseTo(0.2159, 4)
    expect(relativeLuminance('#808080')).toBeGreaterThan(relativeLuminance('#404040'))
    expect(relativeLuminance('#404040')).toBeGreaterThan(relativeLuminance('#000000'))
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 10)
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 10)
    expect(contrastRatio('#2563eb', '#ffffff')).toBeCloseTo(contrastRatio('#ffffff', '#2563eb'), 10)
    expect(contrastRatio('#123456', '#123456')).toBeCloseTo(1, 10)
    expect(contrastRatio('#fafaf9', '#0f1115')).toBeGreaterThan(17)
  })

  it('isDarkColor follows the white/black ink crossover', () => {
    expect(isDarkColor('#000000')).toBe(true)
    expect(isDarkColor('#151517')).toBe(true)
    expect(isDarkColor('#333333')).toBe(true)
    expect(isDarkColor('#ffffff')).toBe(false)
    expect(isDarkColor('#f3f4f6')).toBe(false)
    expect(isDarkColor('#777777')).toBe(false)
    expect(isDarkColor('#808080')).toBe(false)
  })

  it('converts rgb to hsl and back', () => {
    expect(rgbToHsl({ r: 255, g: 0, b: 0 })).toEqual({ h: 0, s: 1, l: 0.5 })
    expect(rgbToHsl({ r: 0, g: 255, b: 0 })).toEqual({ h: 120, s: 1, l: 0.5 })
    expect(rgbToHsl({ r: 0, g: 0, b: 255 })).toEqual({ h: 240, s: 1, l: 0.5 })
    expect(rgbToHsl({ r: 255, g: 255, b: 255 })).toEqual({ h: 0, s: 0, l: 1 })
    expect(rgbToHsl({ r: 0, g: 0, b: 0 })).toEqual({ h: 0, s: 0, l: 0 })
    const gray = rgbToHsl({ r: 128, g: 128, b: 128 })
    expect(gray.s).toBe(0)
    expect(gray.l).toBeCloseTo(0.502, 3)

    expect(hslToHex(0, 1, 0.5)).toBe('#ff0000')
    expect(hslToHex(120, 1, 0.5)).toBe('#00ff00')
    expect(hslToHex(240, 1, 0.5)).toBe('#0000ff')
    expect(hslToHex(360, 1, 0.5)).toBe('#ff0000')
    expect(hslToHex(-120, 1, 0.5)).toBe('#0000ff')
    expect(hslToHex(0, 0, 0.5)).toBe('#808080')
    expect(hslToHex(0, 5, 5)).toBe('#ffffff')
    expect(hslToHex(0, -1, -1)).toBe('#000000')

    for (const hex of ['#2563eb', '#d97757', '#0f9f6e', '#8b5cf6', '#1c1d21', '#f3f4f6', '#000000', '#ffffff']) {
      const hsl = rgbToHsl(parseHex(hex))
      expect(hslToHex(hsl.h, hsl.s, hsl.l), hex).toBe(hex)
    }
  })
})

describe('clampAccentColor', () => {
  it('always reaches WCAG 4.5:1 against the mode base across hues and extreme inputs', () => {
    for (const mode of ['light', 'dark'] as const) {
      const base = mode === 'dark' ? ACCENT_BASE_DARK : ACCENT_BASE_LIGHT
      for (let h = 0; h < 360; h += 15) {
        for (const s of [0, 0.2, 0.5, 0.8, 1]) {
          for (const l of [0, 0.15, 0.3, 0.5, 0.7, 0.85, 1]) {
            const input = hslToHex(h, s, l)
            const result = clampAccentColor(input, mode)
            expect(isHexColor(result), `${mode} ${input}`).toBe(true)
            expect(contrastRatio(result, base), `${mode} ${input} -> ${result}`).toBeGreaterThanOrEqual(4.5)
          }
        }
      }
    }
  })

  it('clamps saturation and lightness into the mode bands when no extra stepping is needed', () => {
    const light = rgbToHsl(parseHex(clampAccentColor('#2563eb', 'light')))
    expect(light.s).toBeCloseTo(0.72, 2)
    expect(light.l).toBeCloseTo(0.52, 2)
    expect(light.s).toBeGreaterThanOrEqual(0.25)
    expect(light.s).toBeLessThanOrEqual(0.725)
    expect(light.l).toBeGreaterThanOrEqual(0.28)
    expect(light.l).toBeLessThanOrEqual(0.52)

    const dark = rgbToHsl(parseHex(clampAccentColor('#60a5fa', 'dark')))
    expect(dark.s).toBeCloseTo(0.75, 2)
    expect(dark.l).toBeGreaterThanOrEqual(0.55)
    expect(dark.l).toBeLessThanOrEqual(0.78)

    const saturated = rgbToHsl(parseHex(clampAccentColor(hslToHex(220, 1, 0.5), 'light')))
    expect(saturated.s).toBeLessThanOrEqual(0.72 + 0.01)
    expect(saturated.s).toBeGreaterThanOrEqual(0.25 - 0.01)
    expect(saturated.l).toBeGreaterThanOrEqual(0.28 - 0.005)
    expect(saturated.l).toBeLessThanOrEqual(0.52 + 0.005)

    const darkSaturated = rgbToHsl(parseHex(clampAccentColor(hslToHex(220, 1, 0.9), 'dark')))
    expect(darkSaturated.s).toBeLessThanOrEqual(0.75 + 0.01)
    expect(darkSaturated.s).toBeGreaterThanOrEqual(0.30 - 0.01)
    expect(darkSaturated.l).toBeGreaterThanOrEqual(0.55 - 0.005)
    expect(darkSaturated.l).toBeLessThanOrEqual(0.78 + 0.005)
  })

  it('steps lightness below the light band for bright hues that would otherwise fail', () => {
    const raw = '#ffff00'
    const result = clampAccentColor(raw, 'light')
    expect(contrastRatio(result, ACCENT_BASE_LIGHT)).toBeGreaterThanOrEqual(4.5)
    expect(rgbToHsl(parseHex(result)).l).toBeLessThan(0.28)
    expect(rgbToHsl(parseHex(result)).h).toBeCloseTo(60, 0)
  })

  it('is idempotent and tolerates invalid input', () => {
    for (const mode of ['light', 'dark'] as const) {
      for (const input of ['#ffff00', '#2563eb', '#60a5fa', '#d97757', '#00ff00', 'nonsense']) {
        const once = clampAccentColor(input, mode)
        expect(clampAccentColor(once, mode)).toBe(once)
      }
      const fallback = clampAccentColor('nonsense', mode)
      expect(isHexColor(fallback)).toBe(true)
      expect(contrastRatio(fallback, mode === 'dark' ? ACCENT_BASE_DARK : ACCENT_BASE_LIGHT)).toBeGreaterThanOrEqual(4.5)
    }
    expect(clampAccentColor('#2563eb')).toBe(clampAccentColor('#2563eb', 'light'))
  })
})

describe('derivePaletteFromAccent', () => {
  it('derives contrast-safe palettes (text >= 7:1 on background and panel) for both modes', () => {
    for (const accent of [...ACCENT_SWATCHES, 'not-a-color']) {
      for (const isDark of [false, true]) {
        const palette = derivePaletteFromAccent(accent, isDark)
        const label = `${accent} ${isDark ? 'dark' : 'light'}`
        for (const role of THEME_COLOR_ROLES) {
          expect(isHexColor(palette[role]), `${label} ${role}`).toBe(true)
        }
        expect(contrastRatio(palette.text, palette.background), `${label} text/background`).toBeGreaterThanOrEqual(7)
        expect(contrastRatio(palette.text, palette.panel), `${label} text/panel`).toBeGreaterThanOrEqual(7)
        expect(contrastRatio(palette.accent, isDark ? ACCENT_BASE_DARK : ACCENT_BASE_LIGHT), `${label} accent/base`).toBeGreaterThanOrEqual(4.5)
        expect(palette.accent).toBe(clampAccentColor(accent, isDark ? 'dark' : 'light'))
        expect(palette.panel).not.toBe(palette.background)
        expect(palette.input).not.toBe(palette.background)
        expect(palette.border).not.toBe(palette.background)
        if (isDark) {
          expect(relativeLuminance(palette.background)).toBeLessThan(0.05)
          expect(relativeLuminance(palette.panel)).toBeLessThan(0.05)
        } else {
          expect(relativeLuminance(palette.background)).toBeGreaterThan(0.85)
          expect(relativeLuminance(palette.panel)).toBeGreaterThan(0.8)
        }
      }
    }
  })

  it('produces a light palette for light mode and a dark palette for dark mode', () => {
    const light = derivePaletteFromAccent('#3b82f6', false)
    const dark = derivePaletteFromAccent('#3b82f6', true)
    expect(relativeLuminance(light.background)).toBeGreaterThan(relativeLuminance(dark.background))
    expect(relativeLuminance(light.panel)).toBeGreaterThan(relativeLuminance(dark.panel))
    expect(relativeLuminance(light.text)).toBeLessThan(relativeLuminance(light.background))
    expect(relativeLuminance(dark.text)).toBeGreaterThan(relativeLuminance(dark.background))
  })
})

describe('buildFallbackGradient', () => {
  const GRADIENT_RE = /^linear-gradient\(135deg, #[0-9a-f]{6} 0%, #[0-9a-f]{6} 100%\)$/

  it('returns a clean two-stop 135deg gradient', () => {
    const gradient = buildFallbackGradient()
    expect(gradient).toMatch(GRADIENT_RE)
    const stops = gradient.match(/#[0-9a-f]{6}/g) ?? []
    expect(stops).toHaveLength(2)
    expect(stops[0]).not.toBe(stops[1])
    expect(stops[0]).toBe(isHexColor(stops[0]!) ? stops[0] : '')
  })

  it('honors accent and mode and tolerates invalid input', () => {
    const light = buildFallbackGradient('#8b5cf6', false)
    const dark = buildFallbackGradient('#8b5cf6', true)
    expect(light).toMatch(GRADIENT_RE)
    expect(dark).toMatch(GRADIENT_RE)
    expect(light).not.toBe(dark)
    expect(light).not.toBe(buildFallbackGradient('#0f9f6e', false))
    expect(buildFallbackGradient('nonsense', true)).toMatch(GRADIENT_RE)
    expect(buildFallbackGradient(undefined, true)).toMatch(GRADIENT_RE)
    expect(buildFallbackGradient()).not.toContain('NaN')
  })
})

describe('presets', () => {
  it('ships default + curated presets per mode with unique ids and locale keys', () => {
    for (const [mode, presets] of [['light', LIGHT_PRESETS], ['dark', DARK_PRESETS]] as const) {
      expect(presets.length).toBeGreaterThanOrEqual(6)
      expect(presets.length).toBeLessThanOrEqual(10)
      expect(presets[0]!.id).toBe('default')
      expect(presets[0]!.colors).toEqual({})
      expect(new Set(presets.map((preset) => preset.id)).size).toBe(presets.length)
      expect(new Set(presets.map((preset) => preset.labelKey)).size).toBe(presets.length)
      for (const preset of presets) {
        expect(preset.labelKey).toBe(`presets.${mode}.${preset.id}`)
      }
    }
  })

  it('gives every non-default preset all six valid hex roles with readable text', () => {
    for (const [mode, presets, base] of [
      ['light', LIGHT_PRESETS, ACCENT_BASE_LIGHT],
      ['dark', DARK_PRESETS, ACCENT_BASE_DARK],
    ] as const) {
      for (const preset of presets) {
        if (preset.id === 'default') continue
        for (const role of THEME_COLOR_ROLES) {
          const value = preset.colors[role]
          expect(value, `${mode}/${preset.id}/${role}`).toBeDefined()
          expect(isHexColor(value ?? ''), `${mode}/${preset.id}/${role}`).toBe(true)
        }
        const colors = preset.colors as Record<ThemeColorRole, string>
        expect(contrastRatio(colors.text, colors.background), `${mode}/${preset.id} text/background`).toBeGreaterThanOrEqual(7)
        expect(contrastRatio(colors.text, colors.panel), `${mode}/${preset.id} text/panel`).toBeGreaterThanOrEqual(7)
        expect(contrastRatio(colors.accent, base), `${mode}/${preset.id} accent/base`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})

describe('onInk', () => {
  it('returns one of the two ink colors with a 0.5 bias toward light ink for rich colors', () => {
    expect(onInk('#ffffff')).toBe('#0f1115')
    expect(onInk('#000000')).toBe('#fafaf9')
    expect(onInk('#111827')).toBe('#fafaf9')
    expect(onInk('#f3f4f6')).toBe('#0f1115')
    expect(onInk('#2563eb')).toBe('#fafaf9')
    expect(onInk('#fde047')).toBe('#0f1115')
    expect(onInk('#d97757')).toBe('#0f1115')
    expect(onInk('#4d6bfe')).toBe('#fafaf9')
    expect(onInk('not-a-color')).toBe('#fafaf9')
  })

  it('keeps clamped accents readable against their selected ink', () => {
    for (const mode of ['light', 'dark'] as const) {
      for (let h = 0; h < 360; h += 20) {
        for (const l of [0.1, 0.3, 0.5, 0.7, 0.9]) {
          const accent = clampAccentColor(hslToHex(h, 1, l), mode)
          const ink = onInk(accent)
          expect(['#fafaf9', '#0f1115']).toContain(ink)
          expect(contrastRatio(accent, ink), `${mode} ${accent}`).toBeGreaterThanOrEqual(4)
        }
      }
    }
  })
})

describe('a11yLabelStep', () => {
  it('returns an already-legible label unchanged', () => {
    expect(a11yLabelStep('#111827', '#ffffff', 7)).toBe('#111827')
    expect(a11yLabelStep('#f3f4f6', '#151517', 7)).toBe('#f3f4f6')
    expect(a11yLabelStep('#2563eb', '#ffffff')).toBe('#2563eb')
  })

  it('steps darker over light surfaces and lighter over dark surfaces', () => {
    const onLight = a11yLabelStep('#bbbbbb', '#ffffff', 7)
    expect(isHexColor(onLight)).toBe(true)
    expect(contrastRatio(onLight, '#ffffff')).toBeGreaterThanOrEqual(7)
    expect(relativeLuminance(onLight)).toBeLessThan(relativeLuminance('#bbbbbb'))

    const onLight45 = a11yLabelStep('#bbbbbb', '#ffffff', 4.5)
    expect(contrastRatio(onLight45, '#ffffff')).toBeGreaterThanOrEqual(4.5)
    expect(relativeLuminance(onLight45)).toBeLessThan(relativeLuminance('#bbbbbb'))

    const onDark = a11yLabelStep('#555555', '#111111', 7)
    expect(isHexColor(onDark)).toBe(true)
    expect(contrastRatio(onDark, '#111111')).toBeGreaterThanOrEqual(7)
    expect(relativeLuminance(onDark)).toBeGreaterThan(relativeLuminance('#555555'))

    const onDark45 = a11yLabelStep('#555555', '#111111', 4.5)
    expect(contrastRatio(onDark45, '#111111')).toBeGreaterThanOrEqual(4.5)
  })

  it('falls back to the higher-contrast extreme when the target is unreachable', () => {
    const result = a11yLabelStep('#808080', '#808080', 7)
    expect(result).toBe('#000000')
    expect(contrastRatio(result, '#808080')).toBeGreaterThan(contrastRatio('#ffffff', '#808080'))
  })

  it('handles invalid inputs gracefully', () => {
    expect(a11yLabelStep('nope', '#000000', 7)).toBe('#fafaf9')
    expect(a11yLabelStep('nope', '#ffffff', 7)).toBe('#0f1115')
    expect(a11yLabelStep('#2563eb', 'not-a-surface', 7)).toBe('#2563eb')
    expect(a11yLabelStep('#bbbbbb', '#ffffff', Number.NaN)).toBe(a11yLabelStep('#bbbbbb', '#ffffff', 4.5))
  })
})

describe('buildTokenOverrides', () => {
  it('returns {} for a completely stock snapshot so stock DSH is untouched', () => {
    expect(buildTokenOverrides(makeSnapshot())).toEqual({})
    expect(buildTokenOverrides(workspaceSnapshot({}))).toEqual({})
    // A selected default preset (empty colors) is still stock.
    const defaultPreset = makeSnapshot({ visuals: { light: { preset: 'default' }, dark: { preset: 'default' } } })
    expect(buildTokenOverrides(defaultPreset)).toEqual({})
    // Visual settings that do not affect tokens leave the overrides empty.
    const cosmetic = makeSnapshot({
      visuals: {
        glassBlur: 12,
        backgroundBlur: 10,
        backgroundOpacity: 0.3,
        scrim: 0.5,
        scrimMode: 'region',
        scrimDirection: 'left',
        scrimChat: 0.7,
        scrimPanel: 0.5,
        chatBackdropAlpha: 0.65,
        tilingMode: 'contain',
        anchor: 'top-left',
        scale: 1.2,
        offsetX: 10,
        offsetY: -10,
        colorSchemeBinding: 'dark',
      },
    })
    expect(buildTokenOverrides(cosmetic)).toEqual({})
  })

  it('becomes non-empty as soon as any alpha, role color, or emphasisAlpha changes', () => {
    for (const visuals of [
      { surfaceAlpha: 0.9 },
      { sidebarAlpha: 0.9 },
      { inputAlpha: 0.9 },
      { codeAlpha: 0.9 },
      { modalAlpha: 0.9 },
      { popoverAlpha: 0.9 },
      { emphasisAlpha: 0.2 },
      { light: { accent: '#2563eb' } },
      { dark: { border: '#334155' } },
    ] satisfies SnapshotVisualInput[]) {
      expect(Object.keys(buildTokenOverrides(makeSnapshot({ visuals }))).length, JSON.stringify(visuals)).toBeGreaterThan(0)
    }
    const media = makeSnapshot({ media: { kind: 'image', blobKey: 'blob-1' }, hasMedia: true })
    expect(Object.keys(buildTokenOverrides(media)).length).toBeGreaterThan(0)
  })

  it('punches --dsw-alias-bg-base out to transparent when hasMedia is true and never emits NaN', () => {
    const snapshot = makeSnapshot({
      visuals: { surfaceAlpha: 0.7, ...accentOnly },
      media: { kind: 'image', blobKey: 'blob-1', isDark: false },
      hasMedia: true,
    })
    const tokens = buildTokenOverrides(snapshot)
    expect(tokens['--dsw-alias-bg-base']).toEqual({ light: 'transparent', dark: 'transparent' })
    for (const [token, pair] of Object.entries(tokens)) {
      for (const mode of ['light', 'dark'] as const) {
        expect(pair[mode].length, `${token}.${mode}`).toBeGreaterThan(0)
        expect(pair[mode], `${token}.${mode}`).not.toContain('NaN')
        expect(pair[mode], `${token}.${mode}`).not.toContain('undefined')
        if (token !== '--dsw-alias-bg-base') {
          expect(pair[mode], `${token}.${mode}`).not.toContain('transparent')
        }
      }
    }
    // Media-only snapshot: transparent punch-out plus opaque surfaces (surfaceAlpha 1).
    const mediaOnly = buildTokenOverrides(makeSnapshot({
      media: { kind: 'video', blobKey: 'v-1' },
      hasMedia: true,
    }))
    expect(mediaOnly['--dsw-alias-bg-base']).toEqual({ light: 'transparent', dark: 'transparent' })
    expect(mediaOnly['--dsw-alias-bg-layer-1'].light).toMatch(HEX_RE)
    expect(mediaOnly['--dsw-alias-bg-layer-1'].dark).toMatch(HEX_RE)
  })

  it('keeps --dsw-alias-label-primary-foreground tied to label-primary, never to accent', () => {
    const snapshot = makeSnapshot({
      visuals: {
        light: { accent: '#fde047', text: '#111827' },
        dark: { accent: '#2563eb', text: '#f8fafc' },
      },
    })
    const tokens = buildTokenOverrides(snapshot)
    expect(tokens['--dsw-alias-label-primary'].light).toBe('#111827')
    expect(tokens['--dsw-alias-label-primary-foreground'].light).toBe(onInk('#111827'))
    expect(tokens['--dsw-alias-label-primary-foreground'].light).toBe('#fafaf9')
    expect(tokens['--dsw-alias-label-primary-foreground'].light).not.toBe(onInk('#fde047'))
    expect(tokens['--dsw-alias-label-primary'].dark).toBe('#f8fafc')
    expect(tokens['--dsw-alias-label-primary-foreground'].dark).toBe(onInk('#f8fafc'))
    expect(tokens['--dsw-alias-label-primary-foreground'].dark).toBe('#0f1115')
    expect(tokens['--dsw-alias-label-primary-foreground'].dark).not.toBe(onInk('#2563eb'))

    // Accent-only customization: foreground still follows the (default) label-primary.
    const accentOnlyTokens = buildTokenOverrides(makeSnapshot({ visuals: accentOnly }))
    expect(accentOnlyTokens['--dsw-alias-label-primary'].light).toBe('#111827')
    expect(accentOnlyTokens['--dsw-alias-label-primary-foreground'].light).toBe('#fafaf9')
    expect(accentOnlyTokens['--dsw-alias-label-primary-foreground'].light)
      .toBe(onInk(accentOnlyTokens['--dsw-alias-label-primary'].light))
    expect(accentOnlyTokens['--dsw-alias-label-primary-foreground'].dark).toBe('#0f1115')

    // A white accent flips the accent ink to dark, but never the global foreground.
    const whiteAccent = buildTokenOverrides(makeSnapshot({ visuals: { light: { accent: '#ffffff' } } }))
    expect(onInk('#ffffff')).toBe('#0f1115')
    expect(whiteAccent['--dsw-alias-label-primary-foreground'].light).toBe('#fafaf9')
  })

  it('keeps global button fills opaque while composerButtonColors handles translucency', () => {
    const snapshot = makeSnapshot({
      visuals: { surfaceAlpha: 0.5, inputAlpha: 0.4, light: { accent: '#2563eb' }, dark: { accent: '#60a5fa' } },
    })
    const tokens = buildTokenOverrides(snapshot)
    for (const token of ['--dsw-alias-button-primary-fill', '--dsw-alias-button-info-fill']) {
      expect(tokens[token]!.light, token).toMatch(HEX_RE)
      expect(tokens[token]!.dark, token).toMatch(HEX_RE)
    }
    expect(tokens['--dsw-alias-button-primary-fill'].light).toBe('#2563eb')
    expect(tokens['--dsw-alias-button-info-fill'].light).toBe('#2563eb')
    expect(tokens['--dsw-alias-button-primary-fill'].dark).toBe('#60a5fa')
    expect(tokens['--dsw-alias-button-info-fill'].dark).toBe('#60a5fa')
    // Button hovers follow surfaceAlpha (and are static hex when surfaceAlpha is 1).
    for (const token of ['--dsw-alias-button-primary-hover', '--dsw-alias-button-info-hover']) {
      expect(rgbaAlpha(tokens[token]!.light), token).toBeCloseTo(0.5, 4)
      expect(rgbaAlpha(tokens[token]!.dark), token).toBeCloseTo(0.5, 4)
    }
    const opaqueHovers = buildTokenOverrides(makeSnapshot({ visuals: accentOnly }))
    expect(opaqueHovers['--dsw-alias-button-primary-hover'].light).toMatch(HEX_RE)
    expect(opaqueHovers['--dsw-alias-button-info-hover'].dark).toMatch(HEX_RE)

    const composer = composerButtonColors(snapshot)
    expect(composer.active).toBe(true)
    expect(rgbaAlpha(composer.light.primaryFill)).toBeCloseTo(0.4, 4)
    expect(rgbaAlpha(composer.light.infoFill)).toBeCloseTo(0.4, 4)
    expect(composer.light.primaryHover).toMatch(RGBA_RE)
    expect(composer.light.infoHover).toBe(composer.light.primaryHover)
  })

  it('emits static hex hover tokens when surfaceAlpha is 1 and rgba when it is below 1', () => {
    const hoverTokens = [
      '--dsw-alias-interactive-bg-hover',
      '--dsw-alias-interactive-bg-hover-solid',
      '--dsw-alias-interactive-bg-active',
      '--dsw-alias-card-fill-hover',
      '--dsw-alias-button-floating-hover',
      '--dsw-alias-button-ghost-active-hover',
      '--dsw-alias-button-ghost-active-fill',
    ]
    const opaque = buildTokenOverrides(makeSnapshot({ visuals: accentOnly }))
    for (const token of hoverTokens) {
      expect(opaque[token]!.light, `opaque ${token}`).toMatch(HEX_RE)
      expect(opaque[token]!.dark, `opaque ${token}`).toMatch(HEX_RE)
    }
    expect(opaque['--dsw-alias-bg-layer-1'].light).toMatch(HEX_RE)
    expect(opaque['--dsw-alias-bg-layer-1'].dark).toMatch(HEX_RE)

    for (const alpha of [0.95, 0.6, 0.25, 0]) {
      const translucent = buildTokenOverrides(makeSnapshot({ visuals: { ...accentOnly, surfaceAlpha: alpha } }))
      for (const token of [...hoverTokens, '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2', '--dsw-alias-bg-layer-3', '--dsw-alias-card-fill']) {
        expect(translucent[token]!.light, `alpha ${alpha} ${token}`).toMatch(RGBA_RE)
        expect(translucent[token]!.dark, `alpha ${alpha} ${token}`).toMatch(RGBA_RE)
        expect(rgbaAlpha(translucent[token]!.light)).toBeCloseTo(alpha, 4)
        expect(rgbaAlpha(translucent[token]!.dark)).toBeCloseTo(alpha, 4)
      }
    }
    const translucent = buildTokenOverrides(makeSnapshot({ visuals: { ...accentOnly, surfaceAlpha: 0.6 } }))
    expect(translucent['--dsw-alias-interactive-bg-hover'].light).not.toBe(opaque['--dsw-alias-interactive-bg-hover'].light)
    expect(translucent['--dsw-alias-bg-base'].light).toBe('#ffffff')
    expect(translucent['--dsw-alias-bg-base'].dark).toBe('#151517')
  })

  it('keeps sidebar, input, code, popover, modal and emphasis alphas independent', () => {
    const sidebar = buildTokenOverrides(makeSnapshot({ visuals: { ...accentOnly, sidebarAlpha: 0.5 } }))
    for (const token of [
      '--dsw-specific-sidebar-fill',
      '--dsw-specific-sidebar-nav-item-active',
      '--dsw-specific-sidebar-nav-item-hover',
      '--dsw-specific-sidebar-nav-item-active-accent',
    ]) {
      expect(rgbaAlpha(sidebar[token]!.light), token).toBeCloseTo(0.5, 4)
      expect(rgbaAlpha(sidebar[token]!.dark), token).toBeCloseTo(0.5, 4)
    }
    for (const token of [
      '--dsw-specific-input-major',
      '--dsw-specific-selector',
      '--dsw-specific-menu',
      '--dsw-specific-code-block',
      '--dsw-alias-bg-layer-1',
      '--dsw-alias-interactive-bg-hover',
    ]) {
      expect(sidebar[token]!.light, `sidebar-only ${token}`).toMatch(HEX_RE)
    }

    const input = buildTokenOverrides(makeSnapshot({ visuals: { ...accentOnly, inputAlpha: 0.35 } }))
    for (const token of [
      '--dsw-specific-input-surface',
      '--dsw-specific-input-major',
      '--dsw-specific-selector',
      '--dsw-specific-login-input',
    ]) {
      expect(rgbaAlpha(input[token]!.light), token).toBeCloseTo(0.35, 4)
      expect(rgbaAlpha(input[token]!.dark), token).toBeCloseTo(0.35, 4)
    }
    for (const token of ['--dsw-specific-sidebar-fill', '--dsw-specific-menu', '--dsw-specific-code-block', '--dsw-alias-bg-layer-1']) {
      expect(input[token]!.light, `input-only ${token}`).toMatch(HEX_RE)
    }

    const code = buildTokenOverrides(makeSnapshot({ visuals: { ...accentOnly, codeAlpha: 0.6 } }))
    for (const token of [
      '--dsw-specific-code-block',
      '--dsw-specific-code-header',
      '--dsw-alias-markdown-code-block',
      '--dsw-alias-markdown-code-block-banner',
    ]) {
      expect(rgbaAlpha(code[token]!.light), token).toBeCloseTo(0.6, 4)
      expect(rgbaAlpha(code[token]!.dark), token).toBeCloseTo(0.6, 4)
    }
    // Inline tint combines emphasisAlpha (0.14) with codeAlpha (0.6).
    expect(rgbaAlpha(code['--dsw-specific-inline-code'].light)).toBeCloseTo(STOCK_EMPHASIS_ALPHA * 0.6, 3)
    expect(code['--dsw-alias-markdown-inline-code'].light).toBe(code['--dsw-specific-inline-code'].light)
    for (const token of ['--dsw-specific-sidebar-fill', '--dsw-specific-input-major', '--dsw-specific-menu', '--dsw-alias-bg-layer-1']) {
      expect(code[token]!.light, `code-only ${token}`).toMatch(HEX_RE)
    }

    const popover = buildTokenOverrides(makeSnapshot({ visuals: { ...accentOnly, popoverAlpha: 0.4 } }))
    expect(rgbaAlpha(popover['--dsw-specific-menu'].light)).toBeCloseTo(0.4, 4)
    expect(rgbaAlpha(popover['--dsw-specific-menu'].dark)).toBeCloseTo(0.4, 4)
    expect(popover['--dsw-menu-surface-fill']).toEqual(popover['--dsw-specific-menu'])
    for (const token of ['--dsw-specific-sidebar-fill', '--dsw-specific-input-major', '--dsw-alias-bg-layer-1', '--dsw-alias-interactive-bg-hover']) {
      expect(popover[token]!.light, `popover-only ${token}`).toMatch(HEX_RE)
    }

    const modal = buildTokenOverrides(makeSnapshot({ visuals: { ...accentOnly, modalAlpha: 0.45 } }))
    expect(rgbaAlpha(modal['--dsw-alias-bg-elevated'].light)).toBeCloseTo(0.45, 4)
    expect(rgbaAlpha(modal['--dsw-alias-bg-layer-4'].dark)).toBeCloseTo(0.45, 4)
    expect(modal['--dsw-alias-bg-layer-1'].light).toMatch(HEX_RE)

    const emphasis = buildTokenOverrides(makeSnapshot({ visuals: { ...accentOnly, emphasisAlpha: 0.3 } }))
    expect(rgbaAlpha(emphasis['--dsw-specific-inline-code'].light)).toBeCloseTo(0.3, 4)
    expect(rgbaAlpha(emphasis['--dsw-alias-markdown-inline-code'].dark)).toBeCloseTo(0.3, 4)
    expect(emphasis['--dsw-specific-code-block'].light).toMatch(HEX_RE)
    expect(emphasis['--dsw-specific-code-block'].dark).toMatch(HEX_RE)
  })

  it('keeps popoverAlpha linear with no jump between 0.99 and 1.0 and no fallback to inputAlpha/glassBlur', () => {
    const at99 = buildTokenOverrides(makeSnapshot({
      visuals: { ...accentOnly, popoverAlpha: 0.99, inputAlpha: 0.3, glassBlur: 14, surfaceAlpha: 0.5 },
    }))
    const at100 = buildTokenOverrides(makeSnapshot({
      visuals: { ...accentOnly, popoverAlpha: 1, inputAlpha: 0.3, glassBlur: 14, surfaceAlpha: 0.5 },
    }))
    const menu99 = at99['--dsw-specific-menu'].light
    const menu100 = at100['--dsw-specific-menu'].light
    expect(rgbaAlpha(menu99)).toBeCloseTo(0.99, 4)
    expect(menu100).toMatch(HEX_RE)
    expect(rgbaChannels(menu99)).toEqual([parseHex(menu100).r, parseHex(menu100).g, parseHex(menu100).b])
    expect(1 - (rgbaAlpha(menu99) ?? 1)).toBeCloseTo(0.01, 4)
    expect(at99['--dsw-menu-surface-fill']).toEqual(at99['--dsw-specific-menu'])
    expect(at100['--dsw-menu-surface-fill']).toEqual(at100['--dsw-specific-menu'])
    expect(at99['--dsw-alias-menu-group-header-fill'].light).toMatch(RGBA_RE)
    expect(rgbaAlpha(at99['--dsw-alias-menu-group-header-fill'].light)).toBeCloseTo(0.99, 4)
    expect(at100['--dsw-alias-menu-group-header-fill'].light).toMatch(HEX_RE)
    expect(rgbaAlpha(menu99)).not.toBeCloseTo(0.3, 2)

    // With popoverAlpha at 1 the menu is fully opaque regardless of inputAlpha / glassBlur.
    const opaqueMenu = buildTokenOverrides(makeSnapshot({ visuals: { ...accentOnly, popoverAlpha: 1, inputAlpha: 0.3, glassBlur: 14 } }))
    expect(opaqueMenu['--dsw-specific-menu'].light).toBe(menu100)
    expect(opaqueMenu['--dsw-specific-menu'].dark).toBe(at100['--dsw-specific-menu'].dark)

    for (const alpha of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99]) {
      const tokens = buildTokenOverrides(makeSnapshot({ visuals: { ...accentOnly, popoverAlpha: alpha } }))
      expect(rgbaAlpha(tokens['--dsw-specific-menu'].light)).toBeCloseTo(alpha, 4)
      expect(rgbaAlpha(tokens['--dsw-specific-menu'].dark)).toBeCloseTo(alpha, 4)
      expect(rgbaAlpha(tokens['--dsw-menu-surface-fill'].light)).toBeCloseTo(alpha, 4)
      expect(rgbaAlpha(tokens['--dsw-alias-menu-group-header-fill'].light)).toBeCloseTo(alpha, 4)
    }
  })

  it('flips default light surfaces and labels to dark-friendly values over a dark wallpaper', () => {
    const flipped = buildTokenOverrides(makeSnapshot({
      media: { kind: 'image', blobKey: 'blob-dark', isDark: true },
      hasMedia: true,
    }))
    expect(flipped['--dsw-alias-bg-base']).toEqual({ light: 'transparent', dark: 'transparent' })
    expect(flipped['--dsw-alias-label-primary'].light).toBe('#f3f4f6')
    expect(flipped['--dsw-alias-label-primary'].dark).toBe('#f3f4f6')
    expect(flipped['--dsw-alias-label-primary-foreground'].light).toBe('#0f1115')
    expect(isDarkColor(flipped['--dsw-alias-bg-layer-1'].light)).toBe(true)
    expect(isDarkColor(flipped['--dsw-alias-bg-layer-3'].light)).toBe(true)
    expect(isDarkColor(flipped['--dsw-specific-sidebar-fill'].light)).toBe(true)
    expect(isDarkColor(flipped['--dsw-specific-input-major'].light)).toBe(true)
    expect(isDarkColor(flipped['--dsw-specific-menu'].light)).toBe(true)
    expect(contrastRatio(flipped['--dsw-alias-label-primary'].light, flipped['--dsw-alias-bg-layer-1'].light)).toBeGreaterThanOrEqual(7)
    expect(contrastRatio(flipped['--dsw-alias-label-secondary'].light, flipped['--dsw-alias-bg-layer-1'].light)).toBeGreaterThanOrEqual(7)
    expect(contrastRatio(flipped['--dsw-alias-label-tertiary'].light, flipped['--dsw-alias-bg-layer-1'].light)).toBeGreaterThanOrEqual(4.5)
    // The flipped light mode matches the dark-mode defaults.
    expect(flipped['--dsw-alias-bg-layer-1'].light).toBe(flipped['--dsw-alias-bg-layer-1'].dark)
    expect(flipped['--dsw-alias-bg-layer-3'].light).toBe(flipped['--dsw-alias-bg-layer-3'].dark)
  })

  it('does not flip when light surfaces or text are customized, or when the wallpaper is light', () => {
    const customBg = buildTokenOverrides(makeSnapshot({
      visuals: { light: { background: '#fafafa' } },
      media: { kind: 'image', blobKey: 'blob-dark', isDark: true },
      hasMedia: true,
    }))
    expect(customBg['--dsw-alias-label-primary'].light).toBe('#111827')
    expect(customBg['--dsw-alias-bg-base']).toEqual({ light: 'transparent', dark: 'transparent' })
    expect(isDarkColor(customBg['--dsw-specific-sidebar-fill'].light)).toBe(false)
    expect(customBg['--dsw-alias-bg-layer-1'].light).toBe('#ffffff')

    const customText = buildTokenOverrides(makeSnapshot({
      visuals: { light: { text: '#101010' } },
      media: { kind: 'image', blobKey: 'blob-dark', isDark: true },
      hasMedia: true,
    }))
    expect(customText['--dsw-alias-label-primary'].light).toBe('#101010')
    expect(isDarkColor(customText['--dsw-alias-bg-layer-1'].light)).toBe(false)

    const customPanel = buildTokenOverrides(makeSnapshot({
      visuals: { light: { panel: '#f4f4f5' } },
      media: { kind: 'image', blobKey: 'blob-dark', isDark: true },
      hasMedia: true,
    }))
    expect(customPanel['--dsw-alias-label-primary'].light).toBe('#111827')
    expect(customPanel['--dsw-alias-bg-layer-1'].light).toBe('#f4f4f5')

    const customInput = buildTokenOverrides(makeSnapshot({
      visuals: { light: { input: '#ffffff' } },
      media: { kind: 'image', blobKey: 'blob-dark', isDark: true },
      hasMedia: true,
    }))
    expect(customInput['--dsw-alias-label-primary'].light).toBe('#111827')

    const lightWallpaper = buildTokenOverrides(makeSnapshot({
      media: { kind: 'image', blobKey: 'blob-light', isDark: false },
      hasMedia: true,
    }))
    expect(lightWallpaper['--dsw-alias-label-primary'].light).toBe('#111827')
    expect(isDarkColor(lightWallpaper['--dsw-alias-bg-layer-1'].light)).toBe(false)
  })

  it('keeps a custom accent through the dark-wallpaper light-mode flip', () => {
    const flipped = buildTokenOverrides(makeSnapshot({
      visuals: { light: { accent: '#fde047' } },
      media: { kind: 'image', blobKey: 'blob-dark', isDark: true },
      hasMedia: true,
    }))
    expect(flipped['--dsw-alias-button-primary-fill'].light).toBe('#fde047')
    expect(flipped['--dsw-alias-label-primary'].light).toBe('#f3f4f6')
    expect(flipped['--dsw-alias-label-primary-foreground'].light).toBe('#0f1115')
    expect(isDarkColor(flipped['--dsw-alias-bg-layer-1'].light)).toBe(true)
  })

  it('steps secondary (>=7:1) and tertiary (>=4.5:1) labels against custom surfaces', () => {
    const snapshot = makeSnapshot({
      visuals: {
        light: { background: '#ffffff', panel: '#f2f2f2', text: '#8a8a8a' },
        dark: { background: '#0e0e0e', panel: '#1a1a1a', text: '#777777' },
      },
    })
    const tokens = buildTokenOverrides(snapshot)
    // Primary label stays WYSIWYG.
    expect(tokens['--dsw-alias-label-primary'].light).toBe('#8a8a8a')
    expect(tokens['--dsw-alias-label-primary'].dark).toBe('#777777')
    for (const surface of ['#ffffff', '#f2f2f2']) {
      expect(contrastRatio(tokens['--dsw-alias-label-secondary'].light, surface), `light secondary ${surface}`).toBeGreaterThanOrEqual(7)
      expect(contrastRatio(tokens['--dsw-alias-label-tertiary'].light, surface), `light tertiary ${surface}`).toBeGreaterThanOrEqual(4.5)
    }
    for (const surface of ['#0e0e0e', '#1a1a1a']) {
      expect(contrastRatio(tokens['--dsw-alias-label-secondary'].dark, surface), `dark secondary ${surface}`).toBeGreaterThanOrEqual(7)
      expect(contrastRatio(tokens['--dsw-alias-label-tertiary'].dark, surface), `dark tertiary ${surface}`).toBeGreaterThanOrEqual(4.5)
    }
    // Secondary / tertiary are derived from the custom text color (dimmer than primary).
    expect(tokens['--dsw-alias-label-secondary'].light).not.toBe(tokens['--dsw-alias-label-primary'].light)
    expect(tokens['--dsw-alias-label-tertiary'].light).not.toBe(tokens['--dsw-alias-label-primary'].light)
  })

  it('emits every token pair with valid, non-empty CSS color values', () => {
    const tokens = buildTokenOverrides(makeSnapshot({
      visuals: {
        surfaceAlpha: 0.55,
        sidebarAlpha: 0.6,
        inputAlpha: 0.7,
        codeAlpha: 0.65,
        modalAlpha: 0.8,
        popoverAlpha: 0.9,
        emphasisAlpha: 0.2,
        light: { accent: '#fde047', background: '#ffffff', panel: '#f5f5f5', text: '#111827', border: '#d4d4d8' },
        dark: { accent: '#8b5cf6', background: '#0f0e1a', panel: '#171527', text: '#f1efff', border: '#2e2a4a' },
      },
      media: { kind: 'image', blobKey: 'b', isDark: false },
      hasMedia: true,
    }))
    const colorRe = /^(#[0-9a-f]{6}|rgba\(\d+, \d+, \d+, [0-9.]+\)|transparent)$/
    for (const [token, pair] of Object.entries(tokens)) {
      expect(token.startsWith('--dsw-'), token).toBe(true)
      expect(pair.light, `${token}.light`).toMatch(colorRe)
      expect(pair.dark, `${token}.dark`).toMatch(colorRe)
    }
    expect(tokens['--dsw-alias-bg-base']).toEqual({ light: 'transparent', dark: 'transparent' })
    expect(tokens['--dsw-alias-border-l2'].light).toBe('#d4d4d8')
    expect(tokens['--dsw-alias-border-l2'].dark).toBe('#2e2a4a')
  })
})

describe('selection and local-scope helpers', () => {
  it('selectionColors returns hex pairs for global and bubble selections with readable contrast', () => {
    const colors = selectionColors(makeSnapshot({
      visuals: { light: { accent: '#2563eb' }, dark: { accent: '#fde047' } },
    }))
    for (const pair of [colors.light, colors.dark, colors.bubbleLight, colors.bubbleDark]) {
      expect(pair.bg).toMatch(HEX_RE)
      expect(pair.fg).toMatch(HEX_RE)
      expect(contrastRatio(pair.bg, pair.fg)).toBeGreaterThanOrEqual(4)
      expect(['#fafaf9', '#0f1115']).toContain(pair.fg)
    }
    expect(colors.light.fg).toBe(onInk(colors.light.bg))
    expect(colors.dark.fg).toBe(onInk(colors.dark.bg))
    // Default panels are far from the accent, so the bubble keeps the accent highlight.
    expect(colors.bubbleLight).toEqual(colors.light)
    expect(colors.bubbleDark).toEqual(colors.dark)
  })

  it('selectionColors inverts the bubble selection when the accent clashes with the bubble surface', () => {
    const colors = selectionColors(makeSnapshot({
      visuals: { light: { accent: '#2563eb', panel: '#2563eb', text: '#ffffff' } },
    }))
    expect(contrastRatio(colors.bubbleLight.bg, '#2563eb')).toBeGreaterThanOrEqual(BUBBLE_SELECTION_MIN_CONTRAST)
    expect(colors.bubbleLight.bg).not.toBe(colors.light.bg)
    expect(colors.bubbleLight.fg).toBe(onInk(colors.bubbleLight.bg))
    expect(contrastRatio(colors.bubbleLight.bg, colors.bubbleLight.fg)).toBeGreaterThanOrEqual(4)
    // The global selection still uses the clamped accent.
    expect(colors.light.bg).toBe(clampAccentColor('#2563eb', 'light'))
  })

  it('bubbleInk overrides unset or low-contrast text and preserves legible custom text', () => {
    const unset = bubbleInk(makeSnapshot({ visuals: accentOnly }))
    expect(unset.light).toBe(onInk('#ffffff'))
    expect(unset.dark).toBe(onInk('#1c1d21'))
    expect(unset.light).toBe('#0f1115')
    expect(unset.dark).toBe('#fafaf9')

    const legible = bubbleInk(makeSnapshot({
      visuals: {
        light: { panel: '#ffffff', text: '#111827' },
        dark: { panel: '#1c1d21', text: '#f8fafc' },
      },
    }))
    expect(legible.light).toBeNull()
    expect(legible.dark).toBeNull()

    const illegible = bubbleInk(makeSnapshot({
      visuals: { light: { panel: '#111827', text: '#111827' } },
    }))
    expect(illegible.light).toBe(onInk('#111827'))
    expect(illegible.light).toBe('#fafaf9')
  })

  it('bubbleInk composites the translucent panel over the background before judging contrast', () => {
    // Panel black at 50% over white => #808080; white text is ~3.95:1, still legible.
    const half = bubbleInk(makeSnapshot({
      visuals: { surfaceAlpha: 0.5, light: { background: '#ffffff', panel: '#000000', text: '#ffffff' } },
    }))
    expect(half.light).toBeNull()
    // At 40% the bubble becomes #999999; white text drops to ~2.85:1 (< 3.5) and flips to dark ink.
    const lighter = bubbleInk(makeSnapshot({
      visuals: { surfaceAlpha: 0.4, light: { background: '#ffffff', panel: '#000000', text: '#ffffff' } },
    }))
    expect(contrastRatio('#ffffff', '#999999')).toBeLessThan(BUBBLE_TEXT_MIN_CONTRAST)
    expect(lighter.light).toBe(onInk('#999999'))
    expect(lighter.light).toBe('#0f1115')
  })

  it('bubbleInk keeps dark-mode bubble text light over bright wallpapers and accounts for scrim', () => {
    // Stock dark bubble (`panel: ''`) stays opaque dark even over a bright wallpaper with surfaceAlpha < 1.
    const stockDarkOverBrightBg = bubbleInk(makeSnapshot({
      hasMedia: true,
      media: { ...EMPTY_MEDIA, kind: 'image', remoteUrl: 'https://example.com/bright.jpg', isDark: false },
      visuals: { surfaceAlpha: 0.5, scrim: 0.72, chatBackdropAlpha: 0.25 },
    }))
    expect(stockDarkOverBrightBg.dark).toBe('#fafaf9')
    expect(stockDarkOverBrightBg.light).toBe('#0f1115')

    // Custom dark panel over a bright wallpaper with dark scrim also stays legible light ink.
    const customDarkWithScrim = bubbleInk(makeSnapshot({
      hasMedia: true,
      media: { ...EMPTY_MEDIA, kind: 'image', remoteUrl: 'https://example.com/bright.jpg', isDark: false },
      visuals: {
        surfaceAlpha: 0.5,
        scrim: 0.72,
        chatBackdropAlpha: 0.25,
        dark: { panel: '#1c1d21' },
      },
    }))
    expect(customDarkWithScrim.dark).toBe('#fafaf9')
  })

  it('accentOnInk only overrides when an accent is customized', () => {
    expect(accentOnInk(makeSnapshot())).toEqual({ light: null, dark: null })
    const custom = accentOnInk(makeSnapshot({ visuals: { light: { accent: '#fde047' }, dark: { accent: '#60a5fa' } } }))
    expect(custom.light).toBe(onInk('#fde047'))
    expect(custom.light).toBe('#0f1115')
    expect(custom.dark).toBe(onInk('#60a5fa'))
    expect(custom.dark).toBe('#0f1115')

    const partial = accentOnInk(makeSnapshot({ visuals: { light: { accent: '#fde047' } } }))
    expect(partial.light).toBe('#0f1115')
    expect(partial.dark).toBeNull()

    // Media dominantAccent acts as an accent fallback in both modes.
    const media = accentOnInk(makeSnapshot({
      media: { kind: 'image', blobKey: 'b', isDark: false, dominantAccent: '#2563eb' },
      hasMedia: true,
    }))
    expect(media.light).not.toBeNull()
    expect(media.dark).not.toBeNull()
    const buttons = primaryButtonInk(makeSnapshot({
      media: { kind: 'image', blobKey: 'b', isDark: false, dominantAccent: '#2563eb' },
      hasMedia: true,
    }))
    expect(contrastRatio(media.light!, buttons.light.fill)).toBeGreaterThanOrEqual(4)
    expect(contrastRatio(media.dark!, buttons.dark.fill)).toBeGreaterThanOrEqual(4)
  })

  it('primaryButtonInk returns opaque accent fills and distinct hover colors', () => {
    const buttons = primaryButtonInk(makeSnapshot({
      visuals: { light: { accent: '#2563eb' }, dark: { accent: '#8b5cf6' } },
    }))
    expect(buttons.light.fill).toBe('#2563eb')
    expect(buttons.dark.fill).toBe('#8b5cf6')
    for (const pair of [buttons.light, buttons.dark]) {
      expect(pair.fill).toMatch(HEX_RE)
      expect(pair.hover).toMatch(HEX_RE)
      expect(pair.hover).not.toBe(pair.fill)
    }
    const stock = primaryButtonInk(makeSnapshot())
    expect(stock.light.fill).toBe(DEFAULT_ACCENT_LIGHT)
    expect(stock.dark.fill).toBe(DEFAULT_ACCENT_DARK)
  })

  it('composerButtonColors is inactive at inputAlpha 1 and bakes inputAlpha when translucent', () => {
    const opaque = composerButtonColors(makeSnapshot({ visuals: accentOnly }))
    expect(opaque.active).toBe(false)
    expect(opaque.light.primaryFill).toBe('#2563eb')
    expect(opaque.light.infoFill).toBe(opaque.light.primaryFill)
    expect(opaque.light.primaryHover).toMatch(HEX_RE)
    expect(opaque.light.infoHover).toBe(opaque.light.primaryHover)
    expect(opaque.dark.primaryFill).toBe(DEFAULT_ACCENT_DARK)
    expect(opaque.dark.infoFill).toBe(opaque.dark.primaryFill)
    const buttons = primaryButtonInk(makeSnapshot({ visuals: accentOnly }))
    expect(opaque.light.primaryFill).toBe(buttons.light.fill)
    expect(opaque.light.primaryHover).toBe(buttons.light.hover)

    const translucent = composerButtonColors(makeSnapshot({ visuals: { ...accentOnly, inputAlpha: 0.5 } }))
    expect(translucent.active).toBe(true)
    expect(rgbaAlpha(translucent.light.primaryFill)).toBeCloseTo(0.5, 4)
    expect(rgbaAlpha(translucent.light.primaryHover)).toBeCloseTo(0.5, 4)
    expect(rgbaAlpha(translucent.light.infoFill)).toBeCloseTo(0.5, 4)
    expect(rgbaAlpha(translucent.light.infoHover)).toBeCloseTo(0.5, 4)
    expect(translucent.light.infoFill).toBe(translucent.light.primaryFill)
    expect(translucent.light.infoHover).toBe(translucent.light.primaryHover)
    expect(translucent.dark.primaryFill).toMatch(RGBA_RE)
    expect(translucent.dark.infoFill).toBe(translucent.dark.primaryFill)
  })
})

describe('codeAlphaFloor via resolveActiveSnapshot', () => {
  it('raises codeAlpha to the floor when translucency or glass is active', () => {
    const floored = workspaceSnapshot({ codeAlpha: 0.2, surfaceAlpha: 0.8 })
    expect(floored.visuals.codeAlpha).toBe(CODE_ALPHA_FLOOR_VALUE)
    const tokens = buildTokenOverrides(floored)
    expect(rgbaAlpha(tokens['--dsw-specific-code-block'].light)).toBeCloseTo(CODE_ALPHA_FLOOR_VALUE, 4)
    expect(rgbaAlpha(tokens['--dsw-specific-code-header'].dark)).toBeCloseTo(CODE_ALPHA_FLOOR_VALUE, 4)
    expect(rgbaAlpha(tokens['--dsw-alias-markdown-code-block'].light)).toBeCloseTo(CODE_ALPHA_FLOOR_VALUE, 4)
    expect(rgbaAlpha(tokens['--dsw-specific-inline-code'].light)).toBeCloseTo(STOCK_EMPHASIS_ALPHA * CODE_ALPHA_FLOOR_VALUE, 3)

    const glassFloored = workspaceSnapshot({ codeAlpha: 0.3, glassBlur: 12 })
    expect(glassFloored.visuals.codeAlpha).toBe(CODE_ALPHA_FLOOR_VALUE)

    const surfaceOnly = workspaceSnapshot({ surfaceAlpha: 0.4 })
    expect(surfaceOnly.visuals.codeAlpha).toBe(CODE_ALPHA_FLOOR_VALUE)
  })

  it('leaves codeAlpha untouched when the floor guard is disabled or not triggered', () => {
    const disabled = workspaceSnapshot({ codeAlpha: 0.2, surfaceAlpha: 0.8 }, { codeAlphaFloor: false })
    expect(disabled.visuals.codeAlpha).toBe(0.2)
    expect(rgbaAlpha(buildTokenOverrides(disabled)['--dsw-specific-code-block'].light)).toBeCloseTo(0.2, 4)

    const belowFloorAlone = workspaceSnapshot({ codeAlpha: 0.3 })
    expect(belowFloorAlone.visuals.codeAlpha).toBe(CODE_ALPHA_FLOOR_VALUE)

    const aboveFloor = workspaceSnapshot({ codeAlpha: 0.7, surfaceAlpha: 0.8 })
    expect(aboveFloor.visuals.codeAlpha).toBe(0.7)

    const stock = resolveActiveSnapshot({
      ...DEFAULT_WORKSPACE_STATE,
      globalDefaults: {
        ...STOCK_VISUAL_SETTINGS,
        light: { ...STOCK_VISUAL_SETTINGS.light },
        dark: { ...STOCK_VISUAL_SETTINGS.dark },
      },
    })
    expect(stock.visuals.codeAlpha).toBe(1)
    expect(buildTokenOverrides(stock)).toEqual({})
  })
})

describe('OVERRIDE_SOURCE', () => {
  it('registers under the dsh-custom-theme source id', () => {
    expect(OVERRIDE_SOURCE).toBe('dsh-custom-theme')
  })
})
