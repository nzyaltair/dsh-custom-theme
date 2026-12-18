/**
 * `--dsw-*` token override engine for `dsh-custom-theme`.
 *
 * Pure computation (no DOM, no host runtime imports): given a resolved theme
 * snapshot it produces the token map handed to `ctx.theme.overrideTokens()`,
 * plus the small local-scope color helpers consumed by `applier.ts`.
 *
 * Hard DSH rules encoded here:
 * 1. Background media punches `--dsw-alias-bg-base` out to `transparent`.
 * 2. `--dsw-alias-label-primary-foreground` follows `--dsw-alias-label-primary`
 *    via `onInk()`, never the accent color.
 * 3. Global `--dsw-alias-button-primary-fill` / `--dsw-alias-button-info-fill`
 *    stay opaque; composer-scoped translucent fills come from
 *    `composerButtonColors()`.
 * 4. `surfaceAlpha === 1` emits concrete static hex hover tokens; below 1 the
 *    alpha is baked into every surface / hover token with `withAlpha()`.
 * 5. Sidebar, input, code, popover and emphasis alphas are fully independent;
 *    `popoverAlpha` is linear across 0..1 with no jump at 1.0.
 * 6. A dark wallpaper flips the default light surfaces / labels to dark-friendly
 *    values unless the user customized light surfaces or text.
 * 7. Secondary / tertiary labels are stepped with `a11yLabelStep()` to reach
 *    7:1 / 4.5:1 against both the background and panel surfaces.
 * 8. A completely stock snapshot returns `{}` so stock DSH is untouched.
 */
import type { ThemeTokenOverrides } from '@deepseek-ai/dsh-client-ui-theme/client'
import type { ModePalette, ResolvedThemeSnapshot, ThemeColorRole } from '../theme-schema.ts'
import { THEME_COLOR_ROLES } from '../theme-schema.ts'
import {
  ACCENT_BASE_DARK,
  ACCENT_BASE_LIGHT,
  DEFAULT_ACCENT_DARK,
  DEFAULT_ACCENT_LIGHT,
  clampAccentColor,
  contrastRatio,
  hslToHex,
  isDarkColor,
  isHexColor,
  mixHex,
  parseHex,
  rgbToHsl,
  withAlpha,
} from './color.ts'

/** Source id registered with `ctx.theme.overrideTokens()`. */
export const OVERRIDE_SOURCE = 'dsh-custom-theme'

/** The stock `emphasisAlpha` value; anything else counts as a customization. */
export const STOCK_EMPHASIS_ALPHA = 0.14

/** WCAG minimum for primary bubble text before `bubbleInk()` overrides it. */
export const BUBBLE_TEXT_MIN_CONTRAST = 3.5
/** Minimum accent-vs-bubble contrast before bubble selection switches to an inverted highlight. */
export const BUBBLE_SELECTION_MIN_CONTRAST = 2.2
/** Secondary label target contrast ratio. */
export const SECONDARY_LABEL_MIN_CONTRAST = 7
/** Tertiary label target contrast ratio. */
export const TERTIARY_LABEL_MIN_CONTRAST = 4.5

const INK_LIGHT = '#fafaf9'
const INK_DARK = '#0f1115'
/** Rich mid-tone brand colors lean toward light ink when scores are close. */
const INK_LIGHT_BIAS = 0.5

export interface ThemePreset {
  id: string
  labelKey: string
  colors: Partial<Record<ThemeColorRole, string>>
}

export interface SelectionPair {
  bg: string
  fg: string
}

export interface SelectionColorSet {
  light: SelectionPair
  dark: SelectionPair
  bubbleLight: SelectionPair
  bubbleDark: SelectionPair
}

export interface ButtonInkPair {
  fill: string
  hover: string
}

export interface ButtonInkSet {
  light: ButtonInkPair
  dark: ButtonInkPair
}

export interface ComposerButtonPalette {
  primaryFill: string
  primaryHover: string
  infoFill: string
  infoHover: string
}

export interface ComposerButtonColors {
  active: boolean
  light: ComposerButtonPalette
  dark: ComposerButtonPalette
}

/**
 * Built-in light presets. `default` is intentionally empty so applying it
 * restores stock DSH colors; every other preset provides all six roles.
 */
