// @vitest-environment jsdom
/**
 * Theme Studio UI + client entry tests.
 *
 * The suite drives the real `apply(ctx)` wiring (real store, real schema
 * sanitising/persistence) while `ThemeApplier` and `RotationScheduler` are
 * replaced by recording doubles so DOM side effects stay out of this file.
 * Camera-facing checks cover slot registration, clean teardown, editing-target
 * switching, rotation pool controls, tiling/scrim/slider write-through,
 * override affordances + single-field reset + promotion, reduced-effects
 * toggling, filters/favourites, keyboard rotation and cross-tab sync.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import {
  BUILTIN_WALLPAPER_IDS,
  BUILTIN_WALLPAPER_PROFILE_IDS,
  DEFAULT_WALLPAPER_BLOB_KEY,
  DEFAULT_WALLPAPER_PROFILE_ID,
  EMPTY_MEDIA,
  type ResolvedThemeSnapshot,
  type ThemeMedia,
  type ThemeProfile,
  type ThemeWorkspaceState,
} from '../src/theme-schema.ts'
import { en, zh } from '../src/client/locales.ts'
import { createDefaultWorkspace, type ThemeStudioActions, type ThemeStudioState, type ThemeStudioStoreActions } from '../src/client/store.ts'
import { ThemeHeaderTunerButton, ThemeHeroTunerFrame, type ThemeHeaderTunerButtonProps } from '../src/client/ThemeHeaderTunerButton.tsx'
import { ThemeLiveTuner } from '../src/client/ThemeLiveTuner.tsx'
import { ThemeSidebarIcon } from '../src/client/ThemeSidebarIcon.tsx'
import { ThemeStudioPage } from '../src/client/ThemeStudioPage.tsx'
import { LOCALE_NS, PANEL_ID, STORAGE_KEY, apply } from '../src/client/index.ts'

// ── Recording doubles for the DOM applier, scheduler and media pipeline ─────

const mocks = vi.hoisted(() => ({
  appliers: [] as Array<{
    ctx: unknown
    onMediaError: ((failed: boolean, reason?: string) => void) | undefined
    apply: ReturnType<typeof vi.fn>
    dispose: ReturnType<typeof vi.fn>
  }>,
  schedulers: [] as Array<{
    onRotate: (profileId: string) => void
    sync: ReturnType<typeof vi.fn>
    rotateNow: ReturnType<typeof vi.fn>
    dispose: ReturnType<typeof vi.fn>
  }>,
  ensureBlurCacheForMedia: vi.fn(),
  importLocalMediaFile: vi.fn(),
  importRemoteMediaUrl: vi.fn(),
  deleteBlobs: vi.fn(),
  getBlob: vi.fn(),
}))

vi.mock('../src/client/applier.ts', () => {
  class ThemeApplier {
    ctx: unknown
    onMediaError: ((failed: boolean, reason?: string) => void) | undefined
    apply = vi.fn()
    dispose = vi.fn()
    constructor(ctx: unknown) {
      this.ctx = ctx
      mocks.appliers.push(this as never)
    }
  }
  return { ThemeApplier }
})

vi.mock('../src/client/rotation.ts', () => {
  class RotationScheduler {
    onRotate: (profileId: string) => void
    sync = vi.fn()
    rotateNow = vi.fn((): string | null => null)
    dispose = vi.fn()
    constructor(onRotate: (profileId: string) => void) {
      this.onRotate = onRotate
      mocks.schedulers.push(this as never)
    }
  }
  return { RotationScheduler }
})

vi.mock('../src/client/media-pipeline.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/media-pipeline.ts')>()
  return {
    ...actual,
    ensureBlurCacheForMedia: (...args: Parameters<typeof actual.ensureBlurCacheForMedia>) =>
      mocks.ensureBlurCacheForMedia(...args),
    importLocalMediaFile: (...args: Parameters<typeof actual.importLocalMediaFile>) =>
      mocks.importLocalMediaFile(...args),
    importRemoteMediaUrl: (...args: Parameters<typeof actual.importRemoteMediaUrl>) =>
      mocks.importRemoteMediaUrl(...args),
  }
})

vi.mock('../src/client/media-db.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/media-db.ts')>()
  return {
    ...actual,
    deleteBlobs: mocks.deleteBlobs,
    getBlob: mocks.getBlob,
  }
})

// ── Shared helpers ──────────────────────────────────────────────────────────

const enDictionary = en as unknown as Record<string, string>

type TranslateParams = Record<string, string | number>
type Translate = (key: string, params?: TranslateParams) => string

function translate(dict: Record<string, string>, key: string, params?: TranslateParams): string {
  const template = dict[key] ?? key
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name]
    return value === undefined ? match : String(value)
  })
}

const t: Translate = (key, params) => translate(enDictionary, key, params)

interface SlotRegistration {
  name: string
  spec: Record<string, unknown>
  component: unknown
}

interface Harness {
  ctx: ClientContext
  registrations: SlotRegistration[]
  injectCalls: string[]
  localeRegistrations: Array<{ ns: string; dicts: Record<string, unknown> }>
  boundNamespaces: string[]
  slotDisposers: Array<ReturnType<typeof vi.fn>>
  localeDisposed: () => number
  disposeAll: () => void
}

function createHarness(): Harness {
  const registrations: SlotRegistration[] = []
  const injectCalls: string[] = []
  const cleanups: Array<() => void> = []
  const slotDisposers: Array<ReturnType<typeof vi.fn>> = []
  const localeRegistrations: Array<{ ns: string; dicts: Record<string, unknown> }> = []
  const boundNamespaces: string[] = []
  let localeDisposeCount = 0

  const ctx = {
    effect(fn: () => unknown, _label?: string) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup as () => void)
    },
    locale: {
      register(ns: string, dicts: Record<string, unknown>) {
        localeRegistrations.push({ ns, dicts })
        return () => {
          localeDisposeCount += 1
        }
      },
      bind(ns: string) {
        boundNamespaces.push(ns)
        return t
      },
    },
    slots: {
      inject(name: string, factory: () => unknown) {
        injectCalls.push(name)
        const result = factory()
        return typeof result === 'function' ? result : () => undefined
      },
      register(spec: Record<string, unknown>, component: unknown) {
        registrations.push({ name: String(spec.name), spec, component })
        const dispose = vi.fn()
        slotDisposers.push(dispose)
        return dispose
      },
    },
    theme: {
      getTheme: () => ({
        preference: 'system',
        active: { id: 'theme-light', colorScheme: 'light' },
        revision: 1,
      }),
      setTheme: vi.fn(),
      overrideTokens: vi.fn(() => () => undefined),
    },
  } as unknown as ClientContext

  return {
    ctx,
    registrations,
    injectCalls,
    localeRegistrations,
    boundNamespaces,
    slotDisposers,
    localeDisposed: () => localeDisposeCount,
    disposeAll: () => {
      while (cleanups.length > 0) {
        const cleanupFn = cleanups.pop()
        cleanupFn?.()
      }
    },
  }
}

function makeProfile(id: string, name: string, extra: Partial<ThemeProfile> = {}): ThemeProfile {
  return {
    id,
    name,
    createdAt: 1,
    updatedAt: 1,
    favorite: false,
    inRotation: false,
    media: { ...EMPTY_MEDIA },
    overrides: {},
    ...extra,
  }
}

function seedWorkspace(partial: Partial<ThemeWorkspaceState> = {}): ThemeWorkspaceState {
  const workspace: ThemeWorkspaceState = {
    ...createDefaultWorkspace(),
    activeProfileId: null,
    profiles: [],
    ...partial,
  }
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace))
  return workspace
}

interface StoreEngineHandle {
  create(): {
    actions: ThemeStudioStoreActions
    getSnapshot(): ThemeStudioState
    subscribe(listener: () => void): () => void
  }
}

interface Mounted {
  instance: ReturnType<StoreEngineHandle['create']>
  actions: ThemeStudioActions
  view: ReturnType<typeof render>
}

/**
 * Module-level hook mirroring `kit.useStore` for the single studio mounted per
 * test; `mountStudio` points it at the freshly created store instance.
 */
let activeStoreInstance: ReturnType<StoreEngineHandle['create']> | null = null

function useTestStore<T>(selector: (state: ThemeStudioState) => T): T {
  const instance = activeStoreInstance
  if (instance === null) throw new Error('No Theme Studio store is mounted')
  return useSyncExternalStore(
    instance.subscribe,
    () => selector(instance.getSnapshot()),
    () => selector(instance.getSnapshot()),
  )
}

/** Mount the page the same way the `main` slot does: inject(store.actions) → props. */
function mountStudio(harness: Harness): Mounted {
  const main = harness.registrations.find((item) => item.name === 'main')
  if (main === undefined) throw new Error('main slot was not registered')
  const storeSpec = main.spec.store as StoreEngineHandle
  const instance = storeSpec.create()
  const injectFn = main.spec.inject as (actions: ThemeStudioStoreActions) => Record<string, unknown>
  const injected = injectFn(instance.actions)
  const actions = injected as unknown as ThemeStudioActions
  activeStoreInstance = instance
  const view = render(<ThemeStudioPage useStore={useTestStore} t={t} {...actions} />)
  return { instance, actions, view }
}

function setupStudio(partial: Partial<ThemeWorkspaceState> = {}): { harness: Harness; mounted: Mounted } {
  seedWorkspace(partial)
  const harness = createHarness()
  apply(harness.ctx)
  const mounted = mountStudio(harness)
  return { harness, mounted }
}

function makeBenchmarkProfile(index: number): ThemeProfile {
  const n = String(index).padStart(4, '0')
  return makeProfile(`bench-${n}`, `Theme ${n}`, {
    favorite: index % 5 === 0,
    inRotation: index % 3 === 0,
    overrides: index % 4 === 0 ? { surfaceAlpha: 0.8 } : {},
  })
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? 0
}

function studioPerformanceBenchmarkEnabled(): boolean {
  const processLike = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  return processLike?.env?.DSH_PERF === '1'
}

function latestSnapshot(): ResolvedThemeSnapshot {
  const applier = mocks.appliers.at(-1)
  if (applier === undefined) throw new Error('ThemeApplier was not constructed')
  const call = applier.apply.mock.calls.at(-1) as [ResolvedThemeSnapshot] | undefined
  if (call === undefined) throw new Error('ThemeApplier.apply was never called')
  return call[0]
}

function stubSystemReducedMotion(matches: boolean) {
  let onChange: (() => void) | undefined
  const query = {
    matches,
    addEventListener: vi.fn((_type: string, listener: () => void) => { onChange = listener }),
    removeEventListener: vi.fn(),
  }
  vi.stubGlobal('matchMedia', vi.fn(() => query))
  return { query, notify: () => onChange?.() }
}

let harnesses: Harness[] = []

