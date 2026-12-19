/**
 * Reactive UI store for the Theme Studio page.
 *
 * The plugin keeps the authoritative, persisted workspace in its client entry
 * (`./index.ts`) and mirrors it into this store so slot-owned React components
 * re-render through the host's `useStore` binding. The store itself only holds
 * serialisable view state; media blobs never enter it.
 */
import { defineStore } from '@deepseek-ai/dsh-client-store'
import {
  DEFAULT_PERFORMANCE_CONFIG,
  DEFAULT_ROTATION_CONFIG,
  DEFAULT_VISUAL_SETTINGS,
  DEFAULT_WALLPAPER_PROFILE_ID,
  WORKSPACE_VERSION,
  createBuiltinStarterProfiles,
  type BuiltinWallpaperId,
  type PerformanceConfig,
  type RotationConfig,
  type ScalarVisualKey,
  type ThemeColorRole,
  type ThemeMode,
  type ThemeWorkspaceState,
  type VisualSettings,
} from '../theme-schema.ts'

/** `'global'` edits universal defaults; any other value is a profile id. */
export type ThemeEditingTarget = 'global' | string

/** Batch media import progress shown in the library. */
export interface ThemeImportProgress {
  /** 1-based index of the file currently being imported. */
  current: number
  /** Total number of files in the batch. */
  total: number
}

/** View state mirrored into the slot store. */
export interface ThemeStudioState {
  workspace: ThemeWorkspaceState
  editingTarget: ThemeEditingTarget
  mediaError: boolean
  statusMessage: string | null
  importProgress: ThemeImportProgress | null
  /** Whether the floating Live Theme Tuner overlay (`shell.overlay`) is open. */
  liveTunerOpen: boolean
}

/** A pristine workspace preloaded with all built-in starter wallpaper profiles. */
export function createDefaultWorkspace(
  starterNames?: Partial<Record<BuiltinWallpaperId, string>>,
): ThemeWorkspaceState {
  const profiles = createBuiltinStarterProfiles(starterNames)
  return {
    version: WORKSPACE_VERSION,
    activeProfileId: DEFAULT_WALLPAPER_PROFILE_ID,
    stockMode: false,
    globalDefaults: {
      ...DEFAULT_VISUAL_SETTINGS,
      light: { ...DEFAULT_VISUAL_SETTINGS.light },
      dark: { ...DEFAULT_VISUAL_SETTINGS.dark },
    },
    profiles,
    rotation: { ...DEFAULT_ROTATION_CONFIG },
    performance: { ...DEFAULT_PERFORMANCE_CONFIG },
  }
}

/** Store-bound actions as handed to the slot's `inject` callback by the renderer. */
export interface ThemeStudioStoreActions {
  hydrate(next: Partial<ThemeStudioState>): void
  setWorkspace(workspace: ThemeWorkspaceState): void
  setEditingTarget(target: ThemeEditingTarget): void
  setMediaError(failed: boolean): void
  setStatusMessage(message: string | null): void
  setImportProgress(progress: ThemeImportProgress | null): void
  setLiveTunerOpen(open: boolean): void
}

/** The full action surface injected into `ThemeStudioPage` props by `./index.ts`. */
export interface ThemeStudioActions {
  selectProfile(id: string | null): void
  setEditingTarget(target: ThemeEditingTarget): void
  setGlobalScalar<K extends ScalarVisualKey>(key: K, value: VisualSettings[K]): void
  setProfileScalar<K extends ScalarVisualKey>(profileId: string, key: K, value: VisualSettings[K]): void
  resetProfileScalar(profileId: string, key: ScalarVisualKey): void
  setGlobalModeRole(mode: ThemeMode, role: ThemeColorRole, hex: string): void
  setProfileModeRole(profileId: string, mode: ThemeMode, role: ThemeColorRole, hex: string): void
  resetProfileModeRole(profileId: string, mode: ThemeMode, role: ThemeColorRole): void
  resetProfileModePalette(profileId: string, mode: ThemeMode): void
  applyPreset(target: ThemeEditingTarget, mode: ThemeMode, presetId: string): void
  extractPaletteFromProfile(profileId: string): void
  resetAllProfileOverrides(profileId: string): void
  promoteToGlobal(profileId: string): void
  importFiles(files: FileList | File[]): Promise<void>
  cancelImport(): void
  importUrl(url: string): Promise<void>
  createBlankProfile(): void
  replaceProfileMedia(profileId: string, file: File): Promise<void>
  clearProfileMedia(profileId: string): void
  renameProfile(profileId: string, name: string): boolean
  toggleFavorite(profileId: string): void
  toggleInRotation(profileId: string): void
  setAllInRotation(inRotation: boolean): void
  duplicateProfile(profileId: string): void
  deleteProfile(profileId: string): boolean
  updateRotation(patch: Partial<RotationConfig>): void
  rotateNow(direction?: 'next' | 'prev'): void
  updatePerformance(patch: Partial<PerformanceConfig>): void
  exportBundle(): string
  importBundle(json: string): void
  resetWorkspace(): void
  /** Switch to the stock host look with no wallpaper, keeping saved profiles. */
  applyStockDefault(): void
  clearStatus(): void
  clearMediaError(): void
  /** Open the floating Live Tuner; optionally exit Theme Studio back to chat. */
  openLiveTuner(returnToChat?: boolean): void
  closeLiveTuner(): void
  toggleLiveTuner(): void
}

/**
 * Declares the Theme Studio store handle. The harness runtime mints the store
 * instance for the `main` slot and passes its bound actions to `inject`.
 */
export function createThemeStudioStore() {
  return defineStore({
    init: (): ThemeStudioState => ({
      workspace: createDefaultWorkspace(),
      editingTarget: 'global',
      mediaError: false,
      statusMessage: null,
      importProgress: null,
      liveTunerOpen: false,
    }),
    actions: {
      hydrate: (draft: ThemeStudioState, next: Partial<ThemeStudioState>) => {
        Object.assign(draft, next)
      },
      setWorkspace: (draft: ThemeStudioState, workspace: ThemeWorkspaceState) => {
        draft.workspace = workspace
      },
      setEditingTarget: (draft: ThemeStudioState, target: ThemeEditingTarget) => {
        draft.editingTarget = target
      },
      setMediaError: (draft: ThemeStudioState, failed: boolean) => {
        draft.mediaError = failed
      },
      setStatusMessage: (draft: ThemeStudioState, message: string | null) => {
        draft.statusMessage = message
      },
      setImportProgress: (draft: ThemeStudioState, progress: ThemeImportProgress | null) => {
        draft.importProgress = progress
      },
      setLiveTunerOpen: (draft: ThemeStudioState, open: boolean) => {
        draft.liveTunerOpen = open
      },
    },
  })
}
