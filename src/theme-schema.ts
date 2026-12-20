/**
 * Core domain model for `dsh-custom-theme`.
 *
 * Pure TypeScript (no DOM, no storage) shared by the host package exports,
 * client store, token engine, DOM applier, rotation scheduler, and Studio UI.
 */

export const THEME_NAMESPACE = 'custom-theme'
export const WORKSPACE_VERSION = 1

/** Bounds for visual numeric sliders and intervals. */
export const BACKGROUND_BLUR_MAX = 30
export const GLASS_BLUR_MAX = 20
export const EMPHASIS_ALPHA_MIN = 0
export const EMPHASIS_ALPHA_MAX = 0.45
/** Scrim coverage extent: `0` = no scrim at all, `1` = solid across the whole viewport. */
export const SCRIM_RANGE_MIN = 0
export const SCRIM_RANGE_MAX = 1
export const DEFAULT_SCRIM_RANGE = 0.85
export const SCALE_MIN = 0.5
export const SCALE_MAX = 2.5
export const OFFSET_MIN = -50
export const OFFSET_MAX = 50
export const ROTATION_INTERVAL_MIN = 1
export const ROTATION_INTERVAL_MAX = 1440
export const CODE_ALPHA_FLOOR_VALUE = 0.55
export const CHAT_MAX_WIDTH_MIN = 35
export const CHAT_MAX_WIDTH_MAX = 100
export const CHAT_MAX_WIDTH_STEP = 1

/** Customizable color roles mapped to `--dsw-alias-*` tokens. */
export const THEME_COLOR_ROLES = [
  'accent',
  'background',
  'panel',
  'input',
  'text',
  'border',
] as const

export type ThemeColorRole = (typeof THEME_COLOR_ROLES)[number]
export type ThemeMode = 'light' | 'dark'

/** Six supported background tiling / fit modes. */
export const TILING_MODES = [
  'cover',
  'contain',
  'contain-blur',
  'stretch',
  'tile',
  'center',
] as const

export type TilingMode = (typeof TILING_MODES)[number]

/** Nine-point focal anchor positions for background framing. */
export const ANCHOR_POSITIONS = [
  'top-left',
  'top',
  'top-right',
  'left',
  'center',
  'right',
  'bottom-left',
  'bottom',
  'bottom-right',
] as const

export type AnchorPosition = (typeof ANCHOR_POSITIONS)[number]

/**
 * Scrim layer modes: `gradient` renders a full-viewport or directional veil;
 * `region` renders feathered, layout-aligned per-region veils.
 */
export const SCRIM_MODES = ['gradient', 'region'] as const
export type ScrimMode = (typeof SCRIM_MODES)[number]

/** Six directional scrim modes for asymmetric wallpaper legibility. */
export const SCRIM_DIRECTIONS = [
  'uniform',
  'left',
  'right',
  'top',
  'bottom',
  'vignette',
] as const

export type ScrimDirection = (typeof SCRIM_DIRECTIONS)[number]

/** Layout regions that can be dimmed independently in `region` scrim mode. */
export const SCRIM_REGIONS = ['chat', 'panel', 'sidebar', 'rightbar', 'composer', 'header'] as const
export type ScrimRegion = (typeof SCRIM_REGIONS)[number]

/** Maps each customizable scrim region to its scalar visual setting key. */
export const SCRIM_REGION_FIELDS = {
  chat: 'scrimChat',
  panel: 'scrimPanel',
  sidebar: 'scrimSidebar',
  rightbar: 'scrimRightbar',
  composer: 'scrimComposer',
  header: 'scrimHeader',
} as const
export type ScrimRegionField = (typeof SCRIM_REGION_FIELDS)[ScrimRegion]

/** Default per-region alpha used when switching to `region` scrim mode. */
export const DEFAULT_SCRIM_REGION_ALPHA = 0.6
/** Default chat reading-column backdrop opacity for fresh workspaces (Plan A). */
export const DEFAULT_CHAT_BACKDROP_ALPHA = 0.25

/** Whether a profile follows the host color scheme or locks light/dark. */
export const COLOR_SCHEME_BINDINGS = ['auto', 'light', 'dark'] as const
export type ColorSchemeBinding = (typeof COLOR_SCHEME_BINDINGS)[number]

/** Horizontal alignment modes for the conversation column & composer stack. */
export const CHAT_ALIGNS = ['center', 'left', 'right', 'wide'] as const
export type ChatAlign = (typeof CHAT_ALIGNS)[number]

/** Scheduled rotation ordering strategy. */
export const ROTATION_ORDERS = ['sequential', 'random'] as const
export type RotationOrder = (typeof ROTATION_ORDERS)[number]

/** Background media kinds supported per profile. */
export const MEDIA_KINDS = ['none', 'image', 'animated-image', 'video'] as const
export type MediaKind = (typeof MEDIA_KINDS)[number]

/** Per-mode palette roles (`#rrggbb` or `''` for stock). */
export interface ModePalette {
  accent: string
  background: string
  panel: string
  input: string
  text: string
  border: string
  /** Applied preset id, `'custom'`, or `''` (stock). */
  preset: string
}

export const DEFAULT_MODE_PALETTE: ModePalette = {
  accent: '',
  background: '',
  panel: '',
  input: '',
  text: '',
  border: '',
  preset: '',
}

/** Initial light-mode palette (stock host defaults) for fresh workspaces. */
export const DEFAULT_LIGHT_PALETTE: ModePalette = {
  accent: '',
  background: '',
  panel: '',
  input: '',
  text: '',
  border: '',
  preset: 'default',
}

/** Initial dark-mode palette (stock high-contrast host defaults) for fresh workspaces. */
export const DEFAULT_DARK_PALETTE: ModePalette = {
  accent: '',
  background: '',
  panel: '',
  input: '',
  text: '',
  border: '',
  preset: 'default',
}

/**
 * Full set of visual parameters. Lives inside `globalDefaults`, and any subset
 * can be selectively overridden on an individual `ThemeProfile`.
 */
export interface VisualSettings {
  tilingMode: TilingMode
  anchor: AnchorPosition
  scale: number
  offsetX: number
  offsetY: number
  backgroundOpacity: number
  backgroundBlur: number
  /** Global/directional veil alpha (`gradient` mode, `0`–`1`). */
  scrim: number
  scrimMode: ScrimMode
  scrimDirection: ScrimDirection
  /** Fraction of the viewport covered by directional/vignette scrims (`0`–`1`). */
  scrimRange: number
  /** Per-region veil alphas (`region` mode, `0`–`1`). */
  scrimChat: number
  scrimPanel: number
  scrimSidebar: number
  scrimRightbar: number
  scrimComposer: number
  scrimHeader: number
  surfaceAlpha: number
  sidebarAlpha: number
  /** Chat message column backdrop opacity (`0`–`1`, Plan A). */
  chatBackdropAlpha: number
  /** Horizontal alignment for the chat message column and composer stack. */
  chatAlign: ChatAlign
  /** Custom chat column width percentage (`0` = host auto, or `35`–`100`%). */
  chatMaxWidth: number
  inputAlpha: number
  codeAlpha: number
  modalAlpha: number
  popoverAlpha: number
  glassBlur: number
  emphasisAlpha: number
  colorSchemeBinding: ColorSchemeBinding
  light: ModePalette
  dark: ModePalette
}

