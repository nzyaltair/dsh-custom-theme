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
  THEME_COLOR_ROLES,
  WORKSPACE_VERSION,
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
import { deleteBlobs } from './media-db.ts'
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
const ROTATION_LOCK_NAME = 'dsh-custom-theme.rotation'
export const inject = ['slots', 'locale', 'theme'] as const

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    customTheme: ThemeLocaleKey
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  return typeof error === 'string' && error !== '' ? error : 'Unknown error'
}

function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null) return false
  return JSON.stringify(left) === JSON.stringify(right)
}

function mergeChangedFields(
  base: unknown,
  local: unknown,
  remote: unknown,
  path: string,
  conflicts: string[],
): unknown {
  if (sameValue(local, base)) return remote
  if (sameValue(remote, base) || sameValue(local, remote)) return local
  if (
    typeof base === 'object' && base !== null && !Array.isArray(base)
    && typeof local === 'object' && local !== null && !Array.isArray(local)
    && typeof remote === 'object' && remote !== null && !Array.isArray(remote)
  ) {
    const baseRecord = base as Record<string, unknown>
    const localRecord = local as Record<string, unknown>
    const remoteRecord = remote as Record<string, unknown>
    const merged: Record<string, unknown> = {}
    for (const key of new Set([...Object.keys(baseRecord), ...Object.keys(localRecord), ...Object.keys(remoteRecord)])) {
      const value = mergeChangedFields(baseRecord[key], localRecord[key], remoteRecord[key], `${path}.${key}`, conflicts)
      if (value !== undefined) merged[key] = value
    }
    return merged
  }
  conflicts.push(path)
  return local
}

function mergeProfileChanges(
  baseProfiles: readonly ThemeProfile[],
  localProfiles: readonly ThemeProfile[],
  remoteProfiles: readonly ThemeProfile[],
  conflicts: string[],
): ThemeProfile[] {
  const baseById = new Map(baseProfiles.map((profile) => [profile.id, profile]))
  const localById = new Map(localProfiles.map((profile) => [profile.id, profile]))
  const remoteById = new Map(remoteProfiles.map((profile) => [profile.id, profile]))
  const ids = [...new Set([...remoteProfiles, ...localProfiles].map((profile) => profile.id))]
  const merged: ThemeProfile[] = []
  for (const id of ids) {
    const base = baseById.get(id)
    const local = localById.get(id)
    const remote = remoteById.get(id)
    if (base === undefined) {
      if (local !== undefined && remote !== undefined && !sameValue(local, remote)) {
        conflicts.push(`profiles.${id}`)
      }
      const added = local ?? remote
      if (added !== undefined) merged.push(added)
      continue
    }
    if (local === undefined || remote === undefined) {
      if (local === undefined && remote === undefined) continue
      if (local === undefined) {
        if (remote !== undefined && !sameValue(remote, base)) conflicts.push(`profiles.${id}`)
        continue
      }
      if (sameValue(local, base)) continue
      conflicts.push(`profiles.${id}`)
      merged.push(local)
      continue
    }
    merged.push(mergeChangedFields(base, local, remote, `profiles.${id}`, conflicts) as ThemeProfile)
  }
  return merged
}

