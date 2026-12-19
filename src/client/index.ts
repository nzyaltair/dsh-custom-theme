/**
 * Browser client entry for `dsh-custom-theme`.
 *
 * Responsibilities:
 *  - register the `customTheme` dictionaries and bind the translator;
 *  - own the authoritative workspace state (persisted to localStorage while
 *    binary media lives in IndexedDB);
 *  - drive `ThemeApplier` (token overrides + background layer) and
 *    `RotationScheduler` from one serialisable snapshot;
 *  - expose the complete action surface to `ThemeStudioPage`;
 *  - register the left-rail `sidebar.panellist` entry, dedicated `main` page,
 *    floating `shell.overlay` Live Tuner, and conversation header utility
 *    button — nothing is ever written into `settings.general.item`.
 */
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import {
  DEFAULT_MODE_PALETTE,
  EMPTY_MEDIA,
  STOCK_VISUAL_SETTINGS,
  THEME_COLOR_ROLES,
  clearModeRoleOverride,
  clearScalarOverride,
  collectProfileBlobKeys,
  collectWorkspaceBlobKeys,
  createProfileId,
  exportWorkspaceBundle,
  mergeVisualSettings,
  normalizeHex,
  parseWorkspaceBundle,
  promoteProfileToGlobal,
  resolveActiveSnapshot,
  sanitizePerformanceConfig,
  sanitizeRotationConfig,
  sanitizeVisualOverrides,
  sanitizeVisualSettings,
  sanitizeWorkspaceState,
  type ModePalette,
  type PerformanceConfig,
  type RotationConfig,
  type ScalarVisualKey,
  type ThemeColorRole,
  type ThemeMode,
  type ThemeProfile,
  type ThemeWorkspaceState,
  type VisualOverrides,
  type VisualSettings,
} from '../theme-schema.ts'
import { ThemeApplier } from './applier.ts'
import { derivePaletteFromAccent } from './color.ts'
import { en, zh, type ThemeLocaleKey } from './locales.ts'
import { deleteBlobs, pruneUnusedBlobs } from './media-db.ts'
import {
  ensureBlurCacheForMedia,
  importLocalMediaFile,
  importRemoteMediaUrl,
  type PreparedMediaResult,
} from './media-pipeline.ts'
import { RotationScheduler } from './rotation.ts'
import {
  createDefaultWorkspace,
  createThemeStudioStore,
  type ThemeEditingTarget,
  type ThemeImportProgress,
  type ThemeStudioActions,
  type ThemeStudioStoreActions,
} from './store.ts'
import { ThemeHeaderTunerButton, ThemeHeroTunerFrame } from './ThemeHeaderTunerButton.tsx'
import { ThemeLiveTuner } from './ThemeLiveTuner.tsx'
import { ThemeSidebarIcon } from './ThemeSidebarIcon.tsx'
import { ThemeStudioPage } from './ThemeStudioPage.tsx'
import { DARK_PRESETS, LIGHT_PRESETS } from './tokens.ts'

export const PANEL_ID = 'dsh-custom-theme'
export const LOCALE_NS = 'customTheme'
export const STORAGE_KEY = 'dsh-custom-theme.workspace'
export const inject = ['slots', 'locale', 'theme'] as const

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    customTheme: ThemeLocaleKey
  }
}

