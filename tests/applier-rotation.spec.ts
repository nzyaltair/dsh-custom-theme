// @vitest-environment jsdom
/**
 * DOM applier and rotation scheduler tests.
 *
 * The applier suite drives a real jsdom document through ThemeApplier and
 * inspects the projected custom properties, gate attributes, media layers and
 * cleanup. IndexedDB access is mocked at the media-db module boundary so blob
 * resolution can be controlled deterministically.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applierBenchmarkEnabled, readApplierBenchmarkOptions, runApplierBenchmark } from './applier-benchmark.ts'
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import {
  BG_LAYER_ID,
  STYLE_ID,
  ThemeApplier,
  anchorToCssPosition,
  buildScrimGradient,
} from '../src/client/applier.ts'
import { MIN_RESCHEDULE_MS, RotationScheduler, pickNextProfileId, pickPrevProfileId } from '../src/client/rotation.ts'
import {
  ANCHOR_POSITIONS,
  DEFAULT_PERFORMANCE_CONFIG,
  DEFAULT_ROTATION_CONFIG,
  DEFAULT_VISUAL_SETTINGS,
  EMPTY_MEDIA,
  SCRIM_DIRECTIONS,
  SCRIM_REGIONS,
  STOCK_VISUAL_SETTINGS,
  TILING_MODES,
  WORKSPACE_VERSION,
  type AnchorPosition,
  type PerformanceConfig,
  type ResolvedThemeSnapshot,
  type RotationConfig,
  type RotationOrder,
  type ThemeMedia,
  type ThemeProfile,
  type ThemeWorkspaceState,
  type TilingMode,
  type VisualSettings,
} from '../src/theme-schema.ts'

const { getBlobMock } = vi.hoisted(() => ({
  getBlobMock: vi.fn<(key: string) => Promise<Blob | null>>(),
}))

vi.mock('../src/client/media-db.ts', () => ({
  getBlob: getBlobMock,
}))

// ── Shared helpers ──────────────────────────────────────────────────────────

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
}

function makeSnapshot(options: {
  visuals?: Partial<VisualSettings>
  media?: Partial<ThemeMedia>
  performance?: Partial<PerformanceConfig>
} = {}): ResolvedThemeSnapshot {
  const media: ThemeMedia = { ...EMPTY_MEDIA, ...options.media }
  const hasMedia = media.kind !== 'none'
    && (media.blobKey !== '' || media.remoteUrl !== '' || media.fallbackGradient !== '')
  return {
    visuals: {
      ...STOCK_VISUAL_SETTINGS,
      light: { ...STOCK_VISUAL_SETTINGS.light },
      dark: { ...STOCK_VISUAL_SETTINGS.dark },
      ...options.visuals,
    },
    media,
    performance: { ...DEFAULT_PERFORMANCE_CONFIG, ...options.performance },
    profileId: 'profile-a',
    hasMedia,
  }
}

// ── anchorToCssPosition / buildScrimGradient ────────────────────────────────

describe('anchorToCssPosition', () => {
  const expected: Record<AnchorPosition, string> = {
    'top-left': '0% 0%',
    top: '50% 0%',
    'top-right': '100% 0%',
    left: '0% 50%',
    center: '50% 50%',
    right: '100% 50%',
    'bottom-left': '0% 100%',
    bottom: '50% 100%',
    'bottom-right': '100% 100%',
  }

  it('maps all nine anchors to their CSS position pair', () => {
    expect(ANCHOR_POSITIONS).toHaveLength(9)
    for (const anchor of ANCHOR_POSITIONS) {
      expect(anchorToCssPosition(anchor)).toBe(expected[anchor])
    }
  })
})

describe('buildScrimGradient', () => {
  it('returns none for zero or negative alpha in every direction', () => {
    for (const direction of SCRIM_DIRECTIONS) {
      expect(buildScrimGradient(direction, 0, false)).toBe('none')
      expect(buildScrimGradient(direction, 0, true)).toBe('none')
      expect(buildScrimGradient(direction, -0.2, true)).toBe('none')
    }
  })

  it('builds the light and dark uniform gradient at the requested alpha', () => {
    expect(buildScrimGradient('uniform', 0.35, false)).toBe(
      'linear-gradient(rgba(255, 255, 255, 0.35) 0%, rgba(255, 255, 255, 0.35) 100%)',
    )
    expect(buildScrimGradient('uniform', 0.35, true)).toBe(
      'linear-gradient(rgba(8, 10, 18, 0.35) 0%, rgba(8, 10, 18, 0.35) 100%)',
    )
  })

  it('fades alpha at the anchored edge to transparent towards the other side', () => {
    expect(buildScrimGradient('left', 0.5, false)).toBe(
      'linear-gradient(to right, rgba(255, 255, 255, 0.5) 0%, rgba(255, 255, 255, 0.5) 72%, rgba(255, 255, 255, 0) 85%)',
    )
    expect(buildScrimGradient('right', 0.5, true)).toBe(
      'linear-gradient(to right, rgba(8, 10, 18, 0) 15%, rgba(8, 10, 18, 0.5) 28%, rgba(8, 10, 18, 0.5) 100%)',
    )
    expect(buildScrimGradient('top', 0.25, false)).toBe(
      'linear-gradient(to bottom, rgba(255, 255, 255, 0.25) 0%, rgba(255, 255, 255, 0.25) 72%, rgba(255, 255, 255, 0) 85%)',
    )
    expect(buildScrimGradient('bottom', 0.25, true)).toBe(
      'linear-gradient(to bottom, rgba(8, 10, 18, 0) 15%, rgba(8, 10, 18, 0.25) 28%, rgba(8, 10, 18, 0.25) 100%)',
    )
    // Range is the coverage extent: 20% holds solid for its first 4% (r²), fades to clear at 20%,
    // and leaves the remaining 80% completely untouched.
    expect(buildScrimGradient('left', 0.5, false, 0.2)).toBe(
      'linear-gradient(to right, rgba(255, 255, 255, 0.5) 0%, rgba(255, 255, 255, 0.5) 4%, rgba(255, 255, 255, 0) 20%)',
    )
  })

  it('covers nothing at 0% range for gradient directions', () => {
    for (const direction of ['left', 'right', 'top', 'bottom', 'vignette'] as const) {
      expect(buildScrimGradient(direction, 0.5, false, 0)).toBe('none')
      expect(buildScrimGradient(direction, 0.5, true, 0)).toBe('none')
      expect(buildScrimGradient(direction, 0.5, true, -0.3)).toBe('none')
    }
    // Uniform always covers the whole viewport and ignores range.
    expect(buildScrimGradient('uniform', 0.5, false, 0)).toBe(
      'linear-gradient(rgba(255, 255, 255, 0.5) 0%, rgba(255, 255, 255, 0.5) 100%)',
    )
  })

  it('covers the entire viewport at 100% range for every direction', () => {
    for (const direction of SCRIM_DIRECTIONS) {
      expect(buildScrimGradient(direction, 0.5, false, 1)).toBe(
        'linear-gradient(rgba(255, 255, 255, 0.5) 0%, rgba(255, 255, 255, 0.5) 100%)',
      )
      expect(buildScrimGradient(direction, 0.5, true, 1)).toBe(
        'linear-gradient(rgba(8, 10, 18, 0.5) 0%, rgba(8, 10, 18, 0.5) 100%)',
      )
    }
  })

  it('builds a vignette that is clear at the centre and tinted at the edge', () => {
    expect(buildScrimGradient('vignette', 0.4, false)).toBe(
      'radial-gradient(ellipse at center, rgba(255, 255, 255, 0) 15%, rgba(255, 255, 255, 0.4) 28%)',
    )
    expect(buildScrimGradient('vignette', 0.4, true)).toBe(
      'radial-gradient(ellipse at center, rgba(8, 10, 18, 0) 15%, rgba(8, 10, 18, 0.4) 28%)',
    )
    // The tinted ring reaches inward by `range`: solid for its inner r² of radial distance.
    expect(buildScrimGradient('vignette', 0.4, true, 0.95)).toBe(
      'radial-gradient(ellipse at center, rgba(8, 10, 18, 0) 5%, rgba(8, 10, 18, 0.4) 10%)',
    )
    expect(buildScrimGradient('vignette', 0.4, true, 0.5)).toBe(
      'radial-gradient(ellipse at center, rgba(8, 10, 18, 0) 50%, rgba(8, 10, 18, 0.4) 75%)',
    )
    expect(buildScrimGradient('vignette', 0.4, true, 1)).toBe(
      'linear-gradient(rgba(8, 10, 18, 0.4) 0%, rgba(8, 10, 18, 0.4) 100%)',
    )
  })
})

// ── ThemeApplier ────────────────────────────────────────────────────────────

const REMOTE_IMAGE = 'https://cdn.example.com/wallpaper.png'
const REMOTE_VIDEO = 'https://cdn.example.com/background.mp4'

/** Controllable document.hidden (jsdom's default is not writable directly). */
const visibility = { hidden: false }
Object.defineProperty(document, 'hidden', { configurable: true, get: () => visibility.hidden })

function makeCtx(activeScheme: 'light' | 'dark' = 'light') {
  const removeOverrides = vi.fn()
  const overrideTokens = vi.fn(() => removeOverrides)
  let preference = 'system'
  let active = activeScheme
  let revision = 1
  const getTheme = vi.fn(() => ({
    preference,
    active: { id: `theme-${active}`, colorScheme: active },
    revision,
  }))
  const setTheme = vi.fn((id: string) => {
    if (id !== 'system' && id !== 'light' && id !== 'dark') return
    if (preference === id) return
    preference = id
    active = id === 'system' ? activeScheme : id
    revision += 1
  })
  const ctx = {
    effect: vi.fn(),
    locale: { register: vi.fn(), bind: vi.fn() },
    theme: { getTheme, setTheme, overrideTokens },
    slots: { inject: vi.fn(), register: vi.fn() },
  } as unknown as ClientContext
  return { ctx, removeOverrides, overrideTokens, setTheme, getTheme }
}