export const LIGHT_PRESETS: ThemePreset[] = [
  { id: 'default', labelKey: 'presets.light.default', colors: {} },
  {
    id: 'porcelain',
    labelKey: 'presets.light.porcelain',
    colors: {
      accent: '#2563eb',
      background: '#f6f9ff',
      panel: '#ebf2fe',
      input: '#ffffff',
      text: '#0f172a',
      border: '#cddcf6',
    },
  },
  {
    id: 'matcha',
    labelKey: 'presets.light.matcha',
    colors: {
      accent: '#15803d',
      background: '#f5faf6',
      panel: '#e8f4ec',
      input: '#ffffff',
      text: '#122b1d',
      border: '#c8e4d1',
    },
  },
  {
    id: 'apricot',
    labelKey: 'presets.light.apricot',
    colors: {
      accent: '#c2410c',
      background: '#fdf8f3',
      panel: '#f7ede2',
      input: '#ffffff',
      text: '#2f1d14',
      border: '#ead5c2',
    },
  },
  {
    id: 'camellia',
    labelKey: 'presets.light.camellia',
    colors: {
      accent: '#be185d',
      background: '#fdf6f9',
      panel: '#f8e8f0',
      input: '#ffffff',
      text: '#341624',
      border: '#f0cddc',
    },
  },
  {
    id: 'wisteria',
    labelKey: 'presets.light.wisteria',
    colors: {
      accent: '#6d28d9',
      background: '#f9f7fe',
      panel: '#efebfc',
      input: '#ffffff',
      text: '#1e1633',
      border: '#dcd3f7',
    },
  },
  {
    id: 'nordic',
    labelKey: 'presets.light.nordic',
    colors: {
      accent: '#0369a1',
      background: '#f4f8fb',
      panel: '#e7f0f6',
      input: '#ffffff',
      text: '#142330',
      border: '#c8dce9',
    },
  },
  {
    id: 'graphite',
    labelKey: 'presets.light.graphite',
    colors: {
      accent: '#334155',
      background: '#fafafa',
      panel: '#f1f3f5',
      input: '#ffffff',
      text: '#111827',
      border: '#dce1e7',
    },
  },
]

/** Built-in dark presets (same contract as `LIGHT_PRESETS`). */
export const DARK_PRESETS: ThemePreset[] = [
  { id: 'default', labelKey: 'presets.dark.default', colors: {} },
  {
    id: 'aurora',
    labelKey: 'presets.dark.aurora',
    colors: {
      accent: '#2dd4bf',
      background: '#0a1318',
      panel: '#111f27',
      input: '#172933',
      text: '#e6f8f5',
      border: '#223c4a',
    },
  },
  {
    id: 'nebula',
    labelKey: 'presets.dark.nebula',
    colors: {
      accent: '#a78bfa',
      background: '#0e0c1a',
      panel: '#171429',
      input: '#1e1b36',
      text: '#f1eeff',
      border: '#312b52',
    },
  },
  {
    id: 'tokyo',
    labelKey: 'presets.dark.tokyo',
    colors: {
      accent: '#7aa2f7',
      background: '#111424',
      panel: '#191e33',
      input: '#202742',
      text: '#e5ecff',
      border: '#2f395e',
    },
  },
  {
    id: 'sakuraNight',
    labelKey: 'presets.dark.sakuraNight',
    colors: {
      accent: '#f472b6',
      background: '#160e14',
      panel: '#21151e',
      input: '#2b1c28',
      text: '#fdecf5',
      border: '#472a3f',
    },
  },
  {
    id: 'ember',
    labelKey: 'presets.dark.ember',
    colors: {
      accent: '#fb923c',
      background: '#15110e',
      panel: '#201a15',
      input: '#2a221b',
      text: '#fdf2e8',
      border: '#453528',
    },
  },
  {
    id: 'pine',
    labelKey: 'presets.dark.pine',
    colors: {
      accent: '#34d399',
      background: '#0a1411',
      panel: '#11211c',
      input: '#172c25',
      text: '#e7faf2',
      border: '#24453a',
    },
  },
  {
    id: 'obsidian',
    labelKey: 'presets.dark.obsidian',
    colors: {
      accent: '#cbd5e1',
      background: '#0c0c0f',
      panel: '#16161b',
      input: '#1e1e25',
      text: '#f4f4f6',
      border: '#2f303a',
    },
  },
]

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