beforeEach(() => {
  window.localStorage.clear()
  mocks.appliers.length = 0
  mocks.schedulers.length = 0
  mocks.ensureBlurCacheForMedia.mockReset()
  mocks.ensureBlurCacheForMedia.mockImplementation(async (media: ThemeMedia) => media)
  mocks.importLocalMediaFile.mockReset()
  mocks.importRemoteMediaUrl.mockReset()
  mocks.deleteBlobs.mockReset()
  mocks.deleteBlobs.mockResolvedValue(undefined)
  mocks.getBlob.mockReset()
  mocks.getBlob.mockResolvedValue(null)
  harnesses = []
  document.body.innerHTML = ''
  document.body.removeAttribute('data-dsw-sliding')
})

afterEach(() => {
  cleanup()
  activeStoreInstance = null
  for (const harness of harnesses) harness.disposeAll()
  harnesses = []
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  document.body.innerHTML = ''
  document.body.removeAttribute('data-dsw-sliding')
})

// ── apply(ctx): registration, locale, lifecycle ─────────────────────────────

describe('apply(ctx) slot registration and lifecycle', () => {
  it('registers only the sidebar entry and main page — never a settings row — and disposes cleanly', () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    seedWorkspace({ profiles: [makeProfile('p1', 'Aurora')] })
    const harness = createHarness()
    harnesses.push(harness)
    apply(harness.ctx)

    // Four registrations, in order, and nothing in settings.general.item.
    expect(harness.registrations.map((item) => item.name)).toEqual([
      'sidebar.panellist',
      'main',
      'shell.overlay',
      'conversation.session.header.utilities',
      'conversation.hero.frame',
    ])
    expect(harness.registrations.some((item) => item.name === 'settings.general.item')).toBe(false)
    expect(harness.injectCalls).toEqual([
      'sidebar.panellist',
      'main',
      'shell.overlay',
      'conversation.session.header.utilities',
      'conversation.hero.frame',
    ])

    const sidebar = harness.registrations[0]!
    expect(sidebar.spec.id).toBe(PANEL_ID)
    expect(sidebar.spec.order).toBe(55)
    expect(sidebar.spec.label).toBeTypeOf('function')
    expect((sidebar.spec.label as () => string)()).toBe(en['sidebar.label'])
    expect(sidebar.component).toBe(ThemeSidebarIcon)
    expect(en['sidebar.label']).toBe('Themes')
    expect(zh['sidebar.label']).toBe('主题')

    const main = harness.registrations[1]!
    expect(main.spec.key).toBe(PANEL_ID)
    expect(main.spec.locale).toBe(LOCALE_NS)
    expect(main.spec.store).toBeDefined()
    expect(main.spec.inject).toBeTypeOf('function')

    const overlay = harness.registrations[2]!
    expect(overlay.spec.id).toBe(PANEL_ID)
    expect(overlay.spec.locale).toBe(LOCALE_NS)
    expect(overlay.spec.store).toBe(main.spec.store)
    expect(overlay.component).toBe(ThemeLiveTuner)

    const headerUtility = harness.registrations[3]!
    expect(headerUtility.spec.id).toBe(PANEL_ID)
    expect(headerUtility.spec.store).toBeUndefined()
    expect(headerUtility.component).toBe(ThemeHeaderTunerButton)

    const heroUtility = harness.registrations[4]!
    expect(heroUtility.spec.id).toBe(PANEL_ID)
    expect(heroUtility.spec.order).toBe(100)
    expect(heroUtility.spec.locale).toBe(LOCALE_NS)
    expect(heroUtility.spec.store).toBeUndefined()
    expect(heroUtility.component).toBe(ThemeHeroTunerFrame)
    expect(heroUtility.spec.inject).toBeTypeOf('function')

    // Locale namespace registration + binding, with both complete dictionaries.
    expect(harness.localeRegistrations).toHaveLength(1)
    expect(harness.localeRegistrations[0]!.ns).toBe(LOCALE_NS)
    expect(harness.localeRegistrations[0]!.dicts.en).toBe(en)
    expect(harness.localeRegistrations[0]!.dicts.zh).toBe(zh)
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    expect(harness.boundNamespaces).toEqual([LOCALE_NS])

    // Applier + scheduler are alive and primed from the persisted workspace.
    expect(mocks.appliers).toHaveLength(1)
    expect(mocks.schedulers).toHaveLength(1)
    expect(mocks.appliers[0]!.ctx).toBe(harness.ctx)
    expect(mocks.appliers[0]!.apply).toHaveBeenCalled()
    expect(mocks.schedulers[0]!.sync).toHaveBeenCalledWith(expect.objectContaining({ activeProfileId: null }))

    // Window listeners for cross-tab sync + shortcut are installed.
    const addedNames = addSpy.mock.calls.map((call) => String(call[0]))
    expect(addedNames).toContain('storage')
    expect(addedNames).toContain('keydown')

    // `main.inject(actions)` hydrates the store from localStorage and returns the action surface.
    const storeInstance = (main.spec.store as StoreEngineHandle).create()
    expect(storeInstance.getSnapshot().editingTarget).toBe('global')
    const injected = (main.spec.inject as (actions: ThemeStudioStoreActions) => Record<string, unknown>)(
      storeInstance.actions,
    )
    expect(storeInstance.getSnapshot().workspace.profiles.map((profile) => profile.name)).toEqual(['Aurora'])
    for (const key of [
      'selectProfile',
      'setEditingTarget',
      'setGlobalScalar',
      'resetProfileScalar',
      'promoteToGlobal',
      'importFiles',
      'importUrl',
      'exportBundle',
      'importBundle',
      'resetWorkspace',
      'rotateNow',
      'openLiveTuner',
      'closeLiveTuner',
      'toggleLiveTuner',
    ]) {
      expect(injected[key], `missing action ${key}`).toBeTypeOf('function')
    }

    // Tear down every effect: applier, scheduler, locale, slots and listeners.
    const applyCallsBeforeDispose = mocks.appliers[0]!.apply.mock.calls.length
    harness.disposeAll()
    expect(mocks.appliers[0]!.dispose).toHaveBeenCalledTimes(1)
    expect(mocks.schedulers[0]!.dispose).toHaveBeenCalledTimes(1)
    expect(harness.localeDisposed()).toBe(1)
    expect(harness.slotDisposers).toHaveLength(5)
    for (const disposer of harness.slotDisposers) expect(disposer).toHaveBeenCalledTimes(1)

    const removedNames = removeSpy.mock.calls.map((call) => String(call[0]))
    expect(removedNames).toContain('storage')
    expect(removedNames).toContain('keydown')

    // After teardown, storage events and the keyboard shortcut are inert.
    window.dispatchEvent(
      new StorageEvent('storage', { key: STORAGE_KEY, newValue: JSON.stringify(createDefaultWorkspace()) }),
    )
    fireEvent.keyDown(window, { key: 'T', code: 'KeyT', altKey: true, shiftKey: true })
    expect(mocks.appliers[0]!.apply.mock.calls.length).toBe(applyCallsBeforeDispose)
    expect(mocks.schedulers[0]!.rotateNow).not.toHaveBeenCalled()
    expect(storeInstance.getSnapshot().workspace.profiles.map((profile) => profile.name)).toEqual(['Aurora'])
    expect(storeInstance.getSnapshot().statusMessage).toBeNull()
  })

  it('boots with all four built-in starter wallpaper profiles and DeepSeek active when storage is empty', () => {
    const harness = createHarness()
    harnesses.push(harness)
    apply(harness.ctx)
    const mounted = mountStudio(harness)

    const workspace = mounted.instance.getSnapshot().workspace
    expect(workspace.activeProfileId).toBe(DEFAULT_WALLPAPER_PROFILE_ID)
    expect(workspace.profiles).toHaveLength(BUILTIN_WALLPAPER_IDS.length)
    expect(workspace.profiles.map((p) => p.name)).toEqual([
      en['library.builtinDefaultName'],
      en['library.builtinChatgptName'],
      en['library.builtinClaudeName'],
      en['library.builtinGeminiName'],
    ])
    expect(workspace.profiles[0]!.id).toBe(DEFAULT_WALLPAPER_PROFILE_ID)
    expect(workspace.profiles[0]!.media.blobKey).toBe(DEFAULT_WALLPAPER_BLOB_KEY)
    expect(latestSnapshot()).toMatchObject({
      profileId: DEFAULT_WALLPAPER_PROFILE_ID,
      hasMedia: true,
    })
    expect(screen.getByTestId('active-pill').textContent).toContain(`Active: ${en['library.builtinDefaultName']}`)

    // Deleting all built-in starter profiles removes them cleanly and shows the empty library state.
    for (const id of BUILTIN_WALLPAPER_IDS) {
      act(() => mounted.actions.deleteProfile(BUILTIN_WALLPAPER_PROFILE_IDS[id]))
    }
    expect(mounted.instance.getSnapshot().workspace.profiles).toEqual([])
    expect(mounted.instance.getSnapshot().workspace.activeProfileId).toBeNull()
    expect(screen.getByText(en['library.empty'])).toBeTruthy()
  })
})

// ── Editing target switching ────────────────────────────────────────────────

describe('ThemeStudioPage editing targets', () => {
  it('switches between Global Defaults and individual profiles and activates the clicked profile', () => {
    const { mounted, harness } = setupStudio({
      profiles: [
        makeProfile('p1', 'Aurora', { media: { ...EMPTY_MEDIA, kind: 'image', blobKey: 'blob-a' } }),
        makeProfile('p2', 'Nebula'),
      ],
    })
    harnesses.push(harness)

    expect(screen.getByRole('heading', { level: 2, name: en['inspector.globalBanner'] })).toBeTruthy()
    expect(screen.getByTestId('active-pill').textContent).toContain(en['studio.activeNone'])

    fireEvent.click(screen.getByTestId('profile-activate-p1'))
    expect(screen.getByRole('heading', { level: 2, name: 'Editing Profile: Aurora' })).toBeTruthy()
    expect(t('inspector.profileBanner', { name: 'Aurora' })).toBe('Editing Profile: Aurora')
    let snapshot = mounted.instance.getSnapshot()
    expect(snapshot.editingTarget).toBe('p1')
    expect(snapshot.workspace.activeProfileId).toBe('p1')
    expect(screen.getByTestId('active-pill').textContent).toContain('Active: Aurora')
    expect(latestSnapshot()).toMatchObject({ profileId: 'p1' })

    fireEvent.click(screen.getByTestId('profile-activate-p2'))
    expect(screen.getByRole('heading', { level: 2, name: 'Editing Profile: Nebula' })).toBeTruthy()
    snapshot = mounted.instance.getSnapshot()
    expect(snapshot.editingTarget).toBe('p2')
    expect(snapshot.workspace.activeProfileId).toBe('p2')
    expect(latestSnapshot()).toMatchObject({ profileId: 'p2' })

    // Selecting the pinned global card switches the inspector without changing what is active.
    fireEvent.click(screen.getByTestId('global-card-select'))
    expect(screen.getByRole('heading', { level: 2, name: en['inspector.globalBanner'] })).toBeTruthy()
    snapshot = mounted.instance.getSnapshot()
    expect(snapshot.editingTarget).toBe('global')
    expect(snapshot.workspace.activeProfileId).toBe('p2')
    expect(latestSnapshot()).toMatchObject({ profileId: 'p2' })

    // Apply Default switches back to the stock no-wallpaper presentation.
    fireEvent.click(screen.getByTestId('global-apply-default'))
    snapshot = mounted.instance.getSnapshot()
    expect(snapshot.workspace.activeProfileId).toBeNull()
    expect(screen.getByTestId('active-pill').textContent).toContain(en['studio.activeNone'])
    expect(latestSnapshot()).toMatchObject({ profileId: null, hasMedia: false })
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}').activeProfileId).toBeNull()
  })
})