describe('ThemeApplier', () => {
  const mounted: ThemeApplier[] = []
  let createObjectUrl: ReturnType<typeof vi.fn>
  let revokeObjectUrl: ReturnType<typeof vi.fn>
  let playSpy: ReturnType<typeof vi.spyOn>
  let pauseSpy: ReturnType<typeof vi.spyOn>
  let urlCounter = 0

  function mount(activeScheme: 'light' | 'dark' = 'light') {
    const harness = makeCtx(activeScheme)
    const applier = new ThemeApplier(harness.ctx)
    mounted.push(applier)
    return { ...harness, applier }
  }

  beforeEach(() => {
    urlCounter = 0
    getBlobMock.mockReset()
    getBlobMock.mockResolvedValue(null)
    visibility.hidden = false
    createObjectUrl = vi.fn(() => `blob:theme-test-${urlCounter++}`)
    revokeObjectUrl = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectUrl })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeObjectUrl })
    playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  })

  afterEach(() => {
    for (const applier of mounted) applier.dispose()
    mounted.length = 0
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.head.innerHTML = ''
    document.body.innerHTML = ''
    document.documentElement.removeAttribute('style')
    document.body.removeAttribute('style')
    for (const attr of [...document.documentElement.attributes]) {
      if (attr.name.startsWith('data-')) document.documentElement.removeAttribute(attr.name)
    }
  })

  it('mounts one stylesheet and one fixed z-index -1 background layer with dedicated children', () => {
    mount()
    const style = document.getElementById(STYLE_ID)
    expect(style).toBeInstanceOf(HTMLStyleElement)
    expect(style?.parentElement).toBe(document.head)
    expect(document.querySelectorAll(`#${STYLE_ID}`)).toHaveLength(1)

    const layer = document.getElementById(BG_LAYER_ID)
    expect(layer).toBeInstanceOf(HTMLDivElement)
    expect(layer?.parentElement).toBe(document.body)
    expect(document.body.firstElementChild).toBe(layer)
    expect(layer?.getAttribute('aria-hidden')).toBe('true')

    expect(layer?.querySelector(':scope > .dct-bg-fallback')).not.toBeNull()
    expect(layer?.querySelector(':scope > img.dct-bg-blur-backdrop')).not.toBeNull()
    expect(layer?.querySelector(':scope > .dct-bg-image')).not.toBeNull()
    expect(layer?.querySelector(':scope > video.dct-bg-video')).not.toBeNull()
    expect(layer?.querySelector(':scope > .dct-bg-scrim')).not.toBeNull()
    // DOM order defines stacking: fallback, blur backdrop, image, video, scrim, 6 per-region blocks, then titlebar block.
    expect([...(layer?.children ?? [])].map((child) => child.className)).toEqual([
      'dct-bg-fallback',
      'dct-bg-blur-backdrop',
      'dct-bg-image',
      'dct-bg-video',
      'dct-bg-scrim',
      'dct-bg-scrim-block',
      'dct-bg-scrim-block',
      'dct-bg-scrim-block',
      'dct-bg-scrim-block',
      'dct-bg-scrim-block',
      'dct-bg-scrim-block',
      'dct-bg-scrim-block',
    ])
    expect(
      [...(layer?.querySelectorAll(':scope > .dct-bg-scrim-block') ?? [])].map((el) =>
        el.getAttribute('data-dct-scrim-region'),
      ),
    ).toEqual([...SCRIM_REGIONS, 'titlebar'])

    const css = style?.textContent ?? ''
    expect(css).toContain(`#${BG_LAYER_ID} {`)
    expect(css).toMatch(/#dsw-theme-bg \{[^}]*position: fixed;[^}]*inset: 0;[^}]*z-index: -1;/)
    // Never lifts #root into a stacking context or backdrop root.
    expect(css).not.toMatch(/#root\s*\{/)
    // Proven host layout rules are preserved.
    expect(css).toContain('html[data-dsw-has-bg][data-windows-titlebar] [class*="_frame"]')
    expect(css).not.toContain('[class*="_frame"]:before')
    expect(css).toContain('[data-sidebar-right-panel="fullscreen"][data-sidebar-right-open]')
    expect(css).toContain('[class*="_centerCol"]')
    expect(css).toContain('[class*="_leadingSeat"]')
    expect(css).toContain('> [data-slot] > *')
    expect(css).toContain('body[data-dsw-translucent-sidebar]')
    expect(css).toContain('[data-composer-card]')
    expect(css).toContain('> [data-composer-overlay]')
    expect(css).toContain(':where(#root, body) :is(\n  [role="dialog"]')
    expect(css).toContain('[class$="_menu"]')
    expect(css).toContain('[class*="_submenu"]')
    expect(css).not.toContain('[class*="_menu" i]')
    expect(css).not.toContain('[class*="menu" i]')
    expect(css).toContain('[data-tone=\'solid\']')
    expect(css).toContain('--lc-canvas')
    expect(css).toContain('body[data-dsw-sliding] :is(')
    expect(css).not.toContain('body:has(input[type="range"]:active)')
    expect(css).toMatch(/@media \(max-width: 760px\)/)
    expect(css).toContain('html[data-dsw-narrow-degrade] {\n    --dsw-theme-narrow-offset-x: 0%;')
  })

  it('replaces an existing applier in the same document instead of duplicating owned nodes', () => {
    const first = mount().applier
    first.apply(makeSnapshot({ media: { kind: 'image', remoteUrl: REMOTE_IMAGE } }))
    const second = mount().applier
    expect(document.querySelectorAll(`#${STYLE_ID}`)).toHaveLength(1)
    expect(document.querySelectorAll(`#${BG_LAYER_ID}`)).toHaveLength(1)
    first.dispose()
    second.dispose()
  })

  const expectedTiling: Record<TilingMode, { size: string; repeat: string; fit: string }> = {
    cover: { size: 'cover', repeat: 'no-repeat', fit: 'cover' },
    contain: { size: 'contain', repeat: 'no-repeat', fit: 'contain' },
    'contain-blur': { size: 'contain', repeat: 'no-repeat', fit: 'contain' },
    stretch: { size: '100% 100%', repeat: 'no-repeat', fit: 'fill' },
    tile: { size: 'auto', repeat: 'repeat', fit: 'cover' },
    center: { size: 'auto', repeat: 'no-repeat', fit: 'none' },
  }

  it.each(TILING_MODES)('applies the %s tiling mode via CSS variables', (mode) => {
    const { applier } = mount()
    applier.apply(makeSnapshot({ visuals: { tilingMode: mode } }))
    const style = document.documentElement.style
    expect(style.getPropertyValue('--dsw-theme-bg-size')).toBe(expectedTiling[mode].size)
    expect(style.getPropertyValue('--dsw-theme-bg-repeat')).toBe(expectedTiling[mode].repeat)
    expect(style.getPropertyValue('--dsw-theme-video-fit')).toBe(expectedTiling[mode].fit)
    expect(document.getElementById(BG_LAYER_ID)?.getAttribute('data-dct-tiling')).toBe(mode)
  })

  it('applies anchor, scale, offsets, opacity and blur with inset expansion only when blur > 0', () => {
    const { applier } = mount()
    applier.apply(makeSnapshot({
      visuals: {
        anchor: 'bottom-right',
        scale: 1.5,
        offsetX: 12,
        offsetY: -8,
        backgroundOpacity: 0.6,
        backgroundBlur: 10,
      },
    }))
    const style = document.documentElement.style
    expect(style.getPropertyValue('--dsw-theme-bg-position')).toBe('100% 100%')
    expect(style.getPropertyValue('--dsw-theme-scale')).toBe('1.5')
    expect(style.getPropertyValue('--dsw-theme-offset-x')).toBe('12%')
    expect(style.getPropertyValue('--dsw-theme-offset-y')).toBe('-8%')
    expect(style.getPropertyValue('--dsw-theme-bg-opacity')).toBe('0.6')
    expect(style.getPropertyValue('--dsw-theme-bg-blur')).toBe('10px')
    expect(style.getPropertyValue('--dsw-theme-bg-filter')).toBe('blur(10px)')
    expect(style.getPropertyValue('--dsw-theme-media-inset')).toBe('-48px')
    expect(style.getPropertyValue('--dsw-theme-media-grow')).toBe('96px')

    const css = document.getElementById(STYLE_ID)?.textContent ?? ''
    expect(css).toContain('inset: var(--dsw-theme-media-inset, 0px);')
    expect(css).toContain('filter: var(--dsw-theme-bg-filter, none);')
    expect(css).toContain('calc(var(--dsw-theme-narrow-offset-x, var(--dsw-theme-offset-x, 0%)))')
    expect(css).toContain('calc(var(--dsw-theme-narrow-offset-y, var(--dsw-theme-offset-y, 0%)))')
    expect(css).toContain('scale(var(--dsw-theme-scale, 1))')

    // Zero blur: no inset expansion, so un-blurred media fills the viewport exactly.
    applier.apply(makeSnapshot({ visuals: { backgroundBlur: 0 } }))
    expect(style.getPropertyValue('--dsw-theme-bg-blur')).toBe('0px')
    expect(style.getPropertyValue('--dsw-theme-bg-filter')).toBe('none')
    expect(style.getPropertyValue('--dsw-theme-media-inset')).toBe('0px')
    expect(style.getPropertyValue('--dsw-theme-media-grow')).toBe('0px')
  })

  it('writes the directional scrim variables for every direction and light/dark tint', () => {
    const { applier } = mount()
    const style = document.documentElement.style
    for (const direction of SCRIM_DIRECTIONS) {
      applier.apply(makeSnapshot({ visuals: { scrim: 0.4, scrimDirection: direction, scrimRange: 0.95 } }))
      expect(style.getPropertyValue('--dsw-theme-scrim-light')).toBe(buildScrimGradient(direction, 0.4, false, 0.95))
      expect(style.getPropertyValue('--dsw-theme-scrim-dark')).toBe(buildScrimGradient(direction, 0.4, true, 0.95))
      expect(style.getPropertyValue('--dsw-theme-scrim-dark')).toContain('rgba(8, 10, 18, 0.4)')
    }
    applier.apply(makeSnapshot({ visuals: { scrim: 0, scrimDirection: 'vignette' } }))
    expect(style.getPropertyValue('--dsw-theme-scrim-light')).toBe('none')
    expect(style.getPropertyValue('--dsw-theme-scrim-dark')).toBe('none')
    // The scrim layer consumes both mode variables.
    const css = document.getElementById(STYLE_ID)?.textContent ?? ''
    expect(css).toContain('background: var(--dsw-theme-scrim-light, none);')
    expect(css).toContain('background: var(--dsw-theme-scrim-dark, none);')
  })

  it('projects layout-aware per-region scrim blocks in region mode and clears them when inactive', () => {
    const { applier } = mount()
    const host = document.createElement('div')
    host.id = 'root'
    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    // A nested tool-step process group also carries data-chat-flow in DSH and must be ignored.
    const nestedStepGroup = document.createElement('div')
    nestedStepGroup.setAttribute('data-chat-flow', '')
    nestedStepGroup.setAttribute('data-step-process-content', 'true')
    const chat = document.createElement('div')
    chat.setAttribute('data-chat-flow', '')
    scroller.append(nestedStepGroup, chat)
    const sidebar = document.createElement('aside')
    sidebar.className = '_sidebarCol_abc'
    const rightbar = document.createElement('aside')
    rightbar.setAttribute('data-sidebar-right-panel', 'push')
    rightbar.setAttribute('data-sidebar-right-open', '')
    const composer = document.createElement('div')
    composer.setAttribute('data-composer-card', '')
    const header = document.createElement('header')
    header.setAttribute('data-window-drag', '')
    host.append(sidebar, rightbar, header, scroller, composer)
    document.body.append(host)

    const rectOf = (left: number, top: number, width: number, height: number): DOMRect =>
      ({
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect

    scroller.getBoundingClientRect = () => rectOf(240, 60, 760, 560)
    nestedStepGroup.getBoundingClientRect = () => rectOf(320, 120, 400, 80)
    chat.getBoundingClientRect = () => rectOf(300, -400, 640, 2000)
    sidebar.getBoundingClientRect = () => rectOf(0, 0, 220, 768)
    rightbar.getBoundingClientRect = () => rectOf(700, 0, 324, 768)
    composer.getBoundingClientRect = () => rectOf(300, 640, 640, 100)
    header.getBoundingClientRect = () => rectOf(240, 0, 760, 48)

    try {
      applier.apply(makeSnapshot({
        media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
        performance: { reducedEffects: false },
        visuals: {
          scrimMode: 'region',
          scrim: 0.5,
          scrimChat: 0.7,
          scrimSidebar: 0.4,
          scrimRightbar: 0.65,
          scrimComposer: 0,
          scrimHeader: 0.3,
        },
      }))

      const rootStyle = document.documentElement.style
      // Gradient scrim is suppressed while region mode owns the scrim layer.
      expect(rootStyle.getPropertyValue('--dsw-theme-scrim-light')).toBe('none')
      expect(rootStyle.getPropertyValue('--dsw-theme-scrim-dark')).toBe('none')
      const css = document.getElementById(STYLE_ID)?.textContent ?? ''
      expect(css).not.toContain('--dsw-theme-scrim-block-feather')
      expect(css).not.toContain('--dsw-theme-scrim-block-spread')

      const layer = document.getElementById(BG_LAYER_ID)!
      const block = (region: string): HTMLDivElement =>
        layer.querySelector<HTMLDivElement>(`.dct-bg-scrim-block[data-dct-scrim-region="${region}"]`)!

      // Chat block spans the full vertical scroll viewport so it tiles seamlessly against sidebar/header/rightbar.
      expect(block('chat').style.display).toBe('block')
      expect(block('chat').style.left).toBe('240px')
      expect(block('chat').style.top).toBe('60px')
      expect(block('chat').style.width).toBe('760px')
      expect(block('chat').style.height).toBe('560px')
      expect(block('chat').style.getPropertyValue('--dct-scrim-block-alpha')).toBe('0.7')

      // Sidebar uses exact bounds without expanding into adjacent regions.
      expect(block('sidebar').style.display).toBe('block')
      expect(block('sidebar').style.left).toBe('0px')
      expect(block('sidebar').style.top).toBe('0px')
      expect(block('sidebar').style.width).toBe('220px')
      expect(block('sidebar').style.height).toBe('768px')
      expect(block('sidebar').style.getPropertyValue('--dct-scrim-block-alpha')).toBe('0.4')

      // Right sidebar projects its own independent block when open.
      expect(block('rightbar').style.display).toBe('block')
      expect(block('rightbar').style.getPropertyValue('--dct-scrim-block-alpha')).toBe('0.65')

      // Composer alpha 0 stays hidden; header alpha 0.3 is visible.
      expect(block('composer').style.display).toBe('none')
      expect(block('header').style.display).toBe('block')
      expect(block('header').style.left).toBe('240px')
      expect(block('header').style.top).toBe('0px')
      expect(block('header').style.width).toBe('760px')
      expect(block('header').style.height).toBe('48px')
      expect(block('header').style.getPropertyValue('--dct-scrim-block-alpha')).toBe('0.3')
      expect(block('titlebar').style.display).toBe('none')

      // On Windows desktop (`html[data-windows-titlebar]`), the companion titlebar block covers the top caption strip.
      document.documentElement.setAttribute('data-windows-titlebar', '')
      document.documentElement.style.setProperty('--dsh-windows-titlebar-height', '36px')
      try {
        applier.apply(makeSnapshot({
          media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
          visuals: { scrimMode: 'region', scrimHeader: 0.45 },
        }))
        expect(block('titlebar').style.display).toBe('block')
        expect(block('titlebar').style.left).toBe('0px')
        expect(block('titlebar').style.top).toBe('0px')
        expect(block('titlebar').style.height).toBe('36px')
        expect(block('titlebar').style.getPropertyValue('--dct-scrim-block-alpha')).toBe('0.45')

        // Fullscreen hides the Windows caption strip and retracts the titlebar block.
        document.documentElement.setAttribute('data-fullscreen', '')
        applier.apply(makeSnapshot({
          media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
          visuals: { scrimMode: 'region', scrimHeader: 0.45 },
        }))
        expect(block('titlebar').style.display).toBe('none')
      } finally {
        document.documentElement.removeAttribute('data-windows-titlebar')
        document.documentElement.removeAttribute('data-fullscreen')
        document.documentElement.style.removeProperty('--dsh-windows-titlebar-height')
      }

      // When a global panel (Theme Studio / Plugins / Skills) is opened from the left rail,
      // the dedicated `panel` region ([data-global-panel]) dims it independently of `chat`.
      scroller.remove()
      const mainPanel = document.createElement('div')
      mainPanel.setAttribute('data-global-panel', '')
      mainPanel.getBoundingClientRect = () => rectOf(240, 0, 760, 768)
      host.append(mainPanel)
      applier.apply(makeSnapshot({
        media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
        visuals: { scrimMode: 'region', scrimChat: 0.7, scrimPanel: 0.55 },
      }))
      expect(block('chat').style.display).toBe('none')
      expect(block('panel').style.display).toBe('block')
      expect(block('panel').style.getPropertyValue('--dct-scrim-block-alpha')).toBe('0.55')

      // Switching back to gradient mode hides all blocks and restores gradient scrim.
      applier.apply(makeSnapshot({
        media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
        visuals: { scrimMode: 'gradient', scrim: 0.4, scrimDirection: 'left' },
      }))
      for (const region of SCRIM_REGIONS) {
        expect(block(region).style.display).toBe('none')
      }
      expect(rootStyle.getPropertyValue('--dsw-theme-scrim-light')).toBe(buildScrimGradient('left', 0.4, false))
    } finally {
      host.remove()
    }
  })

  it('projects a late-mounted new-session hero over the full conversation area and refreshes on session replacement', async () => {
    const { applier } = mount()
    const host = document.createElement('div')
    host.id = 'root'
    document.body.append(host)

    const rectOf = (left: number, top: number, width: number, height: number): DOMRect =>
      ({
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect

    const layer = document.getElementById(BG_LAYER_ID)!
    const block = (region: string): HTMLDivElement =>
      layer.querySelector<HTMLDivElement>(`.dct-bg-scrim-block[data-dct-scrim-region="${region}"]`)!

    try {
      applier.apply(makeSnapshot({
        media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
        visuals: { scrimMode: 'region', scrimChat: 0.7, scrimComposer: 0.4 },
      }))
      expect(block('chat').style.display).toBe('none')

      // A new-session route can mount after the theme snapshot has already been applied.
      const center = document.createElement('div')
      center.className = '_centerCol_abc'
      const hero = document.createElement('div')
      hero.setAttribute('data-conversation-content', '')
      hero.setAttribute('data-conversation-region', 'chat')
      hero.setAttribute('data-content-phase', 'hero')
      center.append(hero)
      center.getBoundingClientRect = () => rectOf(240, 0, 760, 768)
      hero.getBoundingClientRect = () => rectOf(240, 48, 760, 720)
      host.append(center)

      await vi.waitFor(() => expect(block('chat').style.display).toBe('block'))
      expect(block('chat').style.left).toBe('240px')
      expect(block('chat').style.top).toBe('48px')
      expect(block('chat').style.width).toBe('760px')
      expect(block('chat').style.height).toBe('720px')
      expect(block('chat').style.getPropertyValue('--dct-scrim-block-alpha')).toBe('0.7')

      // The composer scrim overlays the input card independently, just like in a normal conversation.
      // The chat scrim must still cover the full hero body so the area below the card is never left bright.
      const composer = document.createElement('div')
      composer.setAttribute('data-composer-card', '')
      composer.getBoundingClientRect = () => rectOf(300, 640, 640, 100)
      hero.append(composer)
      await vi.waitFor(() => expect(block('composer').style.display).toBe('block'))
      expect(block('chat').style.height).toBe('720px')
      expect(block('composer').style.display).toBe('block')
      expect(block('composer').style.top).toBe('640px')
      expect(block('composer').style.height).toBe('100px')
      expect(block('composer').style.getPropertyValue('--dct-scrim-block-alpha')).toBe('0.4')

      // Replacing the hero with a normal transcript must discard the hero geometry and hide its composer.
      const scroller = document.createElement('div')
      scroller.style.overflowY = 'auto'
      const chat = document.createElement('div')
      chat.setAttribute('data-chat-flow', '')
      scroller.append(chat)
      scroller.getBoundingClientRect = () => rectOf(240, 64, 760, 500)
      chat.getBoundingClientRect = () => rectOf(300, 64, 640, 500)
      center.replaceChildren(scroller)
      await vi.waitFor(() => expect(block('chat').style.top).toBe('64px'))
      expect(block('chat').style.height).toBe('500px')
      expect(block('composer').style.display).toBe('none')
    } finally {
      host.remove()
    }
  })

  it('filters unrelated region DOM mutations while still tracking conversation phase changes', async () => {
    const { applier } = mount()
    const host = document.createElement('div')
    host.id = 'root'
    document.body.append(host)
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
    try {
      applier.apply(makeSnapshot({
        media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
        visuals: { scrimMode: 'region', scrimChat: 0.6 },
      }))
      rafSpy.mockClear()

      // Streaming/content-only nodes do not request layout measurements.
      host.append(document.createElement('span'))
      await flush()
      expect(rafSpy).not.toHaveBeenCalled()

      // Entering/leaving the new-session hero is a structural phase change.
      host.setAttribute('data-content-phase', 'hero')
      await flush()
      expect(rafSpy).toHaveBeenCalledTimes(1)
    } finally {
      rafSpy.mockRestore()
      host.remove()
    }
  })

  it('snaps hairline seams between chat, header, sidebar, and rightbar to exact shared edges', () => {
    const { applier } = mount()
    const host = document.createElement('div')
    const sidebar = document.createElement('aside')
    sidebar.className = '_sidebarCol_abc'
    const centerCol = document.createElement('div')
    centerCol.className = '_centerCol_abc'
    const header = document.createElement('header')
    header.setAttribute('data-window-drag', '')
    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    const chat = document.createElement('div')
    chat.setAttribute('data-chat-flow', '')
    scroller.append(chat)
    centerCol.append(header, scroller)
    const rightbar = document.createElement('aside')
    rightbar.setAttribute('data-sidebar-right-panel', 'push')
    rightbar.setAttribute('data-sidebar-right-open', '')
    host.append(sidebar, centerCol, rightbar)
    document.body.append(host)

    const rectOf = (left: number, top: number, width: number, height: number): DOMRect =>
      ({
        left,
        top,
        width,
        height,
        right: left + width,
        bottom: top + height,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect

    // Simulate 3px hairline cracks between sidebar/centerCol, header/scroller, and centerCol/rightbar.
    sidebar.getBoundingClientRect = () => rectOf(0, 0, 220, 768)
    centerCol.getBoundingClientRect = () => rectOf(222, 0, 475, 768)
    header.getBoundingClientRect = () => rectOf(222, 0, 475, 48)
    scroller.getBoundingClientRect = () => rectOf(224, 50, 470, 715)
    chat.getBoundingClientRect = () => rectOf(260, 50, 400, 700)
    rightbar.getBoundingClientRect = () => rectOf(700, 0, 324, 768)

    try {
      applier.apply(makeSnapshot({
        media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
        visuals: {
          scrimMode: 'region',
          scrimChat: 0.6,
          scrimSidebar: 0.45,
          scrimHeader: 0.45,
          scrimRightbar: 0.6,
        },
      }))

      const layer = document.getElementById(BG_LAYER_ID)!
      const block = (region: string): HTMLDivElement =>
        layer.querySelector<HTMLDivElement>(`.dct-bg-scrim-block[data-dct-scrim-region="${region}"]`)!

      // Header and chat snap flush to sidebar right (220px) and rightbar left (700px), with zero seam.
      expect(block('header').style.left).toBe('220px')
      expect(block('header').style.width).toBe('480px')
      expect(block('chat').style.left).toBe('220px')
      expect(block('chat').style.top).toBe('48px')
      expect(block('chat').style.width).toBe('480px')
      expect(block('chat').style.height).toBe('720px')
    } finally {
      host.remove()
    }
  })

  it('projects independent chat & rightbar backdrop (Plan A) alongside scrims and cleans up on dispose', () => {
    const { applier } = mount()
    const root = document.documentElement
    const css = document.getElementById(STYLE_ID)?.textContent ?? ''

    expect(css).toContain('html[data-dsw-has-bg][data-dsw-chat-backdrop] #root [data-chat-flow]:not([data-step-process-content])::before')
    expect(css).toContain('html[data-dsw-has-bg][data-dsw-chat-backdrop] #root [data-sidebar-right-panel][data-sidebar-right-open]::before')
    expect(css).toContain('isolation: isolate;')
    expect(css).toContain('[data-text-interaction-surface]')
    expect(css).not.toContain('data-dsw-text-shadow')

    // Without media, Plan A stays dormant even when chatBackdropAlpha > 0.
    applier.apply(makeSnapshot({
      visuals: { chatBackdropAlpha: 0.65 },
    }))
    expect(root.hasAttribute('data-dsw-chat-backdrop')).toBe(false)

    // With bright wallpaper: Plan A and directional scrim coexist simultaneously.
    applier.apply(makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE, isDark: false },
      visuals: {
        scrimMode: 'gradient',
        scrim: 0.25,
        scrimDirection: 'vignette',
        chatBackdropAlpha: 0.65,
      },
    }))
    expect(root.hasAttribute('data-dsw-chat-backdrop')).toBe(true)
    expect(root.style.getPropertyValue('--dsw-theme-scrim-light')).toBe(buildScrimGradient('vignette', 0.25, false))
    expect(root.style.getPropertyValue('--dsw-theme-chat-backdrop-light')).toBe('rgba(255, 255, 255, 0.65)')
    expect(root.style.getPropertyValue('--dsw-theme-chat-backdrop-dark')).toBe('rgba(21, 21, 23, 0.65)')

    // Dark wallpaper flips light-mode chat backdrop to dark base.
    applier.apply(makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE, isDark: true },
      visuals: { chatBackdropAlpha: 0.5 },
    }))
    expect(root.style.getPropertyValue('--dsw-theme-chat-backdrop-light')).toBe('rgba(21, 21, 23, 0.5)')

    // Resetting to undefined retracts the gate and variables.
    applier.apply(undefined)
    expect(root.hasAttribute('data-dsw-chat-backdrop')).toBe(false)
    expect(root.style.getPropertyValue('--dsw-theme-chat-backdrop-light')).toBe('')
  })

  it('projects chat column alignment and custom max-width (even without media) and cleans up on reset', () => {
    const { applier, overrideTokens } = mount()
    const root = document.documentElement
    const css = document.getElementById(STYLE_ID)?.textContent ?? ''

    expect(css).toContain('html[data-dsw-chat-width] #root [class*="_body"]:not([class*="_embeddedBody"])')
    expect(css).toContain('html[data-dsw-chat-align="left"] #root [data-chat-flow]:not([data-step-process-content])')
    expect(css).toContain('html[data-dsw-chat-align="left"] #root div:has(> [data-composer-card])')
    expect(css).toContain('html[data-dsw-chat-align="left"] #root [data-queue-dock]')
    expect(css).toContain('html[data-dsw-chat-align="left"] #root [data-testid="todo-panel"]')
    expect(css).toContain('html[data-dsw-chat-align="right"] #root [data-chat-flow]:not([data-step-process-content])')
    expect(css).toContain('html[data-dsw-chat-align="wide"] #root [data-chat-flow]:not([data-step-process-content])')
    expect(css).toContain('html[data-dsw-chat-align] #root [class*="_widthHandle"]')

    // Default centered + auto width leaves both attributes absent.
    applier.apply(makeSnapshot({ visuals: { chatAlign: 'center', chatMaxWidth: 0 } }))
    expect(root.hasAttribute('data-dsw-chat-align')).toBe(false)
    expect(root.hasAttribute('data-dsw-chat-width')).toBe(false)
    expect(root.style.getPropertyValue('--dsw-theme-chat-width-ratio')).toBe('')
    const tokenCallsAfterInitial = overrideTokens.mock.calls.length

    // Left align + 60% custom width ratio applies even without wallpaper media and does not rebuild host tokens.
    applier.apply(makeSnapshot({ visuals: { chatAlign: 'left', chatMaxWidth: 60 } }))
    expect(root.getAttribute('data-dsw-chat-align')).toBe('left')
    expect(root.hasAttribute('data-dsw-chat-width')).toBe(true)
    expect(root.style.getPropertyValue('--dsw-theme-chat-width-ratio')).toBe('0.6')
    expect(overrideTokens).toHaveBeenCalledTimes(tokenCallsAfterInitial)

    // Wide mode clears custom width gate so the column spans full available width.
    applier.apply(makeSnapshot({ visuals: { chatAlign: 'wide', chatMaxWidth: 60 } }))
    expect(root.getAttribute('data-dsw-chat-align')).toBe('wide')
    expect(root.hasAttribute('data-dsw-chat-width')).toBe(false)
    expect(root.style.getPropertyValue('--dsw-theme-chat-width-ratio')).toBe('')

    // Reset retracts layout attributes and CSS variable.
    applier.apply(undefined)
    expect(root.hasAttribute('data-dsw-chat-align')).toBe(false)
    expect(root.hasAttribute('data-dsw-chat-width')).toBe(false)
    expect(root.style.getPropertyValue('--dsw-theme-chat-width-ratio')).toBe('')
  })

  it('skips redundant ctx.theme.overrideTokens() rebuilds when non-token visuals change', () => {
    const { applier, overrideTokens } = mount()
    applier.apply(makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
      visuals: { scrim: 0.2, chatBackdropAlpha: 0.5 },
    }))
    expect(overrideTokens).toHaveBeenCalledTimes(1)

    // Dragging scrim, scrimPanel, chatBackdropAlpha, backgroundOpacity, or scale does not touch host tokens.
    applier.apply(makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
      visuals: { scrim: 0.8, scrimPanel: 0.9, chatBackdropAlpha: 0.8, backgroundOpacity: 0.5, scale: 1.4 },
    }))
    expect(overrideTokens).toHaveBeenCalledTimes(1)

    // Changing surfaceAlpha alters host tokens and re-publishes once.
    applier.apply(makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
      visuals: { surfaceAlpha: 0.4, scrim: 0.8, chatBackdropAlpha: 0.8 },
    }))
    expect(overrideTokens).toHaveBeenCalledTimes(2)
  })

  it('gates data-dsw-has-bg, narrow degrade, translucency and source-driven ink attributes', () => {
    const { applier } = mount()
    const root = document.documentElement
    const body = document.body

    applier.apply(makeSnapshot())
    expect(root.hasAttribute('data-dsw-has-bg')).toBe(false)
    expect(root.hasAttribute('data-dsw-narrow-degrade')).toBe(true)
    expect(root.hasAttribute('data-dsw-translucent-surface')).toBe(false)
    expect(root.hasAttribute('data-dsw-translucent-modal')).toBe(false)
    expect(body.hasAttribute('data-dsw-translucent-sidebar')).toBe(false)
    expect(body.hasAttribute('data-dsw-translucent-input')).toBe(false)

    const custom = makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
      performance: { narrowDegrade: false },
      visuals: {
        surfaceAlpha: 0.6,
        modalAlpha: 0.5,
        sidebarAlpha: 0.4,
        inputAlpha: 0.5,
        popoverAlpha: 0.7,
        glassBlur: 8,
        light: { ...DEFAULT_VISUAL_SETTINGS.light, accent: '#ff0055', text: '#101010', panel: '#ffffff' },
        dark: { ...DEFAULT_VISUAL_SETTINGS.dark, accent: '#00aaff', text: '#f5f5f5', panel: '#1c1c1e' },
      },
    })
    applier.apply(custom)
    expect(root.hasAttribute('data-dsw-has-bg')).toBe(true)
    expect(root.hasAttribute('data-dsw-narrow-degrade')).toBe(false)
    expect(root.hasAttribute('data-dsw-translucent-surface')).toBe(true)
    expect(root.hasAttribute('data-dsw-translucent-modal')).toBe(true)
    expect(body.hasAttribute('data-dsw-translucent-sidebar')).toBe(true)
    expect(body.hasAttribute('data-dsw-translucent-input')).toBe(true)

    const style = root.style
    expect(style.getPropertyValue('--dsw-theme-fallback-image')).toBe('none')
    expect(style.getPropertyValue('--dsw-theme-bg-image')).toBe(`url("${REMOTE_IMAGE}")`)
    expect(style.getPropertyValue('--dsw-theme-glass-filter')).toBe('blur(8px) saturate(150%)')
    expect(style.getPropertyValue('--dsw-theme-glass-filter-narrow')).toBe('blur(8px) saturate(150%)')
    expect(body.style.getPropertyValue('--dsw-mask-blur')).toBe('blur(8px)')
    expect(body.style.getPropertyValue('--dsw-menu-backdrop-filter')).toBe('blur(8px) saturate(150%)')
    // a11y ink gates are source-driven: accent customization arms accent ink.
    expect(body.hasAttribute('data-dsw-accent-ink-light')).toBe(true)
    expect(body.hasAttribute('data-dsw-accent-ink-dark')).toBe(true)
    expect(style.getPropertyValue('--dsw-theme-accent-ink-light')).toMatch(/^#[0-9a-f]{6}$/)
    // Selection + composer button vars are wired from tokens.ts.
    expect(style.getPropertyValue('--dsw-theme-selection-bg-light')).toMatch(/^#[0-9a-f]{6}$/)
    expect(style.getPropertyValue('--dsw-theme-bubble-selection-bg-light')).toMatch(/^#[0-9a-f]{6}$/)
    expect(style.getPropertyValue('--dsw-theme-composer-primary-fill-light')).toMatch(/^rgba\(\d+, \d+, \d+, 0\.5\)$/)
    expect(style.getPropertyValue('--dsw-theme-primary-fill-ink-light')).toMatch(/^#[0-9a-f]{6}$/)
    // Modal / popover baking stays independent: popover tokens follow popoverAlpha.
    expect(style.getPropertyValue('--dsw-theme-modal-l2-light')).toMatch(/^rgba\(\d+, \d+, \d+, 0\.5\)$/)
    expect(style.getPropertyValue('--dsw-theme-popover-l2-light')).toMatch(/^rgba\(\d+, \d+, \d+, 0\.7\)$/)
    // glassBlur 0 disables every filter variable.
    expect(root.hasAttribute('data-dsw-glass-blur')).toBe(true)
    applier.apply(makeSnapshot({ visuals: { glassBlur: 0 } }))
    expect(root.hasAttribute('data-dsw-glass-blur')).toBe(false)
    expect(root.style.getPropertyValue('--dsw-theme-glass-filter')).toBe('none')
    expect(root.style.getPropertyValue('--dsw-theme-glass-filter-narrow')).toBe('none')
    expect(body.style.getPropertyValue('--dsw-mask-blur')).toBe('none')
    expect(body.style.getPropertyValue('--dsw-menu-backdrop-filter')).toBe('none')
  })

  it('ignores non-layout transitionend events during region scrim tracking', () => {
    const { applier } = mount()
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
    try {
      applier.apply(makeSnapshot({
        media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
        visuals: { scrimMode: 'region', scrimChat: 0.6 },
      }))
      rafSpy.mockClear()

      // Color/opacity hover transitions must not schedule a scrim layout reflow.
      const colorEvent = new Event('transitionend', { bubbles: true }) as TransitionEvent
      Object.defineProperty(colorEvent, 'propertyName', { value: 'color' })
      document.body.dispatchEvent(colorEvent)
      const opacityEvent = new Event('transitionend', { bubbles: true }) as TransitionEvent
      Object.defineProperty(opacityEvent, 'propertyName', { value: 'opacity' })
      document.body.dispatchEvent(opacityEvent)
      expect(rafSpy).not.toHaveBeenCalled()

      // Layout property transitions (e.g. sidebar width) do schedule a refresh.
      const widthEvent = new Event('transitionend', { bubbles: true }) as TransitionEvent
      Object.defineProperty(widthEvent, 'propertyName', { value: 'width' })
      document.body.dispatchEvent(widthEvent)
      expect(rafSpy).toHaveBeenCalledTimes(1)
    } finally {
      rafSpy.mockRestore()
    }
  })

  it('caps the narrow-screen glass blur while keeping the wide filter intact', () => {
    const { applier } = mount()
    applier.apply(makeSnapshot({ visuals: { glassBlur: 16 }, performance: { narrowDegrade: true } }))
    expect(document.documentElement.style.getPropertyValue('--dsw-theme-glass-filter')).toBe('blur(16px) saturate(150%)')
    expect(document.documentElement.style.getPropertyValue('--dsw-theme-glass-filter-narrow')).toBe('blur(8px) saturate(150%)')
    const css = document.getElementById(STYLE_ID)?.textContent ?? ''
    expect(css).toContain('--dsw-theme-narrow-glass-filter: var(--dsw-theme-glass-filter-narrow, none);')
    expect(css).toContain('--dsw-theme-narrow-offset-y: 0%;')
  })

  it('binds color scheme only when light/dark differs and restores the original preference', () => {
    const light = mount('light')
    light.applier.apply(makeSnapshot({ visuals: { colorSchemeBinding: 'dark' } }))
    expect(light.setTheme.mock.calls.map((call) => call[0])).toEqual(['dark'])
    light.applier.apply(makeSnapshot({ visuals: { colorSchemeBinding: 'light' } }))
    expect(light.setTheme.mock.calls.map((call) => call[0])).toEqual(['dark', 'light'])
    light.applier.apply(makeSnapshot({ visuals: { colorSchemeBinding: 'auto' } }))
    expect(light.setTheme.mock.calls.map((call) => call[0])).toEqual(['dark', 'light', 'system'])

    const dark = mount('dark')
    dark.applier.apply(makeSnapshot({ visuals: { colorSchemeBinding: 'dark' } }))
    expect(dark.setTheme).not.toHaveBeenCalled()
    dark.applier.apply(makeSnapshot({ visuals: { colorSchemeBinding: 'light' } }))
    expect(dark.setTheme.mock.calls.map((call) => call[0])).toEqual(['light'])
    dark.applier.apply(makeSnapshot({ visuals: { colorSchemeBinding: 'auto' } }))
    expect(dark.setTheme.mock.calls.map((call) => call[0])).toEqual(['light', 'system'])
  })

  it('dispose restores the original theme preference unless the user changed it afterwards', () => {
    const first = mount('light')
    first.applier.apply(makeSnapshot({ visuals: { colorSchemeBinding: 'dark' } }))
    first.applier.dispose()
    expect(first.setTheme.mock.calls.map((call) => call[0])).toEqual(['dark', 'system'])

    const second = mount('dark')
    second.applier.apply(makeSnapshot({ visuals: { colorSchemeBinding: 'light' } }))
    second.setTheme('dark') // user explicitly chooses another theme while the plugin is active
    second.setTheme.mockClear()
    second.applier.dispose()
    expect(second.setTheme).not.toHaveBeenCalled()
  })

  it('plays and configures the video layer, maps object-fit, and falls back on decode errors', () => {
    const { applier } = mount()
    const onMediaError = vi.fn()
    applier.onMediaError = onMediaError
    applier.apply(makeSnapshot({
      media: { kind: 'video', remoteUrl: REMOTE_VIDEO },
      visuals: { tilingMode: 'stretch', anchor: 'top-left' },
    }))
    const layer = document.getElementById(BG_LAYER_ID)
    const video = layer?.querySelector('video.dct-bg-video') as HTMLVideoElement
    expect(layer?.hasAttribute('data-dct-video')).toBe(true)
    expect(video.getAttribute('src')).toBe(REMOTE_VIDEO)
    expect(video.muted).toBe(true)
    expect(video.loop).toBe(true)
    expect(video.playsInline).toBe(true)
    expect(document.documentElement.style.getPropertyValue('--dsw-theme-video-fit')).toBe('fill')
    expect(document.documentElement.style.getPropertyValue('--dsw-theme-bg-position')).toBe('0% 0%')
    expect(playSpy).toHaveBeenCalled()

    // forceMute=false lets the host performance preference unmute the video.
    applier.apply(makeSnapshot({
      media: { kind: 'video', remoteUrl: REMOTE_VIDEO },
      performance: { forceMute: false },
    }))
    expect(video.muted).toBe(false)

    video.dispatchEvent(new Event('error'))
    expect(onMediaError).toHaveBeenCalledTimes(1)
    expect(onMediaError).toHaveBeenCalledWith(true, 'decode')
    expect(layer?.hasAttribute('data-dct-video')).toBe(false)
    expect(document.documentElement.style.getPropertyValue('--dsw-theme-bg-image')).toBe('none')
    expect(document.documentElement.style.getPropertyValue('--dsw-theme-fallback-image')).toBe('none')

    // Switching away from the failed video retracts the error.
    applier.apply(makeSnapshot({ media: { kind: 'image', remoteUrl: REMOTE_IMAGE } }))
    expect(onMediaError).toHaveBeenLastCalledWith(false)
    expect(layer?.hasAttribute('data-dct-video')).toBe(false)
    expect(document.documentElement.style.getPropertyValue('--dsw-theme-bg-image')).toBe(`url("${REMOTE_IMAGE}")`)

    // Clearing media entirely also retracts the error without a stale video element.
    video.dispatchEvent(new Event('error')) // not a video snapshot: ignored
    expect(onMediaError).toHaveBeenCalledTimes(2)
  })

  it('freezes video to the poster under reducedEffects without playing it', async () => {
    getBlobMock.mockImplementation(async (key) => (key === 'poster-key' ? new Blob(['poster'], { type: 'image/png' }) : null))
    const { applier } = mount()
    applier.apply(makeSnapshot({
      media: { kind: 'video', remoteUrl: REMOTE_VIDEO, posterKey: 'poster-key' },
      performance: { reducedEffects: true },
    }))
    await flush()
    const posterUrl = createObjectUrl.mock.results[0]?.value as string
    expect(posterUrl).toMatch(/^blob:theme-test-/)
    const layer = document.getElementById(BG_LAYER_ID)
    expect(layer?.hasAttribute('data-dct-video')).toBe(false)
    expect(document.documentElement.style.getPropertyValue('--dsw-theme-bg-image')).toBe(`url("${posterUrl}")`)
    expect(playSpy).not.toHaveBeenCalled()
  })

  it('pauses video on blur/hidden and resumes on focus/visible when pauseOnBlur is on', () => {
    const { applier } = mount()
    applier.apply(makeSnapshot({ media: { kind: 'video', remoteUrl: REMOTE_VIDEO } }))
    expect(playSpy).toHaveBeenCalledTimes(1)
    playSpy.mockClear()
    pauseSpy.mockClear()

    window.dispatchEvent(new Event('blur'))
    expect(pauseSpy).toHaveBeenCalledTimes(1)
    expect(playSpy).not.toHaveBeenCalled()

    window.dispatchEvent(new Event('focus'))
    expect(playSpy).toHaveBeenCalledTimes(1)

    playSpy.mockClear()
    pauseSpy.mockClear()
    visibility.hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    expect(pauseSpy).toHaveBeenCalledTimes(1)
    expect(playSpy).not.toHaveBeenCalled()

    visibility.hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    expect(playSpy).toHaveBeenCalledTimes(1)
  })

  it('keeps video playing while blurred when pauseOnBlur is off', () => {
    const { applier } = mount()
    applier.apply(makeSnapshot({
      media: { kind: 'video', remoteUrl: REMOTE_VIDEO },
      performance: { pauseOnBlur: false },
    }))
    pauseSpy.mockClear()
    window.dispatchEvent(new Event('blur'))
    visibility.hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    expect(pauseSpy).not.toHaveBeenCalled()
    visibility.hidden = false
  })

  it('swaps animated images to the static poster while paused and restores the live URL on focus', async () => {
    getBlobMock.mockImplementation(async () => new Blob(['img'], { type: 'image/gif' }))
    const { applier } = mount()
    applier.apply(makeSnapshot({
      media: { kind: 'animated-image', blobKey: 'anim-key', posterKey: 'poster-key' },
    }))
    await flush()
    const [animUrl, posterUrl] = createObjectUrl.mock.results.map((result) => result.value as string)
    expect(animUrl).toBeDefined()
    expect(posterUrl).toBeDefined()
    expect(animUrl).not.toBe(posterUrl)
    const bgImage = () => document.documentElement.style.getPropertyValue('--dsw-theme-bg-image')
    expect(bgImage()).toBe(`url("${animUrl}")`)

    window.dispatchEvent(new Event('blur'))
    expect(bgImage()).toBe(`url("${posterUrl}")`)

    window.dispatchEvent(new Event('focus'))
    expect(bgImage()).toBe(`url("${animUrl}")`)

    visibility.hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    expect(bgImage()).toBe(`url("${posterUrl}")`)
    visibility.hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    expect(bgImage()).toBe(`url("${animUrl}")`)

    // reducedEffects also freezes the animated image to its poster.
    applier.apply(makeSnapshot({
      media: { kind: 'animated-image', blobKey: 'anim-key', posterKey: 'poster-key' },
      performance: { reducedEffects: true },
    }))
    expect(bgImage()).toBe(`url("${posterUrl}")`)
  })

  it('honors prefers-reduced-motion for animated wallpaper and releases its media listener', async () => {
    let onChange: (() => void) | undefined
    const query = {
      matches: true,
      addEventListener: vi.fn((_type: string, listener: () => void) => { onChange = listener }),
      removeEventListener: vi.fn(),
    }
    vi.stubGlobal('matchMedia', vi.fn(() => query))
    getBlobMock.mockImplementation(async () => new Blob(['img'], { type: 'image/gif' }))
    const { applier } = mount()
    applier.apply(makeSnapshot({
      media: { kind: 'animated-image', blobKey: 'anim-key', posterKey: 'poster-key' },
      performance: { pauseOnBlur: false, ignoreSystemReducedMotion: false },
    }))
    await flush()
    const [animUrl, posterUrl] = createObjectUrl.mock.results.map((result) => result.value as string)
    const bgImage = () => document.documentElement.style.getPropertyValue('--dsw-theme-bg-image')
    expect(bgImage()).toBe(`url("${posterUrl}")`)

    query.matches = false
    onChange?.()
    expect(bgImage()).toBe(`url("${animUrl}")`)
    applier.dispose()
    expect(query.removeEventListener).toHaveBeenCalledTimes(1)
  })

  it('pauses video under system reduced motion unless the override is enabled', async () => {
    const query = {
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }
    vi.stubGlobal('matchMedia', vi.fn(() => query))
    getBlobMock.mockImplementation(async (key) => {
      if (key === 'video-key') return new Blob(['video'], { type: 'video/mp4' })
      if (key === 'poster-key') return new Blob(['poster'], { type: 'image/png' })
      return null
    })
    const { applier } = mount()
    const media = { kind: 'video' as const, blobKey: 'video-key', posterKey: 'poster-key' }
    const layer = () => document.getElementById(BG_LAYER_ID)
    const bgImage = () => document.documentElement.style.getPropertyValue('--dsw-theme-bg-image')

    applier.apply(makeSnapshot({ media, performance: { ignoreSystemReducedMotion: false } }))
    await flush()
    expect(playSpy).not.toHaveBeenCalled()
    expect(layer()?.hasAttribute('data-dct-video')).toBe(true)
    expect(bgImage()).not.toBe('none')
    expect(bgImage()).not.toBe('')

    // Enabling the override starts playback without reloading the media.
    applier.apply(makeSnapshot({ media, performance: { ignoreSystemReducedMotion: true } }))
    expect(playSpy).toHaveBeenCalled()
    expect(bgImage()).toBe('none')

    // Turning the override off freezes the video back to its poster.
    playSpy.mockClear()
    pauseSpy.mockClear()
    applier.apply(makeSnapshot({ media, performance: { ignoreSystemReducedMotion: false } }))
    expect(pauseSpy).toHaveBeenCalled()
    expect(playSpy).not.toHaveBeenCalled()
    expect(bgImage()).not.toBe('none')
  })

  it('ignores system reduced motion by default for dynamic wallpapers', async () => {
    const query = {
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }
    vi.stubGlobal('matchMedia', vi.fn(() => query))
    getBlobMock.mockImplementation(async () => new Blob(['img'], { type: 'image/gif' }))
    const { applier } = mount()
    applier.apply(makeSnapshot({
      media: { kind: 'animated-image', blobKey: 'anim-key', posterKey: 'poster-key' },
      performance: { pauseOnBlur: false },
    }))
    await flush()
    const [animUrl, posterUrl] = createObjectUrl.mock.results.map((result) => result.value as string)
    const bgImage = () => document.documentElement.style.getPropertyValue('--dsw-theme-bg-image')
    expect(DEFAULT_PERFORMANCE_CONFIG.ignoreSystemReducedMotion).toBe(true)
    expect(bgImage()).toBe(`url("${animUrl}")`)
    expect(bgImage()).not.toBe(`url("${posterUrl}")`)
  })

  it('ignores system reduced motion for animated images when overridden, but reducedEffects still wins', async () => {
    let onChange: (() => void) | undefined
    const query = {
      matches: true,
      addEventListener: vi.fn((_type: string, listener: () => void) => { onChange = listener }),
      removeEventListener: vi.fn(),
    }
    vi.stubGlobal('matchMedia', vi.fn(() => query))
    getBlobMock.mockImplementation(async () => new Blob(['img'], { type: 'image/gif' }))
    const { applier } = mount()
    const media = { kind: 'animated-image' as const, blobKey: 'anim-key', posterKey: 'poster-key' }
    const bgImage = () => document.documentElement.style.getPropertyValue('--dsw-theme-bg-image')

    applier.apply(makeSnapshot({
      media,
      performance: { pauseOnBlur: false, ignoreSystemReducedMotion: true },
    }))
    await flush()
    const [animUrl, posterUrl] = createObjectUrl.mock.results.map((result) => result.value as string)
    expect(bgImage()).toBe(`url("${animUrl}")`)

    // System preference changes no longer freeze the wallpaper while overridden.
    query.matches = false
    onChange?.()
    expect(bgImage()).toBe(`url("${animUrl}")`)
    query.matches = true
    onChange?.()
    expect(bgImage()).toBe(`url("${animUrl}")`)

    // The plugin's own Reduced Effects switch always wins.
    applier.apply(makeSnapshot({
      media,
      performance: { pauseOnBlur: false, ignoreSystemReducedMotion: true, reducedEffects: true },
    }))
    expect(bgImage()).toBe(`url("${posterUrl}")`)
  })

  it('shows the blur backdrop only for contain-blur, preferring the pre-rendered blob over the CSS fallback', async () => {
    getBlobMock.mockImplementation(async (key) => {
      if (key === 'main-key') return new Blob(['main'], { type: 'image/png' })
      if (key === 'blur-key') return new Blob(['blur'], { type: 'image/png' })
      return null
    })
    const { applier } = mount()
    const blurEl = () => document.querySelector('img.dct-bg-blur-backdrop') as HTMLImageElement

    // Other tiling modes keep the backdrop hidden and empty.
    applier.apply(makeSnapshot({ visuals: { tilingMode: 'cover' }, media: { kind: 'image', remoteUrl: REMOTE_IMAGE } }))
    expect(blurEl().getAttribute('data-dct-blur')).toBe('none')
    expect(blurEl().hasAttribute('src')).toBe(false)

    // contain-blur without a blur cache falls back to the CSS-blurred image.
    applier.apply(makeSnapshot({ visuals: { tilingMode: 'contain-blur' }, media: { kind: 'image', remoteUrl: REMOTE_IMAGE } }))
    expect(blurEl().getAttribute('data-dct-blur')).toBe('css')
    expect(blurEl().getAttribute('src')).toBe(REMOTE_IMAGE)

    // Pre-rendered blur blob: object-fit cover img, no CSS filter fallback mode.
    applier.apply(makeSnapshot({
      visuals: { tilingMode: 'contain-blur' },
      media: { kind: 'image', blobKey: 'main-key', blurCacheKey: 'blur-key' },
    }))
    await flush()
    const urls = createObjectUrl.mock.results.map((result) => result.value as string)
    expect(urls).toHaveLength(2)
    expect(blurEl().getAttribute('data-dct-blur')).toBe('pre')
    expect(blurEl().getAttribute('src')).toBe(urls[1])
    expect(document.documentElement.style.getPropertyValue('--dsw-theme-bg-size')).toBe('contain')
    const css = document.getElementById(STYLE_ID)?.textContent ?? ''
    expect(css).toContain('#dsw-theme-bg[data-dct-tiling="contain-blur"] .dct-bg-blur-backdrop[data-dct-blur="pre"]')
    expect(css).toMatch(/\.dct-bg-blur-backdrop \{[^}]*object-fit: cover;/)
    expect(css).toMatch(/\.dct-bg-blur-backdrop\[data-dct-blur="css"\] \{[^}]*filter: blur\(40px\);/)

    // Switching tiling mode clears the backdrop again.
    applier.apply(makeSnapshot({
      visuals: { tilingMode: 'tile' },
      media: { kind: 'image', blobKey: 'main-key', blurCacheKey: 'blur-key' },
    }))
    expect(blurEl().getAttribute('data-dct-blur')).toBe('none')
    expect(blurEl().hasAttribute('src')).toBe(false)
  })

  it('writes fallbackGradient and base colors onto the fallback layer variables', () => {
    const { applier } = mount()
    const gradient = 'linear-gradient(135deg, #123456, #abcdef)'
    applier.apply(makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE, fallbackGradient: gradient },
      visuals: {
        light: { ...DEFAULT_VISUAL_SETTINGS.light, background: '#f4f4f0' },
        dark: { ...DEFAULT_VISUAL_SETTINGS.dark, background: '#0a0a0c' },
      },
    }))
    const style = document.documentElement.style
    expect(style.getPropertyValue('--dsw-theme-fallback-image')).toBe(gradient)
    expect(style.getPropertyValue('--dsw-theme-bg-base-light')).toBe('#f4f4f0')
    expect(style.getPropertyValue('--dsw-theme-bg-base-dark')).toBe('#0a0a0c')
    const css = document.getElementById(STYLE_ID)?.textContent ?? ''
    expect(css).toContain('background-image: var(--dsw-theme-fallback-image, none);')
    expect(css).toContain('background-color: var(--dsw-theme-bg-base-light, #ffffff);')
    expect(css).toContain('background-color: var(--dsw-theme-bg-base-dark, #151517);')
  })

  it('dispose() removes stylesheet, layer, overrides, listeners, attributes and every owned CSS variable', async () => {
    getBlobMock.mockImplementation(async (key) => (key === 'poster-key' ? new Blob(['poster']) : null))
    const { applier, overrideTokens, removeOverrides } = mount()
    applier.apply(makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE, posterKey: 'poster-key', blurCacheKey: 'blur-key' },
      visuals: {
        tilingMode: 'contain-blur',
        surfaceAlpha: 0.5,
        sidebarAlpha: 0.5,
        inputAlpha: 0.5,
        modalAlpha: 0.5,
        popoverAlpha: 0.5,
        backgroundBlur: 8,
        glassBlur: 6,
        light: { ...DEFAULT_VISUAL_SETTINGS.light, accent: '#3366ff', text: '#101010', panel: '#ffffff' },
        dark: { ...DEFAULT_VISUAL_SETTINGS.dark, accent: '#3366ff', text: '#f5f5f5', panel: '#1c1c1e' },
      },
    }))
    await flush()
    const root = document.documentElement
    const body = document.body

    // Preconditions: everything is mounted and the token override layer is live.
    expect(overrideTokens).toHaveBeenCalledTimes(1)
    expect(root.hasAttribute('data-dsw-has-bg')).toBe(true)
    expect(root.hasAttribute('data-dsw-narrow-degrade')).toBe(true)
    expect(root.hasAttribute('data-dsw-translucent-surface')).toBe(true)
    expect(root.hasAttribute('data-dsw-translucent-modal')).toBe(true)
    expect(body.hasAttribute('data-dsw-translucent-sidebar')).toBe(true)
    expect(body.hasAttribute('data-dsw-translucent-input')).toBe(true)
    expect(root.style.getPropertyValue('--dsw-theme-bg-size')).toBe('contain')
    expect(body.style.getPropertyValue('--dsw-mask-blur')).toBe('blur(6px)')
    expect(body.style.getPropertyValue('--dsw-menu-backdrop-filter')).toBe('blur(6px) saturate(150%)')
    expect(document.getElementById(STYLE_ID)).not.toBeNull()
    expect(document.getElementById(BG_LAYER_ID)).not.toBeNull()
    // Simulate an in-progress slider drag owned by the studio UI.
    body.setAttribute('data-dsw-sliding', '')

    applier.dispose()

    expect(removeOverrides).toHaveBeenCalledTimes(1)
    expect(document.getElementById(STYLE_ID)).toBeNull()
    expect(document.getElementById(BG_LAYER_ID)).toBeNull()
    // The drag marker belongs to the studio UI, not to the applier.
    expect(body.hasAttribute('data-dsw-sliding')).toBe(true)
    body.removeAttribute('data-dsw-sliding')
    for (const el of [root, body]) {
      expect([...el.attributes].filter((attr) => attr.name.startsWith('data-dsw-'))).toEqual([])
      const remaining: string[] = []
      for (let i = 0; i < el.style.length; i += 1) {
        const name = el.style.item(i)
        if (
          name.startsWith('--dsw-theme-')
          || name === '--dsw-mask-blur'
          || name === '--dsw-menu-backdrop-filter'
        ) {
          remaining.push(name)
        }
      }
      expect(remaining).toEqual([])
    }

    // Media listeners are gone: blur/focus/visibility no longer touch the detached video.
    playSpy.mockClear()
    pauseSpy.mockClear()
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(playSpy).not.toHaveBeenCalled()
    expect(pauseSpy).not.toHaveBeenCalled()
  })

  it('dispose restores pre-existing host values and leaves third-party changes alone', () => {
    const root = document.documentElement
    const body = document.body
    root.setAttribute('data-dsw-has-bg', 'host-original')
    root.style.setProperty('--dsw-theme-bg-size', 'host-size')
    body.style.setProperty('--dsw-mask-blur', 'host-mask')
    const first = mount()
    first.applier.apply(makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
      visuals: { glassBlur: 6, surfaceAlpha: 0.5, sidebarAlpha: 0.5 },
    }))
    expect(root.style.getPropertyValue('--dsw-theme-bg-size')).not.toBe('host-size')
    first.applier.dispose()
    expect(root.getAttribute('data-dsw-has-bg')).toBe('host-original')
    expect(root.style.getPropertyValue('--dsw-theme-bg-size')).toBe('host-size')
    expect(body.style.getPropertyValue('--dsw-mask-blur')).toBe('host-mask')

    const second = mount()
    second.applier.apply(makeSnapshot({ visuals: { glassBlur: 4, surfaceAlpha: 0.5 } }))
    body.style.setProperty('--dsw-mask-blur', 'third-party-mask')
    second.applier.dispose()
    expect(body.style.getPropertyValue('--dsw-mask-blur')).toBe('third-party-mask')
  })

  it('apply(undefined) resets the projected state while keeping the sheet and layer mounted', () => {
    const { applier, overrideTokens, removeOverrides } = mount()
    applier.apply(makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
      visuals: { inputAlpha: 0.5, surfaceAlpha: 0.5, modalAlpha: 0.5 },
    }))
    expect(overrideTokens).toHaveBeenCalledTimes(1)
    expect(document.documentElement.hasAttribute('data-dsw-has-bg')).toBe(true)

    applier.apply(undefined)
    expect(removeOverrides).toHaveBeenCalledTimes(1)
    expect(document.documentElement.hasAttribute('data-dsw-has-bg')).toBe(false)
    expect(document.documentElement.hasAttribute('data-dsw-translucent-surface')).toBe(false)
    expect(document.body.hasAttribute('data-dsw-translucent-input')).toBe(false)
    expect(document.documentElement.style.getPropertyValue('--dsw-theme-bg-size')).toBe('')
    expect(document.body.style.getPropertyValue('--dsw-mask-blur')).toBe('')
    expect(document.getElementById(STYLE_ID)).not.toBeNull()
    expect(document.getElementById(BG_LAYER_ID)).not.toBeNull()
  })

  it('ignores blob resolutions that arrive after dispose and revokes every created ObjectURL', async () => {
    let resolveBlob: ((blob: Blob | null) => void) | undefined
    getBlobMock.mockImplementation(() => new Promise<Blob | null>((resolve) => {
      resolveBlob = resolve
    }))
    const { applier } = mount()
    applier.apply(makeSnapshot({ media: { kind: 'image', blobKey: 'late-key' } }))
    applier.dispose()
    resolveBlob?.(new Blob(['late']))
    await flush()
    expect(createObjectUrl).not.toHaveBeenCalled()
    expect(document.getElementById(BG_LAYER_ID)).toBeNull()

    // Same flow without dispose: the created URL is revoked when the key changes.
    getBlobMock.mockImplementation(async () => new Blob(['live']))
    const second = mount()
    second.applier.apply(makeSnapshot({ media: { kind: 'image', blobKey: 'live-key' } }))
    await flush()
    expect(createObjectUrl).toHaveBeenCalledTimes(1)
    const created = createObjectUrl.mock.results[0]?.value as string
    expect(document.documentElement.style.getPropertyValue('--dsw-theme-bg-image')).toBe(`url("${created}")`)

    second.applier.apply(makeSnapshot({ media: { kind: 'image', remoteUrl: REMOTE_IMAGE } }))
    expect(revokeObjectUrl).toHaveBeenCalledWith(created)

    second.applier.dispose()
    const liveUrls = createObjectUrl.mock.results.map((result) => result.value as string)
    for (const url of liveUrls) expect(revokeObjectUrl).toHaveBeenCalledWith(url)
  })

  it('refreshes cached derived colors when media accent changes or after reset', () => {
    const { applier } = mount()
    const root = document.documentElement
    const palettes = {
      light: { ...STOCK_VISUAL_SETTINGS.light, accent: '' },
      dark: { ...STOCK_VISUAL_SETTINGS.dark, accent: '' },
    }
    const first = makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE, dominantAccent: '#ff0000' },
      visuals: palettes,
    })
    applier.apply(first)
    const firstSelection = root.style.getPropertyValue('--dsw-theme-selection-bg-light')
    expect(firstSelection).toMatch(/^#[0-9a-f]{6}$/)

    applier.apply(makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE, dominantAccent: '#0000ff' },
      visuals: palettes,
    }))
    const secondSelection = root.style.getPropertyValue('--dsw-theme-selection-bg-light')
    expect(secondSelection).toMatch(/^#[0-9a-f]{6}$/)
    expect(secondSelection).not.toBe(firstSelection)

    applier.apply(undefined)
    expect(root.style.getPropertyValue('--dsw-theme-selection-bg-light')).toBe('')
    applier.apply(first)
    expect(root.style.getPropertyValue('--dsw-theme-selection-bg-light')).toBe(firstSelection)
  })

  it('refreshes cached bubble ink when the chat scrim changes', () => {
    const { applier } = mount()
    const root = document.documentElement
    const visuals = {
      ...STOCK_VISUAL_SETTINGS,
      surfaceAlpha: 0.2,
      light: { ...STOCK_VISUAL_SETTINGS.light, background: '#ffffff', panel: '#ffffff' },
      dark: { ...STOCK_VISUAL_SETTINGS.dark },
    }
    const applyScrim = (scrim: number) => applier.apply(makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE, isDark: true, dominantAccent: '#888888' },
      visuals: { ...visuals, scrimMode: 'gradient', scrim, chatBackdropAlpha: 0 },
    }))

    applyScrim(0)
    const firstInk = root.style.getPropertyValue('--dsw-theme-bubble-ink-light')
    expect(firstInk).toMatch(/^#[0-9a-f]{6}$/)

    applyScrim(1)
    const secondInk = root.style.getPropertyValue('--dsw-theme-bubble-ink-light')
    expect(secondInk).toMatch(/^#[0-9a-f]{6}$/)
    expect(secondInk).not.toBe(firstInk)
  })

  it('does not re-clear already hidden scrim blocks on repeated non-region applies', () => {
    const { applier } = mount()
    applier.apply(makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
      visuals: { scrimMode: 'gradient', scrim: 0.4 },
    }))
    const removeProperty = vi.spyOn(CSSStyleDeclaration.prototype, 'removeProperty')
    try {
      applier.apply(makeSnapshot({
        media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
        visuals: { scrimMode: 'gradient', scrim: 0.5 },
      }))
      expect(removeProperty).not.toHaveBeenCalled()
    } finally {
      removeProperty.mockRestore()
    }
  })

  it('reuses measured region geometry when only scrim strength changes', () => {
    const { applier } = mount()
    applier.apply(makeSnapshot({
      media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
      visuals: { scrimMode: 'region', scrimChat: 0.4 },
    }))
    const rectRead = vi.spyOn(Element.prototype, 'getBoundingClientRect')
    const query = vi.spyOn(Document.prototype, 'querySelector')
    try {
      applier.apply(makeSnapshot({
        media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
        visuals: { scrimMode: 'region', scrimChat: 0.8 },
      }))
      expect(rectRead).not.toHaveBeenCalled()
      expect(query).not.toHaveBeenCalled()
    } finally {
      rectRead.mockRestore()
      query.mockRestore()
    }
  })

  it.skipIf(!applierBenchmarkEnabled())(
    'reports opt-in jsdom slider-like apply latency and DOM counts',
    () => {
      const options = readApplierBenchmarkOptions()
      const iterations = options.iterations
      const results: ReturnType<typeof runApplierBenchmark> = []
      const snapshotsFor = (patchVisuals: (t: number) => Partial<VisualSettings>) =>
        Array.from({ length: iterations }, (_, index) => {
          const t = iterations === 1 ? 0.5 : index / (iterations - 1)
          return makeSnapshot({
            media: { kind: 'image', remoteUrl: REMOTE_IMAGE },
            visuals: { ...DEFAULT_VISUAL_SETTINGS, ...patchVisuals(t) },
          })
        })
      const run = (
        name: string,
        snapshots: readonly ResolvedThemeSnapshot[],
        before?: () => () => void,
      ): void => {
        const cleanup = before?.()
        const { applier, overrideTokens } = mount()
        try {
          results.push(...runApplierBenchmark([{
            name,
            apply: (frame) => applier.apply(snapshots[frame % snapshots.length]),
            hostOverrideCalls: () => overrideTokens.mock.calls.length,
          }], options))
        } finally {
          applier.dispose()
          cleanup?.()
        }
      }

      run('gradient-scrim-wallpaper', snapshotsFor((t) => ({
        scrimMode: 'gradient',
        scrimDirection: 'left',
        scrim: 0.05 + 0.9 * t,
      })))
      run('region-scrim-wallpaper', snapshotsFor((t) => ({
        scrimMode: 'region',
        scrimChat: 0.1 + 0.8 * t,
      })), () => {
        const host = document.createElement('div')
        host.id = 'root'
        const sidebar = document.createElement('aside')
        sidebar.className = '_sidebarCol_bench'
        const centerCol = document.createElement('div')
        centerCol.className = '_centerCol_bench'
        const header = document.createElement('header')
        header.setAttribute('data-window-drag', '')
        const scroller = document.createElement('div')
        scroller.style.overflowY = 'auto'
        const chat = document.createElement('div')
        chat.setAttribute('data-chat-flow', '')
        scroller.append(chat)
        centerCol.append(header, scroller)
        const rightbar = document.createElement('aside')
        rightbar.setAttribute('data-sidebar-right-panel', 'push')
        rightbar.setAttribute('data-sidebar-right-open', '')
        host.append(sidebar, centerCol, rightbar)
        const rectOf = (left: number, top: number, width: number, height: number): DOMRect =>
          ({
            left, top, width, height,
            right: left + width, bottom: top + height, x: left, y: top,
            toJSON: () => ({}),
          }) as DOMRect
        const rects = new Map<Element, DOMRect>([
          [sidebar, rectOf(0, 0, 240, 768)],
          [centerCol, rectOf(240, 0, 544, 768)],
          [header, rectOf(240, 0, 544, 48)],
          [scroller, rectOf(240, 48, 544, 720)],
          [chat, rectOf(280, 48, 464, 720)],
          [rightbar, rectOf(784, 0, 240, 768)],
        ])
        const originalGetRect = Element.prototype.getBoundingClientRect
        Element.prototype.getBoundingClientRect = function getBenchRect(this: Element): DOMRect {
          return rects.get(this) ?? originalGetRect.call(this)
        }
        document.body.append(host)
        return () => {
          host.remove()
          Element.prototype.getBoundingClientRect = originalGetRect
        }
      })
      run('glass-blur-wallpaper', snapshotsFor((t) => ({ glassBlur: 0.5 + 15.5 * t })))
      run('surface-alpha-wallpaper', snapshotsFor((t) => ({ surfaceAlpha: 0.25 + 0.7 * t })))

      console.log(`[applier-benchmark] ${JSON.stringify({ options, results })}`)
    },
    60_000,
  )
})