function roleColor(value: string, fallback: string): string {
  return isHexColor(value) ? value.trim().toLowerCase() : fallback
}

/**
 * WCAG-based ink selector for text / icons placed on a colored fill.
 * Returns `#fafaf9` (light ink) or `#0f1115` (dark ink). Rich mid-tone colors
 * get a 0.5 contrast-score bias toward light ink, matching the brand look
 * while keeping both candidates near the WCAG crossover.
 */
export function onInk(label: string): string {
  const lightScore = contrastRatio(label, INK_LIGHT) + INK_LIGHT_BIAS
  const darkScore = contrastRatio(label, INK_DARK)
  return lightScore >= darkScore ? INK_LIGHT : INK_DARK
}

/**
 * Step `label`'s HSL lightness away from `surface` (lighter over dark
 * surfaces, darker over light ones) until the WCAG contrast target is met.
 * Returns the original label when it already passes. If neither pure white nor
 * pure black can reach the target (mid-gray surface), returns whichever gives
 * the higher contrast.
 */
export function a11yLabelStep(label: string, surface: string, targetRatio = 4.5): string {
  if (!isHexColor(label)) return isDarkColor(surface) ? INK_LIGHT : INK_DARK
  if (!isHexColor(surface)) return label
  const target = Number.isFinite(targetRatio) ? Math.max(1, targetRatio) : 4.5
  if (contrastRatio(label, surface) >= target) return label
  const surfaceIsDark = isDarkColor(surface)
  const direction = surfaceIsDark ? 1 : -1
  const { h, s, l } = rgbToHsl(parseHex(label))
  let current = l
  for (let i = 0; i < 100; i += 1) {
    current = Math.min(1, Math.max(0, current + direction * 0.02))
    const candidate = hslToHex(h, s, current)
    if (contrastRatio(candidate, surface) >= target) return candidate
    if (current <= 0 || current >= 1) break
  }
  const preferred = surfaceIsDark ? '#ffffff' : '#000000'
  const other = surfaceIsDark ? '#000000' : '#ffffff'
  if (contrastRatio(preferred, surface) >= target) return preferred
  return contrastRatio(preferred, surface) >= contrastRatio(other, surface) ? preferred : other
}

interface ModeContext {
  mode: 'light' | 'dark'
  /** True for dark mode and for the dark-wallpaper light-mode flip. */
  darkLike: boolean
  palette: ModePalette
  bg: string
  panel: string
  panelElevated: string
  input: string
  border: string
  text: string
  accent: string
  accentHover: string
  accentCustomized: boolean
  labelSecondary: string
  labelTertiary: string
}

function hasCustomLightSurfaceOrText(palette: ModePalette): boolean {
  return palette.background !== '' || palette.panel !== '' || palette.input !== '' || palette.text !== ''
}

function shouldFlipLightMode(snapshot: ResolvedThemeSnapshot): boolean {
  return snapshot.hasMedia
    && snapshot.media.isDark
    && !hasCustomLightSurfaceOrText(snapshot.visuals.light)
}

function resolveAccent(
  snapshot: ResolvedThemeSnapshot,
  palette: ModePalette,
  darkLike: boolean,
): { accent: string; customized: boolean } {
  if (isHexColor(palette.accent)) {
    return { accent: palette.accent.trim().toLowerCase(), customized: true }
  }
  if (snapshot.hasMedia && isHexColor(snapshot.media.dominantAccent)) {
    return {
      accent: clampAccentColor(snapshot.media.dominantAccent, darkLike ? 'dark' : 'light'),
      customized: true,
    }
  }
  return { accent: darkLike ? DEFAULT_ACCENT_DARK : DEFAULT_ACCENT_LIGHT, customized: false }
}