/** Scalar visual setting keys (everything in `VisualSettings` except `light`/`dark`). */
export const SCALAR_VISUAL_KEYS = [
  'tilingMode',
  'anchor',
  'scale',
  'offsetX',
  'offsetY',
  'backgroundOpacity',
  'backgroundBlur',
  'scrim',
  'scrimMode',
  'scrimDirection',
  'scrimRange',
  'scrimChat',
  'scrimPanel',
  'scrimSidebar',
  'scrimRightbar',
  'scrimComposer',
  'scrimHeader',
  'surfaceAlpha',
  'sidebarAlpha',
  'chatBackdropAlpha',
  'chatAlign',
  'chatMaxWidth',
  'inputAlpha',
  'codeAlpha',
  'modalAlpha',
  'popoverAlpha',
  'glassBlur',
  'emphasisAlpha',
  'colorSchemeBinding',
] as const

export type ScalarVisualKey = (typeof SCALAR_VISUAL_KEYS)[number]

/** Sparse per-profile override map: absent keys inherit from `globalDefaults`. */
export type VisualOverrides = Partial<Omit<VisualSettings, 'light' | 'dark'>> & {
  light?: Partial<ModePalette>
  dark?: Partial<ModePalette>
}

/** Neutral stock-host settings: no tint, no translucency, no scrim. */
export const STOCK_VISUAL_SETTINGS: VisualSettings = {
  tilingMode: 'cover',
  anchor: 'center',
  scale: 1,
  offsetX: 0,
  offsetY: 0,
  backgroundOpacity: 1,
  backgroundBlur: 0,
  scrim: 0,
  scrimMode: 'gradient',
  scrimDirection: 'uniform',
  scrimRange: DEFAULT_SCRIM_RANGE,
  scrimChat: DEFAULT_SCRIM_REGION_ALPHA,
  scrimPanel: DEFAULT_SCRIM_REGION_ALPHA,
  scrimSidebar: DEFAULT_SCRIM_REGION_ALPHA,
  scrimRightbar: DEFAULT_SCRIM_REGION_ALPHA,
  scrimComposer: DEFAULT_SCRIM_REGION_ALPHA,
  scrimHeader: DEFAULT_SCRIM_REGION_ALPHA,
  surfaceAlpha: 1,
  sidebarAlpha: 1,
  chatBackdropAlpha: 0,
  chatAlign: 'center',
  chatMaxWidth: 0,
  inputAlpha: 1,
  codeAlpha: 1,
  modalAlpha: 1,
  popoverAlpha: 1,
  glassBlur: 0,
  emphasisAlpha: 0.14,
  colorSchemeBinding: 'auto',
  light: { ...DEFAULT_MODE_PALETTE },
  dark: { ...DEFAULT_MODE_PALETTE },
}

/** Initial global defaults applied to a fresh workspace. */
export const DEFAULT_VISUAL_SETTINGS: VisualSettings = {
  tilingMode: 'cover',
  anchor: 'center',
  scale: 1,
  offsetX: 0,
  offsetY: 0,
  backgroundOpacity: 1,
  backgroundBlur: 0,
  scrim: 0.72,
  scrimMode: 'gradient',
  scrimDirection: 'uniform',
  scrimRange: DEFAULT_SCRIM_RANGE,
  scrimChat: DEFAULT_SCRIM_REGION_ALPHA,
  scrimPanel: DEFAULT_SCRIM_REGION_ALPHA,
  scrimSidebar: 0.45,
  scrimRightbar: DEFAULT_SCRIM_REGION_ALPHA,
  scrimComposer: DEFAULT_SCRIM_REGION_ALPHA,
  scrimHeader: 0.45,
  surfaceAlpha: 0.5,
  sidebarAlpha: 0.38,
  chatBackdropAlpha: DEFAULT_CHAT_BACKDROP_ALPHA,
  chatAlign: 'left',
  chatMaxWidth: 80,
  inputAlpha: 1,
  codeAlpha: 1,
  modalAlpha: 0.75,
  popoverAlpha: 1,
  glassBlur: 0,
  emphasisAlpha: 0.2,
  colorSchemeBinding: 'dark',
  light: { ...DEFAULT_LIGHT_PALETTE },
  dark: { ...DEFAULT_DARK_PALETTE },
}

/** Media asset descriptor owned by a single `ThemeProfile`. */
export interface ThemeMedia {
  kind: MediaKind
  /** IndexedDB blob key for locally hosted image/animated-image/video. */
  blobKey: string
  /** Optional remote URL fallback (used when CORS blocks local caching). */
  remoteUrl: string
  /** IndexedDB key for offscreen pre-rendered static blurred image (`contain-blur`). */
  blurCacheKey: string
  /** IndexedDB key for static first-frame poster (video / animated-image pause fallback). */
  posterKey: string
  /** IndexedDB key for small thumbnail used in library cards. */
  thumbKey: string
  width: number
  height: number
  /** True when the image/poster average perceived luminance is dark. */
  isDark: boolean
  /** Clamped dominant accent hex sampled from media, or `''`. */
  dominantAccent: string
  /** CSS gradient fallback shown when remote URL fails or offline. */
  fallbackGradient: string
}

export const EMPTY_MEDIA: ThemeMedia = {
  kind: 'none',
  blobKey: '',
  remoteUrl: '',
  blurCacheKey: '',
  posterKey: '',
  thumbKey: '',
  width: 0,
  height: 0,
  isDark: false,
  dominantAccent: '',
  fallbackGradient: '',
}

/** Built-in starter wallpaper identifiers shipped with the plugin. */
export const BUILTIN_WALLPAPER_IDS = ['deepseek', 'chatgpt', 'claude', 'gemini'] as const
export type BuiltinWallpaperId = (typeof BUILTIN_WALLPAPER_IDS)[number]

/** Stable IndexedDB blob keys for built-in starter wallpapers. */
export const BUILTIN_WALLPAPER_KEYS: Readonly<Record<BuiltinWallpaperId, string>> = {
  deepseek: 'builtin:deepseek',
  chatgpt: 'builtin:chatgpt',
  claude: 'builtin:claude',
  gemini: 'builtin:gemini',
}

