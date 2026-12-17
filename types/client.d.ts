/**
 * Public TypeScript declaration for the browser client entry (`dsh-custom-theme/client`).
 */
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'

export type {
  AnchorPosition,
  ColorSchemeBinding,
  MediaKind,
  ModePalette,
  PerformanceConfig,
  RotationConfig,
  RotationOrder,
  ScrimDirection,
  ThemeColorRole,
  ThemeMedia,
  ThemeMode,
  ThemeProfile,
  ThemeWorkspaceState,
  TilingMode,
  VisualOverrides,
  VisualSettings,
} from './index.d.ts'

export declare const PANEL_ID: 'dsh-custom-theme'
export declare const LOCALE_NS: 'customTheme'
export declare const STORAGE_KEY: 'dsh-custom-theme.workspace'
export declare const inject: readonly string[]
export declare function apply(ctx: ClientContext): void