function resolveModeContext(snapshot: ResolvedThemeSnapshot, mode: 'light' | 'dark'): ModeContext {
  const palette = snapshot.visuals[mode]
  const flip = mode === 'light' && shouldFlipLightMode(snapshot)
  const darkLike = mode === 'dark' || flip
  const bg = roleColor(palette.background, darkLike ? '#151517' : '#ffffff')
  const panel = roleColor(palette.panel, darkLike ? '#1c1d21' : '#ffffff')
  const input = roleColor(palette.input, darkLike ? '#232429' : '#ffffff')
  const border = roleColor(palette.border, darkLike ? '#34363d' : '#e5e7eb')
  const text = roleColor(palette.text, darkLike ? '#f3f4f6' : '#111827')
  const panelElevated = darkLike ? mixHex(panel, '#ffffff', 0.05) : mixHex(panel, '#ffffff', 0.5)
  const accentState = resolveAccent(snapshot, palette, darkLike)
  const accentHover = mixHex(accentState.accent, onInk(accentState.accent), 0.14)
  const secondaryRaw = mixHex(text, bg, 0.28)
  const labelSecondary = a11yLabelStep(
    a11yLabelStep(secondaryRaw, bg, SECONDARY_LABEL_MIN_CONTRAST),
    panel,
    SECONDARY_LABEL_MIN_CONTRAST,
  )
  const tertiaryRaw = mixHex(text, bg, 0.45)
  const labelTertiary = a11yLabelStep(
    a11yLabelStep(tertiaryRaw, bg, TERTIARY_LABEL_MIN_CONTRAST),
    panel,
    TERTIARY_LABEL_MIN_CONTRAST,
  )
  return {
    mode,
    darkLike,
    palette,
    bg,
    panel,
    panelElevated,
    input,
    border,
    text,
    accent: accentState.accent,
    accentHover,
    accentCustomized: accentState.customized,
    labelSecondary,
    labelTertiary,
  }
}

function isStockSnapshot(snapshot: ResolvedThemeSnapshot): boolean {
  if (snapshot.hasMedia) return false
  const { visuals } = snapshot
  if (
    visuals.surfaceAlpha !== 1
    || visuals.sidebarAlpha !== 1
    || visuals.inputAlpha !== 1
    || visuals.codeAlpha !== 1
    || visuals.modalAlpha !== 1
    || visuals.popoverAlpha !== 1
  ) {
    return false
  }
  if (Math.abs(visuals.emphasisAlpha - STOCK_EMPHASIS_ALPHA) > 1e-9) return false
  for (const mode of ['light', 'dark'] as const) {
    const palette = visuals[mode]
    for (const role of THEME_COLOR_ROLES) {
      if (palette[role] !== '') return false
    }
  }
  return true
}

function bakeAlpha(color: string, alpha: number): string {
  const a = clamp01(alpha)
  if (a >= 1) return color
  return withAlpha(color, a)
}

function bubbleSurfaceColor(snapshot: ResolvedThemeSnapshot, ctx: ModeContext): string {
  const alpha = clamp01(snapshot.visuals.surfaceAlpha)
  if (alpha >= 1) return ctx.panel
  if (!snapshot.hasMedia) {
    return mixHex(ctx.bg, ctx.panel, alpha)
  }
  // Stock DSH `--dsw-specific-bubble` is opaque in both light and dark modes
  // and is not made translucent by `surfaceAlpha`; never dilute it with raw
  // bright wallpaper luminance or dark mode flips bubble ink to black.
  if (ctx.palette.panel === '') return ctx.panel
  let backdrop = snapshot.media.isDark ? ACCENT_BASE_DARK : ACCENT_BASE_LIGHT
  const scrimAlpha = clamp01(
    snapshot.visuals.scrimMode === 'region' ? snapshot.visuals.scrimChat : snapshot.visuals.scrim,
  )
  if (scrimAlpha > 0) {
    backdrop = mixHex(backdrop, ctx.darkLike ? '#080a12' : '#ffffff', scrimAlpha)
  }
  const chatBackdropAlpha = clamp01(snapshot.visuals.chatBackdropAlpha)
  if (chatBackdropAlpha > 0) {
    backdrop = mixHex(backdrop, ctx.darkLike || snapshot.media.isDark ? '#151517' : '#ffffff', chatBackdropAlpha)
  }
  return mixHex(backdrop, ctx.panel, alpha)
}

/**
 * Compute all global `--dsw-*` token overrides for a resolved snapshot.
 * Returns `{}` for a completely stock snapshot so stock DSH is untouched.
 */