/** Stable profile ids for built-in starter wallpapers. */
export const BUILTIN_WALLPAPER_PROFILE_IDS: Readonly<Record<BuiltinWallpaperId, string>> = {
  deepseek: 'builtin-default-wallpaper',
  chatgpt: 'builtin-wallpaper-chatgpt',
  claude: 'builtin-wallpaper-claude',
  gemini: 'builtin-wallpaper-gemini',
}

/** Stable profile id for the primary default wallpaper profile (DeepSeek). */
export const DEFAULT_WALLPAPER_PROFILE_ID = BUILTIN_WALLPAPER_PROFILE_IDS.deepseek
/** Stable IndexedDB blob key for the primary default wallpaper asset (DeepSeek). */
export const DEFAULT_WALLPAPER_BLOB_KEY = BUILTIN_WALLPAPER_KEYS.deepseek
/** Fallback display name for the primary default wallpaper profile. */
export const DEFAULT_WALLPAPER_NAME = 'DeepSeek'

export interface BuiltinWallpaperSpec {
  readonly id: BuiltinWallpaperId
  readonly profileId: string
  readonly defaultName: string
  readonly media: ThemeMedia
}

/** Ordered list of all built-in starter wallpapers bundled in the plugin. */
export const BUILTIN_WALLPAPERS: readonly BuiltinWallpaperSpec[] = [
  {
    id: 'deepseek',
    profileId: BUILTIN_WALLPAPER_PROFILE_IDS.deepseek,
    defaultName: 'DeepSeek',
    media: {
      kind: 'image',
      blobKey: BUILTIN_WALLPAPER_KEYS.deepseek,
      remoteUrl: '',
      blurCacheKey: '',
      posterKey: '',
      thumbKey: '',
      width: 1600,
      height: 900,
      isDark: true,
      dominantAccent: '#3665b4',
      fallbackGradient: 'linear-gradient(135deg, #0c2b59 0%, #1d4ed8 52%, #07142b 100%)',
    },
  },
  {
    id: 'chatgpt',
    profileId: BUILTIN_WALLPAPER_PROFILE_IDS.chatgpt,
    defaultName: 'ChatGPT',
    media: {
      kind: 'image',
      blobKey: BUILTIN_WALLPAPER_KEYS.chatgpt,
      remoteUrl: '',
      blurCacheKey: '',
      posterKey: '',
      thumbKey: '',
      width: 1600,
      height: 900,
      isDark: false,
      dominantAccent: '#3b4981',
      fallbackGradient: 'linear-gradient(135deg, #1b2447 0%, #3b4981 52%, #0d1226 100%)',
    },
  },
  {
    id: 'claude',
    profileId: BUILTIN_WALLPAPER_PROFILE_IDS.claude,
    defaultName: 'Claude',
    media: {
      kind: 'image',
      blobKey: BUILTIN_WALLPAPER_KEYS.claude,
      remoteUrl: '',
      blurCacheKey: '',
      posterKey: '',
      thumbKey: '',
      width: 1600,
      height: 900,
      isDark: true,
      dominantAccent: '#a26e51',
      fallbackGradient: 'linear-gradient(135deg, #4a2e1f 0%, #a26e51 52%, #1f130d 100%)',
    },
  },
  {
    id: 'gemini',
    profileId: BUILTIN_WALLPAPER_PROFILE_IDS.gemini,
    defaultName: 'Gemini',
    media: {
      kind: 'image',
      blobKey: BUILTIN_WALLPAPER_KEYS.gemini,
      remoteUrl: '',
      blurCacheKey: '',
      posterKey: '',
      thumbKey: '',
      width: 1600,
      height: 900,
      isDark: true,
      dominantAccent: '#7666c6',
      fallbackGradient: 'linear-gradient(135deg, #2b215c 0%, #7666c6 52%, #140f2e 100%)',
    },
  },
] as const

/** Media descriptor for the primary built-in default wallpaper (DeepSeek). */
export const DEFAULT_WALLPAPER_MEDIA: ThemeMedia = BUILTIN_WALLPAPERS[0]!.media

/** Build a fresh copy of the primary built-in default wallpaper profile. */
export function createBuiltinDefaultProfile(name = DEFAULT_WALLPAPER_NAME): ThemeProfile {
  const now = Date.now()
  return {
    id: DEFAULT_WALLPAPER_PROFILE_ID,
    name: name.trim() !== '' ? name.trim() : DEFAULT_WALLPAPER_NAME,
    createdAt: now,
    updatedAt: now,
    favorite: false,
    inRotation: true,
    media: { ...DEFAULT_WALLPAPER_MEDIA },
    overrides: {},
  }
}

/** Build fresh copies of all built-in starter wallpaper profiles. */
export function createBuiltinStarterProfiles(
  names?: Partial<Record<BuiltinWallpaperId, string>>,
): ThemeProfile[] {
  const now = Date.now()
  return BUILTIN_WALLPAPERS.map((spec, index) => {
    const custom = names?.[spec.id]?.trim()
    return {
      id: spec.profileId,
      name: custom !== undefined && custom !== '' ? custom : spec.defaultName,
      createdAt: now + index,
      updatedAt: now + index,
      favorite: false,
      inRotation: true,
      media: { ...spec.media },
      overrides: {},
    }
  })
}

/** One saved theme profile in the user's library. */
export interface ThemeProfile {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  favorite: boolean
  /** Whether this profile participates in scheduled rotation. */
  inRotation: boolean
  media: ThemeMedia
  overrides: VisualOverrides
}

/** Scheduled rotation configuration. */
export interface RotationConfig {
  enabled: boolean
  intervalMinutes: number
  order: RotationOrder
  lastSwitchedAt: number
}

export const DEFAULT_ROTATION_CONFIG: RotationConfig = {
  enabled: false,
  intervalMinutes: 30,
  order: 'sequential',
  lastSwitchedAt: 0,
}

/** Global performance & safety fallback switches. */
export interface PerformanceConfig {
  /** One-click power saving: disables backdrop blur and freezes animated/video backgrounds to poster. */
  reducedEffects: boolean
  /** Pause video and freeze animated images to static poster while window is blurred or hidden. */
  pauseOnBlur: boolean
  /** Keep animated/video wallpapers playing even when the system requests reduced motion. Defaults to true; set to false to honor the system preference. */
  ignoreSystemReducedMotion: boolean
  /** Always mute background videos. */
  forceMute: boolean
  /** Enforce minimum opacity on code blocks when translucency or glass blur is active. */
  codeAlphaFloor: boolean
  /** Soften offsets and heavy backdrop blur on narrow/split-screen viewports. */
  narrowDegrade: boolean
}