function mergeWorkspaceChanges(
  base: ThemeWorkspaceState,
  local: ThemeWorkspaceState,
  remote: ThemeWorkspaceState,
): { workspace: ThemeWorkspaceState; conflicts: string[] } {
  const conflicts: string[] = []
  const merged = mergeChangedFields(base, local, remote, 'workspace', conflicts) as ThemeWorkspaceState
  merged.profiles = mergeProfileChanges(base.profiles, local.profiles, remote.profiles, conflicts)
  return { workspace: sanitizeWorkspaceState(merged), conflicts }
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
  const rotationOwnerId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`

  let storageReadOnly = false
  let startupStorageMessage: string | null = null
  let state = loadWorkspace()
  let persistedState = state
  let editingTarget: ThemeEditingTarget = 'global'
  let mediaError = false
  let statusMessage: string | null = startupStorageMessage === null ? null : t(startupStorageMessage)
  let importProgress: ThemeImportProgress | null = null
  let liveTunerOpen = false
  const boundStores = new Set<ThemeStudioStoreActions>()
  const liveTunerListeners = new Set<() => void>()
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  let persistDirty = false
  let applier: ThemeApplier | null = null
  let scheduler: RotationScheduler | null = null
  let rotationLockOwned = false
  let rotationLockPending = false
  let rotationLockEpoch = 0
  let rotationLockRelease: (() => void) | null = null
  let rotationLockController: AbortController | null = null
  let fallbackRotationLockOwned = false
  let active = true
  let importing = false
  let importGeneration = 0
  let mediaEpoch = 0
  let mediaOpSeq = 0
  const mediaOps = new Map<string, number>()
  const pendingBlur = new Set<string>()

  function releaseFallbackRotationLock(): void {
    if (!fallbackRotationLockOwned) return
    fallbackRotationLockOwned = false
    try {
      const raw = window.localStorage.getItem(ROTATION_LOCK_NAME)
      if (raw !== null && (JSON.parse(raw) as { owner?: unknown }).owner === rotationOwnerId) {
        window.localStorage.removeItem(ROTATION_LOCK_NAME)
      }
    } catch {
      // The lease expires on its own when storage is unavailable.
    }
  }

  function loadWorkspace(): ThemeWorkspaceState {
    let raw: string | null
    try {
      raw = window.localStorage.getItem(STORAGE_KEY)
    } catch (error) {
      void error
      storageReadOnly = true
      startupStorageMessage = 'error.storageUnavailable'
      return createDefaultWorkspace(builtinStarterNames())
    }
    if (raw === null || raw === '') return createDefaultWorkspace(builtinStarterNames())
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      storageReadOnly = true
      startupStorageMessage = 'error.storageUnreadable'
      return createDefaultWorkspace(builtinStarterNames())
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      storageReadOnly = true
      startupStorageMessage = 'error.storageUnreadable'
      return createDefaultWorkspace(builtinStarterNames())
    }
    const version = (parsed as Record<string, unknown>).version
    if (
      version !== undefined
      && (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > WORKSPACE_VERSION)
    ) {
      storageReadOnly = true
      startupStorageMessage = 'error.storageVersionUnsupported'
      return createDefaultWorkspace(builtinStarterNames())
    }
    try {
      const workspace = sanitizeWorkspaceState(parsed)
      const source = parsed as Record<string, unknown>
      const profilesWereDropped =
        Array.isArray(source.profiles) && workspace.profiles.length !== source.profiles.length
      const activeProfileWasDropped = typeof source.activeProfileId === 'string' && workspace.activeProfileId === null
      if (profilesWereDropped || activeProfileWasDropped) {
        storageReadOnly = true
        startupStorageMessage = 'error.storageUnreadable'
      }
      return workspace
    } catch {
      storageReadOnly = true
      startupStorageMessage = 'error.storageUnreadable'
      return createDefaultWorkspace(builtinStarterNames())
    }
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

  /** Write a snapshot; false means the caller must keep the previous authoritative state. */
  function persist(next: ThemeWorkspaceState = state): boolean {
    if (storageReadOnly) {
      setStatusMessage(t('error.storageReadOnly'))
      return false
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      persistedState = next
      persistDirty = false
      return true
    } catch (error) {
      void error
      persistDirty = true
      setStatusMessage(t('error.storageFull'))
      return false
    }
  }

  function schedulePersist(): void {
    persistDirty = true
    if (persistTimer !== null) clearTimeout(persistTimer)
    persistTimer = setTimeout(() => {
      persistTimer = null
      if (persistDirty) persist(state)
    }, 250)
  }

  function flushPersist(): void {
    if (persistDirty) persist()
  }

  function applySnapshot(): void {
    applier?.apply(resolveActiveSnapshot(state))
  }

  function releaseRotationLock(): void {
    rotationLockEpoch += 1
    rotationLockPending = false
    rotationLockController?.abort()
    rotationLockController = null
    const release = rotationLockRelease
    rotationLockRelease = null
    rotationLockOwned = false
    release?.()
    releaseFallbackRotationLock()
  }

  function refreshFallbackRotationLock(): void {
    if (!active) return
    const eligible = state.rotation.enabled && state.profiles.filter((profile) => profile.inRotation).length >= 2
    if (!eligible) {
      releaseFallbackRotationLock()
      scheduler?.sync({ ...state, rotation: { ...state.rotation, enabled: false } })
      return
    }

    try {
      const current = window.localStorage.getItem(ROTATION_LOCK_NAME)
      const lease = current === null ? null : JSON.parse(current) as { owner?: unknown; expiresAt?: unknown }
      const available = lease === null || lease.owner === rotationOwnerId
        || typeof lease.expiresAt !== 'number' || lease.expiresAt <= Date.now()
      if (!available) {
        releaseFallbackRotationLock()
        scheduler?.sync({ ...state, rotation: { ...state.rotation, enabled: false } })
        return
      }
      window.localStorage.setItem(ROTATION_LOCK_NAME, JSON.stringify({
        owner: rotationOwnerId,
        expiresAt: Date.now() + 15_000,
      }))
      const verification = JSON.parse(window.localStorage.getItem(ROTATION_LOCK_NAME) ?? 'null') as { owner?: unknown } | null
      fallbackRotationLockOwned = verification?.owner === rotationOwnerId
      scheduler?.sync(fallbackRotationLockOwned ? state : { ...state, rotation: { ...state.rotation, enabled: false } })
    } catch {
      releaseFallbackRotationLock()
      scheduler?.sync({ ...state, rotation: { ...state.rotation, enabled: false } })
    }
  }

  function syncRotationScheduler(): void {
    const eligible = state.rotation.enabled && state.profiles.filter((profile) => profile.inRotation).length >= 2
    if (!eligible) {
      releaseRotationLock()
      scheduler?.sync({ ...state, rotation: { ...state.rotation, enabled: false } })
      return
    }

    const locks = typeof navigator === 'undefined'
      ? undefined
      : (navigator as Navigator & { locks?: LockManager }).locks
    if (locks === undefined) {
      refreshFallbackRotationLock()
      return
    }
    if (rotationLockOwned) {
      scheduler?.sync(state)
      return
    }
    scheduler?.sync({ ...state, rotation: { ...state.rotation, enabled: false } })
    if (rotationLockPending) return

    const epoch = ++rotationLockEpoch
    const controller = new AbortController()
    rotationLockController = controller
    rotationLockPending = true
    void locks.request(ROTATION_LOCK_NAME, { mode: 'exclusive', signal: controller.signal }, async (lock) => {
      if (lock === null || !active || epoch !== rotationLockEpoch) return
      rotationLockPending = false
      rotationLockOwned = true
      scheduler?.sync(state)
      await new Promise<void>((resolve) => {
        rotationLockRelease = resolve
      })
      rotationLockRelease = null
      rotationLockOwned = false
    }).catch(() => {
      if (epoch !== rotationLockEpoch) return
      rotationLockPending = false
      rotationLockController = null
    })
  }

  function commit(
    next: ThemeWorkspaceState = state,
    options: { deferPersist?: boolean; syncScheduler?: boolean } = {},
  ): boolean {
    // Any change to what is actually displayed restarts the rotation countdown:
    // picking a theme, applying stock mode, activating an import, deleting the
    // active theme, and so on. The scheduler's own commits still set the same
    // field explicitly; keeping the anchor here avoids a manual pick being
    // followed by an automatic switch a few seconds later.
    if (next.activeProfileId !== state.activeProfileId || next.stockMode !== state.stockMode) {
      next = { ...next, rotation: { ...next.rotation, lastSwitchedAt: Date.now() } }
    }
    if (options.deferPersist) {
      state = next
      schedulePersist()
    } else {
      if (persistTimer !== null) {
        clearTimeout(persistTimer)
        persistTimer = null
      }
      if (!persist(next)) return false
      state = next
    }
    applySnapshot()
    if (options.syncScheduler !== false) syncRotationScheduler()
    syncStore()
    return true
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
    return commit({ ...state, profiles }, options)
  }

  function referencedByOtherProfiles(key: string, excludeProfileId: string): boolean {
    return state.profiles.some(
      (profile) => profile.id !== excludeProfileId && collectProfileBlobKeys(profile).includes(key),
    )
  }

  function mediaBlobKeys(media: ThemeProfile['media']): string[] {
    return [media.blobKey, media.thumbKey, media.posterKey, media.blurCacheKey].filter((key) => key !== '')
  }

  function deleteUnreferencedBlobs(keys: readonly string[]): void {
    const referenced = collectWorkspaceBlobKeys(state)
    const stale = [...new Set(keys)].filter((key) => key !== '' && !referenced.has(key))
    if (stale.length > 0) void deleteBlobs(stale).catch(() => undefined)
  }

  function discardDerivedMedia(source: ThemeProfile['media'], result: ThemeProfile['media']): void {
    const sourceKeys = new Set(mediaBlobKeys(source))
    deleteUnreferencedBlobs(mediaBlobKeys(result).filter((key) => !sourceKeys.has(key)))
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

  function uniqueProfileName(
    base: string,
    names: Set<string> = new Set(state.profiles.map((profile) => profile.name.toLocaleLowerCase())),
  ): string {
    const fallback = t('library.importedDefaultName', { n: state.profiles.length + 1 })
    const trimmed = base.trim() !== '' ? base.trim() : fallback
    const normalized = trimmed.toLocaleLowerCase()
    if (!names.has(normalized)) {
      names.add(normalized)
      return trimmed
    }
    let suffix = 2
    while (names.has(`${normalized} ${suffix}`)) suffix += 1
    const unique = `${trimmed} ${suffix}`
    names.add(unique.toLocaleLowerCase())
    return unique
  }

  // ---------- Rotation / blur-cache plumbing ----------

  function commitRotation(profileId: string): void {
    if (findProfile(profileId) === undefined) return
    const followActiveProfile = !document.body.hasAttribute('data-dsw-sliding')
    const saved = commit({
      ...state,
      stockMode: false,
      activeProfileId: profileId,
      rotation: { ...state.rotation, lastSwitchedAt: Date.now() },
    })
    if (saved && followActiveProfile) editingTarget = profileId
    syncStore()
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
    const epoch = mediaEpoch
    const sourceMedia = profile.media
    void ensureBlurCacheForMedia(sourceMedia)
      .then((media) => {
        pendingBlur.delete(profileId)
        if (!active || epoch !== mediaEpoch) {
          discardDerivedMedia(sourceMedia, media)
          return
        }
        const target = findProfile(profileId)
        if (target === undefined) {
          discardDerivedMedia(sourceMedia, media)
          return
        }
        if (
          target.media.kind !== sourceMedia.kind ||
          target.media.blobKey !== sourceMedia.blobKey ||
          target.media.remoteUrl !== sourceMedia.remoteUrl
        ) {
          discardDerivedMedia(sourceMedia, media)
          ensureBlurCacheIfEffective(profileId)
          return
        }
        if (media.blurCacheKey === '' || media.blurCacheKey === target.media.blurCacheKey) return
        if (!updateProfile(profileId, (current) => ({ ...current, media, updatedAt: Date.now() }))) {
          discardDerivedMedia(sourceMedia, media)
        }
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
    const nextTarget = id ?? 'global'
    if (state.activeProfileId === id && state.stockMode !== true) {
      editingTarget = nextTarget
      syncStore()
      return
    }
    if (commit({ ...state, activeProfileId: id, stockMode: false })) {
      editingTarget = nextTarget
      syncStore()
    }
  }

  function setEditingTarget(target: string): void {
    if (target !== 'global' && findProfile(target) === undefined) return
    editingTarget = target
    syncStore()
  }

  // ---------- Scalar & palette editing ----------

  function setGlobalScalar<K extends ScalarVisualKey>(key: K, value: VisualSettings[K]): void {
    const globalDefaults = sanitizeVisualSettings({ ...state.globalDefaults, [key]: value })
    commit({ ...state, globalDefaults, stockMode: false }, { deferPersist: true, syncScheduler: false })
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
    commit({ ...state, globalDefaults, stockMode: false }, { deferPersist: true, syncScheduler: false })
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
      commit({ ...state, globalDefaults, stockMode: false })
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
    const saved = updateProfile(profileId, (current) => ({
      ...current,
      updatedAt: Date.now(),
      overrides: sanitizeVisualOverrides({ ...current.overrides, light, dark }),
    }))
    if (saved) setStatusMessage(t('inspector.extractPaletteSuccess'))
  }

  function resetAllProfileOverrides(profileId: string): void {
    updateProfile(profileId, (profile) => ({ ...profile, updatedAt: Date.now(), overrides: {} }))
  }

  function promoteToGlobal(profileId: string): void {
    const profile = findProfile(profileId)
    if (profile === undefined) return
    const promoted = promoteProfileToGlobal(state.globalDefaults, profile)
    const profiles = state.profiles.map((item) => (item.id === profileId ? promoted.profile : item))
    if (commit({ ...state, globalDefaults: promoted.globalDefaults, profiles, stockMode: false })) {
      setStatusMessage(t('inspector.promoteSuccess'))
    }
  }

  // ---------- Library: import, create, replace, organise ----------

  function discardPreparedMedia(prepared: PreparedMediaResult): void {
    const keys = collectProfileBlobKeys({
      id: '',
      name: '',
      createdAt: 0,
      updatedAt: 0,
      favorite: false,
      inRotation: false,
      media: prepared.media,
      overrides: {},
    })
    if (keys.length > 0) void deleteBlobs(keys).catch(() => undefined)
  }

  function addPreparedProfile(prepared: PreparedMediaResult, activate: boolean): boolean {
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
    const saved = commit({
      ...state,
      profiles: [...state.profiles, profile],
      stockMode: activate ? false : state.stockMode,
      activeProfileId: activate ? profile.id : state.activeProfileId,
    })
    if (!saved) {
      discardPreparedMedia(prepared)
      return false
    }
    if (activate) {
      editingTarget = profile.id
      syncStore()
    }
    ensureBlurCacheIfEffective(profile.id)
    return true
  }

  async function importFiles(files: FileList | File[]): Promise<void> {
    const list = Array.from(files)
    if (list.length === 0 || importing) return
    importing = true
    const generation = ++importGeneration
    const epoch = mediaEpoch
    let ok = 0
    let failed = 0
    try {
      for (let index = 0; index < list.length; index += 1) {
        if (!active || generation !== importGeneration || epoch !== mediaEpoch) return
        importProgress = { current: index + 1, total: list.length }
        for (const target of boundStores) target.setImportProgress(importProgress)
        try {
          const prepared = await importLocalMediaFile(list[index]!)
          if (!active || generation !== importGeneration || epoch !== mediaEpoch) {
            discardPreparedMedia(prepared)
            return
          }
          if (addPreparedProfile(prepared, ok === 0)) ok += 1
          else return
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

  function cancelImport(): void {
    if (!importing) return
    importGeneration += 1
    setStatusMessage(t('library.importCancelled'))
  }

  async function importUrl(url: string): Promise<void> {
    const epoch = mediaEpoch
    try {
      const prepared = await importRemoteMediaUrl(url.trim())
      if (!active || epoch !== mediaEpoch) {
        discardPreparedMedia(prepared)
        return
      }
      if (addPreparedProfile(prepared, true)) setStatusMessage(t('library.importUrlSuccess'))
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
    if (commit({ ...state, profiles: [...state.profiles, profile], activeProfileId: profile.id, stockMode: false })) {
      editingTarget = profile.id
      syncStore()
    }
  }

  async function replaceProfileMedia(profileId: string, file: File): Promise<void> {
    const before = findProfile(profileId)
    if (before === undefined) return
    const op = ++mediaOpSeq
    mediaOps.set(profileId, op)
    const epoch = mediaEpoch
    try {
      const prepared = await importLocalMediaFile(file)
      const current = findProfile(profileId)
      const stale = !active || epoch !== mediaEpoch || mediaOps.get(profileId) !== op
      if (stale || current === undefined) {
        // Deleted, cleared, reset or superseded while preparing: tidy only this fresh result.
        discardPreparedMedia(prepared)
        if (mediaOps.get(profileId) === op) mediaOps.delete(profileId)
        return
      }
      const oldKeys = collectProfileBlobKeys(current)
      const updated: ThemeProfile = { ...current, media: prepared.media, updatedAt: Date.now() }
      const newKeys = new Set(collectProfileBlobKeys(updated))
      const saved = commit({
        ...state,
        profiles: state.profiles.map((profile) => (profile.id === profileId ? updated : profile)),
      })
      if (!saved) {
        discardPreparedMedia(prepared)
        return
      }
      deleteStaleBlobs(
        oldKeys.filter((key) => !newKeys.has(key)),
        newKeys,
        profileId,
      )
      setStatusMessage(t('inspector.replaceSuccess'))
      ensureBlurCacheIfEffective(profileId)
    } catch (error) {
      if (active && epoch === mediaEpoch && mediaOps.get(profileId) === op) {
        setStatusMessage(t('error.mediaImportFailed', { message: errorMessage(error) }))
      }
    } finally {
      if (mediaOps.get(profileId) === op) mediaOps.delete(profileId)
    }
  }

  function clearProfileMedia(profileId: string): void {
    const profile = findProfile(profileId)
    if (profile === undefined) return
    mediaOps.delete(profileId)
    const oldKeys = collectProfileBlobKeys(profile)
    const updated: ThemeProfile = { ...profile, media: { ...EMPTY_MEDIA }, updatedAt: Date.now() }
    const saved = commit({
      ...state,
      profiles: state.profiles.map((item) => (item.id === profileId ? updated : item)),
    })
    if (!saved) return
    deleteStaleBlobs(oldKeys, new Set<string>(), profileId)
    setStatusMessage(t('inspector.clearMediaSuccess'))
  }

  function renameProfile(profileId: string, name: string): boolean {
    const trimmed = name.trim()
    if (trimmed === '') return false
    const nextName = trimmed.slice(0, 80)
    const duplicate = state.profiles.some(
      (profile) => profile.id !== profileId && profile.name.toLocaleLowerCase() === nextName.toLocaleLowerCase(),
    )
    if (duplicate) {
      setStatusMessage(t('error.duplicateName'))
      return false
    }
    const saved = updateProfile(profileId, (profile) => ({ ...profile, name: nextName, updatedAt: Date.now() }))
    return saved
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

  function deleteProfile(profileId: string): boolean {
    const profile = findProfile(profileId)
    if (profile === undefined) return false
    const oldKeys = collectProfileBlobKeys(profile)
    const profiles = state.profiles.filter((item) => item.id !== profileId)
    mediaOps.delete(profileId)
    const saved = commit({
      ...state,
      profiles,
      activeProfileId: state.activeProfileId === profileId ? null : state.activeProfileId,
    })
    if (!saved) return false
    if (editingTarget === profileId) {
      editingTarget = 'global'
      syncStore()
    }
    // Keys shared with a duplicate stay alive; only unreferenced blobs are removed.
    deleteStaleBlobs(oldKeys, new Set<string>(), profileId)
    return true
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
    const usedNames = new Set(state.profiles.map((profile) => profile.name.toLocaleLowerCase()))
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
        name: uniqueProfileName(profile.name, usedNames),
        createdAt: now,
        updatedAt: now,
        media: { ...profile.media },
        overrides: sanitizeVisualOverrides(profile.overrides),
      }
    })
    const rotation =
      parsed.rotation !== undefined ? sanitizeRotationConfig({ ...parsed.rotation, lastSwitchedAt: 0 }) : state.rotation
    const wasStorageReadOnly = storageReadOnly
    storageReadOnly = false
    const saved = commit({
      ...state,
      globalDefaults: parsed.globalDefaults,
      stockMode: false,
      rotation,
      performance: parsed.performance ?? state.performance,
      profiles: [...state.profiles, ...imported],
      activeProfileId: state.activeProfileId ?? imported[0]?.id ?? null,
    })
    if (saved) {
      mediaEpoch += 1
      mediaOps.clear()
      pendingBlur.clear()
      ensureBlurCachesForEffectiveMode()
      setStatusMessage(t('actions.importSuccess'))
    }
    else storageReadOnly = wasStorageReadOnly
  }

  function resetWorkspace(): void {
    const oldKeys = collectWorkspaceBlobKeys(state)
    try {
      window.localStorage.removeItem(STORAGE_KEY)
    } catch (error) {
      void error
      setStatusMessage(t('error.storageFull'))
      return
    }
    storageReadOnly = false
    clearPendingPersist()
    mediaEpoch += 1
    importGeneration += 1
    mediaOps.clear()
    editingTarget = 'global'
    mediaError = false
    importProgress = null
    statusMessage = null
    pendingBlur.clear()
    state = createDefaultWorkspace(builtinStarterNames())
    applySnapshot()
    syncRotationScheduler()
    syncStore()
    // Reclaim only keys owned by the previous workspace; never sweep unrelated assets.
    const retained = collectWorkspaceBlobKeys(state)
    const stale = [...oldKeys].filter((key) => !retained.has(key))
    if (stale.length > 0) void deleteBlobs(stale).catch(() => undefined)
  }

  function applyStockDefault(): void {
    if (commit({ ...state, activeProfileId: null, stockMode: true })) {
      editingTarget = 'global'
      syncStore()
      setStatusMessage(t('library.applyDefaultSuccess'))
    }
  }

  function clearStatus(): void {
    setStatusMessage(null)
  }

  function clearMediaError(): void {
    setMediaError(false)
  }

  // ---------- Cross-tab sync & keyboard shortcut ----------

  function handleStorage(event: StorageEvent): void {
    if (!active) return
    if (event.key === ROTATION_LOCK_NAME) {
      if (!rotationLockOwned) refreshFallbackRotationLock()
      return
    }
    if (event.key !== STORAGE_KEY) return
    if (event.storageArea !== null && event.storageArea !== window.localStorage) return
    let remote: ThemeWorkspaceState
    if (event.newValue === null || event.newValue === '') {
      remote = createDefaultWorkspace(builtinStarterNames())
    } else {
      try {
        remote = sanitizeWorkspaceState(JSON.parse(event.newValue))
      } catch {
        return
      }
    }
    if (storageReadOnly) {
      storageReadOnly = false
      setStatusMessage(null)
    }
    const { workspace, conflicts } = mergeWorkspaceChanges(persistedState, state, remote)
    mediaEpoch += 1
    importGeneration += 1
    mediaOps.clear()
    pendingBlur.clear()
    if (sameValue(workspace, remote)) {
      clearPendingPersist()
      state = workspace
      persistedState = remote
      if (editingTarget !== 'global' && findProfile(editingTarget) === undefined) editingTarget = 'global'
      mediaError = false
      importProgress = null
      applySnapshot()
      syncRotationScheduler()
      syncStore()
    } else if (!commit(workspace)) {
      return
    }
    ensureBlurCachesForEffectiveMode()
    if (conflicts.length > 0) setStatusMessage(t('error.concurrentEdit'))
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
    cancelImport,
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
    syncRotationScheduler()
    window.addEventListener('storage', handleStorage)
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('beforeunload', flushPersist)
    const rotationLeaseTimer = setInterval(() => {
      if (!active || (typeof navigator !== 'undefined' && 'locks' in navigator)) return
      refreshFallbackRotationLock()
    }, 5_000)
    return () => {
      active = false
      mediaEpoch += 1
      importGeneration += 1
      releaseRotationLock()
      clearInterval(rotationLeaseTimer)
      mediaOps.clear()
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