// ── Rotation pickers ────────────────────────────────────────────────────────

function profile(id: string, inRotation: boolean): ThemeProfile {
  return {
    id,
    name: id,
    createdAt: 0,
    updatedAt: 0,
    favorite: false,
    inRotation,
    media: { ...EMPTY_MEDIA },
    overrides: {},
  }
}

function workspace(options: {
  profiles?: ThemeProfile[]
  activeProfileId?: string | null
  rotation?: Partial<RotationConfig>
} = {}): ThemeWorkspaceState {
  return {
    version: WORKSPACE_VERSION,
    activeProfileId: options.activeProfileId ?? null,
    globalDefaults: DEFAULT_VISUAL_SETTINGS,
    profiles: options.profiles ?? [],
    rotation: { ...DEFAULT_ROTATION_CONFIG, ...options.rotation },
    performance: { ...DEFAULT_PERFORMANCE_CONFIG },
  }
}

describe('pickNextProfileId', () => {
  const pool = [profile('a', true), profile('b', false), profile('c', true), profile('d', true)]

  it('returns null when the rotation pool is empty', () => {
    expect(pickNextProfileId([], null, 'sequential')).toBeNull()
    expect(pickNextProfileId([profile('a', false), profile('b', false)], 'a', 'random')).toBeNull()
  })

  it('returns the only eligible profile even when it is already active', () => {
    const single = [profile('a', true), profile('b', false)]
    expect(pickNextProfileId(single, null, 'sequential')).toBe('a')
    expect(pickNextProfileId(single, 'a', 'sequential')).toBe('a')
    expect(pickNextProfileId(single, 'a', 'random')).toBe('a')
    expect(pickNextProfileId(single, 'b', 'random')).toBe('a')
  })

  it('sequential: picks the next eligible profile in library order and wraps around', () => {
    expect(pickNextProfileId(pool, 'a', 'sequential')).toBe('c')
    expect(pickNextProfileId(pool, 'c', 'sequential')).toBe('d')
    expect(pickNextProfileId(pool, 'd', 'sequential')).toBe('a')
    expect(pickNextProfileId([profile('a', true), profile('b', true), profile('c', true)], 'c', 'sequential')).toBe('a')
  })

  it('sequential: starts at the first eligible profile when current is null or outside the pool', () => {
    expect(pickNextProfileId(pool, null, 'sequential')).toBe('a')
    expect(pickNextProfileId(pool, 'b', 'sequential')).toBe('a')
    expect(pickNextProfileId(pool, 'unknown', 'sequential')).toBe('a')
  })

  it('random: chooses uniformly among eligible profiles excluding the current one', () => {
    // Candidates after excluding 'c' are [a, d].
    expect(pickNextProfileId(pool, 'c', 'random', () => 0)).toBe('a')
    expect(pickNextProfileId(pool, 'c', 'random', () => 0.49)).toBe('a')
    expect(pickNextProfileId(pool, 'c', 'random', () => 0.5)).toBe('d')
    expect(pickNextProfileId(pool, 'c', 'random', () => 0.999999)).toBe('d')
    // Out-of-range rng values are clamped instead of producing undefined.
    expect(pickNextProfileId(pool, 'c', 'random', () => 1)).toBe('d')
    expect(pickNextProfileId(pool, 'c', 'random', () => -1)).toBe('a')
  })

  it('random: never repeats the active profile while another eligible profile exists', () => {
    const three = [profile('a', true), profile('b', true), profile('c', true)]
    for (const current of ['a', 'b', 'c']) {
      for (const roll of [0, 0.1, 0.34, 0.5, 0.67, 0.9, 0.999]) {
        const next = pickNextProfileId(three, current, 'random', () => roll)
        expect(next).not.toBe(current)
        expect(next).not.toBeNull()
      }
    }
    // Current not in the pool: every eligible profile is a candidate.
    expect(pickNextProfileId(pool, 'b', 'random', () => 0)).toBe('a')
    expect(pickNextProfileId(pool, null, 'random', () => 0.5)).toBe('c')
  })
})