export const DEFAULT_PERFORMANCE_CONFIG: PerformanceConfig = {
  reducedEffects: false,
  pauseOnBlur: true,
  ignoreSystemReducedMotion: true,
  forceMute: true,
  codeAlphaFloor: true,
  narrowDegrade: true,
}

/** Root persisted workspace state stored in localStorage. */
export interface ThemeWorkspaceState {
  version: typeof WORKSPACE_VERSION
  activeProfileId: string | null
  /** When true, render the neutral stock appearance without touching saved global defaults. */
  stockMode?: boolean
  globalDefaults: VisualSettings
  profiles: ThemeProfile[]
  rotation: RotationConfig
  performance: PerformanceConfig
}

export const DEFAULT_WORKSPACE_STATE: ThemeWorkspaceState = {
  version: WORKSPACE_VERSION,
  activeProfileId: null,
  stockMode: false,
  globalDefaults: {
    ...DEFAULT_VISUAL_SETTINGS,
    light: { ...DEFAULT_VISUAL_SETTINGS.light },
    dark: { ...DEFAULT_VISUAL_SETTINGS.dark },
  },
  profiles: [],
  rotation: { ...DEFAULT_ROTATION_CONFIG },
  performance: { ...DEFAULT_PERFORMANCE_CONFIG },
}

/**
 * Resolved snapshot handed to the token engine and DOM applier.
 * Always concrete (no sparse overrides) and already includes performance guards.
 */
export interface ResolvedThemeSnapshot {
  visuals: VisualSettings
  media: ThemeMedia
  performance: PerformanceConfig
  profileId: string | null
  hasMedia: boolean
}

/** Portable JSON config bundle for export/import. */
export interface ExportedThemeBundle {
  format: 'dsh-custom-theme-bundle'
  version: typeof WORKSPACE_VERSION
  exportedAt: string
  globalDefaults: VisualSettings
  stockMode?: boolean
  rotation: RotationConfig
  performance: PerformanceConfig
  profiles: Array<{
    id: string
    name: string
    favorite: boolean
    inRotation: boolean
    remoteUrl: string
    kind: MediaKind
    isDark: boolean
    dominantAccent: string
    fallbackGradient: string
    overrides: VisualOverrides
  }>
}

const HEX_SHORT_RE = /^#([0-9a-f]{3})$/i
const HEX_FULL_RE = /^#[0-9a-f]{6}$/i

