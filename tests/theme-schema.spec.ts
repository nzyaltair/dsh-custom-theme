import { describe, expect, it } from 'vitest'
import {
  BUILTIN_WALLPAPER_IDS,
  BUILTIN_WALLPAPER_KEYS,
  BUILTIN_WALLPAPER_PROFILE_IDS,
  CODE_ALPHA_FLOOR_VALUE,
  DEFAULT_CHAT_BACKDROP_ALPHA,
  DEFAULT_MODE_PALETTE,
  DEFAULT_SCRIM_RANGE,
  DEFAULT_SCRIM_REGION_ALPHA,
  DEFAULT_VISUAL_SETTINGS,
  DEFAULT_WALLPAPER_BLOB_KEY,
  DEFAULT_WALLPAPER_MEDIA,
  DEFAULT_WALLPAPER_NAME,
  DEFAULT_WALLPAPER_PROFILE_ID,
  DEFAULT_WORKSPACE_STATE,
  EMPTY_MEDIA,
  SCRIM_RANGE_MAX,
  SCRIM_RANGE_MIN,
  STOCK_VISUAL_SETTINGS,
  WORKSPACE_VERSION,
  clearModeRoleOverride,
  clearScalarOverride,
  collectProfileBlobKeys,
  collectWorkspaceBlobKeys,
  countProfileOverrides,
  createBuiltinDefaultProfile,
  createBuiltinStarterProfiles,
  exportWorkspaceBundle,
  isModeRoleOverridden,
  isScalarOverridden,
  mergeVisualSettings,
  normalizeHex,
  parseWorkspaceBundle,
  promoteProfileToGlobal,
  resolveActiveSnapshot,
  sanitizeMedia,
  sanitizePerformanceConfig,
  sanitizeWorkspaceState,
  type ThemeProfile,
  type ThemeWorkspaceState,
} from '../src/theme-schema.ts'

function makeProfile(overrides: Partial<ThemeProfile> = {}): ThemeProfile {
  return {
    id: 'p-1',
    name: 'Starry Night',
    createdAt: 1000,
    updatedAt: 1000,
    favorite: false,
    inRotation: true,
    media: { ...EMPTY_MEDIA, kind: 'image', blobKey: 'blob-1', thumbKey: 'thumb-1' },
    overrides: {},
    ...overrides,
  }
}

