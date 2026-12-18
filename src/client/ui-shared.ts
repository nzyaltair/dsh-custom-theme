import type { ScrimRegion, ScrimRegionField, ThemeColorRole, ThemeMode } from '../theme-schema.ts'
import type { ThemeLocaleKey } from './locales.ts'

/**
 * Approximate host stock colors used only as the initial value of native
 * `<input type="color">` controls when a role is left blank ("stock").
 */
export const STOCK_COLOR_SEEDS: Record<ThemeMode, Record<ThemeColorRole, string>> = {
  light: {
    accent: '#4d6bfe',
    background: '#ffffff',
    panel: '#f7f8fa',
    input: '#ffffff',
    text: '#1f2329',
    border: '#e5e6eb',
  },
  dark: {
    accent: '#5b7cff',
    background: '#141519',
    panel: '#1c1d21',
    input: '#22242a',
    text: '#e8eaed',
    border: '#2f323b',
  },
}

/** Per-region scrim slider descriptors shared by Theme Studio and the Live Tuner. */
export const SCRIM_REGION_ROWS: ReadonlyArray<{
  region: ScrimRegion
  field: ScrimRegionField
  labelKey: ThemeLocaleKey
  hintKey: ThemeLocaleKey
}> = [
  { region: 'chat', field: 'scrimChat', labelKey: 'slider.scrimChat', hintKey: 'slider.scrimChatHint' },
  { region: 'panel', field: 'scrimPanel', labelKey: 'slider.scrimPanel', hintKey: 'slider.scrimPanelHint' },
  { region: 'sidebar', field: 'scrimSidebar', labelKey: 'slider.scrimSidebar', hintKey: 'slider.scrimSidebarHint' },
  { region: 'rightbar', field: 'scrimRightbar', labelKey: 'slider.scrimRightbar', hintKey: 'slider.scrimRightbarHint' },
  { region: 'composer', field: 'scrimComposer', labelKey: 'slider.scrimComposer', hintKey: 'slider.scrimComposerHint' },
  { region: 'header', field: 'scrimHeader', labelKey: 'slider.scrimHeader', hintKey: 'slider.scrimHeaderHint' },
]

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

export function formatPercent(value: number): string {
  return `${Math.round(value * 100)}%`
}

export function formatSignedPercent(value: number): string {
  const rounded = Math.round(value)
  return `${rounded > 0 ? '+' : ''}${rounded}%`
}