/** Normalize `#rgb` or `#rrggbb` to lowercase `#rrggbb`, else `''`. */
export function normalizeHex(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (HEX_FULL_RE.test(trimmed)) return trimmed.toLowerCase()
  const short = HEX_SHORT_RE.exec(trimmed)
  if (short !== null) {
    const h = short[1]!.toLowerCase()
    return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`
  }
  return ''
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function sanitizeChatMaxWidth(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  if (value <= 0) return 0
  return Math.round(clamp(value, CHAT_MAX_WIDTH_MIN, CHAT_MAX_WIDTH_MAX))
}

function readNum(source: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
  const val = source[key]
  if (typeof val === 'number' && Number.isFinite(val)) return clamp(val, min, max)
  return fallback
}

function readEnum<T extends string>(source: Record<string, unknown>, key: string, allowed: readonly T[], fallback: T): T {
  const val = source[key]
  if (typeof val === 'string' && (allowed as readonly string[]).includes(val)) return val as T
  return fallback
}

function readBool(source: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const val = source[key]
  return typeof val === 'boolean' ? val : fallback
}

function readStr(source: Record<string, unknown>, key: string, fallback: string): string {
  const val = source[key]
  return typeof val === 'string' ? val : fallback
}

/** Accept only absolute http(s) media URLs; anything else is discarded. */
function sanitizeRemoteMediaUrl(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? trimmed : ''
  } catch {
    return ''
  }
}

export function sanitizeModePalette(raw: unknown): ModePalette {
  const result: ModePalette = { ...DEFAULT_MODE_PALETTE }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return result
  const src = raw as Record<string, unknown>
  for (const role of THEME_COLOR_ROLES) {
    result[role] = normalizeHex(src[role])
  }
  if (typeof src.preset === 'string') result.preset = src.preset
  return result
}

export function sanitizePartialPalette(raw: unknown): Partial<ModePalette> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const src = raw as Record<string, unknown>
  const out: Partial<ModePalette> = {}
  let hasAny = false
  for (const role of THEME_COLOR_ROLES) {
    if (role in src && typeof src[role] === 'string') {
      out[role] = src[role] === '' ? '' : normalizeHex(src[role])
      hasAny = true
    }
  }
  if (typeof src.preset === 'string') {
    out.preset = src.preset
    hasAny = true
  }
  return hasAny ? out : undefined
}

/** Parse `scrimMode`, accepting transitional `'full' | 'custom'` aliases. */
function parseScrimMode(raw: unknown): ScrimMode | undefined {
  if (typeof raw !== 'string') return undefined
  if ((SCRIM_MODES as readonly string[]).includes(raw)) return raw as ScrimMode
  if (raw === 'full') return 'gradient'
  if (raw === 'custom') return 'region'
  return undefined
}

/**
 * Legacy v1 configs relied on a positive global/directional `scrim` without
 * knowing about `chatBackdropAlpha`. Keep the omitted backdrop layer at `0` so
 * upgraded workspaces do not double-darken unexpectedly.
 */
function isLegacyScrimOnlyConfig(src: Record<string, unknown>): boolean {
  return (
    src.chatBackdropAlpha === undefined
    && typeof src.scrim === 'number'
    && Number.isFinite(src.scrim)
    && src.scrim > 0
  )
}

export function sanitizeVisualSettings(raw: unknown): VisualSettings {
  const base: VisualSettings = {
    ...DEFAULT_VISUAL_SETTINGS,
    light: { ...DEFAULT_VISUAL_SETTINGS.light },
    dark: { ...DEFAULT_VISUAL_SETTINGS.dark },
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return base
  const src = raw as Record<string, unknown>
  const hasLightObject = typeof src.light === 'object' && src.light !== null && !Array.isArray(src.light)
  const hasDarkObject = typeof src.dark === 'object' && src.dark !== null && !Array.isArray(src.dark)
  const legacyScrimOnly = isLegacyScrimOnlyConfig(src)
  return {
    tilingMode: readEnum(src, 'tilingMode', TILING_MODES, base.tilingMode),
    anchor: readEnum(src, 'anchor', ANCHOR_POSITIONS, base.anchor),
    scale: readNum(src, 'scale', base.scale, SCALE_MIN, SCALE_MAX),
    offsetX: readNum(src, 'offsetX', base.offsetX, OFFSET_MIN, OFFSET_MAX),
    offsetY: readNum(src, 'offsetY', base.offsetY, OFFSET_MIN, OFFSET_MAX),
    backgroundOpacity: readNum(src, 'backgroundOpacity', base.backgroundOpacity, 0, 1),
    backgroundBlur: readNum(src, 'backgroundBlur', base.backgroundBlur, 0, BACKGROUND_BLUR_MAX),
    scrim: readNum(src, 'scrim', base.scrim, 0, 1),
    scrimMode: parseScrimMode(src.scrimMode) ?? (legacyScrimOnly ? 'gradient' : base.scrimMode),
    scrimDirection: readEnum(src, 'scrimDirection', SCRIM_DIRECTIONS, base.scrimDirection),
    scrimRange: readNum(src, 'scrimRange', base.scrimRange, SCRIM_RANGE_MIN, SCRIM_RANGE_MAX),
    scrimChat: readNum(src, 'scrimChat', base.scrimChat, 0, 1),
    scrimPanel: readNum(src, 'scrimPanel', base.scrimPanel, 0, 1),
    scrimSidebar: readNum(src, 'scrimSidebar', base.scrimSidebar, 0, 1),
    scrimRightbar: readNum(src, 'scrimRightbar', base.scrimRightbar, 0, 1),
    scrimComposer: readNum(src, 'scrimComposer', base.scrimComposer, 0, 1),
    scrimHeader: readNum(src, 'scrimHeader', base.scrimHeader, 0, 1),
    surfaceAlpha: readNum(src, 'surfaceAlpha', base.surfaceAlpha, 0, 1),
    sidebarAlpha: readNum(src, 'sidebarAlpha', base.sidebarAlpha, 0, 1),
    chatBackdropAlpha: readNum(src, 'chatBackdropAlpha', legacyScrimOnly ? 0 : base.chatBackdropAlpha, 0, 1),
    chatAlign: readEnum(src, 'chatAlign', CHAT_ALIGNS, base.chatAlign),
    chatMaxWidth: sanitizeChatMaxWidth(src.chatMaxWidth, base.chatMaxWidth),
    inputAlpha: readNum(src, 'inputAlpha', base.inputAlpha, 0, 1),
    codeAlpha: readNum(src, 'codeAlpha', base.codeAlpha, 0, 1),
    modalAlpha: readNum(src, 'modalAlpha', base.modalAlpha, 0, 1),
    popoverAlpha: readNum(src, 'popoverAlpha', base.popoverAlpha, 0, 1),
    glassBlur: readNum(src, 'glassBlur', base.glassBlur, 0, GLASS_BLUR_MAX),
    emphasisAlpha: readNum(src, 'emphasisAlpha', base.emphasisAlpha, EMPHASIS_ALPHA_MIN, EMPHASIS_ALPHA_MAX),
    colorSchemeBinding: readEnum(src, 'colorSchemeBinding', COLOR_SCHEME_BINDINGS, base.colorSchemeBinding),
    light: hasLightObject ? sanitizeModePalette(src.light) : { ...base.light },
    dark: hasDarkObject ? sanitizeModePalette(src.dark) : { ...base.dark },
  }
}

export function sanitizeVisualOverrides(raw: unknown): VisualOverrides {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const src = raw as Record<string, unknown>
  const out: VisualOverrides = {}
  if (typeof src.tilingMode === 'string' && (TILING_MODES as readonly string[]).includes(src.tilingMode)) {
    out.tilingMode = src.tilingMode as TilingMode
  }
  if (typeof src.anchor === 'string' && (ANCHOR_POSITIONS as readonly string[]).includes(src.anchor)) {
    out.anchor = src.anchor as AnchorPosition
  }
  if (typeof src.scale === 'number' && Number.isFinite(src.scale)) out.scale = clamp(src.scale, SCALE_MIN, SCALE_MAX)
  if (typeof src.offsetX === 'number' && Number.isFinite(src.offsetX)) out.offsetX = clamp(src.offsetX, OFFSET_MIN, OFFSET_MAX)
  if (typeof src.offsetY === 'number' && Number.isFinite(src.offsetY)) out.offsetY = clamp(src.offsetY, OFFSET_MIN, OFFSET_MAX)
  if (typeof src.backgroundOpacity === 'number' && Number.isFinite(src.backgroundOpacity)) {
    out.backgroundOpacity = clamp(src.backgroundOpacity, 0, 1)
  }
  if (typeof src.backgroundBlur === 'number' && Number.isFinite(src.backgroundBlur)) {
    out.backgroundBlur = clamp(src.backgroundBlur, 0, BACKGROUND_BLUR_MAX)
  }
  if (typeof src.scrim === 'number' && Number.isFinite(src.scrim)) out.scrim = clamp(src.scrim, 0, 1)
  const parsedMode = parseScrimMode(src.scrimMode)
  if (parsedMode !== undefined) out.scrimMode = parsedMode
  if (typeof src.scrimDirection === 'string' && (SCRIM_DIRECTIONS as readonly string[]).includes(src.scrimDirection)) {
    out.scrimDirection = src.scrimDirection as ScrimDirection
  }
  if (typeof src.scrimRange === 'number' && Number.isFinite(src.scrimRange)) {
    out.scrimRange = clamp(src.scrimRange, SCRIM_RANGE_MIN, SCRIM_RANGE_MAX)
  }
  for (const region of SCRIM_REGIONS) {
    const key = SCRIM_REGION_FIELDS[region]
    const value = src[key]
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = clamp(value, 0, 1)
    }
  }
  if (typeof src.surfaceAlpha === 'number' && Number.isFinite(src.surfaceAlpha)) out.surfaceAlpha = clamp(src.surfaceAlpha, 0, 1)
  if (typeof src.sidebarAlpha === 'number' && Number.isFinite(src.sidebarAlpha)) out.sidebarAlpha = clamp(src.sidebarAlpha, 0, 1)
  if (typeof src.chatBackdropAlpha === 'number' && Number.isFinite(src.chatBackdropAlpha)) {
    out.chatBackdropAlpha = clamp(src.chatBackdropAlpha, 0, 1)
  }
  if (typeof src.chatAlign === 'string' && (CHAT_ALIGNS as readonly string[]).includes(src.chatAlign)) {
    out.chatAlign = src.chatAlign as ChatAlign
  }
  if (typeof src.chatMaxWidth === 'number' && Number.isFinite(src.chatMaxWidth)) {
    out.chatMaxWidth = sanitizeChatMaxWidth(src.chatMaxWidth, 0)
  }
  if (typeof src.inputAlpha === 'number' && Number.isFinite(src.inputAlpha)) out.inputAlpha = clamp(src.inputAlpha, 0, 1)
  if (typeof src.codeAlpha === 'number' && Number.isFinite(src.codeAlpha)) out.codeAlpha = clamp(src.codeAlpha, 0, 1)
  if (typeof src.modalAlpha === 'number' && Number.isFinite(src.modalAlpha)) out.modalAlpha = clamp(src.modalAlpha, 0, 1)
  if (typeof src.popoverAlpha === 'number' && Number.isFinite(src.popoverAlpha)) out.popoverAlpha = clamp(src.popoverAlpha, 0, 1)
  if (typeof src.glassBlur === 'number' && Number.isFinite(src.glassBlur)) out.glassBlur = clamp(src.glassBlur, 0, GLASS_BLUR_MAX)
  if (typeof src.emphasisAlpha === 'number' && Number.isFinite(src.emphasisAlpha)) {
    out.emphasisAlpha = clamp(src.emphasisAlpha, EMPHASIS_ALPHA_MIN, EMPHASIS_ALPHA_MAX)
  }
  if (
    typeof src.colorSchemeBinding === 'string'
    && (COLOR_SCHEME_BINDINGS as readonly string[]).includes(src.colorSchemeBinding)
  ) {
    out.colorSchemeBinding = src.colorSchemeBinding as ColorSchemeBinding
  }
  const light = sanitizePartialPalette(src.light)
  if (light !== undefined) out.light = light
  const dark = sanitizePartialPalette(src.dark)
  if (dark !== undefined) out.dark = dark
  return out
}

function sanitizeFallbackGradient(value: unknown): string {
  if (typeof value !== 'string') return ''
  const match = /^linear-gradient\(135deg,\s*(#[0-9a-f]{6})\s+0%,\s*(#[0-9a-f]{6})\s+(\d{1,3})%(?:,\s*(#[0-9a-f]{6})\s+100%)?\)$/i.exec(value.trim())
  if (match === null) return ''
  const middlePosition = Number(match[3])
  const finalColor = match[4]
  if (finalColor === undefined) {
    if (middlePosition !== 100) return ''
    return `linear-gradient(135deg, ${match[1]!.toLowerCase()} 0%, ${match[2]!.toLowerCase()} 100%)`
  }
  if (middlePosition < 1 || middlePosition > 99) return ''
  return `linear-gradient(135deg, ${match[1]!.toLowerCase()} 0%, ${match[2]!.toLowerCase()} ${middlePosition}%, ${finalColor.toLowerCase()} 100%)`
}

function assertSupportedWorkspaceVersion(value: unknown): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return
  const version = (value as Record<string, unknown>).version
  if (version === undefined) return
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > WORKSPACE_VERSION) {
    throw new Error(`Unsupported workspace version: ${String(version)}`)
  }
}

export function sanitizeMedia(raw: unknown): ThemeMedia {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ...EMPTY_MEDIA }
  const src = raw as Record<string, unknown>
  return {
    kind: readEnum(src, 'kind', MEDIA_KINDS, 'none'),
    blobKey: readStr(src, 'blobKey', ''),
    remoteUrl: sanitizeRemoteMediaUrl(src.remoteUrl),
    blurCacheKey: readStr(src, 'blurCacheKey', ''),
    posterKey: readStr(src, 'posterKey', ''),
    thumbKey: readStr(src, 'thumbKey', ''),
    width: readNum(src, 'width', 0, 0, 32768),
    height: readNum(src, 'height', 0, 0, 32768),
    isDark: readBool(src, 'isDark', false),
    dominantAccent: normalizeHex(src.dominantAccent),
    fallbackGradient: sanitizeFallbackGradient(src.fallbackGradient),
  }
}

export function sanitizeProfile(raw: unknown): ThemeProfile | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const src = raw as Record<string, unknown>
  const id = typeof src.id === 'string' && src.id.trim() !== '' ? src.id.trim() : ''
  if (id === '') return null
  const now = Date.now()
  return {
    id,
    name: typeof src.name === 'string' && src.name.trim() !== '' ? src.name.trim() : 'Untitled Theme',
    createdAt: typeof src.createdAt === 'number' && Number.isFinite(src.createdAt) ? src.createdAt : now,
    updatedAt: typeof src.updatedAt === 'number' && Number.isFinite(src.updatedAt) ? src.updatedAt : now,
    favorite: readBool(src, 'favorite', false),
    inRotation: readBool(src, 'inRotation', false),
    media: sanitizeMedia(src.media),
    overrides: sanitizeVisualOverrides(src.overrides),
  }
}

export function sanitizeRotationConfig(raw: unknown): RotationConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ...DEFAULT_ROTATION_CONFIG }
  }
  const src = raw as Record<string, unknown>
  return {
    enabled: readBool(src, 'enabled', DEFAULT_ROTATION_CONFIG.enabled),
    intervalMinutes: Math.round(
      readNum(src, 'intervalMinutes', DEFAULT_ROTATION_CONFIG.intervalMinutes, ROTATION_INTERVAL_MIN, ROTATION_INTERVAL_MAX),
    ),
    order: readEnum(src, 'order', ROTATION_ORDERS, DEFAULT_ROTATION_CONFIG.order),
    lastSwitchedAt: typeof src.lastSwitchedAt === 'number' && Number.isFinite(src.lastSwitchedAt)
      ? Math.max(0, src.lastSwitchedAt)
      : 0,
  }
}

export function sanitizePerformanceConfig(raw: unknown): PerformanceConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ...DEFAULT_PERFORMANCE_CONFIG }
  }
  const src = raw as Record<string, unknown>
  return {
    reducedEffects: readBool(src, 'reducedEffects', DEFAULT_PERFORMANCE_CONFIG.reducedEffects),
    pauseOnBlur: readBool(src, 'pauseOnBlur', DEFAULT_PERFORMANCE_CONFIG.pauseOnBlur),
    ignoreSystemReducedMotion: readBool(
      src,
      'ignoreSystemReducedMotion',
      DEFAULT_PERFORMANCE_CONFIG.ignoreSystemReducedMotion,
    ),
    forceMute: readBool(src, 'forceMute', DEFAULT_PERFORMANCE_CONFIG.forceMute),
    codeAlphaFloor: readBool(src, 'codeAlphaFloor', DEFAULT_PERFORMANCE_CONFIG.codeAlphaFloor),
    narrowDegrade: readBool(src, 'narrowDegrade', DEFAULT_PERFORMANCE_CONFIG.narrowDegrade),
  }
}

export function sanitizeWorkspaceState(raw: unknown): ThemeWorkspaceState {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      ...DEFAULT_WORKSPACE_STATE,
      globalDefaults: {
        ...DEFAULT_VISUAL_SETTINGS,
        light: { ...DEFAULT_VISUAL_SETTINGS.light },
        dark: { ...DEFAULT_VISUAL_SETTINGS.dark },
      },
      profiles: [],
      rotation: { ...DEFAULT_ROTATION_CONFIG },
      performance: { ...DEFAULT_PERFORMANCE_CONFIG },
    }
  }
  const src = raw as Record<string, unknown>
  assertSupportedWorkspaceVersion(src)
  const seen = new Set<string>()
  const profiles: ThemeProfile[] = []
  if (Array.isArray(src.profiles)) {
    for (const item of src.profiles) {
      const clean = sanitizeProfile(item)
      if (clean !== null && !seen.has(clean.id)) {
        seen.add(clean.id)
        profiles.push(clean)
      }
    }
  }
  const rawActiveId = typeof src.activeProfileId === 'string' ? src.activeProfileId : null
  const activeProfileId = rawActiveId !== null && seen.has(rawActiveId) ? rawActiveId : null
  return {
    version: WORKSPACE_VERSION,
    activeProfileId,
    stockMode: readBool(src, 'stockMode', false),
    globalDefaults: sanitizeVisualSettings(src.globalDefaults),
    profiles,
    rotation: sanitizeRotationConfig(src.rotation),
    performance: sanitizePerformanceConfig(src.performance),
  }
}

/** Generate a unique profile id. */
export function createProfileId(): string {
  return `theme-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/** Check whether a profile has active background media. */
export function hasProfileMedia(media: ThemeMedia): boolean {
  return media.kind !== 'none' && (media.blobKey !== '' || media.remoteUrl !== '' || media.fallbackGradient !== '')
}

/** Collect every IndexedDB blob key referenced by the workspace. */
export function collectWorkspaceBlobKeys(state: ThemeWorkspaceState): Set<string> {
  const keys = new Set<string>()
  for (const profile of state.profiles) {
    const m = profile.media
    if (m.blobKey !== '') keys.add(m.blobKey)
    if (m.blurCacheKey !== '') keys.add(m.blurCacheKey)
    if (m.posterKey !== '') keys.add(m.posterKey)
    if (m.thumbKey !== '') keys.add(m.thumbKey)
  }
  return keys
}

/** Collect all blob keys belonging to one profile. */
export function collectProfileBlobKeys(profile: ThemeProfile): string[] {
  const keys: string[] = []
  const m = profile.media
  if (m.blobKey !== '') keys.push(m.blobKey)
  if (m.blurCacheKey !== '') keys.push(m.blurCacheKey)
  if (m.posterKey !== '') keys.push(m.posterKey)
  if (m.thumbKey !== '') keys.push(m.thumbKey)
  return keys
}

/** Check whether a scalar visual field is overridden on a profile. */
export function isScalarOverridden(profile: ThemeProfile, key: ScalarVisualKey): boolean {
  return profile.overrides[key] !== undefined
}

/** Check whether a specific color role in a mode is overridden on a profile. */
export function isModeRoleOverridden(profile: ThemeProfile, mode: ThemeMode, role: ThemeColorRole): boolean {
  return profile.overrides[mode]?.[role] !== undefined
}

/** Check whether any palette field in a mode is overridden on a profile. */
export function isModePaletteOverridden(profile: ThemeProfile, mode: ThemeMode): boolean {
  const sub = profile.overrides[mode]
  if (sub === undefined) return false
  return Object.keys(sub).length > 0
}

/** Count total overridden fields on a profile (for UI badges). */
export function countProfileOverrides(profile: ThemeProfile): number {
  let count = 0
  for (const key of SCALAR_VISUAL_KEYS) {
    if (profile.overrides[key] !== undefined) count += 1
  }
  for (const mode of ['light', 'dark'] as const) {
    const sub = profile.overrides[mode]
    if (sub !== undefined) {
      for (const role of THEME_COLOR_ROLES) {
        if (sub[role] !== undefined) count += 1
      }
    }
  }
  return count
}

/** Remove one scalar override from a profile so it inherits from globalDefaults. */
export function clearScalarOverride(overrides: VisualOverrides, key: ScalarVisualKey): VisualOverrides {
  const next: VisualOverrides = { ...overrides }
  delete next[key]
  return next
}

/** Remove one mode color role override so it inherits from globalDefaults. */
export function clearModeRoleOverride(
  overrides: VisualOverrides,
  mode: ThemeMode,
  role: ThemeColorRole,
): VisualOverrides {
  const currentMode = overrides[mode]
  if (currentMode === undefined) return overrides
  const nextMode: Partial<ModePalette> = { ...currentMode }
  delete nextMode[role]
  const remainingRoles = THEME_COLOR_ROLES.some((r) => nextMode[r] !== undefined)
  if (!remainingRoles) {
    delete nextMode.preset
  }
  const next: VisualOverrides = { ...overrides }
  if (Object.keys(nextMode).length === 0) {
    delete next[mode]
  } else {
    next[mode] = nextMode
  }
  return next
}

/** Merge `globalDefaults` + `profile.overrides` into concrete `VisualSettings` (raw, before performance clamping). */
export function mergeVisualSettings(globalDefaults: VisualSettings, overrides?: VisualOverrides): VisualSettings {
  if (overrides === undefined) {
    return {
      ...globalDefaults,
      light: { ...globalDefaults.light },
      dark: { ...globalDefaults.dark },
    }
  }
  return {
    tilingMode: overrides.tilingMode ?? globalDefaults.tilingMode,
    anchor: overrides.anchor ?? globalDefaults.anchor,
    scale: overrides.scale ?? globalDefaults.scale,
    offsetX: overrides.offsetX ?? globalDefaults.offsetX,
    offsetY: overrides.offsetY ?? globalDefaults.offsetY,
    backgroundOpacity: overrides.backgroundOpacity ?? globalDefaults.backgroundOpacity,
    backgroundBlur: overrides.backgroundBlur ?? globalDefaults.backgroundBlur,
    scrim: overrides.scrim ?? globalDefaults.scrim,
    scrimMode: overrides.scrimMode ?? globalDefaults.scrimMode,
    scrimDirection: overrides.scrimDirection ?? globalDefaults.scrimDirection,
    scrimRange: overrides.scrimRange ?? globalDefaults.scrimRange,
    scrimChat: overrides.scrimChat ?? globalDefaults.scrimChat,
    scrimPanel: overrides.scrimPanel ?? globalDefaults.scrimPanel,
    scrimSidebar: overrides.scrimSidebar ?? globalDefaults.scrimSidebar,
    scrimRightbar: overrides.scrimRightbar ?? globalDefaults.scrimRightbar,
    scrimComposer: overrides.scrimComposer ?? globalDefaults.scrimComposer,
    scrimHeader: overrides.scrimHeader ?? globalDefaults.scrimHeader,
    surfaceAlpha: overrides.surfaceAlpha ?? globalDefaults.surfaceAlpha,
    sidebarAlpha: overrides.sidebarAlpha ?? globalDefaults.sidebarAlpha,
    chatBackdropAlpha: overrides.chatBackdropAlpha ?? globalDefaults.chatBackdropAlpha,
    chatAlign: overrides.chatAlign ?? globalDefaults.chatAlign,
    chatMaxWidth: overrides.chatMaxWidth ?? globalDefaults.chatMaxWidth,
    inputAlpha: overrides.inputAlpha ?? globalDefaults.inputAlpha,
    codeAlpha: overrides.codeAlpha ?? globalDefaults.codeAlpha,
    modalAlpha: overrides.modalAlpha ?? globalDefaults.modalAlpha,
    popoverAlpha: overrides.popoverAlpha ?? globalDefaults.popoverAlpha,
    glassBlur: overrides.glassBlur ?? globalDefaults.glassBlur,
    emphasisAlpha: overrides.emphasisAlpha ?? globalDefaults.emphasisAlpha,
    colorSchemeBinding: overrides.colorSchemeBinding ?? globalDefaults.colorSchemeBinding,
    light: { ...globalDefaults.light, ...(overrides.light ?? {}) },
    dark: { ...globalDefaults.dark, ...(overrides.dark ?? {}) },
  }
}

/**
 * Promote a profile's effective visual settings to become the new `globalDefaults`,
 * and clear the profile's overrides so it cleanly inherits the promoted defaults.
 */
export function promoteProfileToGlobal(
  globalDefaults: VisualSettings,
  profile: ThemeProfile,
): { globalDefaults: VisualSettings; profile: ThemeProfile } {
  const promoted = mergeVisualSettings(globalDefaults, profile.overrides)
  return {
    globalDefaults: promoted,
    profile: {
      ...profile,
      overrides: {},
      updatedAt: Date.now(),
    },
  }
}

/**
 * Resolve the concrete effective theme snapshot for rendering.
 * Applies `reducedEffects` (zeroing wallpaper/glass blur and freezing motion) and `codeAlphaFloor`
 * (protecting code block legibility when glass or translucency is active).
 */
export function resolveActiveSnapshot(state: ThemeWorkspaceState): ResolvedThemeSnapshot {
  const stockMode = state.stockMode === true
  const active = !stockMode && state.activeProfileId !== null
    ? state.profiles.find((p) => p.id === state.activeProfileId) ?? null
    : null
  const merged = stockMode
    ? mergeVisualSettings(STOCK_VISUAL_SETTINGS, undefined)
    : mergeVisualSettings(state.globalDefaults, active?.overrides)
  const perf = state.performance
  const visuals: VisualSettings = {
    ...merged,
    light: { ...merged.light },
    dark: { ...merged.dark },
  }
  if (perf.reducedEffects) {
    visuals.backgroundBlur = 0
    visuals.glassBlur = 0
  }
  if (perf.codeAlphaFloor && (visuals.glassBlur > 0 || visuals.surfaceAlpha < 1 || visuals.codeAlpha < 1)) {
    const effectiveCodeAlpha = visuals.codeAlpha < 1 ? visuals.codeAlpha : visuals.surfaceAlpha
    if (effectiveCodeAlpha < CODE_ALPHA_FLOOR_VALUE) {
      visuals.codeAlpha = CODE_ALPHA_FLOOR_VALUE
    }
  }
  const media = !stockMode && active !== null ? active.media : EMPTY_MEDIA
  return {
    visuals,
    media,
    performance: perf,
    profileId: active?.id ?? null,
    hasMedia: hasProfileMedia(media),
  }
}

/** Export portable workspace configuration (excluding raw binary blobs). */
export function exportWorkspaceBundle(state: ThemeWorkspaceState): string {
  const bundle: ExportedThemeBundle = {
    format: 'dsh-custom-theme-bundle',
    version: WORKSPACE_VERSION,
    exportedAt: new Date().toISOString(),
    stockMode: state.stockMode === true,
    globalDefaults: state.globalDefaults,
    rotation: state.rotation,
    performance: state.performance,
    profiles: state.profiles.map((p) => ({
      id: p.id,
      name: p.name,
      favorite: p.favorite,
      inRotation: p.inRotation,
      remoteUrl: p.media.remoteUrl,
      kind: p.media.remoteUrl !== '' ? p.media.kind : 'none',
      isDark: p.media.isDark,
      dominantAccent: p.media.dominantAccent,
      fallbackGradient: p.media.fallbackGradient,
      overrides: p.overrides,
    })),
  }
  return JSON.stringify(bundle, null, 2)
}

/** Parse and validate an exported JSON theme bundle. */
export function parseWorkspaceBundle(json: string): {
  globalDefaults: VisualSettings
  stockMode?: boolean
  rotation?: RotationConfig
  performance?: PerformanceConfig
  profiles: ThemeProfile[]
} {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    throw new Error('Invalid JSON syntax')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Bundle root must be an object')
  }
  const obj = raw as Record<string, unknown>
  if (obj.format !== 'dsh-custom-theme-bundle') {
    throw new Error('Unrecognized theme bundle format')
  }
  assertSupportedWorkspaceVersion(obj)
  const globalDefaults = sanitizeVisualSettings(obj.globalDefaults)
  const rotation = obj.rotation !== undefined ? sanitizeRotationConfig(obj.rotation) : undefined
  const performance = obj.performance !== undefined ? sanitizePerformanceConfig(obj.performance) : undefined
  const profiles: ThemeProfile[] = []
  if (Array.isArray(obj.profiles)) {
    const now = Date.now()
    for (const item of obj.profiles) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
      const p = item as Record<string, unknown>
      const remoteUrl = sanitizeRemoteMediaUrl(p.remoteUrl)
      const kind = remoteUrl !== '' ? readEnum(p, 'kind', MEDIA_KINDS, 'image') : 'none'
      profiles.push({
        id: typeof p.id === 'string' && p.id.trim() !== '' ? p.id.trim() : createProfileId(),
        name: typeof p.name === 'string' && p.name.trim() !== '' ? p.name.trim() : 'Imported Theme',
        createdAt: now,
        updatedAt: now,
        favorite: readBool(p, 'favorite', false),
        inRotation: readBool(p, 'inRotation', false),
        media: {
          ...EMPTY_MEDIA,
          kind,
          remoteUrl,
          isDark: readBool(p, 'isDark', false),
          dominantAccent: normalizeHex(p.dominantAccent),
          fallbackGradient: sanitizeFallbackGradient(p.fallbackGradient),
        },
        overrides: sanitizeVisualOverrides(p.overrides),
      })
    }
  }
  return { globalDefaults, stockMode: readBool(obj, 'stockMode', false), rotation, performance, profiles }
}