export function buildTokenOverrides(snapshot: ResolvedThemeSnapshot): ThemeTokenOverrides {
  if (isStockSnapshot(snapshot)) return {}
  const light = resolveModeContext(snapshot, 'light')
  const dark = resolveModeContext(snapshot, 'dark')
  const { visuals } = snapshot
  const overrides: ThemeTokenOverrides = {}
  const set = (token: string, pick: (ctx: ModeContext) => string): void => {
    overrides[token] = { light: pick(light), dark: pick(dark) }
  }

  const surface = visuals.surfaceAlpha
  const sidebar = visuals.sidebarAlpha
  const input = visuals.inputAlpha
  const popover = visuals.popoverAlpha
  const modal = visuals.modalAlpha
  const code = visuals.codeAlpha
  const emphasis = visuals.emphasisAlpha

  const layer2 = (c: ModeContext): string => mixHex(c.panel, c.panelElevated, 0.5)
  const cardBase = (c: ModeContext): string => mixHex(c.panel, c.text, 0.035)
  const hoverBase = (c: ModeContext): string => mixHex(c.panel, c.text, 0.07)
  const hoverSolidBase = (c: ModeContext): string => mixHex(c.panel, c.text, 0.08)
  const activeBase = (c: ModeContext): string => mixHex(c.panel, c.text, 0.12)
  const sidebarBase = (c: ModeContext): string => mixHex(c.panel, c.bg, 0.35)
  const selectorBase = (c: ModeContext): string => mixHex(c.input, c.text, 0.06)
  const menuBase = (c: ModeContext): string => (c.darkLike ? mixHex(c.panelElevated, '#ffffff', 0.02) : c.panelElevated)
  const codeBlockBase = (c: ModeContext): string => (c.darkLike ? mixHex(c.panel, '#000000', 0.18) : mixHex(c.panel, c.text, 0.045))
  const codeHeaderBase = (c: ModeContext): string => (c.darkLike ? mixHex(c.panel, '#ffffff', 0.03) : mixHex(c.panel, c.text, 0.075))
  const inlineTint = (c: ModeContext): string => withAlpha(c.accent, Math.max(0, emphasis) * Math.min(code, 1))

  // 1. Base surface: punch out to transparent whenever background media is active.
  set('--dsw-alias-bg-base', (c) => (snapshot.hasMedia ? 'transparent' : c.bg))

  // 2. Main surfaces and interactive states, baked with surfaceAlpha.
  set('--dsw-alias-bg-layer-1', (c) => bakeAlpha(c.panel, surface))
  set('--dsw-alias-bg-layer-2', (c) => bakeAlpha(layer2(c), surface))
  set('--dsw-alias-bg-layer-3', (c) => bakeAlpha(c.panelElevated, surface))
  set('--dsw-alias-card-fill', (c) => bakeAlpha(cardBase(c), surface))
  set('--dsw-alias-card-fill-hover', (c) => bakeAlpha(mixHex(cardBase(c), c.text, 0.05), surface))
  set('--dsw-alias-fill-l1', (c) => bakeAlpha(mixHex(c.panel, c.text, 0.04), surface))
  set('--dsw-alias-fill-l2', (c) => bakeAlpha(mixHex(c.panel, c.text, 0.08), surface))
  set('--dsw-alias-interactive-bg-hover', (c) => bakeAlpha(hoverBase(c), surface))
  set('--dsw-alias-interactive-bg-hover-solid', (c) => bakeAlpha(hoverSolidBase(c), surface))
  set('--dsw-alias-interactive-bg-active', (c) => bakeAlpha(activeBase(c), surface))
  set('--dsw-alias-interactive-bg-hover-accent', (c) => bakeAlpha(mixHex(c.panel, c.accent, 0.14), surface))
  set('--dsw-alias-button-elevated-fill', (c) => bakeAlpha(c.panelElevated, surface))
  set('--dsw-alias-button-floating-fill', (c) => bakeAlpha(c.panelElevated, surface))
  set('--dsw-alias-button-floating-hover', (c) => bakeAlpha(mixHex(c.panelElevated, c.text, 0.06), surface))
  set('--dsw-alias-button-ghost-active-fill', (c) => bakeAlpha(mixHex(c.panel, c.text, 0.06), surface))
  set('--dsw-alias-button-ghost-active-hover', (c) => bakeAlpha(mixHex(c.panel, c.text, 0.1), surface))

  // 3. Modal layers follow modalAlpha independently from surfaceAlpha.
  set('--dsw-alias-bg-layer-4', (c) => bakeAlpha(c.panelElevated, modal))
  set('--dsw-alias-bg-elevated', (c) => bakeAlpha(c.panelElevated, modal))

  // 4. Accent fills are ALWAYS opaque globally; composer-scoped translucency
  //    is provided separately by composerButtonColors(). Hovers bake
  //    surfaceAlpha like every other interactive hover token.
  set('--dsw-alias-button-primary-fill', (c) => c.accent)
  set('--dsw-alias-button-primary-hover', (c) => bakeAlpha(c.accentHover, surface))
  set('--dsw-alias-button-primary-dimmed', (c) => mixHex(c.accent, c.bg, 0.72))
  set('--dsw-alias-button-info-fill', (c) => c.accent)
  set('--dsw-alias-button-info-hover', (c) => bakeAlpha(c.accentHover, surface))
  set('--dsw-alias-brand-primary', (c) => c.accent)
  set('--dsw-alias-state-business-primary', (c) => c.accent)
  set('--dsw-alias-link', (c) => c.accent)
  set('--dsw-alias-border-selected', (c) => c.accent)

  // 5. Labels: primary-foreground strictly follows label-primary, never accent.
  set('--dsw-alias-label-primary', (c) => c.text)
  set('--dsw-alias-label-primary-foreground', (c) => onInk(c.text))
  set('--dsw-alias-label-primary-inverted', (c) => onInk(c.text))
  set('--dsw-alias-label-secondary', (c) => c.labelSecondary)
  set('--dsw-alias-label-tertiary', (c) => c.labelTertiary)

  // 6. Borders.
  set('--dsw-alias-border-l1', (c) => mixHex(c.bg, c.border, 0.55))
  set('--dsw-alias-border-l2', (c) => c.border)
  set('--dsw-alias-border-l3', (c) => mixHex(c.border, c.text, 0.14))
  set('--dsw-alias-border-l4', (c) => mixHex(c.border, c.text, 0.3))

  // 7. Sidebar follows sidebarAlpha.
  set('--dsw-specific-sidebar-fill', (c) => bakeAlpha(sidebarBase(c), sidebar))
  set('--dsw-specific-sidebar-nav-item-active', (c) => bakeAlpha(mixHex(sidebarBase(c), c.text, 0.08), sidebar))
  set('--dsw-specific-sidebar-nav-item-active-accent', (c) => bakeAlpha(mixHex(sidebarBase(c), c.accent, 0.16), sidebar))
  set('--dsw-specific-sidebar-nav-item-hover', (c) => bakeAlpha(mixHex(sidebarBase(c), c.text, 0.045), sidebar))

  // 8. Input / selector follow inputAlpha.
  set('--dsw-specific-input-surface', (c) => bakeAlpha(c.input, input))
  set('--dsw-specific-input-major', (c) => bakeAlpha(c.input, input))
  set('--dsw-specific-selector', (c) => bakeAlpha(selectorBase(c), input))
  set('--dsw-specific-login-input', (c) => bakeAlpha(c.input, input))

  // 9. Menus / popovers follow popoverAlpha linearly, with no jump at 1.0 and
  //    no implicit fallback to inputAlpha or glassBlur.
  set('--dsw-specific-menu', (c) => bakeAlpha(menuBase(c), popover))
  set('--dsw-menu-surface-fill', (c) => bakeAlpha(menuBase(c), popover))
  set('--dsw-alias-menu-group-header-fill', (c) => bakeAlpha(mixHex(menuBase(c), c.text, 0.02), popover))

  // 10. Code surfaces follow codeAlpha; inline tint also follows emphasisAlpha.
  set('--dsw-specific-code-block', (c) => bakeAlpha(codeBlockBase(c), code))
  set('--dsw-specific-code-header', (c) => bakeAlpha(codeHeaderBase(c), code))
  set('--dsw-specific-inline-code', (c) => inlineTint(c))
  set('--dsw-alias-markdown-code-block', (c) => bakeAlpha(codeBlockBase(c), code))
  set('--dsw-alias-markdown-code-block-banner', (c) => bakeAlpha(codeHeaderBase(c), code))
  set('--dsw-alias-markdown-inline-code', (c) => inlineTint(c))

  return overrides
}