// ── Data safety, stock appearance and async media operations ───────────────

function preparedMedia(blobKey: string) {
  return {
    media: { ...EMPTY_MEDIA, kind: 'image' as const, blobKey },
    recommendedOverrides: {},
    suggestedName: blobKey,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('data safety and stock appearance', () => {
  it('does not sweep media blobs at startup, even when stored configuration is corrupt', () => {
    window.localStorage.setItem(STORAGE_KEY, '{not-valid-json')
    const harness = createHarness()
    harnesses.push(harness)
    apply(harness.ctx)
    expect(mocks.deleteBlobs).not.toHaveBeenCalled()
  })

  it('does not overwrite unreadable persisted settings until the user resets or imports data', () => {
    window.localStorage.setItem(STORAGE_KEY, '{broken json')
    const harness = createHarness()
    harnesses.push(harness)
    apply(harness.ctx)
    const mounted = mountStudio(harness)
    act(() => mounted.actions.setGlobalScalar('surfaceAlpha', 0.42))
    act(() => window.dispatchEvent(new Event('beforeunload')))
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('{broken json')
    expect(mounted.instance.getSnapshot().statusMessage).toBe(en['error.storageReadOnly'])

    act(() => mounted.actions.resetWorkspace())
    act(() => mounted.actions.setGlobalScalar('surfaceAlpha', 0.42))
    act(() => window.dispatchEvent(new Event('beforeunload')))
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!).globalDefaults.surfaceAlpha).toBe(0.42)
  })

  it('keeps old media and in-memory state when configuration cannot be persisted', () => {
    const { mounted } = setupStudio({
      profiles: [makeProfile('p1', 'Aurora', { media: { ...EMPTY_MEDIA, kind: 'image', blobKey: 'old-key' } })],
      activeProfileId: 'p1',
    })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    act(() => mounted.actions.clearProfileMedia('p1'))
    expect(mocks.deleteBlobs).not.toHaveBeenCalled()
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.media.blobKey).toBe('old-key')
    expect(mounted.instance.getSnapshot().statusMessage).toBe(en['error.storageFull'])
    setItem.mockRestore()
  })

  it('keeps delete confirmation open and media referenced when profile deletion cannot be saved', () => {
    const { mounted } = setupStudio({
      profiles: [makeProfile('p1', 'Aurora', { media: { ...EMPTY_MEDIA, kind: 'image', blobKey: 'old-key' } })],
    })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    fireEvent.click(screen.getByTestId('profile-delete-p1'))
    fireEvent.click(screen.getByTestId('profile-delete-confirm-p1'))
    expect(mounted.instance.getSnapshot().workspace.profiles.map((profile) => profile.id)).toEqual(['p1'])
    expect(mocks.deleteBlobs).not.toHaveBeenCalledWith(['old-key'])
    expect(screen.getByTestId('profile-delete-confirm-p1')).toBeTruthy()
    setItem.mockRestore()
  })

  it('rejects duplicate theme names case-insensitively without changing either profile', () => {
    const { mounted } = setupStudio({ profiles: [makeProfile('p1', 'Aurora'), makeProfile('p2', 'Nebula')] })
    expect(mounted.actions.renameProfile('p1', 'nebula')).toBe(false)
    expect(mounted.instance.getSnapshot().workspace.profiles.map((profile) => profile.name)).toEqual(['Aurora', 'Nebula'])
    expect(mounted.instance.getSnapshot().statusMessage).toBe(en['error.duplicateName'])
  })

  it('discards freshly prepared media when saving a replacement fails', async () => {
    const { mounted } = setupStudio({
      profiles: [makeProfile('p1', 'Aurora', { media: { ...EMPTY_MEDIA, kind: 'image', blobKey: 'old-key' } })],
      activeProfileId: 'p1',
    })
    mocks.importLocalMediaFile.mockResolvedValue(preparedMedia('new-key'))
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    await act(async () => {
      await mounted.actions.replaceProfileMedia('p1', new File(['x'], 'new.png', { type: 'image/png' }))
    })
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.media.blobKey).toBe('old-key')
    expect(mocks.deleteBlobs).toHaveBeenCalledWith(['new-key'])
    expect(mocks.deleteBlobs).not.toHaveBeenCalledWith(['old-key'])
    setItem.mockRestore()
  })

  it('falls back from a missing thumbnail blob to the poster blob', async () => {
    const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
    const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
    const createUrl = vi.fn(() => 'blob:poster-preview')
    const revokeUrl = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeUrl })
    mocks.getBlob.mockImplementation(async (key: string) => key === 'poster-key' ? new Blob(['poster']) : null)
    const { mounted } = setupStudio({
      profiles: [makeProfile('p1', 'Aurora', {
        media: { ...EMPTY_MEDIA, kind: 'image', blobKey: 'source-key', thumbKey: 'missing-thumb', posterKey: 'poster-key' },
      })],
    })
    try {
      await waitFor(() => {
        const image = screen.getByTestId('profile-card-p1').querySelector('img')
        expect(image?.getAttribute('src')).toBe('blob:poster-preview')
      })
      expect(mocks.getBlob.mock.calls.map(([key]) => key)).toEqual(['missing-thumb', 'poster-key'])
      mounted.view.unmount()
      expect(revokeUrl).toHaveBeenCalledWith('blob:poster-preview')
    } finally {
      if (createDescriptor === undefined) Reflect.deleteProperty(URL, 'createObjectURL')
      else Object.defineProperty(URL, 'createObjectURL', createDescriptor)
      if (revokeDescriptor === undefined) Reflect.deleteProperty(URL, 'revokeObjectURL')
      else Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor)
    }
  })

  it('ignores a late replacement result after a newer replacement has been committed', async () => {
    const { mounted } = setupStudio({
      profiles: [makeProfile('p1', 'Aurora', { media: { ...EMPTY_MEDIA, kind: 'image', blobKey: 'old-key' } })],
      activeProfileId: 'p1',
    })
    const first = deferred<ReturnType<typeof preparedMedia>>()
    const second = deferred<ReturnType<typeof preparedMedia>>()
    mocks.importLocalMediaFile.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
    const firstOp = mounted.actions.replaceProfileMedia('p1', new File(['a'], 'first.png', { type: 'image/png' }))
    const secondOp = mounted.actions.replaceProfileMedia('p1', new File(['b'], 'second.png', { type: 'image/png' }))
    await act(async () => {
      second.resolve(preparedMedia('new-2'))
      await secondOp
      first.resolve(preparedMedia('new-1'))
      await firstOp
    })
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.media.blobKey).toBe('new-2')
    expect(mocks.deleteBlobs).toHaveBeenCalledWith(['new-1'])
    expect(mocks.deleteBlobs).not.toHaveBeenCalledWith(['new-2'])
  })

  it('discards a media replacement that finishes after the same profile is cleared', async () => {
    const { mounted } = setupStudio({
      profiles: [makeProfile('p1', 'Aurora', { media: { ...EMPTY_MEDIA, kind: 'image', blobKey: 'old-key' } })],
      activeProfileId: 'p1',
    })
    const pending = deferred<ReturnType<typeof preparedMedia>>()
    mocks.importLocalMediaFile.mockReturnValueOnce(pending.promise)
    const operation = mounted.actions.replaceProfileMedia('p1', new File(['x'], 'late.png', { type: 'image/png' }))
    act(() => mounted.actions.clearProfileMedia('p1'))
    pending.resolve(preparedMedia('late-key'))
    await act(async () => operation)

    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.media.kind).toBe('none')
    expect(mocks.deleteBlobs).toHaveBeenCalledWith(['old-key'])
    expect(mocks.deleteBlobs).toHaveBeenCalledWith(['late-key'])
  })

  it('discards a media import that finishes after the user cancels the batch', async () => {
    const { mounted } = setupStudio()
    const pending = deferred<ReturnType<typeof preparedMedia>>()
    mocks.importLocalMediaFile.mockReturnValueOnce(pending.promise)
    const operation = mounted.actions.importFiles([new File(['x'], 'cancelled.png', { type: 'image/png' })])
    act(() => mounted.actions.cancelImport())
    pending.resolve(preparedMedia('cancelled-key'))
    await act(async () => operation)
    expect(mounted.instance.getSnapshot().workspace.profiles).toHaveLength(0)
    expect(mocks.deleteBlobs).toHaveBeenCalledWith(['cancelled-key'])
    expect(mounted.instance.getSnapshot().statusMessage).toBe(en['library.importCancelled'])
  })

  it('applies the stock appearance without overwriting saved global defaults', () => {
    const { mounted } = setupStudio({
      profiles: [makeProfile('p1', 'Aurora')],
      activeProfileId: 'p1',
    })
    const savedGlobal = mounted.instance.getSnapshot().workspace.globalDefaults
    act(() => mounted.actions.applyStockDefault())
    let workspace = mounted.instance.getSnapshot().workspace
    expect(workspace.stockMode).toBe(true)
    expect(workspace.activeProfileId).toBeNull()
    expect(workspace.globalDefaults).toEqual(savedGlobal)
    expect(latestSnapshot().visuals.surfaceAlpha).toBe(1)
    expect(latestSnapshot().hasMedia).toBe(false)

    act(() => mounted.actions.setGlobalScalar('surfaceAlpha', 0.42))
    workspace = mounted.instance.getSnapshot().workspace
    expect(workspace.stockMode).toBe(false)
    expect(workspace.globalDefaults.surfaceAlpha).toBe(0.42)
    expect(latestSnapshot().visuals.surfaceAlpha).toBe(0.42)
  })

  it('revokes an exported configuration URL when the studio unmounts', () => {
    const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
    const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
    const createUrl = vi.fn(() => 'blob:theme-export')
    const revokeUrl = vi.fn()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeUrl })
    const { mounted } = setupStudio()
    try {
      fireEvent.click(screen.getByTestId('export-button'))
      expect(createUrl).toHaveBeenCalledTimes(1)
      mounted.view.unmount()
      expect(revokeUrl).toHaveBeenCalledWith('blob:theme-export')
    } finally {
      click.mockRestore()
      if (createDescriptor === undefined) Reflect.deleteProperty(URL, 'createObjectURL')
      else Object.defineProperty(URL, 'createObjectURL', createDescriptor)
      if (revokeDescriptor === undefined) Reflect.deleteProperty(URL, 'revokeObjectURL')
      else Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor)
    }
  })

  it('keeps the editing target on the current profile when a commit cannot be persisted', () => {
    const { mounted } = setupStudio({
      profiles: [makeProfile('p1', 'Aurora'), makeProfile('p2', 'Nebula')],
      activeProfileId: 'p1',
    })
    act(() => mounted.actions.selectProfile('p1'))
    expect(mounted.instance.getSnapshot().editingTarget).toBe('p1')
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    act(() => mounted.actions.selectProfile('p2'))
    expect(mounted.instance.getSnapshot().workspace.activeProfileId).toBe('p1')
    expect(mounted.instance.getSnapshot().editingTarget).toBe('p1')

    act(() => mounted.actions.deleteProfile('p1'))
    expect(mounted.instance.getSnapshot().workspace.profiles.map((profile) => profile.id)).toEqual(['p1', 'p2'])
    expect(mounted.instance.getSnapshot().editingTarget).toBe('p1')

    act(() => mounted.actions.applyStockDefault())
    expect(mounted.instance.getSnapshot().workspace.stockMode).toBe(false)
    expect(mounted.instance.getSnapshot().editingTarget).toBe('p1')
    expect(mounted.instance.getSnapshot().statusMessage).toBe(en['error.storageFull'])
    setItem.mockRestore()
  })
})