describe('theme-schema', () => {
  it('normalizes 3-digit and 6-digit hex colors and rejects invalid values', () => {
    expect(normalizeHex('#ABC')).toBe('#aabbcc')
    expect(normalizeHex('  #4176E6 ')).toBe('#4176e6')
    expect(normalizeHex('not-a-color')).toBe('')
    expect(normalizeHex(123)).toBe('')
  })

  it('protects unsupported workspace versions and sanitizes CSS-bearing media fields', () => {
    expect(() => sanitizeWorkspaceState({ version: WORKSPACE_VERSION + 1 })).toThrow(/Unsupported workspace version/i)
    const media = sanitizeMedia({
      kind: 'image',
      remoteUrl: 'javascript:alert(1)',
      fallbackGradient: 'url(https://attacker.invalid/track)',
    })
    expect(media.remoteUrl).toBe('')
    expect(media.fallbackGradient).toBe('')
  })

  it('rejects future bundle versions instead of silently importing defaults', () => {
    const bundle = JSON.parse(exportWorkspaceBundle({
      ...DEFAULT_WORKSPACE_STATE,
      profiles: createBuiltinStarterProfiles(),
    })) as Record<string, unknown>
    bundle.version = WORKSPACE_VERSION + 1
    expect(() => parseWorkspaceBundle(JSON.stringify(bundle))).toThrow(/Unsupported workspace version/i)
  })

  it('sanitizes corrupt and out-of-range workspace payloads cleanly', () => {
    const clean = sanitizeWorkspaceState({
      activeProfileId: 'missing-id',
      globalDefaults: {
        tilingMode: 'invalid-mode',
        scale: 99,
        offsetX: -120,
        backgroundBlur: 80,
        glassBlur: -5,
        scrimDirection: 'bogus',
        scrimRange: 5,
        light: { accent: '#FFF', panel: 'bad' },
      },
      profiles: [
        { id: '', name: 'ignored' },
        {
          id: 'p-1',
          name: 'Valid',
          favorite: true,
          inRotation: true,
          overrides: { tilingMode: 'contain-blur', scale: 0.1, offsetY: 999 },
        },
        { id: 'p-1', name: 'Duplicate id ignored' },
      ],
      rotation: { enabled: true, intervalMinutes: 0, order: 'random' },
      performance: { reducedEffects: true, forceMute: false },
    })

    expect(clean.activeProfileId).toBeNull()
    expect(clean.globalDefaults.tilingMode).toBe('cover')
    expect(clean.globalDefaults.scale).toBe(2.5)
    expect(clean.globalDefaults.offsetX).toBe(-50)
    expect(clean.globalDefaults.backgroundBlur).toBe(30)
    expect(clean.globalDefaults.glassBlur).toBe(0)
    expect(clean.globalDefaults.scrimDirection).toBe('uniform')
    expect(clean.globalDefaults.scrimRange).toBe(1)
    expect(clean.globalDefaults.light.accent).toBe('#ffffff')
    expect(clean.globalDefaults.light.panel).toBe('')
    expect(clean.profiles).toHaveLength(1)
    expect(clean.profiles[0]!.overrides.tilingMode).toBe('contain-blur')
    expect(clean.profiles[0]!.overrides.scale).toBe(0.5)
    expect(clean.profiles[0]!.overrides.offsetY).toBe(50)
    expect(clean.rotation.intervalMinutes).toBe(1)
    expect(clean.rotation.order).toBe('random')
    expect(clean.performance.reducedEffects).toBe(true)
    expect(clean.performance.forceMute).toBe(false)
    expect(clean.performance.ignoreSystemReducedMotion).toBe(true)
  })

  it('defaults ignoreSystemReducedMotion to true and preserves an explicit false', () => {
    expect(DEFAULT_WORKSPACE_STATE.performance.ignoreSystemReducedMotion).toBe(true)
    expect(sanitizePerformanceConfig(undefined).ignoreSystemReducedMotion).toBe(true)
    expect(sanitizePerformanceConfig({ ignoreSystemReducedMotion: 'yes' }).ignoreSystemReducedMotion).toBe(true)
    expect(sanitizePerformanceConfig({ ignoreSystemReducedMotion: false }).ignoreSystemReducedMotion).toBe(false)
    expect(sanitizePerformanceConfig({ ignoreSystemReducedMotion: true }).ignoreSystemReducedMotion).toBe(true)

    const legacy = sanitizeWorkspaceState({
      version: WORKSPACE_VERSION,
      performance: { reducedEffects: false, pauseOnBlur: true, forceMute: true },
    })
    expect(legacy.performance.ignoreSystemReducedMotion).toBe(true)

    const legacyBundle = parseWorkspaceBundle(JSON.stringify({
      format: 'dsh-custom-theme-bundle',
      version: WORKSPACE_VERSION,
      profiles: [],
      performance: { pauseOnBlur: true },
    }))
    expect(legacyBundle.performance?.ignoreSystemReducedMotion).toBe(true)
  })

  it('tracks, merges, clears, and promotes per-profile overrides accurately', () => {
    const profile = makeProfile({
      overrides: {
        tilingMode: 'contain-blur',
        scrim: 0.35,
        dark: { accent: '#6366f1', preset: 'custom' },
      },
    })

    expect(isScalarOverridden(profile, 'tilingMode')).toBe(true)
    expect(isScalarOverridden(profile, 'anchor')).toBe(false)
    expect(isModeRoleOverridden(profile, 'dark', 'accent')).toBe(true)
    expect(isModeRoleOverridden(profile, 'light', 'accent')).toBe(false)
    expect(countProfileOverrides(profile)).toBe(3)

    const merged = mergeVisualSettings(DEFAULT_VISUAL_SETTINGS, profile.overrides)
    expect(merged.tilingMode).toBe('contain-blur')
    expect(merged.scrim).toBe(0.35)
    expect(merged.dark.accent).toBe('#6366f1')
    expect(merged.anchor).toBe('center')

    const afterClearScalar = clearScalarOverride(profile.overrides, 'scrim')
    expect(afterClearScalar.scrim).toBeUndefined()
    const afterClearRole = clearModeRoleOverride(afterClearScalar, 'dark', 'accent')
    expect(afterClearRole.dark).toBeUndefined()

    const promoted = promoteProfileToGlobal(DEFAULT_VISUAL_SETTINGS, profile)
    expect(promoted.globalDefaults.tilingMode).toBe('contain-blur')
    expect(promoted.globalDefaults.scrim).toBe(0.35)
    expect(promoted.globalDefaults.dark.accent).toBe('#6366f1')
    expect(promoted.profile.overrides).toEqual({})
  })

  it('applies reducedEffects and codeAlphaFloor in resolveActiveSnapshot', () => {
    const profile = makeProfile({
      overrides: {
        surfaceAlpha: 0.2,
        codeAlpha: 0.15,
        backgroundBlur: 18,
        glassBlur: 14,
      },
    })
    const state: ThemeWorkspaceState = {
      ...DEFAULT_WORKSPACE_STATE,
      activeProfileId: profile.id,
      profiles: [profile],
      performance: {
        ...DEFAULT_WORKSPACE_STATE.performance,
        reducedEffects: true,
        codeAlphaFloor: true,
      },
    }

    const resolved = resolveActiveSnapshot(state)
    expect(resolved.hasMedia).toBe(true)
    expect(resolved.visuals.backgroundBlur).toBe(0)
    expect(resolved.visuals.glassBlur).toBe(0)
    expect(resolved.visuals.codeAlpha).toBe(CODE_ALPHA_FLOOR_VALUE)
  })

  it('collects profile and workspace blob keys for orphan cleanup', () => {
    const p1 = makeProfile({
      media: {
        ...EMPTY_MEDIA,
        kind: 'animated-image',
        blobKey: 'b1',
        blurCacheKey: 'blur1',
        posterKey: 'post1',
        thumbKey: 'th1',
      },
    })
    expect(collectProfileBlobKeys(p1)).toEqual(['b1', 'blur1', 'post1', 'th1'])
    const keys = collectWorkspaceBlobKeys({
      ...DEFAULT_WORKSPACE_STATE,
      profiles: [p1],
    })
    expect([...keys].sort()).toEqual(['b1', 'blur1', 'post1', 'th1'])
  })

  it('round-trips workspace configuration bundles cleanly', () => {
    const state: ThemeWorkspaceState = {
      ...DEFAULT_WORKSPACE_STATE,
      globalDefaults: {
        ...DEFAULT_VISUAL_SETTINGS,
        tilingMode: 'tile',
        scrimDirection: 'left',
        light: { ...DEFAULT_MODE_PALETTE, accent: '#3b82f6', preset: 'custom' },
        dark: { ...DEFAULT_MODE_PALETTE },
      },
      rotation: { enabled: true, intervalMinutes: 15, order: 'random', lastSwitchedAt: 0 },
      performance: { ...DEFAULT_WORKSPACE_STATE.performance, ignoreSystemReducedMotion: true },
      profiles: [
        makeProfile({
          id: 'p-remote',
          name: 'Remote Sunset',
          favorite: true,
          media: { ...EMPTY_MEDIA, kind: 'image', remoteUrl: 'https://example.com/sunset.jpg' },
          overrides: { scrim: 0.4, scrimDirection: 'vignette' },
        }),
      ],
    }

    const json = exportWorkspaceBundle(state)
    const imported = parseWorkspaceBundle(json)
    expect(imported.globalDefaults.tilingMode).toBe('tile')
    expect(imported.globalDefaults.scrimDirection).toBe('left')
    expect(imported.globalDefaults.light.accent).toBe('#3b82f6')
    expect(imported.rotation?.intervalMinutes).toBe(15)
    expect(imported.performance?.ignoreSystemReducedMotion).toBe(true)
    expect(imported.profiles).toHaveLength(1)
    expect(imported.profiles[0]!.media.remoteUrl).toBe('https://example.com/sunset.jpg')
    expect(imported.profiles[0]!.overrides.scrimDirection).toBe('vignette')

    expect(() => parseWorkspaceBundle('{invalid')).toThrow()
    expect(() => parseWorkspaceBundle('{"format":"other"}')).toThrow()
  })

  it('drops non-http(s) remote media URLs during bundle import and state sanitization', () => {
    const bundle = JSON.stringify({
      format: 'dsh-custom-theme-bundle',
      version: 1,
      profiles: [
        { id: 'bad-js', name: 'Bad JS', remoteUrl: 'javascript:alert(1)', kind: 'image' },
        { id: 'bad-data', name: 'Bad data', remoteUrl: 'data:text/html,<script>alert(1)</script>', kind: 'image' },
        { id: 'good', name: 'Good', remoteUrl: ' https://example.com/a.png ', kind: 'image' },
      ],
    })
    const imported = parseWorkspaceBundle(bundle)
    expect(imported.profiles[0]!.media).toMatchObject({ remoteUrl: '', kind: 'none' })
    expect(imported.profiles[1]!.media).toMatchObject({ remoteUrl: '', kind: 'none' })
    expect(imported.profiles[2]!.media).toMatchObject({ remoteUrl: 'https://example.com/a.png', kind: 'image' })

    const state = sanitizeWorkspaceState({
      ...DEFAULT_WORKSPACE_STATE,
      profiles: [
        { ...makeProfile(), media: { ...EMPTY_MEDIA, kind: 'image', remoteUrl: 'file:///C:/wallpaper.png' } },
      ],
    })
    expect(state.profiles[0]!.media.remoteUrl).toBe('')
  })

  it('ships curated initial global defaults distinct from neutral stock settings', () => {
    expect(DEFAULT_VISUAL_SETTINGS.scrim).toBe(0.72)
    expect(DEFAULT_VISUAL_SETTINGS.scrimMode).toBe('gradient')
    expect(DEFAULT_VISUAL_SETTINGS.scrimDirection).toBe('uniform')
    expect(DEFAULT_VISUAL_SETTINGS.scrimRange).toBe(DEFAULT_SCRIM_RANGE)
    expect(DEFAULT_VISUAL_SETTINGS.scrimChat).toBe(DEFAULT_SCRIM_REGION_ALPHA)
    expect(DEFAULT_VISUAL_SETTINGS.scrimPanel).toBe(DEFAULT_SCRIM_REGION_ALPHA)
    expect(DEFAULT_VISUAL_SETTINGS.scrimSidebar).toBe(0.45)
    expect(DEFAULT_VISUAL_SETTINGS.scrimRightbar).toBe(DEFAULT_SCRIM_REGION_ALPHA)
    expect(DEFAULT_VISUAL_SETTINGS.scrimComposer).toBe(DEFAULT_SCRIM_REGION_ALPHA)
    expect(DEFAULT_VISUAL_SETTINGS.scrimHeader).toBe(0.45)
    expect(DEFAULT_VISUAL_SETTINGS.chatBackdropAlpha).toBe(DEFAULT_CHAT_BACKDROP_ALPHA)
    expect(DEFAULT_VISUAL_SETTINGS.chatAlign).toBe('left')
    expect(DEFAULT_VISUAL_SETTINGS.chatMaxWidth).toBe(80)
    expect(DEFAULT_VISUAL_SETTINGS.surfaceAlpha).toBe(0.5)
    expect(DEFAULT_VISUAL_SETTINGS.sidebarAlpha).toBe(0.38)
    expect(DEFAULT_VISUAL_SETTINGS.modalAlpha).toBe(0.75)
    expect(DEFAULT_VISUAL_SETTINGS.emphasisAlpha).toBe(0.2)
    expect(DEFAULT_VISUAL_SETTINGS.colorSchemeBinding).toBe('dark')
    expect(DEFAULT_VISUAL_SETTINGS.light.preset).toBe('default')
    expect(DEFAULT_VISUAL_SETTINGS.light.accent).toBe('')
    expect(DEFAULT_VISUAL_SETTINGS.dark.preset).toBe('default')
    expect(DEFAULT_VISUAL_SETTINGS.dark.text).toBe('')

    expect(STOCK_VISUAL_SETTINGS.scrim).toBe(0)
    expect(STOCK_VISUAL_SETTINGS.scrimMode).toBe('gradient')
    expect(STOCK_VISUAL_SETTINGS.chatBackdropAlpha).toBe(0)
    expect(STOCK_VISUAL_SETTINGS.chatAlign).toBe('center')
    expect(STOCK_VISUAL_SETTINGS.chatMaxWidth).toBe(0)
    expect(STOCK_VISUAL_SETTINGS.surfaceAlpha).toBe(1)
    expect(STOCK_VISUAL_SETTINGS.sidebarAlpha).toBe(1)
    expect(STOCK_VISUAL_SETTINGS.colorSchemeBinding).toBe('auto')
    expect(STOCK_VISUAL_SETTINGS.light).toEqual(DEFAULT_MODE_PALETTE)
    expect(STOCK_VISUAL_SETTINGS.dark).toEqual(DEFAULT_MODE_PALETTE)
  })

  it('sanitizes coexisting readability modes, clamps alphas, and avoids double-darkening legacy v1 scrim configs', () => {
    // Legacy v1 saved workspace with scrim > 0 and no chatBackdropAlpha/textShadow keeps those new layers at 0.
    const legacy = sanitizeWorkspaceState({
      globalDefaults: { scrim: 0.75, scrimDirection: 'left', scrimRange: 0.8 },
      profiles: [
        {
          id: 'p-region',
          overrides: {
            scrimMode: 'region',
            scrimChat: 1.4,
            scrimPanel: 0.8,
            scrimSidebar: -0.2,
            scrimComposer: 0.45,
            scrimHeader: 0.25,
            chatBackdropAlpha: 0.5,
          },
        },
        {
          id: 'p-alias',
          overrides: { scrimMode: 'custom', scrimPanel: 5, chatBackdropAlpha: -1 },
        },
      ],
    })
    expect(legacy.globalDefaults.scrimMode).toBe('gradient')
    expect(legacy.globalDefaults.scrim).toBe(0.75)
    expect(legacy.globalDefaults.scrimDirection).toBe('left')
    expect(legacy.globalDefaults.scrimRange).toBe(0.8)
    expect(legacy.globalDefaults.chatBackdropAlpha).toBe(0)

    expect(legacy.profiles[0]!.overrides.scrimMode).toBe('region')
    expect(legacy.profiles[0]!.overrides.scrimChat).toBe(1)
    expect(legacy.profiles[0]!.overrides.scrimPanel).toBe(0.8)
    expect(legacy.profiles[0]!.overrides.scrimSidebar).toBe(0)
    expect(legacy.profiles[0]!.overrides.scrimComposer).toBe(0.45)
    expect(legacy.profiles[0]!.overrides.scrimHeader).toBe(0.25)
    expect(legacy.profiles[0]!.overrides.chatBackdropAlpha).toBe(0.5)
    expect(legacy.profiles[1]!.overrides.scrimMode).toBe('region')
    expect(legacy.profiles[1]!.overrides.scrimPanel).toBe(1)
    expect(legacy.profiles[1]!.overrides.chatBackdropAlpha).toBe(0)

    // Explicit coexistence: scrim > 0 combined with explicit chatBackdropAlpha preserves both.
    const combined = sanitizeWorkspaceState({
      globalDefaults: { scrim: 0.3, chatBackdropAlpha: 0.65, scrimMode: 'full' },
    })
    expect(combined.globalDefaults.scrimMode).toBe('gradient')
    expect(combined.globalDefaults.scrim).toBe(0.3)
    expect(combined.globalDefaults.chatBackdropAlpha).toBe(0.65)

    // Merge, promote, and JSON round-trip retain all readability fields.
    const merged = mergeVisualSettings(combined.globalDefaults, legacy.profiles[0]!.overrides)
    expect(merged.scrimMode).toBe('region')
    expect(merged.scrimChat).toBe(1)
    expect(merged.scrimPanel).toBe(0.8)
    expect(merged.chatBackdropAlpha).toBe(0.5)
    const exported = parseWorkspaceBundle(exportWorkspaceBundle(legacy))
    expect(exported.profiles[0]!.overrides.scrimMode).toBe('region')
    expect(exported.profiles[0]!.overrides.scrimPanel).toBe(0.8)
    expect(exported.profiles[0]!.overrides.chatBackdropAlpha).toBe(0.5)

    // Chat alignment & max-width sanitization, clamping, override merging, and bundle round-trip.
    const aligned = sanitizeWorkspaceState({
      globalDefaults: { chatAlign: 'left', chatMaxWidth: 10 },
      profiles: [
        { id: 'p-right', overrides: { chatAlign: 'right', chatMaxWidth: 160 } },
        { id: 'p-auto', overrides: { chatAlign: 'invalid-align', chatMaxWidth: -50 } },
      ],
    })
    expect(aligned.globalDefaults.chatAlign).toBe('left')
    expect(aligned.globalDefaults.chatMaxWidth).toBe(35)
    expect(aligned.profiles[0]!.overrides.chatAlign).toBe('right')
    expect(aligned.profiles[0]!.overrides.chatMaxWidth).toBe(100)
    expect(aligned.profiles[1]!.overrides.chatAlign).toBeUndefined()
    expect(aligned.profiles[1]!.overrides.chatMaxWidth).toBe(0)
    const mergedAlign = mergeVisualSettings(aligned.globalDefaults, aligned.profiles[0]!.overrides)
    expect(mergedAlign.chatAlign).toBe('right')
    expect(mergedAlign.chatMaxWidth).toBe(100)
    const roundTripped = parseWorkspaceBundle(exportWorkspaceBundle(aligned))
    expect(roundTripped.globalDefaults.chatAlign).toBe('left')
    expect(roundTripped.globalDefaults.chatMaxWidth).toBe(35)
    expect(roundTripped.profiles[0]!.overrides.chatAlign).toBe('right')
    expect(roundTripped.profiles[0]!.overrides.chatMaxWidth).toBe(100)
  })

  it('allows scrimRange down to 0 and clamps it to 0–1 for defaults and overrides', () => {
    expect(SCRIM_RANGE_MIN).toBe(0)
    expect(SCRIM_RANGE_MAX).toBe(1)
    const clean = sanitizeWorkspaceState({
      globalDefaults: { scrimRange: -0.4 },
      profiles: [
        { id: 'p-zero', overrides: { scrimRange: 0, scrimDirection: 'left' } },
        { id: 'p-negative', overrides: { scrimRange: -2 } },
        { id: 'p-over', overrides: { scrimRange: 9 } },
      ],
    })
    expect(clean.globalDefaults.scrimRange).toBe(0)
    expect(clean.profiles[0]!.overrides.scrimRange).toBe(0)
    expect(clean.profiles[1]!.overrides.scrimRange).toBe(0)
    expect(clean.profiles[2]!.overrides.scrimRange).toBe(1)
  })

  it('creates a valid built-in default wallpaper profile with stable keys', () => {
    const profile = createBuiltinDefaultProfile('Custom Name')
    expect(profile.id).toBe(DEFAULT_WALLPAPER_PROFILE_ID)
    expect(profile.name).toBe('Custom Name')
    expect(profile.media).toEqual(DEFAULT_WALLPAPER_MEDIA)
    expect(profile.media.kind).toBe('image')
    expect(profile.media.blobKey).toBe(DEFAULT_WALLPAPER_BLOB_KEY)
    expect(profile.media.remoteUrl).toBe('')
    expect(collectProfileBlobKeys(profile)).toEqual([DEFAULT_WALLPAPER_BLOB_KEY])

    const fallbackName = createBuiltinDefaultProfile('   ')
    expect(fallbackName.name).toBe(DEFAULT_WALLPAPER_NAME)

    const starters = createBuiltinStarterProfiles()
    expect(starters).toHaveLength(BUILTIN_WALLPAPER_IDS.length)
    expect(starters.map((p) => p.id)).toEqual(BUILTIN_WALLPAPER_IDS.map((id) => BUILTIN_WALLPAPER_PROFILE_IDS[id]))
    expect(starters.map((p) => p.media.blobKey)).toEqual(BUILTIN_WALLPAPER_IDS.map((id) => BUILTIN_WALLPAPER_KEYS[id]))
    expect(starters.every((p) => p.inRotation)).toBe(true)
  })
})