/**
 * Selection highlight colors for the document (`light` / `dark`) and for the
 * user message bubble (`bubbleLight` / `bubbleDark`). All values are opaque
 * hex; bubble selections switch to an inverted highlight when the accent is
 * too close to the composited bubble surface (< 2.2:1).
 */
export function selectionColors(snapshot: ResolvedThemeSnapshot): SelectionColorSet {
  const build = (ctx: ModeContext): { global: SelectionPair; bubble: SelectionPair } => {
    const accent = clampAccentColor(ctx.accent, ctx.darkLike ? 'dark' : 'light')
    const globalPair: SelectionPair = { bg: accent, fg: onInk(accent) }
    const bubbleBg = bubbleSurfaceColor(snapshot, ctx)
    if (contrastRatio(accent, bubbleBg) < BUBBLE_SELECTION_MIN_CONTRAST) {
      const inverted = onInk(bubbleBg)
      return { global: globalPair, bubble: { bg: inverted, fg: onInk(inverted) } }
    }
    return { global: globalPair, bubble: { bg: accent, fg: onInk(accent) } }
  }
  const light = build(resolveModeContext(snapshot, 'light'))
  const dark = build(resolveModeContext(snapshot, 'dark'))
  return {
    light: light.global,
    dark: dark.global,
    bubbleLight: light.bubble,
    bubbleDark: dark.bubble,
  }
}