describe('performance baselines (opt-in)', () => {
  it.skipIf(!studioPerformanceBenchmarkEnabled())('measures 100/500-card mount and slider-like update costs', () => {
    const results: Array<Record<string, number>> = []
    for (const count of [100, 500]) {
      const profiles = Array.from({ length: count }, (_, index) => makeBenchmarkProfile(index))
      const start = performance.now()
      const { mounted } = setupStudio({ profiles, activeProfileId: profiles[0]!.id })
      const mountMs = performance.now() - start
      const updates: number[] = []
      for (let i = 0; i < 24; i += 1) {
        const before = performance.now()
        act(() => mounted.actions.setGlobalScalar('surfaceAlpha', 0.2 + ((i % 8) / 10)))
        updates.push(performance.now() - before)
      }
      const cardCount = mounted.view.container.querySelectorAll('[data-testid^="profile-card-"]').length
      results.push({
        profileCount: count,
        cardCount,
        mountMs: Number(mountMs.toFixed(2)),
        updateMedianMs: Number(percentile(updates, 0.5).toFixed(2)),
        updateP95Ms: Number(percentile(updates, 0.95).toFixed(2)),
      })
      mounted.view.unmount()
      activeStoreInstance = null
    }
    console.info('DSH_PERF_BASELINE', JSON.stringify({ environment: 'vitest/jsdom', results }))
    expect(results.map((row) => row.cardCount)).toEqual([100, 500])
  }, 30_000)
})

// ── Rotation pool controls ──────────────────────────────────────────────────

describe('rotation pool controls', () => {
  it('keeps a slider gesture on its original profile across scheduled rotation', () => {
    const { mounted } = setupStudio({
      profiles: [makeProfile('p1', 'Aurora', { inRotation: true }), makeProfile('p2', 'Nebula', { inRotation: true })],
      activeProfileId: 'p1',
      rotation: { enabled: true, intervalMinutes: 5, order: 'sequential', lastSwitchedAt: Date.now() },
    })
    act(() => {
      mounted.actions.selectProfile('p1')
      mounted.actions.openLiveTuner()
    })
    const tuner = render(<ThemeLiveTuner useStore={useTestStore} t={t} {...mounted.actions} />)
    const slider = within(tuner.container).getByRole('slider', { name: en['slider.backgroundOpacity'] })
    fireEvent.pointerDown(slider)
    act(() => mocks.schedulers.at(-1)!.onRotate('p2'))
    fireEvent.change(slider, { target: { value: '0.4' } })

    const afterChange = mounted.instance.getSnapshot()
    expect(afterChange.workspace.activeProfileId).toBe('p2')
    expect(afterChange.editingTarget).toBe('p1')
    expect(afterChange.workspace.profiles.find((profile) => profile.id === 'p1')!.overrides.backgroundOpacity).toBe(0.4)
    expect(afterChange.workspace.profiles.find((profile) => profile.id === 'p2')!.overrides.backgroundOpacity).toBeUndefined()

    fireEvent.pointerUp(slider)
    expect(mounted.instance.getSnapshot().editingTarget).toBe('p2')
    tuner.unmount()
  })

  it('multi-selects profiles into the pool, toggles scheduled rotation and rotates manually', () => {
    const { mounted, harness } = setupStudio({
      profiles: [
        makeProfile('p1', 'Aurora', { inRotation: true }),
        makeProfile('p2', 'Nebula', { inRotation: true }),
        makeProfile('p3', 'Cobalt'),
      ],
    })
    harnesses.push(harness)

    const rotationSwitch = screen.getByRole('switch', { name: en['rotation.enable'] })
    expect(rotationSwitch.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByTestId('rotation-pool-count').textContent).toBe('2 in rotation pool')
    expect((screen.getByTestId('profile-rotation-p3') as HTMLInputElement).checked).toBe(false)

    // Join p3 to the rotation pool from its card.
    fireEvent.click(screen.getByTestId('profile-rotation-p3'))
    expect(mounted.instance.getSnapshot().workspace.profiles.find((profile) => profile.id === 'p3')?.inRotation).toBe(
      true,
    )
    expect(screen.getByTestId('rotation-pool-count').textContent).toBe('3 in rotation pool')
    expect((screen.getByTestId('profile-rotation-p3') as HTMLInputElement).checked).toBe(true)

    // Enable scheduled rotation.
    fireEvent.click(rotationSwitch)
    expect(mounted.instance.getSnapshot().workspace.rotation.enabled).toBe(true)
    expect(screen.getByRole('switch', { name: en['rotation.enable'] }).getAttribute('aria-checked')).toBe('true')
    expect(mocks.schedulers[0]!.sync).toHaveBeenCalled()

    // Order + interval controls.
    fireEvent.click(screen.getByRole('button', { name: en['rotation.orderRandom'] }))
    expect(mounted.instance.getSnapshot().workspace.rotation.order).toBe('random')
    fireEvent.click(screen.getByRole('button', { name: t('rotation.intervalValue', { count: 15 }) }))
    expect(mounted.instance.getSnapshot().workspace.rotation.intervalMinutes).toBe(15)

    // Clear Rotation Pool empties the pool and disables manual stepping.
    fireEvent.click(screen.getByRole('button', { name: en['library.clearRotation'] }))
    expect(screen.getByTestId('rotation-pool-count').textContent).toBe('0 in rotation pool')
    expect((screen.getByRole('button', { name: en['rotation.next'] }) as HTMLButtonElement).disabled).toBe(true)

    // Select All for Rotation refills the pool.
    fireEvent.click(screen.getByRole('button', { name: en['library.selectAllRotation'] }))
    expect(screen.getByTestId('rotation-pool-count').textContent).toBe('3 in rotation pool')
    expect((screen.getByTestId('profile-rotation-p1') as HTMLInputElement).checked).toBe(true)

    // Unchecking works too; the pool shrinks again.
    fireEvent.click(screen.getByTestId('profile-rotation-p3'))
    expect(screen.getByTestId('rotation-pool-count').textContent).toBe('2 in rotation pool')
    expect(mounted.instance.getSnapshot().workspace.profiles.find((profile) => profile.id === 'p3')?.inRotation).toBe(
      false,
    )

    // Manual Next goes through the scheduler and activates the returned profile.
    mocks.schedulers[0]!.rotateNow.mockReturnValueOnce('p2')
    fireEvent.click(screen.getByRole('button', { name: en['rotation.next'] }))
    expect(mocks.schedulers[0]!.rotateNow).toHaveBeenLastCalledWith(
      expect.objectContaining({ activeProfileId: null }),
      'next',
    )
    expect(mounted.instance.getSnapshot().workspace.activeProfileId).toBe('p2')
    expect(mounted.instance.getSnapshot().workspace.rotation.lastSwitchedAt).toBeGreaterThan(0)
    expect(screen.getByTestId('active-pill').textContent).toContain('Active: Nebula')

    // With no eligible pool the manual rotation reports a status message instead of switching.
    fireEvent.click(screen.getByTestId('profile-rotation-p1'))
    fireEvent.click(screen.getByTestId('profile-rotation-p2'))
    mocks.schedulers[0]!.rotateNow.mockReturnValueOnce(null)
    const nextButton = screen.getByRole('button', { name: en['rotation.next'] }) as HTMLButtonElement
    expect(nextButton.disabled).toBe(true)
    fireEvent.click(nextButton)
    expect(mounted.instance.getSnapshot().workspace.activeProfileId).toBe('p2')
  })
})

// ── Rotation timing and countdown ───────────────────────────────────────────

describe('rotation timing and countdown', () => {
  it('restarts the countdown whenever the displayed theme changes', () => {
    const old = Date.now() - 25 * 60_000
    const { mounted, harness } = setupStudio({
      profiles: [makeProfile('p1', 'Aurora', { inRotation: true }), makeProfile('p2', 'Nebula', { inRotation: true })],
      activeProfileId: 'p1',
      rotation: { enabled: true, intervalMinutes: 30, order: 'sequential', lastSwitchedAt: old },
    })
    harnesses.push(harness)
    const before = Date.now()
    act(() => mounted.actions.selectProfile('p2'))
    const afterSelect = mounted.instance.getSnapshot().workspace.rotation.lastSwitchedAt
    expect(afterSelect).toBeGreaterThanOrEqual(before)
    expect(afterSelect).toBeLessThanOrEqual(Date.now())
    const sync = mocks.schedulers.at(-1)!.sync
    const lastSyncState = sync.mock.calls.at(-1)?.[0] as { rotation: { lastSwitchedAt: number } } | undefined
    expect(lastSyncState?.rotation.lastSwitchedAt).toBe(afterSelect)

    // Re-selecting the active theme only switches the editing target.
    act(() => mounted.actions.setEditingTarget('global'))
    act(() => mounted.actions.selectProfile('p2'))
    expect(mounted.instance.getSnapshot().workspace.rotation.lastSwitchedAt).toBe(afterSelect)

    // Unrelated settings do not move the anchor either.
    act(() => mounted.actions.updatePerformance({ forceMute: false }))
    expect(mounted.instance.getSnapshot().workspace.rotation.lastSwitchedAt).toBe(afterSelect)

    // Applying the stock default is a wallpaper change too.
    act(() => mounted.actions.applyStockDefault())
    expect(mounted.instance.getSnapshot().workspace.rotation.lastSwitchedAt).toBeGreaterThan(afterSelect)
  })

  it('shows when the next rotation is due and hides it while rotation is off', () => {
    const last = Date.now() - 25 * 60_000
    const { mounted, harness } = setupStudio({
      profiles: [makeProfile('p1', 'Aurora', { inRotation: true }), makeProfile('p2', 'Nebula', { inRotation: true })],
      activeProfileId: 'p1',
      rotation: { enabled: true, intervalMinutes: 30, order: 'sequential', lastSwitchedAt: last },
    })
    harnesses.push(harness)
    const next = last + 30 * 60_000
    const date = new Date(next)
    const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
    const hint = screen.getByTestId('rotation-next-switch')
    expect(hint.textContent).toContain(t('rotation.nextSwitchAt', { time }))
    expect(hint.textContent).toContain(en['rotation.manualResetHint'])

    // Choosing another theme restarts the countdown from now.
    act(() => mounted.actions.selectProfile('p2'))
    const restarted = mounted.instance.getSnapshot().workspace.rotation.lastSwitchedAt + 30 * 60_000
    const restartedDate = new Date(restarted)
    const restartedTime = `${String(restartedDate.getHours()).padStart(2, '0')}:${String(restartedDate.getMinutes()).padStart(2, '0')}`
    expect(screen.getByTestId('rotation-next-switch').textContent).toContain(
      t('rotation.nextSwitchAt', { time: restartedTime }),
    )

    // Turning rotation off hides the hint.
    act(() => mounted.actions.updateRotation({ enabled: false }))
    expect(screen.queryByTestId('rotation-next-switch')).toBeNull()
  })

  it('shows an overdue rotation as switching shortly', () => {
    const { harness } = setupStudio({
      profiles: [makeProfile('p1', 'Aurora', { inRotation: true }), makeProfile('p2', 'Nebula', { inRotation: true })],
      activeProfileId: 'p1',
      rotation: { enabled: true, intervalMinutes: 30, order: 'sequential', lastSwitchedAt: Date.now() - 40 * 60_000 },
    })
    harnesses.push(harness)
    const hint = screen.getByTestId('rotation-next-switch')
    expect(hint.textContent).toContain(en['rotation.nextDueNow'])
    expect(hint.textContent).toContain(en['rotation.manualResetHint'])
  })
})

