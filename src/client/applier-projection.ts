/**
 * Pure projection helpers shared by ThemeApplier.
 *
 * Kept DOM-free so anchor mapping, scrim gradients and modal/popover color
 * baking stay deterministic and easy to cache without touching the host.
 */
import {
  DEFAULT_SCRIM_RANGE,
  SCRIM_RANGE_MAX,
  SCRIM_RANGE_MIN,
  type AnchorPosition,
  type ScrimDirection,
  type VisualSettings,
} from '../theme-schema.ts'
import { mixHex, withAlpha } from './color.ts'

const ANCHOR_CSS_POSITION: Record<AnchorPosition, string> = {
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

/**
 * Map a nine-point focal anchor onto a CSS `background-position` /
 * `object-position` pair.
 */
export function anchorToCssPosition(anchor: AnchorPosition): string {
  return ANCHOR_CSS_POSITION[anchor] ?? ANCHOR_CSS_POSITION.center
}

/**
 * Build the directional readability scrim gradient used by
 * `scrimMode: 'gradient'`. Light mode uses a white veil (`255, 255, 255`) and
 * dark mode a near-black veil (`8, 10, 18`). `range` (`0`–`1`) is the fraction
 * of the viewport reached from the anchored edge: `0` yields `none`, `1` covers
 * the entire viewport evenly, and values in between hold full `alpha` for
 * `range²` before fading to clear at `range`. `uniform` always covers the full
 * viewport and ignores `range`. A zero or negative alpha always yields `none`.
 */
export function buildScrimGradient(
  direction: ScrimDirection,
  alpha: number,
  isDarkTint: boolean,
  range = DEFAULT_SCRIM_RANGE,
): string {
  if (!(alpha > 0)) return 'none'
  const clamped = Math.min(1, alpha)
  const clampedRange = Number.isFinite(range)
    ? Math.min(SCRIM_RANGE_MAX, Math.max(SCRIM_RANGE_MIN, range))
    : DEFAULT_SCRIM_RANGE
  const rgb = isDarkTint ? '8, 10, 18' : '255, 255, 255'
  const solid = `rgba(${rgb}, ${clamped})`
  const full = `linear-gradient(${solid} 0%, ${solid} 100%)`
  if (direction === 'uniform') return full
  if (clampedRange <= SCRIM_RANGE_MIN) return 'none'
  if (clampedRange >= SCRIM_RANGE_MAX) return full
  const clear = `rgba(${rgb}, 0)`
  const covered = Math.round(clampedRange * 100)
  if (covered <= 0) return 'none'
  const solidEnd = Math.round(clampedRange * clampedRange * 100)
  switch (direction) {
    case 'left':
      return `linear-gradient(to right, ${solid} 0%, ${solid} ${solidEnd}%, ${clear} ${covered}%)`
    case 'right':
      return `linear-gradient(to right, ${clear} ${100 - covered}%, ${solid} ${100 - solidEnd}%, ${solid} 100%)`
    case 'top':
      return `linear-gradient(to bottom, ${solid} 0%, ${solid} ${solidEnd}%, ${clear} ${covered}%)`
    case 'bottom':
      return `linear-gradient(to bottom, ${clear} ${100 - covered}%, ${solid} ${100 - solidEnd}%, ${solid} 100%)`
    case 'vignette': {
      const innerClear = 100 - covered
      const outerSolid = 100 - solidEnd
      return `radial-gradient(ellipse at center, ${clear} ${innerClear}%, ${solid} ${outerSolid}%)`
    }
    default:
      return full
  }
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(1, Math.max(0, value))
}

export interface ModalPopoverProjection {
  translucent: boolean
  entries: readonly (readonly [name: string, value: string])[]
}

/** Pure modal/popover token projection, cached by the caller until its inputs change. */
export function buildModalPopoverProjection(visuals: VisualSettings, isFlip: boolean): ModalPopoverProjection {
  const panelLight = visuals.light.panel
  const panelDark = visuals.dark.panel

  const baseL1Light = panelLight !== '' ? panelLight : (isFlip ? '#242426' : '#ffffff')
  const baseL2Light = panelLight !== '' ? mixHex(panelLight, '#ffffff', 0.08) : (isFlip ? '#343437' : '#ffffff')
  const baseL3Light = panelLight !== '' ? mixHex(panelLight, '#ffffff', 0.14) : (isFlip ? '#434347' : '#ffffff')
  const baseOvLight = panelLight !== '' ? mixHex(panelLight, '#ffffff', 0.1) : (isFlip ? '#6e6e73' : '#e9ecf2')
  const baseModLight = panelLight !== '' ? mixHex(panelLight, '#ffffff', 0.06) : (isFlip ? '#434347' : '#f5f6f7')
  const baseNavActiveLight = panelLight !== '' ? mixHex(panelLight, '#151517', 0.1) : (isFlip ? '#43454a' : '#ebeef2')
  const baseNavHoverLight = panelLight !== '' ? mixHex(panelLight, '#151517', 0.05) : (isFlip ? '#353638' : '#f1f3f5')

  const baseL1Dark = panelDark !== '' ? panelDark : '#232324'
  const baseL2Dark = panelDark !== '' ? mixHex(panelDark, '#151517', 0.08) : '#2c2c2e'
  const baseL3Dark = panelDark !== '' ? mixHex(panelDark, '#151517', 0.14) : '#353638'
  const baseOvDark = panelDark !== '' ? mixHex(panelDark, '#151517', 0.1) : '#61666b'
  const baseModDark = panelDark !== '' ? mixHex(panelDark, '#151517', 0.06) : '#353638'
  const baseNavActiveDark = panelDark !== '' ? mixHex(panelDark, '#ffffff', 0.1) : '#43454a'
  const baseNavHoverDark = panelDark !== '' ? mixHex(panelDark, '#ffffff', 0.05) : '#2c2c2e'

  const modalAlpha = clamp01(visuals.modalAlpha)
  const bake = (color: string, alpha: number): string => (alpha >= 1 ? color : withAlpha(color, alpha))
  const entries: [string, string][] = [
    ['--dsw-theme-modal-l1-light', bake(baseL1Light, modalAlpha)],
    ['--dsw-theme-modal-l1-dark', bake(baseL1Dark, modalAlpha)],
    ['--dsw-theme-modal-l2-light', bake(baseL2Light, modalAlpha)],
    ['--dsw-theme-modal-l2-dark', bake(baseL2Dark, modalAlpha)],
    ['--dsw-theme-modal-l3-light', bake(baseL3Light, modalAlpha)],
    ['--dsw-theme-modal-l3-dark', bake(baseL3Dark, modalAlpha)],
    ['--dsw-theme-modal-overlay-light', bake(baseOvLight, modalAlpha)],
    ['--dsw-theme-modal-overlay-dark', bake(baseOvDark, modalAlpha)],
    ['--dsw-theme-modal-mod-light', bake(baseModLight, modalAlpha)],
    ['--dsw-theme-modal-mod-dark', bake(baseModDark, modalAlpha)],
    ['--dsw-theme-modal-nav-active-light', bake(baseNavActiveLight, modalAlpha)],
    ['--dsw-theme-modal-nav-active-dark', bake(baseNavActiveDark, modalAlpha)],
    ['--dsw-theme-modal-nav-hover-light', bake(baseNavHoverLight, modalAlpha)],
    ['--dsw-theme-modal-nav-hover-dark', bake(baseNavHoverDark, modalAlpha)],
  ]

  const popoverAlpha = clamp01(visuals.popoverAlpha)
  const basePopoverHoverLight = panelLight !== ''
    ? mixHex(panelLight, '#151517', 0.06)
    : (isFlip ? '#525257' : '#f1f3f5')
  const basePopoverHoverDark = panelDark !== '' ? mixHex(panelDark, '#ffffff', 0.12) : '#43454a'
  const basePopoverModDark = panelDark !== '' ? mixHex(panelDark, '#ffffff', 0.08) : '#43454a'
  entries.push(
    ['--dsw-theme-popover-l1-light', bake(baseL1Light, popoverAlpha)],
    ['--dsw-theme-popover-l1-dark', bake(baseL1Dark, popoverAlpha)],
    ['--dsw-theme-popover-l2-light', bake(baseL2Light, popoverAlpha)],
    ['--dsw-theme-popover-l2-dark', bake(baseL2Dark, popoverAlpha)],
    ['--dsw-theme-popover-l3-light', bake(baseL3Light, popoverAlpha)],
    ['--dsw-theme-popover-l3-dark', bake(baseL3Dark, popoverAlpha)],
    ['--dsw-theme-popover-mod-light', bake(baseModLight, popoverAlpha)],
    ['--dsw-theme-popover-mod-dark', bake(basePopoverModDark, popoverAlpha)],
    ['--dsw-theme-popover-hover-light', bake(basePopoverHoverLight, popoverAlpha)],
    ['--dsw-theme-popover-hover-dark', bake(basePopoverHoverDark, popoverAlpha)],
  )
  return { translucent: modalAlpha < 1, entries }
}