/**
 * Ink override for text inside the user message bubble. Returns `null` when
 * the user's custom text color is legible (>= 3.5:1) against the composited
 * bubble surface and should stay WYSIWYG; otherwise returns high-contrast ink.
 */
export function bubbleInk(snapshot: ResolvedThemeSnapshot): { light: string | null; dark: string | null } {
  const forMode = (mode: 'light' | 'dark'): string | null => {
    const ctx = resolveModeContext(snapshot, mode)
    const bubbleBg = bubbleSurfaceColor(snapshot, ctx)
    if (isHexColor(ctx.palette.text) && contrastRatio(ctx.palette.text, bubbleBg) >= BUBBLE_TEXT_MIN_CONTRAST) {
      return null
    }
    return onInk(bubbleBg)
  }
  return { light: forMode('light'), dark: forMode('dark') }
}

/**
 * Local ink to place on solid accent controls per mode. `null` means no accent
 * customization applies and the host default should be left untouched.
 */
export function accentOnInk(snapshot: ResolvedThemeSnapshot): { light: string | null; dark: string | null } {
  const forMode = (mode: 'light' | 'dark'): string | null => {
    const ctx = resolveModeContext(snapshot, mode)
    return ctx.accentCustomized ? onInk(ctx.accent) : null
  }
  return { light: forMode('light'), dark: forMode('dark') }
}

/** Opaque primary-button fill / hover colors per mode. */
export function primaryButtonInk(snapshot: ResolvedThemeSnapshot): ButtonInkSet {
  const light = resolveModeContext(snapshot, 'light')
  const dark = resolveModeContext(snapshot, 'dark')
  return {
    light: { fill: light.accent, hover: light.accentHover },
    dark: { fill: dark.accent, hover: dark.accentHover },
  }
}

/**
 * Composer-scoped button fills. When `inputAlpha < 1` (`active === true`) the
 * four fills bake `inputAlpha` into `rgba(...)`; otherwise they are opaque hex
 * and identical to the global primary button colors.
 */
export function composerButtonColors(snapshot: ResolvedThemeSnapshot): ComposerButtonColors {
  const alpha = clamp01(snapshot.visuals.inputAlpha)
  const active = alpha < 1
  const build = (ctx: ModeContext): ComposerButtonPalette => {
    const primaryFill = active ? withAlpha(ctx.accent, alpha) : ctx.accent
    const primaryHover = active ? withAlpha(ctx.accentHover, alpha) : ctx.accentHover
    return { primaryFill, primaryHover, infoFill: primaryFill, infoHover: primaryHover }
  }
  return {
    active,
    light: build(resolveModeContext(snapshot, 'light')),
    dark: build(resolveModeContext(snapshot, 'dark')),
  }
}