// ── Tiling / scrim / slider write-through ───────────────────────────────────

describe('tiling, scrim and slider controls', () => {
  it('writes contain-blur / tile / directional scrim overrides and schedules the blur cache', async () => {
    const { mounted, harness } = setupStudio({
      profiles: [
        makeProfile('p1', 'Aurora', {
          media: { ...EMPTY_MEDIA, kind: 'image', blobKey: 'blob-a', thumbKey: 'thumb-a' },
        }),
      ],
    })
    harnesses.push(harness)
    mocks.ensureBlurCacheForMedia.mockClear()
    mocks.ensureBlurCacheForMedia.mockImplementation(async (media: ThemeMedia) => ({
      ...media,
      blurCacheKey: 'blur-a',
    }))

    fireEvent.click(screen.getByTestId('profile-activate-p1'))

    // Inspector sections start collapsed by default; expand the sections needed here.
    const tilingToggle = document.querySelector('[data-section="tiling"] > button') as HTMLButtonElement
    const atmosphereToggle = document.querySelector('[data-section="atmosphere"] > button') as HTMLButtonElement
    expect(tilingToggle.getAttribute('aria-expanded')).toBe('false')
    expect(atmosphereToggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(tilingToggle)
    fireEvent.click(atmosphereToggle)

    const tilingGroup = screen.getByRole('group', { name: en['tiling.label'] })
    const modeButtons = within(tilingGroup).getAllByRole('button')
    // TILING_MODES order: cover, contain, contain-blur, stretch, tile, center.
    expect(modeButtons.map((button) => button.getAttribute('aria-pressed'))).toEqual([
      'true',
      'false',
      'false',
      'false',
      'false',
      'false',
    ])

    fireEvent.click(modeButtons[2]!)
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.tilingMode).toBe('contain-blur')
    expect(within(tilingGroup).getAllByRole('button')[2]!.getAttribute('aria-pressed')).toBe('true')

    await waitFor(() => {
      expect(mounted.instance.getSnapshot().workspace.profiles[0]!.media.blurCacheKey).toBe('blur-a')
    })
    expect(mocks.ensureBlurCacheForMedia).toHaveBeenCalledTimes(1)
    const blurCall = mocks.ensureBlurCacheForMedia.mock.calls[0] as [ThemeMedia] | undefined
    expect(blurCall?.[0].blobKey).toBe('blob-a')

    fireEvent.click(within(tilingGroup).getAllByRole('button')[4]!)
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.tilingMode).toBe('tile')
    expect(within(tilingGroup).getAllByRole('button')[4]!.getAttribute('aria-pressed')).toBe('true')

    // Directional scrims: six options, profile-scoped.
    const scrimGroup = screen.getByRole('group', { name: en['scrim.label'] })
    expect(within(scrimGroup).getAllByRole('button')).toHaveLength(6)
    fireEvent.click(within(scrimGroup).getByRole('button', { name: en['scrim.left'] }))
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.scrimDirection).toBe('left')
    expect(within(scrimGroup).getByRole('button', { name: en['scrim.left'] }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(scrimGroup).getByRole('button', { name: en['scrim.vignette'] }))
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.scrimDirection).toBe('vignette')
    expect(within(scrimGroup).getByRole('button', { name: en['scrim.vignette'] }).getAttribute('aria-pressed')).toBe(
      'true',
    )

    // Gradient scrim range slider writes the scrimRange override.
    const scrimRange = screen.getByRole('slider', { name: en['slider.scrimRange'] })
    fireEvent.change(scrimRange, { target: { value: '0.95' } })
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.scrimRange).toBe(0.95)
    expect(scrimRange.getAttribute('aria-valuetext')).toBe('95%')
    expect(scrimRange.getAttribute('min')).toBe('0')
    expect(scrimRange.getAttribute('max')).toBe('1')
    fireEvent.change(scrimRange, { target: { value: '0' } })
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.scrimRange).toBe(0)
    expect(scrimRange.getAttribute('aria-valuetext')).toBe('0%')

    // Uniform mode ignores range: the slider is hidden and an explanatory note is shown instead.
    fireEvent.click(within(scrimGroup).getByRole('button', { name: en['scrim.uniform'] }))
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.scrimDirection).toBe('uniform')
    expect(screen.queryByRole('slider', { name: en['slider.scrimRange'] })).toBeNull()
    expect(screen.getByText(en['scrim.uniformRangeNote'])).toBeTruthy()
    fireEvent.click(within(scrimGroup).getByRole('button', { name: en['scrim.left'] }))
    expect(screen.getByRole('slider', { name: en['slider.scrimRange'] })).toBeTruthy()

    // Scrim mode switch toggles between gradient scrim and per-region scrim.
    const scrimModeGroup = screen.getByRole('group', { name: en['scrim.mode.label'] })
    fireEvent.click(within(scrimModeGroup).getByRole('button', { name: en['scrim.mode.region'] }))
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.scrimMode).toBe('region')
    expect(screen.queryByRole('group', { name: en['scrim.label'] })).toBeNull()
    const chatScrim = screen.getByRole('slider', { name: en['slider.scrimChat'] })
    fireEvent.change(chatScrim, { target: { value: '0.45' } })
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.scrimChat).toBe(0.45)
    expect(chatScrim.getAttribute('aria-valuetext')).toBe('45%')
    const panelScrim = screen.getByRole('slider', { name: en['slider.scrimPanel'] })
    fireEvent.change(panelScrim, { target: { value: '0.7' } })
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.scrimPanel).toBe(0.7)
    expect(screen.getByRole('slider', { name: en['slider.scrimSidebar'] })).toBeTruthy()
    expect(screen.getByRole('slider', { name: en['slider.scrimRightbar'] })).toBeTruthy()
    expect(screen.getByRole('slider', { name: en['slider.scrimComposer'] })).toBeTruthy()
    expect(screen.getByRole('slider', { name: en['slider.scrimHeader'] })).toBeTruthy()
    fireEvent.click(within(scrimModeGroup).getByRole('button', { name: en['scrim.mode.gradient'] }))
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.scrimMode).toBe('gradient')

    // Chat column backdrop slider (Plan A) lives independently inside Surfaces & Glass.
    const glassToggle = screen.getByRole('button', { name: new RegExp(en['inspector.sectionGlass']) })
    fireEvent.click(glassToggle)
    const chatBackdrop = screen.getByRole('slider', { name: en['slider.chatBackdropAlpha'] })
    fireEvent.change(chatBackdrop, { target: { value: '0.5' } })
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.chatBackdropAlpha).toBe(0.5)
    expect(chatBackdrop.getAttribute('aria-valuetext')).toBe('50%')
    expect(document.querySelector('[data-dct-studio]')).not.toBeNull()

    // Slider drags mark <body data-dsw-sliding> and clear it on release.
    const scale = screen.getByRole('slider', { name: en['slider.scale'] })
    fireEvent.pointerDown(scale)
    expect(document.body.hasAttribute('data-dsw-sliding')).toBe(true)
    fireEvent.pointerUp(scale)
    expect(document.body.hasAttribute('data-dsw-sliding')).toBe(false)
    fireEvent.change(scale, { target: { value: '1.5' } })
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.scale).toBe(1.5)
    expect(scale.getAttribute('aria-valuetext')).toBe('150%')

    // Nine-point anchor grid writes the anchor override.
    const anchorGroup = screen.getByRole('group', { name: en['anchor.label'] })
    expect(within(anchorGroup).getAllByRole('button')).toHaveLength(9)
    fireEvent.click(within(anchorGroup).getByRole('button', { name: en['anchor.top'] }))
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.anchor).toBe('top')

    // Chat alignment segmented control + custom width slider (with Auto notch and wide-mode note).
    const chatAlignGroup = screen.getByRole('group', { name: en['chatAlign.label'] })
    expect(within(chatAlignGroup).getAllByRole('button')).toHaveLength(4)
    fireEvent.click(within(chatAlignGroup).getByRole('button', { name: en['chatAlign.left'] }))
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.chatAlign).toBe('left')
    const chatWidthSlider = screen.getByRole('slider', { name: en['slider.chatMaxWidth'] })
    expect(chatWidthSlider.getAttribute('aria-valuetext')).toBe('80%')
    fireEvent.change(chatWidthSlider, { target: { value: '62' } })
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.chatMaxWidth).toBe(62)
    expect(chatWidthSlider.getAttribute('aria-valuetext')).toBe('62%')
    fireEvent.change(chatWidthSlider, { target: { value: '34' } })
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.chatMaxWidth).toBe(0)
    expect(chatWidthSlider.getAttribute('aria-valuetext')).toBe(en['chatWidth.auto'])
    fireEvent.click(within(chatAlignGroup).getByRole('button', { name: en['chatAlign.wide'] }))
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.chatAlign).toBe('wide')
    expect(screen.queryByRole('slider', { name: en['slider.chatMaxWidth'] })).toBeNull()
    expect(screen.getByText(en['chatWidth.wideNote'])).toBeTruthy()
  })
})

// ── Override affordances, single-field reset, promotion ─────────────────────