describe('pickPrevProfileId', () => {
  const pool = [profile('a', true), profile('b', false), profile('c', true), profile('d', true)]

  it('returns null for an empty pool and the sole profile for a single eligible entry', () => {
    expect(pickPrevProfileId([], 'a')).toBeNull()
    expect(pickPrevProfileId([profile('a', false)], null)).toBeNull()
    expect(pickPrevProfileId([profile('a', true), profile('b', false)], 'a')).toBe('a')
    expect(pickPrevProfileId([profile('a', true)], null)).toBe('a')
  })

  it('walks eligible profiles backwards and wraps around', () => {
    expect(pickPrevProfileId(pool, 'a')).toBe('d')
    expect(pickPrevProfileId(pool, 'c')).toBe('a')
    expect(pickPrevProfileId(pool, 'd')).toBe('c')
  })

  it('starts at the last eligible profile when current is null or outside the pool', () => {
    expect(pickPrevProfileId(pool, null)).toBe('d')
    expect(pickPrevProfileId(pool, 'b')).toBe('d')
    expect(pickPrevProfileId(pool, 'unknown')).toBe('d')
  })
})

// ── RotationScheduler ───────────────────────────────────────────────────────

describe('RotationScheduler', () => {
  const START = new Date('2026-01-01T00:00:00.000Z').getTime()

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function pool() {
    return [profile('a', true), profile('b', true), profile('c', true), profile('off', false)]
  }

  it('fires after intervalMinutes from lastSwitchedAt and reports the next sequential id', () => {
    const onRotate = vi.fn()
    const scheduler = new RotationScheduler(onRotate)
    const state = workspace({
      profiles: pool(),
      activeProfileId: 'a',
      rotation: { enabled: true, intervalMinutes: 10, order: 'sequential', lastSwitchedAt: START },
    })
    scheduler.sync(state)

    vi.advanceTimersByTime(10 * 60_000 - 1)
    expect(onRotate).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onRotate).toHaveBeenCalledTimes(1)
    expect(onRotate).toHaveBeenCalledWith('b')
    scheduler.dispose()
  })

  it('subtracts elapsed time since the last switch when scheduling', () => {
    const onRotate = vi.fn()
    const scheduler = new RotationScheduler(onRotate)
    const state = workspace({
      profiles: pool(),
      activeProfileId: 'b',
      rotation: { enabled: true, intervalMinutes: 10, order: 'sequential', lastSwitchedAt: START - 4 * 60_000 },
    })
    scheduler.sync(state)

    vi.advanceTimersByTime(6 * 60_000 - 1)
    expect(onRotate).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onRotate).toHaveBeenCalledWith('c')
    scheduler.dispose()
  })

  it('treats lastSwitchedAt=0 as a full interval and clamps overdue timers to MIN_RESCHEDULE_MS', () => {
    const fresh = vi.fn()
    const freshScheduler = new RotationScheduler(fresh)
    freshScheduler.sync(workspace({
      profiles: pool(),
      activeProfileId: 'a',
      rotation: { enabled: true, intervalMinutes: 5, order: 'sequential', lastSwitchedAt: 0 },
    }))
    vi.advanceTimersByTime(5 * 60_000 - 1)
    expect(fresh).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fresh).toHaveBeenCalledWith('b')
    freshScheduler.dispose()

    const overdue = vi.fn()
    const overdueScheduler = new RotationScheduler(overdue)
    overdueScheduler.sync(workspace({
      profiles: pool(),
      activeProfileId: 'a',
      rotation: { enabled: true, intervalMinutes: 10, order: 'sequential', lastSwitchedAt: START - 3 * 60 * 60_000 },
    }))
    vi.advanceTimersByTime(MIN_RESCHEDULE_MS - 1)
    expect(overdue).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(overdue).toHaveBeenCalledWith('b')
    overdueScheduler.dispose()
  })

  it('reschedules after firing even when the callback does not re-arm it', () => {
    const onRotate = vi.fn()
    const scheduler = new RotationScheduler(onRotate)
    scheduler.sync(workspace({
      profiles: pool(),
      activeProfileId: 'a',
      rotation: { enabled: true, intervalMinutes: 2, order: 'sequential', lastSwitchedAt: START },
    }))
    vi.advanceTimersByTime(2 * 60_000)
    expect(onRotate).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(2 * 60_000)
    expect(onRotate).toHaveBeenCalledTimes(2)
    scheduler.dispose()
  })

  it('cycles through the pool when the caller commits each switch and calls sync again', () => {
    const state = workspace({
      profiles: pool(),
      activeProfileId: 'a',
      rotation: { enabled: true, intervalMinutes: 1, order: 'sequential', lastSwitchedAt: START },
    })
    const seen: string[] = []
    const scheduler = new RotationScheduler((nextId) => {
      seen.push(nextId)
      state.activeProfileId = nextId
      state.rotation.lastSwitchedAt = Date.now()
      scheduler.sync(state)
    })
    scheduler.sync(state)

    vi.advanceTimersByTime(60_000)
    expect(seen).toEqual(['b'])
    vi.advanceTimersByTime(60_000)
    expect(seen).toEqual(['b', 'c'])
    vi.advanceTimersByTime(60_000)
    expect(seen).toEqual(['b', 'c', 'a'])
    // Ineligible profiles are never selected.
    expect(seen).not.toContain('off')
    scheduler.dispose()
  })

  it('does not arm a timer when rotation is disabled or fewer than two profiles are eligible', () => {
    const onRotate = vi.fn()
    const scheduler = new RotationScheduler(onRotate)

    scheduler.sync(workspace({
      profiles: pool(),
      activeProfileId: 'a',
      rotation: { enabled: false, intervalMinutes: 1, order: 'sequential', lastSwitchedAt: START },
    }))
    vi.advanceTimersByTime(24 * 60 * 60_000)
    expect(onRotate).not.toHaveBeenCalled()

    // Only one eligible profile, which is not even the active one.
    scheduler.sync(workspace({
      profiles: [profile('a', true), profile('b', false)],
      activeProfileId: 'b',
      rotation: { enabled: true, intervalMinutes: 1, order: 'sequential', lastSwitchedAt: START },
    }))
    vi.advanceTimersByTime(24 * 60 * 60_000)
    expect(onRotate).not.toHaveBeenCalled()
    expect(scheduler.rotateNow(workspace({
      profiles: [profile('a', true), profile('b', false)],
      activeProfileId: 'b',
      rotation: { enabled: true, intervalMinutes: 1, order: 'sequential', lastSwitchedAt: START },
    }))).toBe('a')
  })

  it('sync clears a previously armed timer when rotation is disabled', () => {
    const onRotate = vi.fn()
    const scheduler = new RotationScheduler(onRotate)
    const enabled = workspace({
      profiles: pool(),
      activeProfileId: 'a',
      rotation: { enabled: true, intervalMinutes: 1, order: 'sequential', lastSwitchedAt: START },
    })
    scheduler.sync(enabled)
    vi.advanceTimersByTime(30_000)
    scheduler.sync({ ...enabled, rotation: { ...enabled.rotation, enabled: false } })
    vi.advanceTimersByTime(10 * 60_000)
    expect(onRotate).not.toHaveBeenCalled()
  })

  it('sync resets the countdown when called again before the timer fires', () => {
    const onRotate = vi.fn()
    const scheduler = new RotationScheduler(onRotate)
    const state = workspace({
      profiles: pool(),
      activeProfileId: 'a',
      rotation: { enabled: true, intervalMinutes: 5, order: 'sequential', lastSwitchedAt: START },
    })
    scheduler.sync(state)
    vi.advanceTimersByTime(4 * 60_000)
    // Re-sync with a fresh lastSwitchedAt restarts the full interval.
    scheduler.sync({
      ...state,
      rotation: { ...state.rotation, lastSwitchedAt: Date.now() },
    })
    vi.advanceTimersByTime(4 * 60_000)
    expect(onRotate).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60_000)
    expect(onRotate).toHaveBeenCalledWith('b')
    scheduler.dispose()
  })

  it('does not postpone an armed timer when sync is called again with an identical state', () => {
    const onRotate = vi.fn()
    const scheduler = new RotationScheduler(onRotate)
    const state = workspace({
      profiles: pool(),
      activeProfileId: 'a',
      rotation: { enabled: true, intervalMinutes: 10, order: 'sequential', lastSwitchedAt: START - (10 * 60_000 - 6_000) },
    })
    // Six seconds remain before the deadline.
    scheduler.sync(state)
    vi.advanceTimersByTime(2_000)
    // The fallback lease renews every five seconds; an identical sync used to
    // clamp the remaining four seconds up to MIN_RESCHEDULE_MS and push the switch out.
    scheduler.sync(state)
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(4_000)
    expect(onRotate).toHaveBeenCalledTimes(1)
    expect(onRotate).toHaveBeenCalledWith('b')
    scheduler.dispose()
  })

  it('rotateNow computes next/prev ids without invoking the callback or mutating state', () => {
    const onRotate = vi.fn()
    const scheduler = new RotationScheduler(onRotate)
    const state = workspace({
      profiles: pool(),
      activeProfileId: 'a',
      rotation: { enabled: true, intervalMinutes: 5, order: 'sequential', lastSwitchedAt: START },
    })
    expect(scheduler.rotateNow(state)).toBe('b')
    expect(scheduler.rotateNow(state, 'next')).toBe('b')
    expect(scheduler.rotateNow(state, 'prev')).toBe('c')
    expect(state.activeProfileId).toBe('a')
    expect(state.rotation.lastSwitchedAt).toBe(START)
    expect(onRotate).not.toHaveBeenCalled()

    const randomState = workspace({
      profiles: pool(),
      activeProfileId: 'a',
      rotation: { enabled: true, intervalMinutes: 5, order: 'random', lastSwitchedAt: START },
    })
    const pick = scheduler.rotateNow(randomState)
    expect(pick).not.toBe('a')
    expect(['b', 'c']).toContain(pick)

    expect(scheduler.rotateNow(workspace({ profiles: [profile('x', false)] }))).toBeNull()
    expect(scheduler.rotateNow(workspace({ profiles: [profile('x', false)] }), 'prev')).toBeNull()
    // rotateNow also works while periodic rotation is disabled.
    expect(scheduler.rotateNow({ ...state, rotation: { ...state.rotation, enabled: false } }, 'prev')).toBe('c')
    expect(onRotate).not.toHaveBeenCalled()
  })

  it('dispose clears the pending timer so nothing fires afterwards', () => {
    const onRotate = vi.fn()
    const scheduler = new RotationScheduler(onRotate)
    scheduler.sync(workspace({
      profiles: pool(),
      activeProfileId: 'a',
      rotation: { enabled: true, intervalMinutes: 1, order: 'sequential', lastSwitchedAt: START },
    }))
    scheduler.dispose()
    vi.advanceTimersByTime(24 * 60 * 60_000)
    expect(onRotate).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('uses the random order from config for scheduled picks and never repeats the active theme', () => {
    const onRotate = vi.fn()
    const scheduler = new RotationScheduler(onRotate)
    const state = workspace({
      profiles: pool(),
      activeProfileId: 'a',
      rotation: { enabled: true, intervalMinutes: 1, order: 'random' as RotationOrder, lastSwitchedAt: START },
    })
    scheduler.sync(state)
    vi.advanceTimersByTime(60_000)
    expect(onRotate).toHaveBeenCalledTimes(1)
    expect(onRotate.mock.calls[0]?.[0]).not.toBe('a')
    expect(onRotate.mock.calls[0]?.[0]).not.toBe('off')
    scheduler.dispose()
  })
})