function createStockVisualSettings(): VisualSettings {
  return {
    ...STOCK_VISUAL_SETTINGS,
    light: { ...STOCK_VISUAL_SETTINGS.light },
    dark: { ...STOCK_VISUAL_SETTINGS.dark },
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  return typeof error === 'string' && error !== '' ? error : 'Unknown error'
}

function readHex(value: string): string | undefined {
  if (typeof value !== 'string') return undefined
  const raw = value.trim()
  if (raw === '') return ''
  const normalized = normalizeHex(raw)
  return normalized === '' ? undefined : normalized
}

/** Apply a single role to a full palette and keep `preset` in sync. */
function withModeRole(palette: ModePalette, role: ThemeColorRole, hex: string): ModePalette {
  const next: ModePalette = { ...palette, [role]: hex }
  const hasColor = THEME_COLOR_ROLES.some((item) => next[item] !== '')
  next.preset = hasColor ? 'custom' : ''
  return next
}

/** Apply a single role to a sparse per-profile palette override. */
function withPartialModeRole(
  current: Partial<ModePalette> | undefined,
  role: ThemeColorRole,
  hex: string,
): Partial<ModePalette> {
  const next: Partial<ModePalette> = { ...(current ?? {}), [role]: hex }
  const hasColor = THEME_COLOR_ROLES.some((item) => (next[item] ?? '') !== '')
  next.preset = hasColor ? 'custom' : ''
  return next
}

function isEditableElement(element: Element | null): boolean {
  if (element === null) return false
  const tag = element.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (typeof HTMLElement !== 'undefined' && element instanceof HTMLElement && element.isContentEditable) return true
  const attr = element.getAttribute('contenteditable')
  return attr !== null && attr !== 'false'
}

/**
 * Client plugin body: dictionaries, workspace ownership, applier/scheduler
 * lifecycle, cross-tab sync, keyboard rotation shortcut, and slot registration.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(LOCALE_NS, { en, zh }), 'dsh-custom-theme: dictionaries')
  const t = ctx.locale.bind(LOCALE_NS)
  const store = createThemeStudioStore()

  let state = loadWorkspace()
  let editingTarget: ThemeEditingTarget = 'global'
  let mediaError = false
  let statusMessage: string | null = null
  let importProgress: ThemeImportProgress | null = null
  let liveTunerOpen = false
  const boundStores = new Set<ThemeStudioStoreActions>()
  const liveTunerListeners = new Set<() => void>()
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  let persistDirty = false
  let applier: ThemeApplier | null = null
  let scheduler: RotationScheduler | null = null
  let active = true
  let importing = false
  const pendingBlur = new Set<string>()

  // Clean up orphaned blobs left behind by a crashed/aborted import.
  void pruneUnusedBlobs(collectWorkspaceBlobKeys(state)).catch((error) => {
    void error
  })

  function loadWorkspace(): ThemeWorkspaceState {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY)
      if (raw !== null && raw !== '') return sanitizeWorkspaceState(JSON.parse(raw))
    } catch (error) {
      void error
    }
    return createDefaultWorkspace(builtinStarterNames())
  }

  function builtinStarterNames() {
    return {
      deepseek: t('library.builtinDefaultName'),
      chatgpt: t('library.builtinChatgptName'),
      claude: t('library.builtinClaudeName'),
      gemini: t('library.builtinGeminiName'),
    }
  }

  function findProfile(profileId: string): ThemeProfile | undefined {
    return state.profiles.find((profile) => profile.id === profileId)
  }

  function syncStore(): void {
    for (const target of boundStores) {
      target.hydrate({
        workspace: state,
        editingTarget,
        mediaError,
        statusMessage,
        importProgress,
        liveTunerOpen,
      })
    }
  }

  function setLiveTunerOpen(nextOpen: boolean): void {
    if (liveTunerOpen === nextOpen) return
    liveTunerOpen = nextOpen
    for (const target of boundStores) target.setLiveTunerOpen(nextOpen)
    for (const listener of liveTunerListeners) listener()
  }

  function openLiveTuner(returnToChat = false): void {
    setLiveTunerOpen(true)
    if (returnToChat) {
      const rawCtx = ctx as {
        get?: (name: string) => unknown
        layout?: { selectPanel?: (id: string | null) => void }
      }
      const hostLayout =
        (rawCtx.get?.('layout') as { selectPanel?: (id: string | null) => void } | undefined) ?? rawCtx.layout
      hostLayout?.selectPanel?.(null)
    }
  }

  function closeLiveTuner(): void {
    setLiveTunerOpen(false)
  }

  function toggleLiveTuner(): void {
    setLiveTunerOpen(!liveTunerOpen)
  }

  function subscribeLiveTunerOpen(listener: () => void): () => void {
    liveTunerListeners.add(listener)
    return () => {
      liveTunerListeners.delete(listener)
    }
  }

  function getLiveTunerOpen(): boolean {
    return liveTunerOpen
  }

  function setStatusMessage(message: string | null): void {
    statusMessage = message
    for (const target of boundStores) target.setStatusMessage(message)
  }

  function setMediaError(failed: boolean): void {
    if (mediaError === failed) return
    mediaError = failed
    for (const target of boundStores) target.setMediaError(failed)
  }

  function clearPendingPersist(): void {
    if (persistTimer !== null) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    persistDirty = false
  }

  function persist(): void {
    clearPendingPersist()
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
    } catch (error) {
      void error
      setStatusMessage(t('error.storageFull'))
    }
  }

  function schedulePersist(): void {
    persistDirty = true
    if (persistTimer !== null) clearTimeout(persistTimer)
    persistTimer = setTimeout(() => {
      persistTimer = null
      if (persistDirty) persist()
    }, 250)
  }

  function flushPersist(): void {
    if (persistDirty) persist()
  }

  function applySnapshot(): void {
    applier?.apply(resolveActiveSnapshot(state))
  }

  function commit(
    next: ThemeWorkspaceState = state,
    options: { deferPersist?: boolean; syncScheduler?: boolean } = {},
  ): void {
    state = next
    if (options.deferPersist) schedulePersist()
    else persist()
    applySnapshot()
    if (options.syncScheduler !== false) scheduler?.sync(state)
    syncStore()
  }

  function updateProfile(
    profileId: string,
    updater: (profile: ThemeProfile) => ThemeProfile,
    options: { deferPersist?: boolean; syncScheduler?: boolean } = {},
  ): boolean {
    const index = state.profiles.findIndex((profile) => profile.id === profileId)
    if (index < 0) return false
    const profiles = state.profiles.slice()
    profiles[index] = updater(profiles[index]!)
    commit({ ...state, profiles }, options)
    return true
  }

  function referencedByOtherProfiles(key: string, excludeProfileId: string): boolean {
    return state.profiles.some(
      (profile) => profile.id !== excludeProfileId && collectProfileBlobKeys(profile).includes(key),
    )
  }

  /**
   * Delete old blob keys unless another profile still references them (a
   * duplicated profile shares keys) or the profile's current media still uses
   * them (`currentKeys`). Shared keys keep duplicates alive after a delete.
   */
  function deleteStaleBlobs(oldKeys: readonly string[], currentKeys: ReadonlySet<string>, profileId: string): void {
    const stale = oldKeys.filter(
      (key) => key !== '' && !currentKeys.has(key) && !referencedByOtherProfiles(key, profileId),
    )
    if (stale.length === 0) return
    void deleteBlobs(stale).catch((error) => {
      void error
    })
  }

  function uniqueProfileName(base: string): string {
    const fallback = t('library.importedDefaultName', { n: state.profiles.length + 1 })
    const trimmed = base.trim() !== '' ? base.trim() : fallback
    const names = new Set(state.profiles.map((profile) => profile.name))
    if (!names.has(trimmed)) return trimmed
    let suffix = 2
    while (names.has(`${trimmed} ${suffix}`)) suffix += 1
    return `${trimmed} ${suffix}`
  }

  // ---------- Rotation / blur-cache plumbing ----------

  function commitRotation(profileId: string): void {
    if (findProfile(profileId) === undefined) return
    commit({
      ...state,
      activeProfileId: profileId,
      rotation: { ...state.rotation, lastSwitchedAt: Date.now() },
    })
  }

  /**
   * When a profile becomes `contain-blur` and has no cached blurred backdrop,
   * prepare it asynchronously and splice the result into the matching profile
   * as long as its media has not changed in the meantime.
   */
  function ensureBlurCache(profileId: string): void {
    if (!active) return
    const profile = findProfile(profileId)
    if (profile === undefined) return
    if (profile.media.kind === 'none' || profile.media.blurCacheKey !== '' || pendingBlur.has(profileId)) return
    pendingBlur.add(profileId)
    const sourceMedia = profile.media
    void ensureBlurCacheForMedia(sourceMedia)
      .then((media) => {
        pendingBlur.delete(profileId)
        if (!active) return
        const target = findProfile(profileId)
        if (target === undefined) return
        if (
          target.media.kind !== sourceMedia.kind ||
          target.media.blobKey !== sourceMedia.blobKey ||
          target.media.remoteUrl !== sourceMedia.remoteUrl
        ) {
          return
        }
        if (media.blurCacheKey === '' || media.blurCacheKey === target.media.blurCacheKey) return
        updateProfile(profileId, (current) => ({ ...current, media, updatedAt: Date.now() }))
      })
      .catch((error) => {
        pendingBlur.delete(profileId)
        void error
      })
  }

  function ensureBlurCacheIfEffective(profileId: string): void {
    const profile = findProfile(profileId)
    if (profile === undefined) return
    const effective = mergeVisualSettings(state.globalDefaults, profile.overrides)
    if (effective.tilingMode === 'contain-blur') ensureBlurCache(profileId)
  }

  function ensureBlurCachesForEffectiveMode(): void {
    for (const profile of state.profiles) {
      const effective = mergeVisualSettings(state.globalDefaults, profile.overrides)
      if (effective.tilingMode === 'contain-blur') ensureBlurCache(profile.id)
    }
  }

  // ---------- Selection & editing target ----------

  function selectProfile(id: string | null): void {
    if (id !== null && findProfile(id) === undefined) return
    editingTarget = id ?? 'global'
    if (state.activeProfileId === id) {
      syncStore()
      return
    }
    commit({ ...state, activeProfileId: id })
  }

  function setEditingTarget(target: string): void {
    if (target !== 'global' && findProfile(target) === undefined) return
    editingTarget = target
    syncStore()
  }

  // ---------- Scalar & palette editing ----------

  function setGlobalScalar<K extends ScalarVisualKey>(key: K, value: VisualSettings[K]): void {
    const globalDefaults = sanitizeVisualSettings({ ...state.globalDefaults, [key]: value })
    commit({ ...state, globalDefaults }, { deferPersist: true, syncScheduler: false })
    if ((key as ScalarVisualKey) === 'tilingMode') ensureBlurCachesForEffectiveMode()
  }

  function setProfileScalar<K extends ScalarVisualKey>(profileId: string, key: K, value: VisualSettings[K]): void {
    const updated = updateProfile(
      profileId,
      (profile) => ({
        ...profile,
        updatedAt: Date.now(),
        overrides: sanitizeVisualOverrides({ ...profile.overrides, [key]: value }),
      }),
      { deferPersist: true, syncScheduler: false },
    )
    if (updated && (key as ScalarVisualKey) === 'tilingMode') ensureBlurCacheIfEffective(profileId)
  }

  function resetProfileScalar(profileId: string, key: ScalarVisualKey): void {
    updateProfile(profileId, (profile) => ({
      ...profile,
      updatedAt: Date.now(),
      overrides: clearScalarOverride(profile.overrides, key),
    }))
  }

  function setGlobalModeRole(mode: ThemeMode, role: ThemeColorRole, hex: string): void {
    const normalized = readHex(hex)
    if (normalized === undefined) return
    const palette = withModeRole(state.globalDefaults[mode], role, normalized)
    const globalDefaults: VisualSettings =
      mode === 'light'
        ? { ...state.globalDefaults, light: palette }
        : { ...state.globalDefaults, dark: palette }
    commit({ ...state, globalDefaults }, { deferPersist: true, syncScheduler: false })
  }

  function setProfileModeRole(profileId: string, mode: ThemeMode, role: ThemeColorRole, hex: string): void {
    const normalized = readHex(hex)
    if (normalized === undefined) return
    updateProfile(
      profileId,
      (profile) => {
        const nextMode = withPartialModeRole(profile.overrides[mode], role, normalized)
        const overrides: VisualOverrides =
          mode === 'light'
            ? { ...profile.overrides, light: nextMode }
            : { ...profile.overrides, dark: nextMode }
        return { ...profile, updatedAt: Date.now(), overrides: sanitizeVisualOverrides(overrides) }
      },
      { deferPersist: true, syncScheduler: false },
    )
  }

  function resetProfileModeRole(profileId: string, mode: ThemeMode, role: ThemeColorRole): void {
    updateProfile(profileId, (profile) => ({
      ...profile,
      updatedAt: Date.now(),
      overrides: clearModeRoleOverride(profile.overrides, mode, role),
    }))
  }

  function resetProfileModePalette(profileId: string, mode: ThemeMode): void {
    updateProfile(profileId, (profile) => {
      if (profile.overrides[mode] === undefined) return profile
      const overrides: VisualOverrides = { ...profile.overrides }
      delete overrides[mode]
      return { ...profile, updatedAt: Date.now(), overrides }
    })
  }

  function applyPreset(target: ThemeEditingTarget, mode: ThemeMode, presetId: string): void {
    const list = mode === 'light' ? LIGHT_PRESETS : DARK_PRESETS
    const preset = list.find((item) => item.id === presetId)
    if (preset === undefined) return
    const palette: ModePalette = { ...DEFAULT_MODE_PALETTE, ...preset.colors, preset: preset.id }
    if (target === 'global') {
      const globalDefaults: VisualSettings =
        mode === 'light'
          ? { ...state.globalDefaults, light: palette }
          : { ...state.globalDefaults, dark: palette }
      commit({ ...state, globalDefaults })
      return
    }
    updateProfile(target, (profile) => {
      const overrides: VisualOverrides =
        mode === 'light'
          ? { ...profile.overrides, light: { ...palette } }
          : { ...profile.overrides, dark: { ...palette } }
      return { ...profile, updatedAt: Date.now(), overrides: sanitizeVisualOverrides(overrides) }
    })
  }

  function extractPaletteFromProfile(profileId: string): void {
    const profile = findProfile(profileId)
    if (profile === undefined) return
    const accent = normalizeHex(profile.media.dominantAccent)
    if (accent === '') {
      setStatusMessage(t('inspector.extractPaletteUnavailable'))
      return
    }
    const light: ModePalette = { ...derivePaletteFromAccent(accent, false), preset: 'custom' }
    const dark: ModePalette = { ...derivePaletteFromAccent(accent, true), preset: 'custom' }
    updateProfile(profileId, (current) => ({
      ...current,
      updatedAt: Date.now(),
      overrides: sanitizeVisualOverrides({ ...current.overrides, light, dark }),
    }))
    setStatusMessage(t('inspector.extractPaletteSuccess'))
  }

  function resetAllProfileOverrides(profileId: string): void {
    updateProfile(profileId, (profile) => ({ ...profile, updatedAt: Date.now(), overrides: {} }))
  }

  function promoteToGlobal(profileId: string): void {
    const profile = findProfile(profileId)
    if (profile === undefined) return
    const promoted = promoteProfileToGlobal(state.globalDefaults, profile)
    const profiles = state.profiles.map((item) => (item.id === profileId ? promoted.profile : item))
    commit({ ...state, globalDefaults: promoted.globalDefaults, profiles })
    setStatusMessage(t('inspector.promoteSuccess'))
  }

  // ---------- Library: import, create, replace, organise ----------

  function addPreparedProfile(prepared: PreparedMediaResult, activate: boolean): ThemeProfile {
    const now = Date.now()
    const profile: ThemeProfile = {
      id: createProfileId(),
      name: uniqueProfileName(prepared.suggestedName),
      createdAt: now,
      updatedAt: now,
      favorite: false,
      inRotation: false,
      media: prepared.media,
      overrides: sanitizeVisualOverrides(prepared.recommendedOverrides),
    }
    if (activate) editingTarget = profile.id
    commit({
      ...state,
      profiles: [...state.profiles, profile],
      activeProfileId: activate ? profile.id : state.activeProfileId,
    })
    ensureBlurCacheIfEffective(profile.id)
    return profile
  }

  async function importFiles(files: FileList | File[]): Promise<void> {
    const list = Array.from(files)
    if (list.length === 0 || importing) return
    importing = true
    let ok = 0
    let failed = 0
    try {
      for (let index = 0; index < list.length; index += 1) {
        if (!active) return
        importProgress = { current: index + 1, total: list.length }
        for (const target of boundStores) target.setImportProgress(importProgress)
        try {
          const prepared = await importLocalMediaFile(list[index]!)
          if (!active) return
          addPreparedProfile(prepared, ok === 0)
          ok += 1
        } catch (error) {
          void error
          failed += 1
        }
      }
    } finally {
      importing = false
      importProgress = null
      for (const target of boundStores) target.setImportProgress(null)
    }
    if (ok === 0) setStatusMessage(t('library.importNoneSucceeded'))
    else if (failed > 0) setStatusMessage(t('library.importPartial', { ok, total: list.length, failed }))
    else setStatusMessage(t('library.importAllOk', { ok }))
  }

  async function importUrl(url: string): Promise<void> {
    try {
      const prepared = await importRemoteMediaUrl(url.trim())
      if (!active) return
      addPreparedProfile(prepared, true)
      setStatusMessage(t('library.importUrlSuccess'))
    } catch (error) {
      setStatusMessage(t('error.mediaImportFailed', { message: errorMessage(error) }))
      throw error
    }
  }

  function createBlankProfile(): void {
    const now = Date.now()
    const profile: ThemeProfile = {
      id: createProfileId(),
      name: uniqueProfileName(t('library.newSolidDefaultName', { n: state.profiles.length + 1 })),
      createdAt: now,
      updatedAt: now,
      favorite: false,
      inRotation: false,
      media: { ...EMPTY_MEDIA },
      overrides: {},
    }
    editingTarget = profile.id
    commit({ ...state, profiles: [...state.profiles, profile], activeProfileId: profile.id })
  }

  async function replaceProfileMedia(profileId: string, file: File): Promise<void> {
    const before = findProfile(profileId)
    if (before === undefined) return
    try {
      const prepared = await importLocalMediaFile(file)
      const current = findProfile(profileId)
      if (current === undefined) {
        // The profile was deleted while the file was being prepared; tidy fresh blobs.
        const freshKeys = collectProfileBlobKeys({ ...before, media: prepared.media })
        deleteStaleBlobs(freshKeys, new Set<string>(), profileId)
        return
      }
      const oldKeys = collectProfileBlobKeys(current)
      const updated: ThemeProfile = { ...current, media: prepared.media, updatedAt: Date.now() }
      const newKeys = new Set(collectProfileBlobKeys(updated))
      commit({
        ...state,
        profiles: state.profiles.map((profile) => (profile.id === profileId ? updated : profile)),
      })
      deleteStaleBlobs(
        oldKeys.filter((key) => !newKeys.has(key)),
        newKeys,
        profileId,
      )
      setStatusMessage(t('inspector.replaceSuccess'))
      ensureBlurCacheIfEffective(profileId)
    } catch (error) {
      setStatusMessage(t('error.mediaImportFailed', { message: errorMessage(error) }))
    }
  }

  function clearProfileMedia(profileId: string): void {
    const profile = findProfile(profileId)
    if (profile === undefined) return
    const oldKeys = collectProfileBlobKeys(profile)
    const updated: ThemeProfile = { ...profile, media: { ...EMPTY_MEDIA }, updatedAt: Date.now() }
    commit({
      ...state,
      profiles: state.profiles.map((item) => (item.id === profileId ? updated : item)),
    })
    deleteStaleBlobs(oldKeys, new Set<string>(), profileId)
    setStatusMessage(t('inspector.clearMediaSuccess'))
  }

  function renameProfile(profileId: string, name: string): void {
    const trimmed = name.trim()
    if (trimmed === '') return
    const nextName = trimmed.slice(0, 80)
    updateProfile(profileId, (profile) => ({ ...profile, name: nextName, updatedAt: Date.now() }))
  }

  function toggleFavorite(profileId: string): void {
    updateProfile(profileId, (profile) => ({ ...profile, favorite: !profile.favorite, updatedAt: Date.now() }))
  }

  function toggleInRotation(profileId: string): void {
    updateProfile(profileId, (profile) => ({ ...profile, inRotation: !profile.inRotation, updatedAt: Date.now() }))
  }

  function setAllInRotation(inRotation: boolean): void {
    if (state.profiles.every((profile) => profile.inRotation === inRotation)) return
    const now = Date.now()
    const profiles = state.profiles.map((profile) =>
      profile.inRotation === inRotation ? profile : { ...profile, inRotation, updatedAt: now },
    )
    commit({ ...state, profiles })
  }

  function duplicateProfile(profileId: string): void {
    const profile = findProfile(profileId)
    if (profile === undefined) return
    const now = Date.now()
    const copy: ThemeProfile = {
      ...profile,
      id: createProfileId(),
      name: uniqueProfileName(`${profile.name} ${t('library.copySuffix')}`),
      createdAt: now,
      updatedAt: now,
      // A duplicate shares blob keys with its source; it starts outside rotation.
      inRotation: false,
      media: { ...profile.media },
      overrides: sanitizeVisualOverrides(profile.overrides),
    }
    commit({ ...state, profiles: [...state.profiles, copy] })
  }

  function deleteProfile(profileId: string): void {
    const profile = findProfile(profileId)
    if (profile === undefined) return
    const oldKeys = collectProfileBlobKeys(profile)
    const profiles = state.profiles.filter((item) => item.id !== profileId)
    if (editingTarget === profileId) editingTarget = 'global'
    commit({
      ...state,
      profiles,
      activeProfileId: state.activeProfileId === profileId ? null : state.activeProfileId,
    })
    // Keys shared with a duplicate stay alive; only unreferenced blobs are removed.
    deleteStaleBlobs(oldKeys, new Set<string>(), profileId)
  }

  // ---------- Rotation, performance, bundles, reset ----------

  function updateRotation(patch: Partial<RotationConfig>): void {
    const previous = state.rotation
    const rotation = sanitizeRotationConfig({ ...previous, ...patch })
    const intervalChanged = rotation.intervalMinutes !== previous.intervalMinutes
    const orderChanged = rotation.order !== previous.order
    if (rotation.enabled && (!previous.enabled || intervalChanged || orderChanged)) {
      rotation.lastSwitchedAt = Date.now()
    }
    commit({ ...state, rotation })
  }

  function rotateNow(direction: 'next' | 'prev' = 'next'): void {
    const nextId = scheduler?.rotateNow(state, direction) ?? null
    if (nextId === null || findProfile(nextId) === undefined) {
      setStatusMessage(t('error.noProfilesForRotation'))
      return
    }
    commitRotation(nextId)
  }

  function updatePerformance(patch: Partial<PerformanceConfig>): void {
    const performance = sanitizePerformanceConfig({ ...state.performance, ...patch })
    commit({ ...state, performance })
  }

  function exportBundle(): string {
    const json = exportWorkspaceBundle(state)
    setStatusMessage(t('actions.exportSuccess'))
    return json
  }

  function importBundle(json: string): void {
    let parsed: ReturnType<typeof parseWorkspaceBundle>
    try {
      parsed = parseWorkspaceBundle(json)
    } catch (error) {
      setStatusMessage(t('actions.importFailed', { message: errorMessage(error) }))
      return
    }
    const usedIds = new Set(state.profiles.map((profile) => profile.id))
    const now = Date.now()
    const imported = parsed.profiles.map((profile) => {
      let id = profile.id
      if (usedIds.has(id)) {
        id = createProfileId()
        while (usedIds.has(id)) id = createProfileId()
      }
      usedIds.add(id)
      return {
        ...profile,
        id,
        createdAt: now,
        updatedAt: now,
        media: { ...profile.media },
        overrides: sanitizeVisualOverrides(profile.overrides),
      }
    })
    const rotation =
      parsed.rotation !== undefined ? sanitizeRotationConfig({ ...parsed.rotation, lastSwitchedAt: 0 }) : state.rotation
    commit({
      ...state,
      globalDefaults: parsed.globalDefaults,
      rotation,
      performance: parsed.performance ?? state.performance,
      profiles: [...state.profiles, ...imported],
      activeProfileId: state.activeProfileId ?? imported[0]?.id ?? null,
    })
    setStatusMessage(t('actions.importSuccess'))
  }

  function resetWorkspace(): void {
    clearPendingPersist()
    editingTarget = 'global'
    mediaError = false
    importProgress = null
    statusMessage = null
    pendingBlur.clear()
    state = createDefaultWorkspace(builtinStarterNames())
    try {
      window.localStorage.removeItem(STORAGE_KEY)
    } catch (error) {
      void error
    }
    applySnapshot()
    scheduler?.sync(state)
    syncStore()
    // Prune all custom media blobs while keeping keys referenced by the restored default workspace.
    void pruneUnusedBlobs(collectWorkspaceBlobKeys(state)).catch((error) => {
      void error
    })
  }

  function applyStockDefault(): void {
    editingTarget = 'global'
    commit({ ...state, activeProfileId: null, globalDefaults: createStockVisualSettings() })
    setStatusMessage(t('library.applyDefaultSuccess'))
  }

  function clearStatus(): void {
    setStatusMessage(null)
  }

  function clearMediaError(): void {
    setMediaError(false)
  }

  // ---------- Cross-tab sync & keyboard shortcut ----------

  function handleStorage(event: StorageEvent): void {
    if (event.key !== STORAGE_KEY) return
    let next: ThemeWorkspaceState
    if (event.newValue === null || event.newValue === '') {
      next = createDefaultWorkspace(builtinStarterNames())
    } else {
      try {
        next = sanitizeWorkspaceState(JSON.parse(event.newValue))
      } catch (error) {
        void error
        return
      }
    }
    state = next
    if (editingTarget !== 'global' && findProfile(editingTarget) === undefined) editingTarget = 'global'
    mediaError = false
    importProgress = null
    applySnapshot()
    scheduler?.sync(state)
    syncStore()
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return
    if (isEditableElement(document.activeElement)) return
    if (event.code === 'KeyT' || event.key.toLowerCase() === 't') {
      event.preventDefault()
      rotateNow('next')
      return
    }
    if (event.code === 'KeyE' || event.key.toLowerCase() === 'e') {
      event.preventDefault()
      toggleLiveTuner()
    }
  }

  const pluginActions: ThemeStudioActions = {
    selectProfile,
    setEditingTarget,
    setGlobalScalar,
    setProfileScalar,
    resetProfileScalar,
    setGlobalModeRole,
    setProfileModeRole,
    resetProfileModeRole,
    resetProfileModePalette,
    applyPreset,
    extractPaletteFromProfile,
    resetAllProfileOverrides,
    promoteToGlobal,
    importFiles,
    importUrl,
    createBlankProfile,
    replaceProfileMedia,
    clearProfileMedia,
    renameProfile,
    toggleFavorite,
    toggleInRotation,
    setAllInRotation,
    duplicateProfile,
    deleteProfile,
    updateRotation,
    rotateNow,
    updatePerformance,
    exportBundle,
    importBundle,
    resetWorkspace,
    applyStockDefault,
    clearStatus,
    clearMediaError,
    openLiveTuner,
    closeLiveTuner,
    toggleLiveTuner,
  }

  // ---------- Lifecycle: applier, scheduler, listeners ----------

  ctx.effect(() => {
    applier = new ThemeApplier(ctx)
    applier.onMediaError = (failed) => {
      setMediaError(failed)
    }
    scheduler = new RotationScheduler((profileId) => {
      commitRotation(profileId)
    })
    applySnapshot()
    scheduler.sync(state)
    window.addEventListener('storage', handleStorage)
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('beforeunload', flushPersist)
    return () => {
      active = false
      flushPersist()
      pendingBlur.clear()
      window.removeEventListener('storage', handleStorage)
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('beforeunload', flushPersist)
      scheduler?.dispose()
      scheduler = null
      applier?.dispose()
      applier = null
    }
  }, 'dsh-custom-theme: runtime')

  // ---------- Slot registration: sidebar, main page, live tuner overlay & header button ----------

  ctx.effect(() => {
    const bindStoreActions = (actions: ThemeStudioStoreActions): ThemeStudioActions => {
      boundStores.add(actions)
      syncStore()
      return { ...pluginActions }
    }
    const offSidebar = ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register(
        {
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 55,
          label: () => t('sidebar.label'),
        },
        ThemeSidebarIcon,
      ),
    )
    const offMain = ctx.slots.inject('main', () =>
      ctx.slots.register(
        {
          name: 'main',
          key: PANEL_ID,
          store,
          locale: LOCALE_NS,
          inject: bindStoreActions,
        },
        ThemeStudioPage as never,
      ),
    )
    const offOverlay = ctx.slots.inject('shell.overlay', () =>
      ctx.slots.register(
        {
          name: 'shell.overlay',
          id: PANEL_ID,
          store,
          locale: LOCALE_NS,
          inject: bindStoreActions,
        },
        ThemeLiveTuner as never,
      ),
    )
    const offHeaderButton = ctx.slots.inject('conversation.session.header.utilities', () =>
      ctx.slots.register(
        {
          name: 'conversation.session.header.utilities',
          id: PANEL_ID,
          order: 20,
          locale: LOCALE_NS,
          inject: () => ({
            toggleLiveTuner,
            subscribeLiveTunerOpen,
            getLiveTunerOpen,
          }),
        },
        ThemeHeaderTunerButton as never,
      ),
    )
    const offHeroTunerButton = ctx.slots.inject('conversation.hero.frame', () =>
      ctx.slots.register(
        {
          name: 'conversation.hero.frame',
          id: PANEL_ID,
          order: 100,
          locale: LOCALE_NS,
          inject: () => ({
            toggleLiveTuner,
            subscribeLiveTunerOpen,
            getLiveTunerOpen,
          }),
        },
        ThemeHeroTunerFrame as never,
      ),
    )
    return () => {
      offHeroTunerButton()
      offHeaderButton()
      offOverlay()
      offMain()
      offSidebar()
      boundStores.clear()
      liveTunerListeners.clear()
    }
  }, 'dsh-custom-theme: slots')
}