describe('override badges, single-field reset and promotion', () => {
  it('shows per-field override affordances, resets a single field, and promotes the profile to global defaults', () => {
    const defaults = createDefaultWorkspace()
    const { mounted, harness } = setupStudio({
      profiles: [
        makeProfile('p1', 'Aurora', {
          media: { ...EMPTY_MEDIA, kind: 'image', blobKey: 'blob-a', dominantAccent: '#ff6600' },
          overrides: { scale: 1.25, surfaceAlpha: 0.7, tilingMode: 'tile', light: { accent: '#ff0000' } },
        }),
      ],
      globalDefaults: { ...defaults.globalDefaults, scale: 1 },
    })
    harnesses.push(harness)
    fireEvent.click(screen.getByTestId('profile-activate-p1'))

    // Expand tiling, atmosphere, and colors sections before asserting inner controls.
    fireEvent.click(document.querySelector('[data-section="tiling"] > button') as HTMLButtonElement)
    fireEvent.click(document.querySelector('[data-section="atmosphere"] > button') as HTMLButtonElement)
    fireEvent.click(document.querySelector('[data-section="colors"] > button') as HTMLButtonElement)

    // 4 overrides: scale, surfaceAlpha, tilingMode, light.accent.
    expect(screen.getByTestId('inspector-override-count').textContent).toBe('4 overridden')
    const scaleField = document.querySelector('[data-field="scale"]') as HTMLElement
    expect(scaleField.getAttribute('data-overridden')).toBe('true')
    expect(within(scaleField).getByText(en['override.badge'])).toBeTruthy()
    const scaleResetLabel = t('override.resetAria', { label: t('slider.scale') })
    fireEvent.click(within(scaleField).getByRole('button', { name: scaleResetLabel }))

    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.scale).toBeUndefined()
    const scaleFieldAfter = document.querySelector('[data-field="scale"]') as HTMLElement
    expect(scaleFieldAfter.getAttribute('data-overridden')).toBe('false')
    expect(within(scaleFieldAfter).queryByText(en['override.badge'])).toBeNull()
    expect(screen.getByTestId('inspector-override-count').textContent).toBe('3 overridden')

    // Non-overridden fields carry no badge.
    const blurField = document.querySelector('[data-field="backgroundBlur"]') as HTMLElement
    expect(blurField.getAttribute('data-overridden')).toBe('false')
    expect(within(blurField).queryByText(en['override.badge'])).toBeNull()

    // Colour-role overrides expose their own badge and reset inside the advanced expander.
    fireEvent.click(screen.getByRole('button', { name: en['colors.advanced'] }))
    const accentRow = document.querySelector('[data-field="role.light.accent"]') as HTMLElement
    expect(accentRow.getAttribute('data-overridden')).toBe('true')
    expect(within(accentRow).getByText(en['override.badge'])).toBeTruthy()
    const accentResetLabel = t('override.resetAria', { label: t('colors.role.accent') })
    fireEvent.click(within(accentRow).getByRole('button', { name: accentResetLabel }))
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.overrides.light?.accent).toBeUndefined()
    expect(screen.getByTestId('inspector-override-count').textContent).toBe('2 overridden')

    // Promote copies the effective profile values into global defaults and clears all overrides.
    fireEvent.click(screen.getByTestId('promote-to-global'))
    const snapshot = mounted.instance.getSnapshot()
    expect(snapshot.workspace.globalDefaults.surfaceAlpha).toBe(0.7)
    expect(snapshot.workspace.globalDefaults.tilingMode).toBe('tile')
    expect(snapshot.workspace.globalDefaults.scale).toBe(1)
    expect(snapshot.workspace.profiles[0]!.overrides).toEqual({})
    expect(snapshot.statusMessage).toBe(en['inspector.promoteSuccess'])
    expect(screen.getByTestId('status-message').textContent).toContain(en['inspector.promoteSuccess'])
    expect(screen.getByTestId('inspector-override-count').textContent).toBe(en['inspector.noOverrides'])
    expect((screen.getByTestId('reset-all-overrides') as HTMLButtonElement).disabled).toBe(true)
  })
})

// ── Performance & safety ────────────────────────────────────────────────────

