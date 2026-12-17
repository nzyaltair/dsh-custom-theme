import { describe, expect, it } from 'vitest'
import {
  BUILTIN_WALLPAPER_IDS,
  BUILTIN_WALLPAPER_KEYS,
  BUILTIN_WALLPAPER_PROFILE_IDS,
  CODE_ALPHA_FLOOR_VALUE,
  DEFAULT_MODE_PALETTE,
  DEFAULT_SCRIM_RANGE,
  DEFAULT_VISUAL_SETTINGS,
  DEFAULT_WALLPAPER_BLOB_KEY,
  DEFAULT_WALLPAPER_MEDIA,
  DEFAULT_WALLPAPER_NAME,
  DEFAULT_WALLPAPER_PROFILE_ID,
  DEFAULT_WORKSPACE_STATE,
  EMPTY_MEDIA,
  STOCK_VISUAL_SETTINGS,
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
    expect(imported.profiles).toHaveLength(1)
    expect(imported.profiles[0]!.media.remoteUrl).toBe('https://example.com/sunset.jpg')
    expect(imported.profiles[0]!.overrides.scrimDirection).toBe('vignette')

    expect(() => parseWorkspaceBundle('{invalid')).toThrow()
    expect(() => parseWorkspaceBundle('{"format":"other"}')).toThrow()
  })

  it('ships curated initial global defaults distinct from neutral stock settings', () => {
    expect(DEFAULT_VISUAL_SETTINGS.scrim).toBe(0.75)
    expect(DEFAULT_VISUAL_SETTINGS.scrimDirection).toBe('uniform')
    expect(DEFAULT_VISUAL_SETTINGS.scrimRange).toBe(DEFAULT_SCRIM_RANGE)
    expect(DEFAULT_VISUAL_SETTINGS.surfaceAlpha).toBe(0.75)
    expect(DEFAULT_VISUAL_SETTINGS.sidebarAlpha).toBe(0.25)
    expect(DEFAULT_VISUAL_SETTINGS.colorSchemeBinding).toBe('dark')
    expect(DEFAULT_VISUAL_SETTINGS.light.preset).toBe('wisteria')
    expect(DEFAULT_VISUAL_SETTINGS.light.accent).toBe('#6d28d9')
    expect(DEFAULT_VISUAL_SETTINGS.dark.preset).toBe('aurora')
    expect(DEFAULT_VISUAL_SETTINGS.dark.accent).toBe('#2dd4bf')

    expect(STOCK_VISUAL_SETTINGS.scrim).toBe(0)
    expect(STOCK_VISUAL_SETTINGS.surfaceAlpha).toBe(1)
    expect(STOCK_VISUAL_SETTINGS.sidebarAlpha).toBe(1)
    expect(STOCK_VISUAL_SETTINGS.colorSchemeBinding).toBe('auto')
    expect(STOCK_VISUAL_SETTINGS.light).toEqual(DEFAULT_MODE_PALETTE)
    expect(STOCK_VISUAL_SETTINGS.dark).toEqual(DEFAULT_MODE_PALETTE)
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