describe('performance and safety controls', () => {
  it('toggles Reduced Effects from the header button and the performance switch', () => {
    const defaults = createDefaultWorkspace()
    const { mounted, harness } = setupStudio({
      globalDefaults: { ...defaults.globalDefaults, glassBlur: 12 },
      performance: { ...defaults.performance, reducedEffects: false },
    })
    harnesses.push(harness)

    const quickToggle = screen.getByTestId('quick-reduced-effects')
    expect(quickToggle.getAttribute('aria-pressed')).toBe('false')
    expect(quickToggle.textContent).toContain(t('common.off'))
    expect(latestSnapshot().visuals.glassBlur).toBe(12)

    fireEvent.click(quickToggle)
    expect(mounted.instance.getSnapshot().workspace.performance.reducedEffects).toBe(true)
    expect(quickToggle.getAttribute('aria-pressed')).toBe('true')
    expect(latestSnapshot().performance.reducedEffects).toBe(true)
    expect(latestSnapshot().visuals.glassBlur).toBe(0)

    // The Performance section starts collapsed by default; expand it to verify the inner switch.
    const perfToggle = document.querySelector('[data-section="performance"] > button') as HTMLButtonElement
    expect(perfToggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(perfToggle)
    const reducedSwitch = screen.getByTestId('performance-reduced-effects')
    expect(reducedSwitch.getAttribute('role')).toBe('switch')
    expect(reducedSwitch.getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText(en['performance.reducedEffectsActive'])).toBeTruthy()

    fireEvent.click(reducedSwitch)
    expect(mounted.instance.getSnapshot().workspace.performance.reducedEffects).toBe(false)
    expect(latestSnapshot().performance.reducedEffects).toBe(false)
    expect(latestSnapshot().visuals.glassBlur).toBe(12)
    expect(reducedSwitch.getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByText(en['performance.reducedEffectsActive'])).toBeNull()
  })

  it('surfaces system reduced motion for a dynamic wallpaper and lets the user opt out', () => {
    const motion = stubSystemReducedMotion(true)
    const defaults = createDefaultWorkspace()
    const videoProfile = makeProfile('video-1', 'Motion', {
      media: { ...EMPTY_MEDIA, kind: 'video', blobKey: 'video-key', posterKey: 'poster-key' },
    })
    const { harness, mounted } = setupStudio({
      profiles: [videoProfile],
      activeProfileId: 'video-1',
      performance: { ...defaults.performance, ignoreSystemReducedMotion: false },
    })
    harnesses.push(harness)

    const notice = screen.getByTestId('reduced-motion-notice')
    expect(notice.textContent).toContain(en['performance.systemReducedMotionActive'])
    expect(screen.getByTestId('reduced-motion-play-anyway').textContent).toBe(en['performance.systemReducedMotionAction'])

    // The reason is also visible inside the collapsed-by-default Performance section.
    const perfToggle = document.querySelector('[data-section="performance"] > button') as HTMLButtonElement
    fireEvent.click(perfToggle)
    const ignoreSwitch = screen.getByTestId('performance-ignore-system-reduced-motion')
    expect(ignoreSwitch.getAttribute('role')).toBe('switch')
    expect(ignoreSwitch.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByTestId('reduced-motion-panel-note').textContent).toBe(en['performance.systemReducedMotionActive'])

    // One click from the notice turns the persistent override on and resumes the wallpaper.
    fireEvent.click(screen.getByTestId('reduced-motion-play-anyway'))
    expect(mounted.instance.getSnapshot().workspace.performance.ignoreSystemReducedMotion).toBe(true)
    expect(latestSnapshot().performance.ignoreSystemReducedMotion).toBe(true)
    expect(ignoreSwitch.getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByTestId('reduced-motion-notice')).toBeNull()
    expect(screen.queryByTestId('reduced-motion-panel-note')).toBeNull()

    // Turning the override back off restores the notice.
    fireEvent.click(ignoreSwitch)
    expect(mounted.instance.getSnapshot().workspace.performance.ignoreSystemReducedMotion).toBe(false)
    expect(ignoreSwitch.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByTestId('reduced-motion-notice')).toBeTruthy()

    // The notice follows live system preference changes without a reload.
    act(() => {
      motion.query.matches = false
      motion.notify()
    })
    expect(screen.queryByTestId('reduced-motion-notice')).toBeNull()
    act(() => {
      motion.query.matches = true
      motion.notify()
    })
    expect(screen.getByTestId('reduced-motion-notice')).toBeTruthy()
  })

  it('ignores system reduced motion by default in the studio', () => {
    stubSystemReducedMotion(true)
    const defaults = createDefaultWorkspace()
    const videoProfile = makeProfile('video-1', 'Motion', {
      media: { ...EMPTY_MEDIA, kind: 'video', blobKey: 'video-key', posterKey: 'poster-key' },
    })
    const { harness, mounted } = setupStudio({
      profiles: [videoProfile],
      activeProfileId: 'video-1',
      performance: { ...defaults.performance },
    })
    harnesses.push(harness)

    expect(mounted.instance.getSnapshot().workspace.performance.ignoreSystemReducedMotion).toBe(true)
    expect(latestSnapshot().performance.ignoreSystemReducedMotion).toBe(true)
    expect(screen.queryByTestId('reduced-motion-notice')).toBeNull()

    const perfToggle = document.querySelector('[data-section="performance"] > button') as HTMLButtonElement
    fireEvent.click(perfToggle)
    expect(screen.getByTestId('performance-ignore-system-reduced-motion').getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByTestId('reduced-motion-panel-note')).toBeNull()
  })

  it('shows the system reduced-motion notice only when it is the effective cause', () => {
    stubSystemReducedMotion(true)
    const defaults = createDefaultWorkspace()
    const profiles = [
      makeProfile('still-1', 'Still', {
        media: { ...EMPTY_MEDIA, kind: 'image', blobKey: 'image-key' },
      }),
      makeProfile('anim-1', 'Gif', {
        media: { ...EMPTY_MEDIA, kind: 'animated-image', blobKey: 'anim-key', posterKey: 'poster-key' },
      }),
      makeProfile('video-1', 'Motion', {
        media: { ...EMPTY_MEDIA, kind: 'video', blobKey: 'video-key', posterKey: 'poster-key' },
      }),
    ]
    const { harness, mounted } = setupStudio({
      profiles,
      activeProfileId: 'still-1',
      performance: { ...defaults.performance, ignoreSystemReducedMotion: false },
    })
    harnesses.push(harness)

    expect(screen.queryByTestId('reduced-motion-notice')).toBeNull()
    act(() => mounted.actions.selectProfile('anim-1'))
    expect(screen.getByTestId('reduced-motion-notice')).toBeTruthy()
    act(() => mounted.actions.selectProfile('video-1'))
    expect(screen.getByTestId('reduced-motion-notice')).toBeTruthy()

    // Stock mode hides the wallpaper entirely, so there is nothing to explain.
    act(() => mounted.actions.applyStockDefault())
    expect(screen.queryByTestId('reduced-motion-notice')).toBeNull()
    act(() => mounted.actions.selectProfile('video-1'))
    expect(screen.getByTestId('reduced-motion-notice')).toBeTruthy()

    // Reduced Effects owns the freeze (and shows its own note) instead of the system notice.
    act(() => mounted.actions.updatePerformance({ reducedEffects: true }))
    expect(screen.queryByTestId('reduced-motion-notice')).toBeNull()
    act(() => mounted.actions.updatePerformance({ reducedEffects: false }))
    expect(screen.getByTestId('reduced-motion-notice')).toBeTruthy()

    // A media error is explained by the existing error banner, not the system notice.
    act(() => mocks.appliers.at(-1)?.onMediaError?.(true))
    expect(screen.queryByTestId('reduced-motion-notice')).toBeNull()
    expect(screen.getByTestId('media-error')).toBeTruthy()
  })
})

// ── Library: favourites, filters, solid profile ─────────────────────────────

describe('theme library filters and favourites', () => {
  it('sorts favourites first, filters the grid and creates a blank solid-colour profile', () => {
    const { mounted, harness } = setupStudio({
      profiles: [
        makeProfile('p1', 'Aurora'),
        makeProfile('p2', 'Nebula', { favorite: true }),
        makeProfile('p3', 'Cobalt', { inRotation: true }),
      ],
    })
    harnesses.push(harness)

    const cardIds = (): Array<string | null> =>
      screen.getAllByTestId(/^profile-card-/).map((element) => element.getAttribute('data-testid'))
    expect(cardIds()).toEqual(['profile-card-p2', 'profile-card-p1', 'profile-card-p3'])

    fireEvent.click(screen.getByTestId('profile-favorite-p1'))
    expect(cardIds()).toEqual(['profile-card-p1', 'profile-card-p2', 'profile-card-p3'])
    expect(mounted.instance.getSnapshot().workspace.profiles.find((profile) => profile.id === 'p1')?.favorite).toBe(
      true,
    )

    const filterGroup = screen.getByRole('group', { name: en['library.filterLabel'] })
    fireEvent.click(within(filterGroup).getByRole('button', { name: /^Rotation Pool/ }))
    expect(cardIds()).toEqual(['profile-card-p3'])
    fireEvent.click(within(filterGroup).getByRole('button', { name: /^Favorites/ }))
    expect(cardIds()).toEqual(['profile-card-p1', 'profile-card-p2'])
    fireEvent.click(within(filterGroup).getByRole('button', { name: /^All/ }))
    expect(cardIds()).toHaveLength(3)

    // Empty-filter state.
    fireEvent.click(screen.getByTestId('profile-rotation-p3'))
    fireEvent.click(within(filterGroup).getByRole('button', { name: /^Rotation Pool/ }))
    expect(screen.getByText(en['library.emptyFilter'])).toBeTruthy()
    fireEvent.click(within(filterGroup).getByRole('button', { name: /^All/ }))

    // New solid profile is created, activated and opened in the inspector.
    fireEvent.click(screen.getByTestId('new-solid-profile'))
    const snapshot = mounted.instance.getSnapshot()
    expect(snapshot.workspace.profiles).toHaveLength(4)
    const created = snapshot.workspace.profiles[3]!
    expect(created.name).toBe('Solid Color 4')
    expect(created.media.kind).toBe('none')
    expect(created.overrides).toEqual({})
    expect(snapshot.workspace.activeProfileId).toBe(created.id)
    expect(snapshot.editingTarget).toBe(created.id)
    expect(screen.getByRole('heading', { level: 2, name: 'Editing Profile: Solid Color 4' })).toBeTruthy()

    // Duplicating preserves media/overrides but starts outside the rotation pool.
    fireEvent.click(screen.getByTestId('profile-duplicate-p3'))
    const duplicated = mounted.instance.getSnapshot().workspace.profiles.at(-1)!
    expect(duplicated.id).not.toBe('p3')
    expect(duplicated.name).toBe('Cobalt Copy')
    expect(duplicated.inRotation).toBe(false)
    expect(duplicated.media).toEqual(EMPTY_MEDIA)
  })
})

// ── Runtime wiring: keyboard, cross-tab sync, bundles, reset ────────────────

describe('apply(ctx) runtime wiring', () => {
  it('assigns one automatic rotation writer across tabs', () => {
    seedWorkspace({
      profiles: [makeProfile('p1', 'Aurora', { inRotation: true }), makeProfile('p2', 'Nebula', { inRotation: true })],
      activeProfileId: 'p1',
      rotation: { enabled: true, intervalMinutes: 5, order: 'sequential', lastSwitchedAt: Date.now() },
    })
    const firstHarness = createHarness()
    harnesses.push(firstHarness)
    apply(firstHarness.ctx)
    const firstScheduler = mocks.schedulers.at(-1)!

    const secondHarness = createHarness()
    harnesses.push(secondHarness)
    apply(secondHarness.ctx)
    const secondScheduler = mocks.schedulers.at(-1)!
    expect(firstScheduler.sync.mock.calls.at(-1)?.[0].rotation.enabled).toBe(true)
    expect(secondScheduler.sync.mock.calls.at(-1)?.[0].rotation.enabled).toBe(false)

    expect(JSON.parse(window.localStorage.getItem('dsh-custom-theme.rotation')!).owner).toBeTruthy()
  })

  it('rotates with Alt+Shift+T outside editable fields, syncs storage events, and resets/imports bundles', () => {
    const { mounted, harness } = setupStudio({
      profiles: [
        makeProfile('p1', 'Aurora', { inRotation: true }),
        makeProfile('p2', 'Nebula', { inRotation: true }),
      ],
    })
    harnesses.push(harness)
    const scheduler = mocks.schedulers[0]!
    scheduler.rotateNow.mockReturnValue('p2')

    // Alt+Shift+T rotates forward from the page body.
    fireEvent.keyDown(window, { key: 'T', code: 'KeyT', altKey: true, shiftKey: true })
    expect(scheduler.rotateNow).toHaveBeenCalledWith(expect.objectContaining({ activeProfileId: null }), 'next')
    expect(mounted.instance.getSnapshot().workspace.activeProfileId).toBe('p2')
    expect(mounted.instance.getSnapshot().workspace.rotation.lastSwitchedAt).toBeGreaterThan(0)

    // The shortcut is ignored while typing in an editable element.
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    scheduler.rotateNow.mockClear()
    fireEvent.keyDown(input, { key: 't', code: 'KeyT', altKey: true, shiftKey: true })
    expect(scheduler.rotateNow).not.toHaveBeenCalled()
    input.remove()

    // Cross-tab storage events re-hydrate the workspace and re-apply the snapshot.
    const otherTab: ThemeWorkspaceState = {
      ...createDefaultWorkspace(),
      profiles: [makeProfile('p9', 'From Other Tab', { favorite: true })],
      activeProfileId: 'p9',
    }
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY, newValue: JSON.stringify(otherTab) }))
    })
    expect(mounted.instance.getSnapshot().workspace.profiles.map((profile) => profile.name)).toEqual(['From Other Tab'])
    expect(mounted.instance.getSnapshot().workspace.activeProfileId).toBe('p9')
    expect(latestSnapshot()).toMatchObject({ profileId: 'p9' })
    expect(scheduler.sync).toHaveBeenCalled()

    // Export returns a portable bundle and reports status.
    const json = mounted.actions.exportBundle()
    expect(JSON.parse(json).format).toBe('dsh-custom-theme-bundle')
    expect(mounted.instance.getSnapshot().statusMessage).toBe(en['actions.exportSuccess'])

    // Reset All clears custom profiles/persistence and restores the built-in default wallpaper workspace.
    act(() => mounted.actions.resetWorkspace())
    expect(mounted.instance.getSnapshot().workspace.profiles).toHaveLength(BUILTIN_WALLPAPER_IDS.length)
    expect(mounted.instance.getSnapshot().workspace.profiles[0]!.id).toBe(DEFAULT_WALLPAPER_PROFILE_ID)
    expect(mounted.instance.getSnapshot().workspace.activeProfileId).toBe(DEFAULT_WALLPAPER_PROFILE_ID)
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull()
    expect(latestSnapshot()).toMatchObject({ profileId: DEFAULT_WALLPAPER_PROFILE_ID, hasMedia: true })

    // Deleting all built-in starters leaves an empty workspace so import activates the first imported profile.
    for (const id of BUILTIN_WALLPAPER_IDS) {
      act(() => mounted.actions.deleteProfile(BUILTIN_WALLPAPER_PROFILE_IDS[id]))
    }
    expect(mounted.instance.getSnapshot().workspace.profiles).toEqual([])
    expect(mounted.instance.getSnapshot().workspace.activeProfileId).toBeNull()
    expect(screen.getByText(en['library.empty'])).toBeTruthy()

    // Import appends the bundle's profiles and activates the first when nothing is active.
    act(() => mounted.actions.importBundle(json))
    const afterImport = mounted.instance.getSnapshot().workspace
    expect(afterImport.profiles.map((profile) => profile.name)).toEqual(['From Other Tab'])
    expect(afterImport.activeProfileId).toBe(afterImport.profiles[0]!.id)
    expect(mounted.instance.getSnapshot().statusMessage).toBe(en['actions.importSuccess'])

    // Invalid bundle JSON surfaces a status message and leaves the workspace untouched.
    act(() => mounted.actions.importBundle('{ not-json'))
    expect(mounted.instance.getSnapshot().statusMessage).toContain('Import failed')
    expect(mounted.instance.getSnapshot().workspace.profiles).toHaveLength(1)

    // A later export → import round-trip re-keys colliding ids instead of overwriting.
    const roundTrip = mounted.actions.exportBundle()
    act(() => mounted.actions.importBundle(roundTrip))
    const merged = mounted.instance.getSnapshot().workspace.profiles
    expect(merged).toHaveLength(2)
    expect(new Set(merged.map((profile) => profile.id)).size).toBe(2)
    expect(merged.map((profile) => profile.name)).toEqual(['From Other Tab', 'From Other Tab 2'])
  })

  it('merges pending local edits with remote changes and keeps local values on field conflicts', () => {
    const { mounted } = setupStudio({
      profiles: [makeProfile('p1', 'Aurora')],
      activeProfileId: 'p1',
    })
    act(() => mounted.actions.setGlobalScalar('surfaceAlpha', 0.42))
    const otherTab: ThemeWorkspaceState = {
      ...createDefaultWorkspace(),
      profiles: [makeProfile('p9', 'From Other Tab')],
      activeProfileId: 'p9',
      globalDefaults: { ...createDefaultWorkspace().globalDefaults, surfaceAlpha: 0.9 },
    }
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY, newValue: JSON.stringify(otherTab) }))
    })
    const workspace = mounted.instance.getSnapshot().workspace
    expect(workspace.globalDefaults.surfaceAlpha).toBe(0.42)
    expect(workspace.profiles.map((profile) => profile.id)).toEqual(['p9'])
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!).globalDefaults.surfaceAlpha).toBe(0.42)
    expect(mounted.instance.getSnapshot().statusMessage).toBe(en['error.concurrentEdit'])
  })
})

// ── Floating Live Theme Tuner (`shell.overlay` + header trigger) ────────────

describe('floating Live Theme Tuner overlay and triggers', () => {
  it('opens from header trigger, Alt+Shift+E, and Studio button, and tunes all 4 tabs live', () => {
    const selectPanel = vi.fn()
    seedWorkspace({
      activeProfileId: 'p1',
      profiles: [
        makeProfile('p1', 'Aurora', {
          inRotation: true,
          media: { ...EMPTY_MEDIA, kind: 'image', blobKey: 'blob-a', dominantAccent: '#38bdf8' },
        }),
        makeProfile('p2', 'Sakura', {
          inRotation: true,
          media: { ...EMPTY_MEDIA, kind: 'image', blobKey: 'blob-b' },
        }),
      ],
    })
    const harness = createHarness()
    ;(harness.ctx as unknown as { get: (name: string) => unknown }).get = (name) =>
      name === 'layout' ? { selectPanel } : undefined
    harnesses.push(harness)
    apply(harness.ctx)

    const main = harness.registrations.find((r) => r.name === 'main')!
    const overlay = harness.registrations.find((r) => r.name === 'shell.overlay')!
    const headerSlot = harness.registrations.find((r) => r.name === 'conversation.session.header.utilities')!

    const instance = (overlay.spec.store as StoreEngineHandle).create()
    const studioActions = (main.spec.inject as (a: ThemeStudioStoreActions) => ThemeStudioActions)(instance.actions)
    const overlayActions = (overlay.spec.inject as (a: ThemeStudioStoreActions) => ThemeStudioActions)(instance.actions)
    const headerProps = (headerSlot.spec.inject as () => Omit<ThemeHeaderTunerButtonProps, 't'>)()
    activeStoreInstance = instance

    render(
      <>
        <ThemeHeaderTunerButton {...headerProps} t={t} />
        <ThemeLiveTuner useStore={useTestStore} t={t} {...overlayActions} />
      </>,
    )

    // Closed by default: zero floating DOM.
    const headerBtn = screen.getByTestId('live-tuner-header-trigger')
    expect(headerBtn.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByTestId('live-tuner')).toBeNull()

    // Clicking header button opens the floating tuner; Alt+Shift+E toggles it closed and open again.
    fireEvent.click(headerBtn)
    expect(headerBtn.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('live-tuner').hasAttribute('data-dct-studio')).toBe(true)
    expect(screen.getByTestId('live-tuner').hasAttribute('data-dct-live-tuner')).toBe(true)

    fireEvent.keyDown(window, { key: 'E', code: 'KeyE', altKey: true, shiftKey: true })
    expect(screen.queryByTestId('live-tuner')).toBeNull()
    expect(headerBtn.getAttribute('aria-pressed')).toBe('false')

    // Studio "Live Tuner" action opens the overlay and returns from Theme Studio to chat.
    act(() => studioActions.openLiveTuner(true))
    expect(selectPanel).toHaveBeenCalledWith(null)
    const tuner = screen.getByTestId('live-tuner')

    // Switch editing scope to Current Theme and test Scrim tab controls.
    const targetGroup = within(tuner).getByRole('group', { name: en['tuner.targetLabel'] })
    fireEvent.click(within(targetGroup).getByRole('button', { name: en['tuner.targetProfile'] }))
    const scrimSlider = within(tuner).getByRole('slider', { name: en['slider.scrim'] })
    fireEvent.pointerDown(scrimSlider)
    expect(document.body.hasAttribute('data-dsw-sliding')).toBe(true)
    fireEvent.change(scrimSlider, { target: { value: '0.7' } })
    fireEvent.pointerUp(scrimSlider)
    expect(document.body.hasAttribute('data-dsw-sliding')).toBe(false)
    expect(instance.getSnapshot().workspace.profiles[0]!.overrides.scrim).toBe(0.7)
    expect(latestSnapshot().visuals.scrim).toBe(0.7)

    // Switch to Glass tab and adjust chat backdrop live.
    fireEvent.click(within(tuner).getByRole('tab', { name: en['tuner.tabGlass'] }))
    const backdropSlider = within(tuner).getByRole('slider', { name: en['slider.chatBackdropAlpha'] })
    fireEvent.change(backdropSlider, { target: { value: '0.45' } })
    expect(instance.getSnapshot().workspace.profiles[0]!.overrides.chatBackdropAlpha).toBe(0.45)

    // Switch to Framing tab and pick tile mode.
    fireEvent.click(within(tuner).getByRole('tab', { name: en['tuner.tabFraming'] }))
    fireEvent.click(within(tuner).getByRole('button', { name: en['tiling.tile'] }))
    expect(instance.getSnapshot().workspace.profiles[0]!.overrides.tilingMode).toBe('tile')
    const tunerAlignGroup = within(tuner).getByRole('group', { name: en['chatAlign.label'] })
    fireEvent.click(within(tunerAlignGroup).getByRole('button', { name: en['chatAlign.right'] }))
    expect(instance.getSnapshot().workspace.profiles[0]!.overrides.chatAlign).toBe('right')
    expect(latestSnapshot().visuals.chatAlign).toBe('right')
    const tunerWidthSlider = within(tuner).getByRole('slider', { name: en['slider.chatMaxWidth'] })
    fireEvent.change(tunerWidthSlider, { target: { value: '70' } })
    expect(instance.getSnapshot().workspace.profiles[0]!.overrides.chatMaxWidth).toBe(70)
    expect(latestSnapshot().visuals.chatMaxWidth).toBe(70)

    // Switch to Colors tab and apply a dark preset.
    fireEvent.click(within(tuner).getByRole('tab', { name: en['tuner.tabColors'] }))
    // Translated color role labels & dark-mode stock seed swatches (never raw `role.*` keys or white dark-mode seeds).
    expect(within(tuner).queryByText('role.accent')).toBeNull()
    expect(within(tuner).getByLabelText(en['colors.role.accent'])).toBeTruthy()
    expect((within(tuner).getByLabelText(en['colors.role.background']) as HTMLInputElement).value).toBe('#141519')
    expect((within(tuner).getByLabelText(en['colors.role.text']) as HTMLInputElement).value).toBe('#e8eaed')
    fireEvent.click(within(tuner).getByRole('button', { name: en['presets.dark.tokyo'] }))
    expect(instance.getSnapshot().workspace.profiles[0]!.overrides.dark?.preset).toBe('tokyo')

    // Dragging the header updates the floating transform.
    const dragHandle = screen.getByTestId('live-tuner-drag-handle')
    fireEvent.pointerDown(dragHandle, { button: 0, clientX: 500, clientY: 100, pointerId: 1 })
    fireEvent.pointerMove(dragHandle, { clientX: 440, clientY: 150, pointerId: 1 })
    fireEvent.pointerUp(dragHandle, { pointerId: 1 })
    expect(tuner.style.transform).toMatch(/^translate3d\(-60px, 50px, 0(px)?\)$/)

    // Collapsing to pill hides tabs and expanding restores them.
    fireEvent.click(within(tuner).getByRole('button', { name: en['tuner.minimize'] }))
    expect(within(tuner).queryByRole('tablist', { name: en['tuner.title'] })).toBeNull()
    fireEvent.click(within(tuner).getByRole('button', { name: en['tuner.expand'] }))
    expect(within(tuner).getByRole('tablist', { name: en['tuner.title'] })).toBeTruthy()

    // Escape closes the tuner cleanly.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId('live-tuner')).toBeNull()
  })

  it('opens the tuner from the new-session hero frame layer and exposes live region sliders', () => {
    const defaults = createDefaultWorkspace().globalDefaults
    seedWorkspace({
      activeProfileId: null,
      profiles: [],
      globalDefaults: {
        ...defaults,
        scrimMode: 'region',
        scrimChat: 0.5,
        scrimPanel: 0.8,
        scrimSidebar: 0.6,
        scrimRightbar: 0.6,
        scrimComposer: 0,
        scrimHeader: 0.7,
      },
    })
    const harness = createHarness()
    harnesses.push(harness)
    apply(harness.ctx)

    const overlay = harness.registrations.find((r) => r.name === 'shell.overlay')!
    const heroSlot = harness.registrations.find((r) => r.name === 'conversation.hero.frame')!
    const instance = (overlay.spec.store as StoreEngineHandle).create()
    const overlayActions = (overlay.spec.inject as (a: ThemeStudioStoreActions) => ThemeStudioActions)(instance.actions)
    const heroProps = (heroSlot.spec.inject as () => Omit<ThemeHeaderTunerButtonProps, 't'>)()
    activeStoreInstance = instance

    // New-session hero only: the normal conversation header slot is not rendered.
    const view = render(
      <>
        <ThemeHeroTunerFrame {...heroProps} hero t={t}>
          <div data-testid="hero-scroll-body" />
        </ThemeHeroTunerFrame>
        <ThemeLiveTuner useStore={useTestStore} t={t} {...overlayActions} />
      </>,
    )

    const heroBtn = screen.getByTestId('live-tuner-header-trigger')
    expect(screen.getByTestId('hero-scroll-body')).toBeTruthy()
    expect(heroBtn.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByTestId('live-tuner')).toBeNull()

    fireEvent.click(heroBtn)
    expect(heroBtn.getAttribute('aria-pressed')).toBe('true')
    const tuner = screen.getByTestId('live-tuner')
    expect(within(tuner).getByRole('button', { name: en['scrim.mode.region'] }).getAttribute('aria-pressed')).toBe('true')
    for (const labelKey of [
      'slider.scrimChat',
      'slider.scrimPanel',
      'slider.scrimSidebar',
      'slider.scrimRightbar',
      'slider.scrimComposer',
      'slider.scrimHeader',
    ] as const) {
      expect(within(tuner).getByRole('slider', { name: en[labelKey] })).toBeTruthy()
    }

    const chatSlider = within(tuner).getByRole('slider', { name: en['slider.scrimChat'] })
    fireEvent.change(chatSlider, { target: { value: '0.75' } })
    expect(instance.getSnapshot().workspace.globalDefaults.scrimChat).toBe(0.75)
    expect(latestSnapshot().visuals.scrimChat).toBe(0.75)

    fireEvent.click(heroBtn)
    expect(screen.queryByTestId('live-tuner')).toBeNull()

    // The layer must stay inert outside the blank home and never drop its children.
    view.rerender(
      <ThemeHeroTunerFrame {...heroProps} hero={false} t={t}>
        <div data-testid="active-chat-body" />
      </ThemeHeroTunerFrame>,
    )
    expect(screen.getByTestId('active-chat-body')).toBeTruthy()
    expect(screen.queryByTestId('live-tuner-header-trigger')).toBeNull()
  })
})
