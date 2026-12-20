/**
 * DOM applier for resolved custom-theme snapshots.
 *
 * Owns exactly one stylesheet (`#dsw-theme-styles`) and one fixed background
 * composition layer (`#dsw-theme-bg`, `z-index: -1`). Every apply projects the
 * snapshot onto `--dsw-theme-*` custom properties and `data-dsw-*` gate
 * attributes, pushes the computed host token overrides into `ctx.theme`, and
 * refreshes the media layers. `dispose()` retracts every write so uninstalling
 * the plugin restores stock DSH exactly.
 *
 * `#root` is deliberately left untouched: no `position` / `z-index` /
 * `backdrop-filter`. A non-none `backdrop-filter` on `#root` would become the
 * containing block of every fixed-position descendant (menus, tooltips,
 * toasts) and a `z-index` would trap those descendants in a stacking context,
 * letting top-level third-party panels paint over DSH dialogs. Pushing the
 * wallpaper layer to `-1` instead keeps fixed overlays at the top level.
 */
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
// Type-only: pulls the ctx.theme Context merge (client bundle purity gate).
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import {
  SCRIM_REGIONS,
  SCRIM_REGION_FIELDS,
  type ResolvedThemeSnapshot,
  type ScrimRegion,
  type TilingMode,
  type VisualSettings,
} from '../theme-schema.ts'
import { anchorToCssPosition, buildModalPopoverProjection, buildScrimGradient, type ModalPopoverProjection } from './applier-projection.ts'
import { isDarkColor, isHexColor, withAlpha } from './color.ts'
import { getBlob } from './media-db.ts'
import {
  accentOnInk,
  buildTokenOverrides,
  bubbleInk,
  composerButtonColors,
  onInk,
  OVERRIDE_SOURCE,
  primaryButtonInk,
  selectionColors,
} from './tokens.ts'

// Keep the applier's existing public helper exports stable for tests and callers.
export { anchorToCssPosition, buildScrimGradient }

/** Background layer element id (the stylesheet targets it). */
export const BG_LAYER_ID = 'dsw-theme-bg'
/** Stylesheet element id owned by this plugin. */
export const STYLE_ID = 'dsw-theme-styles'
const APPLIER_BY_DOCUMENT = new WeakMap<Document, ThemeApplier>()

/** Host dark-mode gate: DSH marks both `<html>` / `<body>` depending on shell. */
const DARK = ':is(html[data-ds-dark-theme], html[data-theme="dark"], body[data-ds-dark-theme], body[data-theme="dark"])'

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

/** Selectors that resolve each text region in the host DOM. */
const SCRIM_REGION_SELECTORS: Record<ScrimRegion, readonly string[]> = {
  chat: [
    '[data-conversation-content][data-conversation-region="chat"][data-content-phase="hero"]',
    '[data-chat-flow]:not([data-step-process-content])',
  ],
  panel: ['[data-global-panel]'],
  sidebar: ['[class*="_sidebarCol"]', '[class*="sidebarCol" i]'],
  rightbar: ['[data-sidebar-right-panel][data-sidebar-right-open]', '[class*="_rightbarCol"]'],
  composer: ['[data-composer-card]'],
  header: ['[class*="_centerCol"] header[data-window-drag]', 'header[data-window-drag]'],
}

const HERO_CHAT_SELECTOR = SCRIM_REGION_SELECTORS.chat[0]!
const SCRIM_TOPOLOGY_SELECTOR = Object.values(SCRIM_REGION_SELECTORS).flat().join(',')

interface ScrimBlockRect {
  left: number
  top: number
  width: number
  height: number
}

/** First visible host element for a region, or `null` when absent. */
function queryRegionElement(region: ScrimRegion): Element | null {
  for (const selector of SCRIM_REGION_SELECTORS[region]) {
    let nodes: NodeListOf<Element>
    try {
      nodes = document.querySelectorAll(selector)
    } catch {
      continue
    }
    for (const node of nodes) {
      const rect = node.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) continue
      if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= window.innerWidth || rect.top >= window.innerHeight) continue
      if (window.getComputedStyle(node).visibility === 'hidden') continue
      return node
    }
  }
  return null
}

/** Return whether a DOM mutation can add, remove, or replace a scrim target. */
function isScrimTopologyMutation(mutation: MutationRecord): boolean {
  if (mutation.type === 'attributes') return true
  if (mutation.type !== 'childList') return false
  for (const node of [...mutation.addedNodes, ...mutation.removedNodes]) {
    if (!(node instanceof Element)) continue
    if (node.matches(SCRIM_TOPOLOGY_SELECTOR) || node.querySelector(SCRIM_TOPOLOGY_SELECTOR) !== null) return true
  }
  return false
}

/** Nearest ancestor that scrolls vertically (used for the chat column's bounds). */
function findVerticalScrollParent(el: Element): Element | null {
  let node = el.parentElement
  while (node !== null && node !== document.body && node !== document.documentElement) {
    const overflowY = window.getComputedStyle(node).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return node
    node = node.parentElement
  }
  return null
}

/** Measure a region in exact integer viewport pixels so adjacent regions tile seamlessly with zero overlap. */
function measureScrimRegion(region: ScrimRegion, el: Element): ScrimBlockRect | null {
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  let { left, top, width, height } = rect
  if (region === 'chat') {
    // The new-session hero body already fills the whole conversation column and
    // includes the composer seat. Keep its full bounds (like the chat scrollport)
    // so the chat scrim never stops halfway; the optional composer scrim overlays
    // the input card independently, exactly as in an active conversation.
    if (!el.matches(HERO_CHAT_SELECTOR)) {
      const scroller = findVerticalScrollParent(el)
      if (scroller !== null) {
        const viewport = scroller.getBoundingClientRect()
        if (viewport.width > 0 && viewport.height > 0) {
          left = viewport.left
          top = viewport.top
          width = viewport.width
          height = viewport.height
        }
      }
    }
    // Align horizontally to the enclosing center column so inner scrollbars or
    // wrapper margins never open a vertical hairline crack against sidebar/rightbar.
    const centerCol = el.closest('[class*="_centerCol"]')
    if (centerCol !== null) {
      const col = centerCol.getBoundingClientRect()
      if (col.width > 0) {
        left = col.left
        width = col.width
      }
    }
  }
  const clampedLeft = Math.max(0, Math.round(left))
  const clampedTop = Math.max(0, Math.round(top))
  const clampedRight = Math.min(window.innerWidth, Math.round(left + width))
  const clampedBottom = Math.min(window.innerHeight, Math.round(top + height))
  if (clampedRight <= clampedLeft || clampedBottom <= clampedTop) return null
  return {
    left: clampedLeft,
    top: clampedTop,
    width: clampedRight - clampedLeft,
    height: clampedBottom - clampedTop,
  }
}

/** Maximum gap (px) closed between adjacent structural regions (borders, splitters, subpixel rounding). */
const MAX_SCRIM_SEAM_GAP = 10

/** CSS transition properties that can move or resize a scrim region. */
const SCRIM_LAYOUT_TRANSITION_PROPS = new Set([
  'width',
  'height',
  'min-width',
  'max-width',
  'transform',
  'left',
  'right',
  'top',
  'bottom',
  'flex-basis',
  'grid-template-columns',
  'padding-top',
  'margin-left',
  'margin-right',
])

/** Lightweight key of every snapshot field that affects `buildTokenOverrides()`. */
function tokenInputKey(snapshot: ResolvedThemeSnapshot): string {
  const { visuals, hasMedia, media } = snapshot
  const l = visuals.light
  const d = visuals.dark
  return [
    hasMedia ? 1 : 0,
    media.isDark ? 1 : 0,
    visuals.surfaceAlpha,
    visuals.sidebarAlpha,
    visuals.inputAlpha,
    visuals.codeAlpha,
    visuals.modalAlpha,
    visuals.popoverAlpha,
    visuals.emphasisAlpha,
    l.accent,
    l.background,
    l.panel,
    l.input,
    l.text,
    l.border,
    d.accent,
    d.background,
    d.panel,
    d.input,
    d.text,
    d.border,
  ].join('|')
}

/** Snap adjacent structural scrim blocks to a shared exact pixel edge so zero hairline cracks remain. */
function snapAdjacentScrimRects(
  rects: Record<ScrimRegion, ScrimBlockRect | null>,
  titlebar: ScrimBlockRect | null,
): void {
  const snapLeftTo = (target: ScrimBlockRect | null, edgeX: number): void => {
    if (target === null) return
    const gap = target.left - edgeX
    if (gap > 0 && gap <= MAX_SCRIM_SEAM_GAP) {
      target.width += gap
      target.left = edgeX
    }
  }
  const snapRightTo = (target: ScrimBlockRect | null, edgeX: number): void => {
    if (target === null) return
    const gap = edgeX - (target.left + target.width)
    if (gap > 0 && gap <= MAX_SCRIM_SEAM_GAP) {
      target.width = edgeX - target.left
    }
  }
  const snapTopTo = (target: ScrimBlockRect | null, edgeY: number): void => {
    if (target === null) return
    const gap = target.top - edgeY
    if (gap > 0 && gap <= MAX_SCRIM_SEAM_GAP) {
      target.height += gap
      target.top = edgeY
    }
  }
  const snapBottomTo = (target: ScrimBlockRect | null, edgeY: number): void => {
    if (target === null) return
    const gap = edgeY - (target.top + target.height)
    if (gap > 0 && gap <= MAX_SCRIM_SEAM_GAP) {
      target.height = edgeY - target.top
    }
  }

  if (titlebar !== null) {
    const titleBottom = titlebar.top + titlebar.height
    snapTopTo(rects.sidebar, titleBottom)
    snapTopTo(rects.header, titleBottom)
    snapTopTo(rects.panel, titleBottom)
    snapTopTo(rects.rightbar, titleBottom)
  }
  if (rects.header !== null) {
    snapTopTo(rects.chat, rects.header.top + rects.header.height)
  }
  if (rects.sidebar !== null) {
    const sidebarRight = rects.sidebar.left + rects.sidebar.width
    snapLeftTo(rects.header, sidebarRight)
    snapLeftTo(rects.chat, sidebarRight)
    snapLeftTo(rects.panel, sidebarRight)
  }
  if (rects.rightbar !== null) {
    const rightbarLeft = rects.rightbar.left
    snapRightTo(rects.header, rightbarLeft)
    snapRightTo(rects.chat, rightbarLeft)
    snapRightTo(rects.panel, rightbarLeft)
  }
  // Snap outer structural edges that sit within a few pixels of the viewport boundary.
  snapLeftTo(rects.sidebar, 0)
  snapBottomTo(rects.sidebar, window.innerHeight)
  snapRightTo(rects.rightbar, window.innerWidth)
  snapBottomTo(rects.rightbar, window.innerHeight)
  if (rects.rightbar === null) {
    snapRightTo(rects.header, window.innerWidth)
    snapRightTo(rects.chat, window.innerWidth)
    snapRightTo(rects.panel, window.innerWidth)
  }
  snapBottomTo(rects.chat, window.innerHeight)
  snapBottomTo(rects.panel, window.innerHeight)
}

/**
 * Measure the Windows custom titlebar strip (`html[data-windows-titlebar]`)
 * painted via `.frame::before` above `header[data-window-drag]` and `.sidebarCol`.
 * Returns `null` on macOS/Web or while fullscreen hides the caption row.
 */
function measureWindowsTitlebar(): ScrimBlockRect | null {
  const root = document.documentElement
  if (!root.hasAttribute('data-windows-titlebar') || root.hasAttribute('data-fullscreen')) {
    return null
  }
  let height = Number.parseFloat(window.getComputedStyle(root).getPropertyValue('--dsh-windows-titlebar-height'))
  if (!Number.isFinite(height) || height <= 0) {
    const frame = document.querySelector('#root [class*="_frame"]')
    if (frame !== null) {
      height = Number.parseFloat(window.getComputedStyle(frame).paddingTop)
    }
  }
  if (!Number.isFinite(height) || height <= 0) return null
  const width = window.innerWidth
  if (width <= 0) return null
  return {
    left: 0,
    top: 0,
    width: Math.round(width),
    height: Math.min(window.innerHeight, Math.round(height)),
  }
}

/** Tiling mode → background-size / repeat and video object-fit mapping. */
const TILING_CSS: Record<TilingMode, { size: string; repeat: string; fit: string }> = {
  cover: { size: 'cover', repeat: 'no-repeat', fit: 'cover' },
  contain: { size: 'contain', repeat: 'no-repeat', fit: 'contain' },
  'contain-blur': { size: 'contain', repeat: 'no-repeat', fit: 'contain' },
  stretch: { size: '100% 100%', repeat: 'no-repeat', fit: 'fill' },
  tile: { size: 'auto', repeat: 'repeat', fit: 'cover' },
  center: { size: 'auto', repeat: 'no-repeat', fit: 'none' },
}

/** Glass backdrop filter shared by every frosted surface (and its narrow cap). */
const GLASS_FILTER = 'var(--dsw-theme-narrow-glass-filter, var(--dsw-theme-glass-filter, none))'

/**
 * Static sheet. The background layer is pushed to `z-index: -1` so it paints
 * below all content but above the body background — surfaces painted with
 * translucent tokens still show the wallpaper through, and no stacking context
 * is created on #root.
 *
 * Three-layer composition inside `#dsw-theme-bg`:
 * 1. `.dct-bg-fallback`: base color + `fallbackGradient` (also the decode-error fallback).
 * 2. `.dct-bg-blur-backdrop` (only `contain-blur`), `.dct-bg-image`, `<video class="dct-bg-video">`.
 * 3. `.dct-bg-scrim`: full-viewport / directional readability veil (`gradient` mode).
 *    `.dct-bg-scrim-block`: layout-aligned per-region veils (`region` mode).
 *
 * All host-layout rules below are gated on `data-dsw-*` attributes or scoped to
 * specific host containers so stock DSH is untouched while the plugin is idle.
 */
const SHEET = `
/* ── Background composition layer ─────────────────────────────────────────── */
#${BG_LAYER_ID} {
  position: fixed;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  overflow: hidden;
  background: transparent;
  contain: strict;
}
#${BG_LAYER_ID} > * {
  position: absolute;
  pointer-events: none;
}
#${BG_LAYER_ID} .dct-bg-fallback {
  inset: 0;
  background-color: var(--dsw-theme-bg-base-light, #ffffff);
  background-image: var(--dsw-theme-fallback-image, none);
  background-position: center;
  background-size: cover;
  background-repeat: no-repeat;
}
${DARK} #${BG_LAYER_ID} .dct-bg-fallback {
  background-color: var(--dsw-theme-bg-base-dark, #151517);
}
#${BG_LAYER_ID} .dct-bg-blur-backdrop {
  display: none;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center;
}
#${BG_LAYER_ID}[data-dct-tiling="contain-blur"] .dct-bg-blur-backdrop[data-dct-blur="pre"],
#${BG_LAYER_ID}[data-dct-tiling="contain-blur"] .dct-bg-blur-backdrop[data-dct-blur="css"] {
  display: block;
}
#${BG_LAYER_ID} .dct-bg-blur-backdrop[data-dct-blur="css"] {
  filter: blur(40px);
  transform: scale(1.2);
}
#${BG_LAYER_ID} .dct-bg-image {
  inset: var(--dsw-theme-media-inset, 0px);
  background-image: var(--dsw-theme-bg-image, none);
  background-size: var(--dsw-theme-bg-size, cover);
  background-repeat: var(--dsw-theme-bg-repeat, no-repeat);
  background-position: var(--dsw-theme-bg-position, 50% 50%);
  opacity: var(--dsw-theme-bg-opacity, 1);
  filter: var(--dsw-theme-bg-filter, none);
  transform: translateZ(0) translate(
    calc(var(--dsw-theme-narrow-offset-x, var(--dsw-theme-offset-x, 0%))),
    calc(var(--dsw-theme-narrow-offset-y, var(--dsw-theme-offset-y, 0%)))
  ) scale(var(--dsw-theme-scale, 1));
}
#${BG_LAYER_ID} .dct-bg-video {
  display: none;
  top: var(--dsw-theme-media-inset, 0px);
  left: var(--dsw-theme-media-inset, 0px);
  width: calc(100% + var(--dsw-theme-media-grow, 0px));
  height: calc(100% + var(--dsw-theme-media-grow, 0px));
  object-fit: var(--dsw-theme-video-fit, cover);
  object-position: var(--dsw-theme-bg-position, 50% 50%);
  opacity: var(--dsw-theme-bg-opacity, 1);
  filter: var(--dsw-theme-bg-filter, none);
  transform: translateZ(0) translate(
    calc(var(--dsw-theme-narrow-offset-x, var(--dsw-theme-offset-x, 0%))),
    calc(var(--dsw-theme-narrow-offset-y, var(--dsw-theme-offset-y, 0%)))
  ) scale(var(--dsw-theme-scale, 1));
  background: transparent;
}
#${BG_LAYER_ID}[data-dct-video] .dct-bg-video {
  display: block;
  will-change: transform, opacity;
}
body[data-dsw-sliding] #${BG_LAYER_ID} :is(.dct-bg-image, .dct-bg-video) {
  will-change: transform, opacity;
}
#${BG_LAYER_ID} .dct-bg-scrim {
  inset: 0;
  background: var(--dsw-theme-scrim-light, none);
}
${DARK} #${BG_LAYER_ID} .dct-bg-scrim {
  background: var(--dsw-theme-scrim-dark, none);
}
#${BG_LAYER_ID} .dct-bg-scrim-block {
  display: none;
  border-radius: 0;
  background: rgba(255, 255, 255, var(--dct-scrim-block-alpha, 0));
}
${DARK} #${BG_LAYER_ID} .dct-bg-scrim-block {
  background: rgba(8, 10, 18, var(--dct-scrim-block-alpha, 0));
}
#${BG_LAYER_ID} .dct-bg-scrim-block[data-dct-scrim-region="composer"] {
  border-radius: 14px;
}

/* ── Windows desktop host frame punch-out ──────────────────────────────────
   In DSH desktop on Windows, [data-windows-titlebar] adds an opaque
   "background: var(--dsw-specific-sidebar-fill)" to the three-column outer
   frame (._frame) and its titlebar drag strip (:before). Because that frame
   encloses the whole viewport it hides the wallpaper on the main canvas until
   surfaceAlpha lowers the sidebar fill. When background media is active
   (data-dsw-has-bg), punch out the outer frame to transparent so the wallpaper
   reveals through on the main canvas, while letting :before keep the host's
   --dsw-specific-sidebar-fill (already driven by sidebarAlpha) so the top
   caption strip and left sidebar form one seamless, color-matched chrome. */
html[data-dsw-has-bg][data-windows-titlebar] [class*="_frame"],
html[data-dsw-has-bg] [data-windows-titlebar] [class*="_frame"] {
  background: transparent !important;
}

/* ── Right-sidebar fullscreen backdrop & occluded-column suppression ───────
   1. Third-party skin adapters paint an opaque
      "background-color: rgb(from var(--dsw-alias-bg-base) r g b / 1) !important"
      on [data-sidebar-right-panel="fullscreen"][data-sidebar-right-open].
      With --dsw-alias-bg-base punched to transparent, CSS relative color
      elevates it to solid #000000. Higher (#root) specificity keeps the
      fullscreen shell transparent.
   2. DSH keeps _centerCol (and on non-Windows non-drawer shells _sidebarCol
      and _leadingSeat) mounted behind the fullscreen rightbar, relying on an
      opaque --dsw-alias-bg-base to hide them. When media or translucency makes
      them visible, hide those columns with opacity: 0 + visibility: hidden +
      pointer-events: none (never display: none, which would break grid tracks
      and reset scroll position). On Windows the fullscreen panel stops at the
      sidebar edge so _sidebarCol stays visible; in narrow drawer mode
      ([data-sidebar-drawer], z-index 71) the drawer stays above fullscreen. */
html:is([data-dsw-has-bg], [data-dsw-translucent-surface]) #root [data-sidebar-right-panel="fullscreen"][data-sidebar-right-open] {
  background: transparent !important;
}
html:is([data-dsw-has-bg], [data-dsw-translucent-surface]) #root [class*="_frame"][data-rightbar-fullscreen] > [class*="_centerCol"] {
  opacity: 0 !important;
  visibility: hidden !important;
  pointer-events: none !important;
}
html:not([data-windows-titlebar]):is([data-dsw-has-bg], [data-dsw-translucent-surface]) body:not([data-windows-titlebar]) #root [class*="_frame"][data-rightbar-fullscreen]:not([data-sidebar-drawer]) > :is([class*="_sidebarCol"], [class*="_leadingSeat"]) {
  opacity: 0 !important;
  visibility: hidden !important;
  pointer-events: none !important;
}

/* ── Text selection & focus ────────────────────────────────────────────────
   Dedicated global and bubble selection pairs per mode so bubble-scoped
   brand overrides never cause white-on-white / black-on-black highlights. */
#root ::selection {
  background: var(--dsw-theme-selection-bg-light, var(--dsw-alias-brand-primary));
  color: var(--dsw-theme-selection-fg-light, var(--dsw-alias-label-primary-foreground));
}
#root :is([class*="_bubble"], [class*="bubble" i]):not([data-side]):not([data-portal])::selection,
#root :is([class*="_bubble"], [class*="bubble" i]):not([data-side]):not([data-portal]) ::selection {
  background: var(--dsw-theme-bubble-selection-bg-light, var(--dsw-alias-brand-primary));
  color: var(--dsw-theme-bubble-selection-fg-light, var(--dsw-alias-label-primary-foreground));
}
${DARK} #root ::selection {
  background: var(--dsw-theme-selection-bg-dark, var(--dsw-alias-brand-primary));
  color: var(--dsw-theme-selection-fg-dark, var(--dsw-alias-label-primary-foreground));
}
${DARK} #root :is([class*="_bubble"], [class*="bubble" i]):not([data-side]):not([data-portal])::selection,
${DARK} #root :is([class*="_bubble"], [class*="bubble" i]):not([data-side]):not([data-portal]) ::selection {
  background: var(--dsw-theme-bubble-selection-bg-dark, var(--dsw-alias-brand-primary));
  color: var(--dsw-theme-bubble-selection-fg-dark, var(--dsw-alias-label-primary-foreground));
}
#root :focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}
/* Freeze transitions only on themed layers during active slider drags so rapid
   updates stay at 60fps without triggering whole-document style invalidation. */
body[data-dsw-sliding] :is(
  #${BG_LAYER_ID},
  #${BG_LAYER_ID} > *,
  #root [class*="_sidebarCol"],
  #root [class*="_sidebarCol"]::before,
  #root [data-composer-card],
  #root [data-composer-card]::before,
  #root [data-chat-flow],
  #root [data-chat-flow]::before
) {
  transition-duration: 0s !important;
}

/* ── User-message bubble legibility ────────────────────────────────────────
   Bubbles paint their background with --dsw-specific-bubble and their text
   with the global --dsw-alias-label-primary (no bubble foreground token).
   Inline reference chips (.refChip) use --dsw-alias-state-business-primary,
   so pointing the brand/business foreground tokens at the bubble ink keeps
   chips readable. Tooltip bubbles ([data-side], [data-portal]) are excluded. */
#root :is([class*="_bubble"], [class*="bubble" i]):not([data-side]):not([data-portal]) {
  --dsw-alias-state-business-primary: var(--dsw-alias-label-primary);
  --dsw-alias-brand-primary: var(--dsw-alias-label-primary);
  --dsw-alias-label-primary-foreground: var(--dsw-alias-label-primary-inverted);
}
#root :is([class*="_bubble"], [class*="bubble" i]):not([data-side]):not([data-portal]) [class*="refChip"] {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent);
  padding: 1px 6px;
  border-radius: 6px;
  text-decoration: underline;
  text-underline-offset: 2px;
}
html:not([data-ds-dark-theme]):not([data-theme="dark"]) body[data-dsw-bubble-ink-light]:not([data-ds-dark-theme]):not([data-theme="dark"]) #root :is([class*="_bubble"], [class*="bubble" i]):not([data-side]):not([data-portal]) {
  --dsw-alias-label-primary: var(--dsw-theme-bubble-ink-light);
  --dsw-alias-label-secondary: var(--dsw-theme-bubble-ink-light);
  --dsw-alias-state-business-primary: var(--dsw-theme-bubble-ink-light);
  --dsw-alias-brand-primary: var(--dsw-theme-bubble-ink-light);
  --dsw-alias-label-primary-inverted: var(--dsw-theme-bubble-ink-fg-light);
  --dsw-alias-label-primary-foreground: var(--dsw-theme-bubble-ink-fg-light);
}
html:not([data-ds-dark-theme]):not([data-theme="dark"]) body[data-dsw-bubble-ink-light]:not([data-ds-dark-theme]):not([data-theme="dark"]) #root :is([class*="_bubble"], [class*="bubble" i]):not([data-side]):not([data-portal]) a {
  color: inherit;
  text-decoration: underline;
}
:is(html[data-ds-dark-theme], html[data-theme="dark"]) body[data-dsw-bubble-ink-dark] #root :is([class*="_bubble"], [class*="bubble" i]):not([data-side]):not([data-portal]),
:is(body[data-ds-dark-theme], body[data-theme="dark"])[data-dsw-bubble-ink-dark] #root :is([class*="_bubble"], [class*="bubble" i]):not([data-side]):not([data-portal]) {
  --dsw-alias-label-primary: var(--dsw-theme-bubble-ink-dark);
  --dsw-alias-label-secondary: var(--dsw-theme-bubble-ink-dark);
  --dsw-alias-state-business-primary: var(--dsw-theme-bubble-ink-dark);
  --dsw-alias-brand-primary: var(--dsw-theme-bubble-ink-dark);
  --dsw-alias-label-primary-inverted: var(--dsw-theme-bubble-ink-fg-dark);
  --dsw-alias-label-primary-foreground: var(--dsw-theme-bubble-ink-fg-dark);
}
:is(html[data-ds-dark-theme], html[data-theme="dark"]) body[data-dsw-bubble-ink-dark] #root :is([class*="_bubble"], [class*="bubble" i]):not([data-side]):not([data-portal]) a,
:is(body[data-ds-dark-theme], body[data-theme="dark"])[data-dsw-bubble-ink-dark] #root :is([class*="_bubble"], [class*="bubble" i]):not([data-side]):not([data-portal]) a {
  color: inherit;
  text-decoration: underline;
}

/* ── Scoped on-accent foreground ink ───────────────────────────────────────
   When the user customizes accent, rebind --dsw-alias-label-primary-foreground
   ONLY on controls whose background is --dsw-alias-brand-primary /
   --dsw-alias-button-primary-fill, leaving neutral label-primary consumers
   (QuestionComposer checkboxes, step indicators, danger buttons) on global
   text. Covers both #root and body-level portals. */
html:not([data-ds-dark-theme]):not([data-theme="dark"]) body[data-dsw-accent-ink-light]:not([data-ds-dark-theme]):not([data-theme="dark"]) :is(
  button:is([class*="_primary"]:not([class*="danger" i]), [class*="_info"], [class*="_chipActive"]),
  a[class*="_primary"],
  [role="switch"][aria-checked="true"],
  input:checked + [class*="_indicator"],
  [data-dsw-accent-surface]
) {
  --dsw-alias-label-primary-foreground: var(--dsw-theme-accent-ink-light);
}
:is(html[data-ds-dark-theme], html[data-theme="dark"]) body[data-dsw-accent-ink-dark] :is(
  button:is([class*="_primary"]:not([class*="danger" i]), [class*="_info"], [class*="_chipActive"]),
  a[class*="_primary"],
  [role="switch"][aria-checked="true"],
  input:checked + [class*="_indicator"],
  [data-dsw-accent-surface]
),
:is(body[data-ds-dark-theme], body[data-theme="dark"])[data-dsw-accent-ink-dark] :is(
  button:is([class*="_primary"]:not([class*="danger" i]), [class*="_info"], [class*="_chipActive"]),
  a[class*="_primary"],
  [role="switch"][aria-checked="true"],
  input:checked + [class*="_indicator"],
  [data-dsw-accent-surface]
) {
  --dsw-alias-label-primary-foreground: var(--dsw-theme-accent-ink-dark);
}

/* ── Solid tags ────────────────────────────────────────────────────────────
   DSH's stock Tag pairs background: var(--dsw-alias-label-primary) with
   color: var(--dsw-alias-bg-layer-3). That surface token turns translucent
   (or fully transparent at surfaceAlpha: 0), making solid tag text vanish.
   Enforce the inverted label ink on all solid tags. */
:is(#root, body) [data-tone='solid'] {
  color: var(--dsw-alias-label-primary-inverted) !important;
}

/* ── dsh-better-sidebar switch thumbs & solid buttons ──────────────────────
   Gated behind data-dsw-translucent-modal (modalAlpha < 1) and scoped inside
   dialog containers so stock opaque mode and external switches stay untouched.
   Checked switch thumbs bind to the computed primary-fill ink; resting solid
   button labels use --dsw-alias-label-primary-inverted and hovered copy
   buttons use the computed primary-hover ink. */
html[data-dsw-translucent-modal]:not([data-ds-dark-theme]):not([data-theme="dark"]) body:not([data-ds-dark-theme]):not([data-theme="dark"]) :is([role="dialog"], [aria-modal="true"], [data-shortcut-modal="settings"]) :is(
  [class*="_cardOn"] [class*="_cardSwitchThumb"],
  input:checked + [class*="_switchTrack"] [class*="_switchThumb"]
) {
  background: var(--dsw-theme-primary-fill-ink-light) !important;
}
html[data-dsw-translucent-modal]:is([data-ds-dark-theme], [data-theme="dark"]) :is([role="dialog"], [aria-modal="true"], [data-shortcut-modal="settings"]) :is(
  [class*="_cardOn"] [class*="_cardSwitchThumb"],
  input:checked + [class*="_switchTrack"] [class*="_switchThumb"]
),
html[data-dsw-translucent-modal] body:is([data-ds-dark-theme], [data-theme="dark"]) :is([role="dialog"], [aria-modal="true"], [data-shortcut-modal="settings"]) :is(
  [class*="_cardOn"] [class*="_cardSwitchThumb"],
  input:checked + [class*="_switchTrack"] [class*="_switchThumb"]
) {
  background: var(--dsw-theme-primary-fill-ink-dark) !important;
}
html[data-dsw-translucent-modal] :is([class*="_popupDialog"], [class*="_pluginModal"]) button:is([class$="_done"], [class*="_done "], [class*="_done_"]),
html[data-dsw-translucent-modal] :is([class*="_popupDialog"], [class*="_pluginModal"]) button[class*="_pluginCopyBtn"] {
  color: var(--dsw-alias-label-primary-inverted) !important;
}
html[data-dsw-translucent-modal]:not([data-ds-dark-theme]):not([data-theme="dark"]) body:not([data-ds-dark-theme]):not([data-theme="dark"]) [class*="_pluginModal"] button[class*="_pluginCopyBtn"]:hover {
  color: var(--dsw-theme-primary-hover-ink-light) !important;
}
html[data-dsw-translucent-modal]:is([data-ds-dark-theme], [data-theme="dark"]) [class*="_pluginModal"] button[class*="_pluginCopyBtn"]:hover,
html[data-dsw-translucent-modal] body:is([data-ds-dark-theme], [data-theme="dark"]) [class*="_pluginModal"] button[class*="_pluginCopyBtn"]:hover {
  color: var(--dsw-theme-primary-hover-ink-dark) !important;
}

/* ── Deliverables & changed-files cards ────────────────────────────────────
   DSH hardcodes --changes-fill / --deliverable-fill to static opaque neutrals;
   remap them to alias module/hover tokens so they follow surfaceAlpha. */
:is(html, body) :is([class*="card" i], [class*="root" i], [class*="file" i], [class*="header" i], [class*="deliverable" i], [class*="changes" i]),
:is(html, body) [class*="kuvljq"],
:is(html, body) [class*="flL80G"] {
  --changes-fill: var(--dsw-alias-bg-module-platform) !important;
  --changes-hover: var(--dsw-alias-interactive-bg-hover-solid) !important;
  --deliverable-fill: var(--dsw-alias-bg-module-platform) !important;
  --deliverable-hover: var(--dsw-alias-interactive-bg-hover-solid) !important;
}

/* ── dsh-context light-mode canvas & control-track compatibility ───────────
   dsh-context binds --lc-canvas / --lc-control-track in light mode to a static
   opaque neutral. When media or translucent surfaces are active, remap them
   to the semantic alias tokens so the context panel follows surfaceAlpha. */
html:is([data-dsw-has-bg], [data-dsw-translucent-surface]):not([data-ds-dark-theme]):not([data-theme="dark"]) body:not([data-ds-dark-theme]):not([data-theme="dark"]) {
  --lc-canvas: var(--dsw-alias-bg-base);
  --lc-control-track: var(--dsw-alias-bg-layer-2);
}

/* ── Menu & popover surfaces ───────────────────────────────────────────────
   DSH MenuSurface sets background: var(--dsw-menu-surface-fill) and
   backdrop-filter: var(--dsw-menu-backdrop-filter). Menu containers are
   matched case-sensitively ([class$="_menu"], [class*="_menu "], [class*="_menu_"],
   [class*="_submenu"]) so sidebar trigger buttons like .moreMenu are never
   caught. Scope inner layer/fill/hover tokens to popoverAlpha permanently so
   item hover/selection highlights and jobs popover rows stay visible even when
   surfaceAlpha is 0%, and clear the macOS opaque ._backing layer. */
[data-menu-material],
:is(#root, body) [data-menu-material] {
  --dsw-menu-surface-fill: var(--dsw-specific-menu) !important;
  --dsw-alias-menu-group-header-fill: transparent !important;
}
:where(#root, body) :is([data-menu-backing], [data-menu-material] > [class*="_backing"]) {
  background: transparent !important;
}
:where(#root, body) :is(
  [data-menu-material],
  [data-trigger-menu],
  [role="menu"],
  [role="listbox"],
  [class$="_menu"],
  [class*="_menu "],
  [class*="_menu_"],
  [class*="_submenu"],
  [class*="popover" i]
) {
  --dsw-menu-surface-fill: var(--dsw-specific-menu) !important;
  --dsw-alias-menu-group-header-fill: transparent !important;
  --dsw-alias-bg-layer-1: var(--dsw-theme-popover-l1-light);
  --dsw-alias-bg-layer-2: var(--dsw-theme-popover-l2-light);
  --dsw-alias-bg-layer-3: var(--dsw-theme-popover-l3-light);
  --dsw-alias-fill-l1: var(--dsw-theme-popover-mod-light);
  --dsw-alias-fill-l2: var(--dsw-theme-popover-mod-light);
  --dsw-alias-interactive-bg-hover: var(--dsw-theme-popover-hover-light);
  --dsw-alias-interactive-bg-hover-solid: var(--dsw-theme-popover-hover-light);
}
${DARK} :is(
  [data-menu-material],
  [data-trigger-menu],
  [role="menu"],
  [role="listbox"],
  [class$="_menu"],
  [class*="_menu "],
  [class*="_menu_"],
  [class*="_submenu"],
  [class*="popover" i]
) {
  --dsw-alias-bg-layer-1: var(--dsw-theme-popover-l1-dark);
  --dsw-alias-bg-layer-2: var(--dsw-theme-popover-l2-dark);
  --dsw-alias-bg-layer-3: var(--dsw-theme-popover-l3-dark);
  --dsw-alias-fill-l1: var(--dsw-theme-popover-mod-dark);
  --dsw-alias-fill-l2: var(--dsw-theme-popover-mod-dark);
  --dsw-alias-interactive-bg-hover: var(--dsw-theme-popover-hover-dark);
  --dsw-alias-interactive-bg-hover-solid: var(--dsw-theme-popover-hover-dark);
}

/* ── Modals & Settings dialog (independent modalAlpha) ─────────────────────
   Settings panel ([data-shortcut-modal="settings"]) and native modals
   ([role="dialog"]) read --dsw-alias-bg-layer-2. When surfaceAlpha is 0% a
   globally baked layer-2 turns dialogs transparent and unreadable, so scope
   modal layer tokens to modalAlpha values. Backdrop masks/overlays are
   excluded. Ancestor scoping must stay specificity-free: :where(#root, body)
   contributes zero ID weight, so the dark-mode rule below can still override
   the light modal background for body-level portals. Only modal/dialog root
   containers are matched — never broad panel/dialog substring selectors. */
:where(#root, body) :is(
  [role="dialog"],
  [aria-modal="true"],
  [data-shortcut-modal="settings"],
  [class$="_dialog"],
  [class*="_dialog "]
):not([class*="overlay" i]):not([class*="mask" i]) {
  --dsw-alias-bg-layer-1: var(--dsw-theme-modal-l1-light);
  --dsw-alias-bg-layer-2: var(--dsw-theme-modal-l2-light);
  --dsw-alias-bg-layer-3: var(--dsw-theme-modal-l3-light);
  --dsw-alias-bg-overlay: var(--dsw-theme-modal-overlay-light);
  --dsw-alias-bg-module-platform: var(--dsw-theme-modal-mod-light);
  --dsw-specific-sidebar-nav-item-active: var(--dsw-theme-modal-nav-active-light);
  --dsw-specific-sidebar-nav-item-hover: var(--dsw-theme-modal-nav-hover-light);
  background: var(--dsw-theme-modal-l2-light) !important;
}
html[data-dsw-glass-blur] :where(#root, body) :is(
  [role="dialog"],
  [aria-modal="true"],
  [data-shortcut-modal="settings"],
  [class$="_dialog"],
  [class*="_dialog "]
):not([class*="overlay" i]):not([class*="mask" i]) {
  backdrop-filter: ${GLASS_FILTER};
  -webkit-backdrop-filter: ${GLASS_FILTER};
}
${DARK} :is(
  [role="dialog"],
  [aria-modal="true"],
  [data-shortcut-modal="settings"],
  [class$="_dialog"],
  [class*="_dialog "]
):not([class*="overlay" i]):not([class*="mask" i]) {
  --dsw-alias-bg-layer-1: var(--dsw-theme-modal-l1-dark);
  --dsw-alias-bg-layer-2: var(--dsw-theme-modal-l2-dark);
  --dsw-alias-bg-layer-3: var(--dsw-theme-modal-l3-dark);
  --dsw-alias-bg-overlay: var(--dsw-theme-modal-overlay-dark);
  --dsw-alias-bg-module-platform: var(--dsw-theme-modal-mod-dark);
  --dsw-specific-sidebar-nav-item-active: var(--dsw-theme-modal-nav-active-dark);
  --dsw-specific-sidebar-nav-item-hover: var(--dsw-theme-modal-nav-hover-dark);
  background: var(--dsw-theme-modal-l2-dark) !important;
}

/* ── Sidebar column: navigation tokens, frosted glass via ::before ─────────
   backdrop-filter lives on the ::before pseudo-element, NEVER on _sidebarCol
   or SidebarRoot directly: a filter on the column would become the containing
   block of the Windows titlebar toggle buttons (position: fixed) and trap
   them inside the sidebar. Host SlotOutlet wraps content in
   <div data-slot="sidebar" style="display: contents">, so the pass-through
   rules below reach both direct children and slotted content, lifting them
   above the pseudo-element and punching out SidebarRoot's duplicate fill. */
:is(#root, body) :is([class*="_sidebarCol"], [class*="sidebarCol" i]) {
  position: relative;
  --dsw-alias-interactive-bg-hover: var(--dsw-specific-sidebar-nav-item-active);
  --dsw-alias-interactive-bg-active: var(--dsw-specific-sidebar-nav-item-active);
  --dsw-alias-markdown-tag: var(--dsw-specific-sidebar-nav-item-active);
  --dsw-alias-button-elevated-fill: var(--dsw-specific-sidebar-nav-item-active);
  --dsw-alias-button-floating-hover: var(--dsw-specific-sidebar-nav-item-hover);
}
html[data-dsw-glass-blur] :is(#root, body) :is([class*="_sidebarCol"], [class*="sidebarCol" i])::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 0;
  backdrop-filter: ${GLASS_FILTER};
  -webkit-backdrop-filter: ${GLASS_FILTER};
}
:is(#root, body) :is([class*="_sidebarCol"], [class*="sidebarCol" i]) > :not([data-slot]),
:is(#root, body) :is([class*="_sidebarCol"], [class*="sidebarCol" i]) > [data-slot] > * {
  position: relative;
  background: transparent !important;
}
:is(#root, body) :is([class*="_sidebarCol"], [class*="sidebarCol" i]) > :not([data-slot]) > *,
:is(#root, body) :is([class*="_sidebarCol"], [class*="sidebarCol" i]) > [data-slot] > * > * {
  position: relative;
}
:is(#root, body) :is([class*="_sidebarCol"], [class*="sidebarCol" i]) :is([class*="_sessionRow"], [class*="sessionRow" i], [class*="_panelRow"], [class*="panelRow" i], button):hover:not(:is([class*="_selected"], [class*="selected" i], [class*="_panelActive"], [class*="panelActive" i], [class*="_tabActive"], [class*="tabActive" i])) {
  --dsw-alias-interactive-bg-hover: var(--dsw-specific-sidebar-nav-item-hover);
}
:where(#root, body) :is([class*="_tabActive"], [class*="tabActive" i]):hover {
  --dsw-alias-interactive-bg-hover: var(--dsw-alias-interactive-bg-active);
}
/* Host session-list bottom fade (._fade) paints a linear-gradient to
   --dsw-specific-sidebar-fill on top of the sidebar; when sidebarAlpha < 1
   that double-composites into a visible opaque stripe above the account
   footer. Hide it while the sidebar is translucent. */
body[data-dsw-translucent-sidebar] #root :is([class*="_sidebarCol"], [class*="sidebarCol" i]) :is([class$="_fade"], [class*="_fade "]) {
  display: none;
}

/* ── Component-level frosted glass ─────────────────────────────────────────
   glassBlur frosts only UI surfaces and never the background layer.
   IMPORTANT: the composer card ([data-composer-card]) hosts
   [data-composer-overlay] (slash command menu positioned at
   "bottom: calc(100% + 4px)" outside the card's box). Applying backdrop-filter
   directly to the card makes it a CSS Backdrop Root and clips the slash
   menu's backdrop-filter to 0px. Frost the card via ::before instead so the
   overlay is never clipped. */
:where(#root, body) :is([data-composer-card], [class*="_card"]:has([class*="_input"])) {
  position: relative;
}
html[data-dsw-glass-blur] :where(#root, body) :is([data-composer-card], [class*="_card"]:has([class*="_input"]))::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  z-index: 0;
  backdrop-filter: ${GLASS_FILTER};
  -webkit-backdrop-filter: ${GLASS_FILTER};
}
:where(#root, body) :is([data-composer-card], [class*="_card"]:has([class*="_input"])) > :not([data-composer-overlay]):not([data-slot]),
:where(#root, body) :is([data-composer-card], [class*="_card"]:has([class*="_input"])) > [data-slot] > * {
  position: relative;
  z-index: 1;
}
:where(#root, body) :is([data-composer-card], [class*="_card"]:has([class*="_input"])) > [data-composer-overlay] {
  z-index: 2;
}
/* Translucent composer buttons: scope inputAlpha-baked button fills & hovers
   strictly to the composer card so global --dsw-alias-button-info-fill (used
   as text color on QuestionComposer "推荐" badges and DirectoryBrowser
   selected icons) and --dsw-alias-button-primary-fill (dialog submit buttons)
   stay opaque. */
html:not([data-ds-dark-theme]):not([data-theme="dark"]) body[data-dsw-translucent-input]:not([data-ds-dark-theme]):not([data-theme="dark"]) :is([data-composer-card], [class*="_card"]:has([class*="_input"])) {
  --dsw-alias-button-primary-fill: var(--dsw-theme-composer-primary-fill-light);
  --dsw-alias-button-primary-hover: var(--dsw-theme-composer-primary-hover-light);
  --dsw-alias-button-info-fill: var(--dsw-theme-composer-info-fill-light);
  --dsw-alias-button-info-hover: var(--dsw-theme-composer-info-hover-light);
}
:is(html[data-ds-dark-theme], html[data-theme="dark"]) body[data-dsw-translucent-input] :is([data-composer-card], [class*="_card"]:has([class*="_input"])),
:is(body[data-ds-dark-theme], body[data-theme="dark"])[data-dsw-translucent-input] :is([data-composer-card], [class*="_card"]:has([class*="_input"])) {
  --dsw-alias-button-primary-fill: var(--dsw-theme-composer-primary-fill-dark);
  --dsw-alias-button-primary-hover: var(--dsw-theme-composer-primary-hover-dark);
  --dsw-alias-button-info-fill: var(--dsw-theme-composer-info-fill-dark);
  --dsw-alias-button-info-hover: var(--dsw-theme-composer-info-hover-dark);
}
html[data-dsw-glass-blur] :where(#root, body) :is(
  [class*="_fileCard"],
  [class*="_bubble"]:not([data-side]):not([data-portal]),
  [data-code-block]
) {
  backdrop-filter: ${GLASS_FILTER};
  -webkit-backdrop-filter: ${GLASS_FILTER};
}

/* ── Chat text-column backdrop panel (Plan A) ──────────────────────────────
   Painted on the outer chat column ([data-chat-flow]:not([data-step-process-content]))
   via ::before with isolation: isolate so the column gains a translucent/frosted
   reading backdrop without shifting layout, double-boxing nested tool-step
   groups, or creating a fixed-position containing block. */
html[data-dsw-has-bg][data-dsw-chat-backdrop] #root [data-chat-flow]:not([data-step-process-content]) {
  position: relative;
  isolation: isolate;
}
html[data-dsw-has-bg][data-dsw-chat-backdrop] #root [data-chat-flow]:not([data-step-process-content])::before {
  content: "";
  position: absolute;
  inset: -10px -14px;
  border-radius: 16px;
  background: var(--dsw-theme-chat-backdrop-light, transparent);
  border: 1px solid var(--dsw-theme-chat-backdrop-border-light, transparent);
  pointer-events: none;
  z-index: -1;
}
html[data-dsw-has-bg][data-dsw-chat-backdrop][data-dsw-glass-blur] #root [data-chat-flow]:not([data-step-process-content])::before {
  backdrop-filter: ${GLASS_FILTER};
  -webkit-backdrop-filter: ${GLASS_FILTER};
}
:is(html[data-ds-dark-theme], html[data-theme="dark"])[data-dsw-has-bg][data-dsw-chat-backdrop] #root [data-chat-flow]:not([data-step-process-content])::before,
html[data-dsw-has-bg][data-dsw-chat-backdrop] :is(body[data-ds-dark-theme], body[data-theme="dark"]) #root [data-chat-flow]:not([data-step-process-content])::before {
  background: var(--dsw-theme-chat-backdrop-dark, transparent);
  border-color: var(--dsw-theme-chat-backdrop-border-dark, transparent);
}
html[data-dsw-has-bg][data-dsw-chat-backdrop] #root [data-chat-flow]:not([data-step-process-content]):not(:has(> :not([data-text-interaction-surface]):not([data-slot]), > [data-slot] > :not(:empty)))::before {
  display: none;
}
/* Right sidebar reading backdrop (Plan A): uses isolation: isolate without
   overriding position so both docked push and fullscreen modes stay intact. */
html[data-dsw-has-bg][data-dsw-chat-backdrop] #root [data-sidebar-right-panel][data-sidebar-right-open] {
  isolation: isolate;
}
html[data-dsw-has-bg][data-dsw-chat-backdrop] #root [data-sidebar-right-panel][data-sidebar-right-open]::before {
  content: "";
  position: absolute;
  inset: 0;
  background: var(--dsw-theme-chat-backdrop-light, transparent);
  border-left: 1px solid var(--dsw-theme-chat-backdrop-border-light, transparent);
  pointer-events: none;
  z-index: -1;
}
html[data-dsw-has-bg][data-dsw-chat-backdrop][data-dsw-glass-blur] #root [data-sidebar-right-panel][data-sidebar-right-open]::before {
  backdrop-filter: ${GLASS_FILTER};
  -webkit-backdrop-filter: ${GLASS_FILTER};
}
:is(html[data-ds-dark-theme], html[data-theme="dark"])[data-dsw-has-bg][data-dsw-chat-backdrop] #root [data-sidebar-right-panel][data-sidebar-right-open]::before,
html[data-dsw-has-bg][data-dsw-chat-backdrop] :is(body[data-ds-dark-theme], body[data-theme="dark"]) #root [data-sidebar-right-panel][data-sidebar-right-open]::before {
  background: var(--dsw-theme-chat-backdrop-dark, transparent);
  border-left-color: var(--dsw-theme-chat-backdrop-border-dark, transparent);
}

/* ── Narrow / split-screen auto degradation ────────────────────────────────
   Under 760px with data-dsw-narrow-degrade, zero the background offsets and
   cap backdrop glass blur so split-screen stays smooth. The indirection
   variables are only declared inside this media query, so wider viewports
   fall back to the raw --dsw-theme-offset-* / --dsw-theme-glass-filter. */
@media (max-width: 760px) {
  html[data-dsw-narrow-degrade] {
    --dsw-theme-narrow-offset-x: 0%;
    --dsw-theme-narrow-offset-y: 0%;
    --dsw-theme-narrow-glass-filter: var(--dsw-theme-glass-filter-narrow, none);
  }
  html[data-dsw-narrow-degrade] :is(
    [data-menu-material],
    [data-trigger-menu],
    [role="menu"],
    [role="listbox"],
    [class$="_menu"],
    [class*="_menu "],
    [class*="_menu_"],
    [class*="_submenu"],
    [class*="popover" i]
  ) {
    --dsw-menu-backdrop-filter: var(--dsw-theme-narrow-glass-filter, none) !important;
  }
  html[data-dsw-has-bg][data-dsw-chat-backdrop] #root [data-chat-flow]:not([data-step-process-content])::before {
    inset: 0;
  }
}

/* ── Chat column alignment & custom max-width ──────────────────────────────
   Aligns the conversation transcript column, docked composer card, attached
   queue/todo docks, and hero composer stack along a shared horizontal axis so
   users can frame conversations beside asymmetric wallpaper subjects. Embedded
   panes (._embeddedBody) are excluded so narrow subagent/preview panes keep
   their own frame-relative width. */
html[data-dsw-chat-width] #root [class*="_body"]:not([class*="_embeddedBody"]) {
  --dsh-chat-content-width: clamp(320px, calc((var(--dsh-conversation-column-width, 100%) - 64px) * var(--dsw-theme-chat-width-ratio)), 100%) !important;
  --dsh-composer-card-max-width: min(calc(var(--dsh-chat-content-width) + 32px), 100%) !important;
}
html[data-dsw-chat-align="wide"] #root [class*="_body"]:not([class*="_embeddedBody"]) {
  --dsh-chat-content-width: 100% !important;
  --dsh-composer-card-max-width: 100% !important;
}
html[data-dsw-chat-align="wide"] #root [data-chat-flow]:not([data-step-process-content]) {
  max-width: 100% !important;
  margin-left: 0 !important;
  margin-right: 0 !important;
}
html[data-dsw-chat-align="wide"] #root [class*="_composerHero"] {
  width: 100% !important;
  align-self: stretch !important;
}
html[data-dsw-chat-align="left"] #root [data-chat-flow]:not([data-step-process-content]) {
  margin-left: 0 !important;
  margin-right: auto !important;
}
html[data-dsw-chat-align="left"] #root div:has(> [data-composer-card]) {
  align-items: flex-start !important;
}
html[data-dsw-chat-align="left"] #root [data-queue-dock] {
  margin-left: calc(var(--dsh-composer-side-clearance, 16px) + var(--dsh-composer-dock-inset, 8px)) !important;
  margin-right: auto !important;
}
html[data-dsw-chat-align="left"] #root [data-testid="todo-panel"] {
  margin-left: calc(var(--dsh-composer-side-clearance, 16px) + 2 * var(--dsh-composer-dock-inset, 8px)) !important;
  margin-right: auto !important;
}
html[data-dsw-chat-align="left"] #root [class*="_composerHero"] {
  align-self: flex-start !important;
}
html[data-dsw-chat-align="right"] #root [data-chat-flow]:not([data-step-process-content]) {
  margin-left: auto !important;
  margin-right: 0 !important;
}
html[data-dsw-chat-align="right"] #root div:has(> [data-composer-card]) {
  align-items: flex-end !important;
}
html[data-dsw-chat-align="right"] #root [data-queue-dock] {
  margin-left: auto !important;
  margin-right: calc(var(--dsh-composer-side-clearance, 16px) + var(--dsh-composer-dock-inset, 8px)) !important;
}
html[data-dsw-chat-align="right"] #root [data-testid="todo-panel"] {
  margin-left: auto !important;
  margin-right: calc(var(--dsh-composer-side-clearance, 16px) + 2 * var(--dsh-composer-dock-inset, 8px)) !important;
}
html[data-dsw-chat-align="right"] #root [class*="_composerHero"] {
  align-self: flex-end !important;
}
/* Host width-resize handles assume a centered column; hide them in non-centered modes. */
html[data-dsw-chat-align] #root [class*="_widthHandle"] {
  display: none !important;
}
`

type MediaRole = 'live' | 'poster' | 'blur'
type BlurBackdropMode = 'pre' | 'css' | 'none'

interface ResolvedRole {
  key: string
  url: string
  /** True when the URL is an ObjectURL this applier must revoke. */
  owned: boolean
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(1, Math.max(0, value))
}

function cssUrl(url: string): string {
  return `url("${url.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}")`
}

function safeRevoke(url: string): void {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url)
  }
}

function safeCreateObjectUrl(blob: Blob): string | undefined {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return undefined
  return URL.createObjectURL(blob)
}

/**
 * Projects one resolved theme snapshot onto the document. Replaces the host
 * token override layer on every apply and retracts everything in `dispose()`.
 */
export class ThemeApplier {
  /**
   * Notified when the background video stops being playable (unsupported
   * codec, decode error) or becomes playable again. Surfaces a self-check
   * hint in the studio instead of leaving an invisible broken background.
   */
  onMediaError?: (failed: boolean, reason?: string) => void

  private readonly style: HTMLStyleElement
  private readonly layer: HTMLDivElement
  private readonly fallbackEl: HTMLDivElement
  private readonly blurEl: HTMLImageElement
  private readonly imageEl: HTMLDivElement
  private readonly videoEl: HTMLVideoElement
  private readonly scrimEl: HTMLDivElement
  private readonly scrimBlocks: Record<ScrimRegion, HTMLDivElement>
  private readonly titlebarScrimBlock: HTMLDivElement

  private snapshot: ResolvedThemeSnapshot | undefined
  private removeOverrides: (() => void) | undefined
  private lastTokenInputKey = ''
  private lastTokensSignature = ''
  /** Pure color projections for the current token inputs; avoids recomputing them on unrelated slider ticks. */
  private derivedProjection: {
    key: string
    selection: ReturnType<typeof selectionColors>
    bubbleInk: ReturnType<typeof bubbleInk>
    bubbleInkFg: { light: string | null; dark: string | null }
    accentInk: ReturnType<typeof accentOnInk>
    primaryInk: ReturnType<typeof primaryButtonInk>
    composerButtons: ReturnType<typeof composerButtonColors>
    modalPopover: ModalPopoverProjection
  } | undefined
  private readonly rootVarCache = new Map<string, string>()
  private readonly bodyVarCache = new Map<string, string>()
  private readonly attrOwnership = new Map<Element, Map<string, { original: string | null; written: string | null }>>()
  private readonly varOwnership = new Map<HTMLElement, Map<string, {
    original: string
    originalPriority: string
    written: string
    writtenPriority: string
  }>>()
  private windowFocused = true
  private reducedMotionQuery: MediaQueryList | undefined
  private disposed = false
  /** Host theme preference this applier changed, kept only for conditional rollback. */
  private forcedThemePreference: { original: string; applied: string } | undefined

  private scrimTracking = false
  private scrimResizeObserver: ResizeObserver | undefined
  private scrimMutationObserver: MutationObserver | undefined
  private scrimRaf = 0
  private readonly scrimObserved = new Set<Element>()
  private scrimGeometryCache: {
    rects: Record<ScrimRegion, ScrimBlockRect | null>
    titlebarRect: ScrimBlockRect | null
    targets: Element[]
    measuredRegions: Set<ScrimRegion>
    titlebarMeasured: boolean
    contextKey: string
  } | undefined
  private readonly scrimSignatures: Record<ScrimRegion, string> = {
    chat: '',
    panel: '',
    sidebar: '',
    rightbar: '',
    composer: '',
    header: '',
  }
  private titlebarScrimSignature = ''

  private readonly roles: Record<MediaRole, ResolvedRole | undefined> = {
    live: undefined,
    poster: undefined,
    blur: undefined,
  }
  private readonly requested: Record<MediaRole, string> = { live: '', poster: '', blur: '' }
  private mediaGeneration = 0
  private lastKind = 'none'
  private videoSrc = ''
  private videoActive = false
  private videoFailed = false
  private mediaErrorFailed = false
  private blurSrc = ''

  private readonly onVisibilityChange = (): void => {
    this.refreshPlayback()
  }

  private readonly onWindowBlur = (): void => {
    this.windowFocused = false
    this.refreshPlayback()
  }

  private readonly onWindowFocus = (): void => {
    this.windowFocused = true
    this.refreshPlayback()
  }

  private readonly onReducedMotionChange = (): void => {
    this.refreshPlayback()
  }

  private readonly onVideoError = (): void => {
    if (this.snapshot === undefined || this.snapshot.media.kind !== 'video') return
    this.videoFailed = true
    this.reportMediaError(true, 'decode')
    this.renderMedia()
  }

  private readonly onVideoLoaded = (): void => {
    if (!this.videoFailed) return
    this.videoFailed = false
    this.reportMediaError(false)
    this.renderMedia()
  }

  private readonly onScrimViewportChange = (): void => {
    this.scheduleScrimRefresh()
  }

  private readonly onScrimMutations = (mutations: MutationRecord[]): void => {
    if (mutations.some(isScrimTopologyMutation)) this.scheduleScrimRefresh()
  }

  private readonly onScrimTransitionEnd = (event: TransitionEvent): void => {
    if (SCRIM_LAYOUT_TRANSITION_PROPS.has(event.propertyName)) {
      this.scheduleScrimRefresh()
    }
  }

  /**
   * @param ctx - client context providing the theme service.
   */
  constructor(private readonly ctx: ClientContext) {
    APPLIER_BY_DOCUMENT.get(document)?.dispose()
    this.style = document.createElement('style')
    this.style.id = STYLE_ID
    this.style.textContent = SHEET
    document.head.append(this.style)

    this.layer = document.createElement('div')
    this.layer.id = BG_LAYER_ID
    this.layer.setAttribute('aria-hidden', 'true')

    this.fallbackEl = document.createElement('div')
    this.fallbackEl.className = 'dct-bg-fallback'
    this.blurEl = document.createElement('img')
    this.blurEl.className = 'dct-bg-blur-backdrop'
    this.blurEl.alt = ''
    this.blurEl.setAttribute('aria-hidden', 'true')
    this.blurEl.setAttribute('draggable', 'false')
    this.blurEl.setAttribute('data-dct-blur', 'none')
    this.imageEl = document.createElement('div')
    this.imageEl.className = 'dct-bg-image'
    this.videoEl = document.createElement('video')
    this.videoEl.className = 'dct-bg-video'
    this.videoEl.muted = true
    this.videoEl.loop = true
    this.videoEl.playsInline = true
    this.videoEl.setAttribute('muted', '')
    this.videoEl.setAttribute('loop', '')
    this.videoEl.setAttribute('playsinline', '')
    this.videoEl.setAttribute('aria-hidden', 'true')
    this.scrimEl = document.createElement('div')
    this.scrimEl.className = 'dct-bg-scrim'

    this.scrimBlocks = {
      chat: this.createScrimBlock('chat'),
      panel: this.createScrimBlock('panel'),
      sidebar: this.createScrimBlock('sidebar'),
      rightbar: this.createScrimBlock('rightbar'),
      composer: this.createScrimBlock('composer'),
      header: this.createScrimBlock('header'),
    }
    this.titlebarScrimBlock = this.createScrimBlock('titlebar')
    this.layer.append(
      this.fallbackEl,
      this.blurEl,
      this.imageEl,
      this.videoEl,
      this.scrimEl,
      ...SCRIM_REGIONS.map((region) => this.scrimBlocks[region]),
      this.titlebarScrimBlock,
    )
    document.body.prepend(this.layer)

    this.windowFocused = typeof document.hasFocus === 'function' ? document.hasFocus() : true
    if (typeof window.matchMedia === 'function') {
      this.reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
      this.reducedMotionQuery.addEventListener?.('change', this.onReducedMotionChange)
    }
    document.addEventListener('visibilitychange', this.onVisibilityChange)
    window.addEventListener('blur', this.onWindowBlur)
    window.addEventListener('focus', this.onWindowFocus)
    this.videoEl.addEventListener('error', this.onVideoError)
    this.videoEl.addEventListener('loadeddata', this.onVideoLoaded)
    APPLIER_BY_DOCUMENT.set(document, this)
  }

  /**
   * Apply a resolved snapshot: rebuild the host token override layer, refresh
   * every `--dsw-theme-*` variable and `data-dsw-*` gate, and sync the media
   * layers. `undefined` (state not loaded yet) applies the stock defaults.
   *
   * @param snapshot - resolved snapshot or undefined while loading.
   */
  apply(snapshot: ResolvedThemeSnapshot | undefined): void {
    this.snapshot = snapshot

    // Replace the token override layer only when the computed host tokens
    // actually changed — avoids rebuilding the host stylesheet on every tick
    // while dragging scrim, text-shadow, backdrop, or framing sliders.
    const nextInputKey = snapshot === undefined ? '' : tokenInputKey(snapshot)
    if (nextInputKey !== this.lastTokenInputKey) {
      this.lastTokenInputKey = nextInputKey
      const tokens = snapshot === undefined ? undefined : buildTokenOverrides(snapshot)
      const hasTokens = tokens !== undefined && Object.keys(tokens).length > 0
      const nextSignature = hasTokens ? JSON.stringify(tokens) : ''
      if (nextSignature !== this.lastTokensSignature) {
        this.lastTokensSignature = nextSignature
        const oldRemove = this.removeOverrides
        this.removeOverrides = hasTokens ? this.ctx.theme.overrideTokens(OVERRIDE_SOURCE, tokens) : undefined
        oldRemove?.()
      }
    }

    if (snapshot === undefined) {
      this.resetDocumentState()
      this.syncMedia()
      return
    }

    const { visuals, media, performance } = snapshot
    const isFlip = snapshot.hasMedia && media.isDark
    const derivedKey = [
      nextInputKey,
      media.dominantAccent,
      visuals.scrimMode,
      visuals.scrim,
      visuals.scrimChat,
      visuals.chatBackdropAlpha,
    ].join('|')
    let derived = this.derivedProjection
    if (derived === undefined || derived.key !== derivedKey) {
      const ink = bubbleInk(snapshot)
      derived = {
        key: derivedKey,
        selection: selectionColors(snapshot),
        bubbleInk: ink,
        bubbleInkFg: {
          light: ink.light === null ? null : onInk(ink.light),
          dark: ink.dark === null ? null : onInk(ink.dark),
        },
        accentInk: accentOnInk(snapshot),
        primaryInk: primaryButtonInk(snapshot),
        composerButtons: composerButtonColors(snapshot),
        modalPopover: buildModalPopoverProjection(visuals, isFlip),
      }
      this.derivedProjection = derived
    }

    // ── Gate attributes ────────────────────────────────────────────────────
    this.setRootAttr('data-dsw-has-bg', snapshot.hasMedia ? '' : null)
    this.setRootAttr('data-dsw-translucent-surface', visuals.surfaceAlpha < 1 ? '' : null)
    this.setRootAttr('data-dsw-narrow-degrade', performance.narrowDegrade ? '' : null)
    this.setBodyAttr('data-dsw-translucent-sidebar', visuals.sidebarAlpha < 1 ? '' : null)

    // ── Background layer knobs ─────────────────────────────────────────────
    const tiling = TILING_CSS[visuals.tilingMode] ?? TILING_CSS.cover
    const anchor = anchorToCssPosition(visuals.anchor)
    const bgBlur = Number.isFinite(visuals.backgroundBlur) ? Math.max(0, visuals.backgroundBlur) : 0
    const bgLight = visuals.light.background !== '' ? visuals.light.background : (isFlip ? '#151517' : '#ffffff')
    const bgDark = visuals.dark.background !== '' ? visuals.dark.background : '#151517'

    this.setRootVar('--dsw-theme-bg-base-light', bgLight)
    this.setRootVar('--dsw-theme-bg-base-dark', bgDark)
    this.setRootVar('--dsw-theme-fallback-image', media.fallbackGradient !== '' ? media.fallbackGradient : 'none')
    this.setRootVar('--dsw-theme-bg-opacity', String(clamp01(visuals.backgroundOpacity)))
    this.setRootVar('--dsw-theme-bg-blur', `${bgBlur}px`)
    this.setRootVar('--dsw-theme-bg-filter', bgBlur > 0 ? `blur(${bgBlur}px)` : 'none')
    this.setRootVar('--dsw-theme-bg-size', tiling.size)
    this.setRootVar('--dsw-theme-bg-repeat', tiling.repeat)
    this.setRootVar('--dsw-theme-bg-position', anchor)
    this.setRootVar('--dsw-theme-video-fit', tiling.fit)
    this.setRootVar('--dsw-theme-offset-x', `${visuals.offsetX}%`)
    this.setRootVar('--dsw-theme-offset-y', `${visuals.offsetY}%`)
    this.setRootVar('--dsw-theme-scale', String(visuals.scale))
    // Blur bleeds transparent edges; only expand the media box when blur > 0.
    this.setRootVar('--dsw-theme-media-inset', bgBlur > 0 ? '-48px' : '0px')
    this.setRootVar('--dsw-theme-media-grow', bgBlur > 0 ? '96px' : '0px')
    this.layer.setAttribute('data-dct-tiling', visuals.tilingMode)

    // ── Readability scrim: global/directional veil or layout-aligned blocks ─
    const gradientScrim = visuals.scrimMode === 'gradient'
    this.setRootVar(
      '--dsw-theme-scrim-light',
      gradientScrim ? buildScrimGradient(visuals.scrimDirection, visuals.scrim, false, visuals.scrimRange) : 'none',
    )
    this.setRootVar(
      '--dsw-theme-scrim-dark',
      gradientScrim ? buildScrimGradient(visuals.scrimDirection, visuals.scrim, true, visuals.scrimRange) : 'none',
    )
    this.applyScrimRegions()

    // ── Independent readability layer: chat & rightbar backdrop (Plan A) ───
    this.applyChatBackdrop(visuals, snapshot.hasMedia, bgLight, bgDark)
    this.applyChatLayout(visuals)

    // ── Glass blur (decoupled from backgroundBlur) ─────────────────────────
    const glassBlur = Number.isFinite(visuals.glassBlur) ? Math.max(0, visuals.glassBlur) : 0
    const glassFilter = glassBlur > 0 ? `blur(${glassBlur}px) saturate(150%)` : 'none'
    const narrowGlassFilter = glassBlur > 0 ? `blur(${Math.min(glassBlur, 8)}px) saturate(150%)` : 'none'
    this.setRootAttr('data-dsw-glass-blur', glassBlur > 0 ? '' : null)
    this.setRootVar('--dsw-theme-glass-filter', glassFilter)
    this.setRootVar('--dsw-theme-glass-filter-narrow', narrowGlassFilter)
    this.setRootVar('--dsw-theme-glass-blur', `${glassBlur}px`)
    this.setBodyVar('--dsw-mask-blur', glassBlur > 0 ? `blur(${glassBlur}px)` : 'none')
    this.setBodyVar('--dsw-menu-backdrop-filter', glassFilter)

    // ── Modal & popover surfaces (independent alpha, baked per mode) ───────
    this.applyModalAndPopoverTokens(derived.modalPopover)

    // ── Selection, ink and composer scoping ────────────────────────────────
    const sel = derived.selection
    this.setRootVar('--dsw-theme-selection-bg-light', sel.light.bg)
    this.setRootVar('--dsw-theme-selection-fg-light', sel.light.fg)
    this.setRootVar('--dsw-theme-selection-bg-dark', sel.dark.bg)
    this.setRootVar('--dsw-theme-selection-fg-dark', sel.dark.fg)
    this.setRootVar('--dsw-theme-bubble-selection-bg-light', sel.bubbleLight.bg)
    this.setRootVar('--dsw-theme-bubble-selection-fg-light', sel.bubbleLight.fg)
    this.setRootVar('--dsw-theme-bubble-selection-bg-dark', sel.bubbleDark.bg)
    this.setRootVar('--dsw-theme-bubble-selection-fg-dark', sel.bubbleDark.fg)

    const ink = derived.bubbleInk
    this.applyBubbleInk('light', ink.light, derived.bubbleInkFg.light)
    this.applyBubbleInk('dark', ink.dark, derived.bubbleInkFg.dark)

    const accentInk = derived.accentInk
    this.applyAccentInk('light', accentInk.light)
    this.applyAccentInk('dark', accentInk.dark)

    const primaryInk = derived.primaryInk
    this.setRootVar('--dsw-theme-primary-fill-ink-light', primaryInk.light.fill)
    this.setRootVar('--dsw-theme-primary-fill-ink-dark', primaryInk.dark.fill)
    this.setRootVar('--dsw-theme-primary-hover-ink-light', primaryInk.light.hover)
    this.setRootVar('--dsw-theme-primary-hover-ink-dark', primaryInk.dark.hover)

    this.applyComposerButtons(derived.composerButtons)

    // ── Color scheme binding (only touch the host theme when needed) ───────
    this.syncHostColorScheme(visuals.colorSchemeBinding)

    // ── Media layers ───────────────────────────────────────────────────────
    this.syncMedia()
  }

  /** Write a CSS custom property on `<html>` only when its value changed. */
  private setRootVar(name: string, value: string): void {
    if (this.rootVarCache.get(name) === value) return
    this.rootVarCache.set(name, value)
    this.writeOwnedVar(document.documentElement, name, value)
  }

  /** Write a CSS custom property on `<body>` only when its value changed. */
  private setBodyVar(name: string, value: string): void {
    if (this.bodyVarCache.get(name) === value) return
    this.bodyVarCache.set(name, value)
    this.writeOwnedVar(document.body, name, value)
  }

  /** Remove a root custom property only if this applier still owns its current value. */
  private removeRootVar(name: string): void {
    this.rootVarCache.delete(name)
    this.removeOwnedVar(document.documentElement, name)
  }

  private setRootAttr(name: string, value: string | null): void {
    this.writeOwnedAttribute(document.documentElement, name, value)
  }

  private setBodyAttr(name: string, value: string | null): void {
    this.writeOwnedAttribute(document.body, name, value)
  }

  private writeOwnedAttribute(el: Element, name: string, value: string | null): void {
    let map = this.attrOwnership.get(el)
    if (map === undefined) {
      map = new Map()
      this.attrOwnership.set(el, map)
    }
    const current = el.getAttribute(name)
    let entry = map.get(name)
    if (value === null) {
      if (entry === undefined || current !== entry.written) return
      if (current !== null) el.removeAttribute(name)
      entry.written = null
      return
    }
    if (entry === undefined) {
      entry = { original: current, written: current }
      map.set(name, entry)
    }
    if (current !== value) el.setAttribute(name, value)
    entry.written = value
  }

  private writeOwnedVar(el: HTMLElement, name: string, value: string): void {
    let map = this.varOwnership.get(el)
    if (map === undefined) {
      map = new Map()
      this.varOwnership.set(el, map)
    }
    const style = el.style
    const current = style.getPropertyValue(name)
    const priority = style.getPropertyPriority(name)
    let entry = map.get(name)
    if (entry === undefined) {
      entry = { original: current, originalPriority: priority, written: current, writtenPriority: priority }
      map.set(name, entry)
    }
    if (current !== value) style.setProperty(name, value)
    entry.written = value
    entry.writtenPriority = style.getPropertyPriority(name)
  }

  private removeOwnedVar(el: HTMLElement, name: string): void {
    const entry = this.varOwnership.get(el)?.get(name)
    if (entry === undefined) return
    const style = el.style
    if (
      style.getPropertyValue(name) !== entry.written
      || style.getPropertyPriority(name) !== entry.writtenPriority
    ) return
    if (entry.written !== '') style.removeProperty(name)
    entry.written = ''
    entry.writtenPriority = ''
  }

  /** Restore only DOM attributes and variables whose current value is still ours. */
  private restoreOwnedDom(): void {
    for (const [el, map] of this.attrOwnership) {
      for (const [name, entry] of map) {
        if (el.getAttribute(name) !== entry.written) continue
        if (entry.original === null) el.removeAttribute(name)
        else el.setAttribute(name, entry.original)
      }
    }
    this.attrOwnership.clear()
    for (const [el, map] of this.varOwnership) {
      for (const [name, entry] of map) {
        const style = el.style
        if (
          style.getPropertyValue(name) !== entry.written
          || style.getPropertyPriority(name) !== entry.writtenPriority
        ) continue
        if (entry.original === '') style.removeProperty(name)
        else style.setProperty(name, entry.original, entry.originalPriority)
      }
    }
    this.varOwnership.clear()
  }

  /**
   * Bind the host colour scheme only when it differs, remembering the original
   * preference so dispose can restore it unless the user changed it meanwhile.
   */
  private syncHostColorScheme(binding: VisualSettings['colorSchemeBinding']): void {
    if (binding === 'auto') {
      this.restoreHostThemePreference()
      return
    }
    const snapshot = this.ctx.theme.getTheme?.()
    if (snapshot === undefined) return
    if (this.forcedThemePreference !== undefined && snapshot.preference !== this.forcedThemePreference.applied) {
      // Somebody else changed the preference; do not roll it back later.
      this.forcedThemePreference = undefined
    }
    if (snapshot.active.colorScheme === binding) return
    if (typeof this.ctx.theme.setTheme !== 'function') return
    if (this.forcedThemePreference === undefined) {
      this.forcedThemePreference = { original: snapshot.preference, applied: binding }
    } else {
      this.forcedThemePreference.applied = binding
    }
    this.ctx.theme.setTheme(binding)
  }

  /** Restore the host preference only if our forced value is still the active one. */
  private restoreHostThemePreference(): void {
    const forced = this.forcedThemePreference
    if (forced === undefined) return
    this.forcedThemePreference = undefined
    const current = this.ctx.theme.getTheme?.()
    if (current === undefined || current.preference !== forced.applied) return
    this.ctx.theme.setTheme?.(forced.original)
  }

  /** Create one layout-aligned custom scrim block inside the background layer. */
  private createScrimBlock(region: string): HTMLDivElement {
    const block = document.createElement('div')
    block.className = 'dct-bg-scrim-block'
    block.setAttribute('data-dct-scrim-region', region)
    block.setAttribute('aria-hidden', 'true')
    return block
  }

  /**
   * Sync the custom region scrims with the current snapshot. Only active while
   * `scrimMode === 'region'` over wallpaper; otherwise blocks are hidden and
   * layout tracking stops.
   */
  private applyScrimRegions(): void {
    const snapshot = this.snapshot
    if (snapshot === undefined || snapshot.visuals.scrimMode !== 'region' || !snapshot.hasMedia) {
      this.stopScrimTracking()
      this.hideScrimBlocks()
      return
    }
    if (!this.scrimTracking) this.startScrimTracking()
    this.refreshScrimRegions(false)
  }

  /** Begin observing viewport/DOM layout changes that move or resize text regions. */
  private startScrimTracking(): void {
    this.scrimTracking = true
    window.addEventListener('resize', this.onScrimViewportChange)
    document.addEventListener('transitionend', this.onScrimTransitionEnd, true)
    const frame = document.querySelector('#root [class*="_frame"]') ?? document.getElementById('root') ?? document.body
    if (typeof ResizeObserver !== 'undefined') {
      this.scrimResizeObserver = new ResizeObserver(this.onScrimViewportChange)
      this.scrimResizeObserver.observe(frame)
    }
    if (typeof MutationObserver !== 'undefined') {
      this.scrimMutationObserver = new MutationObserver(this.onScrimMutations)
      const attrRoot = document.getElementById('root') ?? frame
      this.scrimMutationObserver.observe(attrRoot, {
        attributes: true,
        subtree: true,
        childList: true,
        attributeFilter: [
          'data-global-panel',
          'data-content-phase',
          'data-sidebar-collapsed',
          'data-sidebar-drawer',
          'data-rightbar-collapsed',
          'data-rightbar-fullscreen',
          'data-sidebar-right-open',
        ],
      })
      this.scrimMutationObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-windows-titlebar', 'data-fullscreen'],
      })
    }
  }

  /** Disconnect every layout observer and cancel any queued refresh. */
  private stopScrimTracking(): void {
    if (this.scrimRaf !== 0) {
      cancelAnimationFrame(this.scrimRaf)
      this.scrimRaf = 0
    }
    window.removeEventListener('resize', this.onScrimViewportChange)
    document.removeEventListener('transitionend', this.onScrimTransitionEnd, true)
    this.scrimResizeObserver?.disconnect()
    this.scrimResizeObserver = undefined
    this.scrimMutationObserver?.disconnect()
    this.scrimMutationObserver = undefined
    this.scrimObserved.clear()
    this.scrimGeometryCache = undefined
    this.scrimTracking = false
  }

  /** Hide every custom scrim block and forget its last projected geometry. */
  private hideScrimBlocks(): void {
    for (const region of SCRIM_REGIONS) {
      if (this.scrimSignatures[region] === 'hidden') continue
      const block = this.scrimBlocks[region]
      block.style.display = 'none'
      block.style.removeProperty('--dct-scrim-block-alpha')
      block.style.removeProperty('left')
      block.style.removeProperty('top')
      block.style.removeProperty('width')
      block.style.removeProperty('height')
      this.scrimSignatures[region] = 'hidden'
    }
    if (this.titlebarScrimSignature !== 'hidden') {
      this.titlebarScrimBlock.style.display = 'none'
      this.titlebarScrimBlock.style.removeProperty('--dct-scrim-block-alpha')
      this.titlebarScrimBlock.style.removeProperty('left')
      this.titlebarScrimBlock.style.removeProperty('top')
      this.titlebarScrimBlock.style.removeProperty('width')
      this.titlebarScrimBlock.style.removeProperty('height')
      this.titlebarScrimSignature = 'hidden'
    }
  }

  /** Coalesce layout change notifications into one animation-frame refresh. */
  private scheduleScrimRefresh(): void {
    if (this.disposed || !this.scrimTracking || this.scrimRaf !== 0) return
    this.scrimRaf = requestAnimationFrame(() => {
      this.scrimRaf = 0
      this.refreshScrimRegions()
    })
  }

  /**
   * Re-measure every custom region and project it onto its block. DOM writes
   * are skipped when neither the rect nor the alpha changed (chat streaming
   * mutates the tree frequently).
   */
  private refreshScrimRegions(forceMeasure = true): void {
    const snapshot = this.snapshot
    if (this.disposed || snapshot === undefined || snapshot.visuals.scrimMode !== 'region' || !snapshot.hasMedia) {
      return
    }
    const { visuals } = snapshot
    const contextKey = [
      window.innerWidth,
      window.innerHeight,
      document.documentElement.hasAttribute('data-fullscreen'),
      document.documentElement.hasAttribute('data-windows-titlebar'),
      document.documentElement.style.getPropertyValue('--dsh-windows-titlebar-height'),
    ].join('|')
    const alphas: Record<ScrimRegion, number> = {
      chat: 0,
      panel: 0,
      sidebar: 0,
      rightbar: 0,
      composer: 0,
      header: 0,
    }
    for (const region of SCRIM_REGIONS) {
      const alpha = clamp01(visuals[SCRIM_REGION_FIELDS[region]])
      alphas[region] = alpha
    }
    const headerAlpha = clamp01(visuals.scrimHeader)
    let geometry = this.scrimGeometryCache
    const missingRegionGeometry = geometry === undefined || geometry.contextKey !== contextKey || SCRIM_REGIONS.some(
      (region) => alphas[region] > 0 && !geometry!.measuredRegions.has(region),
    )
    const needsTitlebarGeometry = headerAlpha > 0 && !(geometry?.titlebarMeasured ?? false)
    if (forceMeasure || missingRegionGeometry || needsTitlebarGeometry) {
      const targets: Element[] = []
      const rects: Record<ScrimRegion, ScrimBlockRect | null> = {
        chat: null,
        panel: null,
        sidebar: null,
        rightbar: null,
        composer: null,
        header: null,
      }
      const measuredRegions = new Set<ScrimRegion>()
      for (const region of SCRIM_REGIONS) {
        if (alphas[region] <= 0) continue
        measuredRegions.add(region)
        const element = queryRegionElement(region)
        if (element !== null) {
          targets.push(element)
          rects[region] = measureScrimRegion(region, element)
        }
      }
      const titlebarRect = headerAlpha > 0 ? measureWindowsTitlebar() : null
      snapAdjacentScrimRects(rects, titlebarRect)
      geometry = {
        rects,
        titlebarRect,
        targets,
        measuredRegions,
        titlebarMeasured: headerAlpha > 0,
        contextKey,
      }
      this.scrimGeometryCache = geometry
    }
    const { rects, titlebarRect, targets } = geometry!

    for (const region of SCRIM_REGIONS) {
      const alpha = alphas[region]
      const block = this.scrimBlocks[region]
      const rect = rects[region]
      if (rect === null) {
        if (this.scrimSignatures[region] !== 'hidden') {
          block.style.display = 'none'
          block.style.removeProperty('--dct-scrim-block-alpha')
          block.style.removeProperty('left')
          block.style.removeProperty('top')
          block.style.removeProperty('width')
          block.style.removeProperty('height')
          this.scrimSignatures[region] = 'hidden'
        }
        continue
      }
      const signature = `${rect.left}|${rect.top}|${rect.width}|${rect.height}|${alpha}`
      if (signature === this.scrimSignatures[region]) continue
      this.scrimSignatures[region] = signature
      block.style.display = 'block'
      block.style.left = `${rect.left}px`
      block.style.top = `${rect.top}px`
      block.style.width = `${rect.width}px`
      block.style.height = `${rect.height}px`
      block.style.setProperty('--dct-scrim-block-alpha', String(alpha))
    }
    if (titlebarRect === null) {
      if (this.titlebarScrimSignature !== 'hidden') {
        this.titlebarScrimBlock.style.display = 'none'
        this.titlebarScrimBlock.style.removeProperty('--dct-scrim-block-alpha')
        this.titlebarScrimBlock.style.removeProperty('left')
        this.titlebarScrimBlock.style.removeProperty('top')
        this.titlebarScrimBlock.style.removeProperty('width')
        this.titlebarScrimBlock.style.removeProperty('height')
        this.titlebarScrimSignature = 'hidden'
      }
    } else {
      const sig = `${titlebarRect.left}|${titlebarRect.top}|${titlebarRect.width}|${titlebarRect.height}|${headerAlpha}`
      if (sig !== this.titlebarScrimSignature) {
        this.titlebarScrimSignature = sig
        this.titlebarScrimBlock.style.display = 'block'
        this.titlebarScrimBlock.style.left = `${titlebarRect.left}px`
        this.titlebarScrimBlock.style.top = `${titlebarRect.top}px`
        this.titlebarScrimBlock.style.width = `${titlebarRect.width}px`
        this.titlebarScrimBlock.style.height = `${titlebarRect.height}px`
        this.titlebarScrimBlock.style.setProperty('--dct-scrim-block-alpha', String(headerAlpha))
      }
    }
    this.observeScrimTargets(targets)
  }

  /** Keep the ResizeObserver bound to body plus the currently resolved region elements. */
  private observeScrimTargets(targets: Element[]): void {
    const observer = this.scrimResizeObserver
    if (observer === undefined) return
    const same = targets.length === this.scrimObserved.size && targets.every((target) => this.scrimObserved.has(target))
    if (same) return
    observer.disconnect()
    this.scrimObserved.clear()
    const frame = document.querySelector('#root [class*="_frame"]') ?? document.getElementById('root') ?? document.body
    observer.observe(frame)
    for (const target of targets) {
      if (target === frame) continue
      observer.observe(target)
      this.scrimObserved.add(target)
    }
  }

  /** Project Plan A: independent translucent backdrop behind `[data-chat-flow]`. */
  private applyChatBackdrop(
    visuals: VisualSettings,
    hasMedia: boolean,
    bgLight: string,
    bgDark: string,
  ): void {
    const alpha = clamp01(visuals.chatBackdropAlpha)
    const active = hasMedia && alpha > 0
    this.setRootAttr('data-dsw-chat-backdrop', active ? '' : null)
    if (!active) {
      this.removeRootVar('--dsw-theme-chat-backdrop-light')
      this.removeRootVar('--dsw-theme-chat-backdrop-dark')
      this.removeRootVar('--dsw-theme-chat-backdrop-border-light')
      this.removeRootVar('--dsw-theme-chat-backdrop-border-dark')
      return
    }
    const fillLight = alpha >= 1 ? bgLight : withAlpha(bgLight, alpha)
    const fillDark = alpha >= 1 ? bgDark : withAlpha(bgDark, alpha)
    const borderLight = isHexColor(bgLight) && isDarkColor(bgLight)
      ? `rgba(255, 255, 255, ${roundTo(0.08 * alpha, 3)})`
      : `rgba(15, 17, 21, ${roundTo(0.07 * alpha, 3)})`
    const borderDark = isHexColor(bgDark) && isDarkColor(bgDark)
      ? `rgba(255, 255, 255, ${roundTo(0.08 * alpha, 3)})`
      : `rgba(15, 17, 21, ${roundTo(0.07 * alpha, 3)})`
    this.setRootVar('--dsw-theme-chat-backdrop-light', fillLight)
    this.setRootVar('--dsw-theme-chat-backdrop-dark', fillDark)
    this.setRootVar('--dsw-theme-chat-backdrop-border-light', borderLight)
    this.setRootVar('--dsw-theme-chat-backdrop-border-dark', borderDark)
  }

  /**
   * Project conversation column alignment (`center` / `left` / `right` / `wide`)
   * and optional custom width ratio (`0` = auto, or `35`–`100`%). Applies
   * regardless of whether wallpaper media is active.
   */
  private applyChatLayout(visuals: VisualSettings): void {
    const root = document.documentElement
    const prevAlign = root.getAttribute('data-dsw-chat-align') ?? 'center'
    const prevWidth = root.style.getPropertyValue('--dsw-theme-chat-width-ratio')

    if (visuals.chatAlign === 'center') {
      this.setRootAttr('data-dsw-chat-align', null)
    } else {
      this.setRootAttr('data-dsw-chat-align', visuals.chatAlign)
    }

    const widthRatio =
      visuals.chatAlign !== 'wide' && Number.isFinite(visuals.chatMaxWidth) && visuals.chatMaxWidth > 0
        ? String(roundTo(visuals.chatMaxWidth / 100, 3))
        : ''
    if (widthRatio !== '') {
      this.setRootAttr('data-dsw-chat-width', '')
      this.setRootVar('--dsw-theme-chat-width-ratio', widthRatio)
    } else {
      this.setRootAttr('data-dsw-chat-width', null)
      this.removeRootVar('--dsw-theme-chat-width-ratio')
    }

    if (this.scrimTracking && (prevAlign !== visuals.chatAlign || prevWidth !== widthRatio)) {
      this.scheduleScrimRefresh()
    }
  }

  /** Bake modalAlpha-scoped dialog tokens and popoverAlpha-scoped menu tokens. */
  private applyModalAndPopoverTokens(projection: ModalPopoverProjection): void {
    this.setRootAttr('data-dsw-translucent-modal', projection.translucent ? '' : null)
    for (const [name, value] of projection.entries) this.setRootVar(name, value)
  }

  /**
   * Set or retract the per-mode bubble text ink. Writes the ink (and its
   * contrasting foreground counterpart) plus the gate attribute that arms the
   * scoped bubble rule.
   */
  private applyBubbleInk(mode: 'light' | 'dark', hex: string | null, fgHex: string | null): void {
    const attr = `data-dsw-bubble-ink-${mode}`
    const variable = `--dsw-theme-bubble-ink-${mode}`
    const fgVariable = `--dsw-theme-bubble-ink-fg-${mode}`
    if (hex === null) {
      this.setBodyAttr(attr, null)
      this.removeRootVar(variable)
      this.removeRootVar(fgVariable)
    } else {
      this.setBodyAttr(attr, '')
      this.setRootVar(variable, hex)
      this.setRootVar(fgVariable, fgHex ?? onInk(hex))
    }
  }

  /** Set or retract the per-mode ink used on accent-filled controls. */
  private applyAccentInk(mode: 'light' | 'dark', hex: string | null): void {
    const attr = `data-dsw-accent-ink-${mode}`
    const variable = `--dsw-theme-accent-ink-${mode}`
    if (hex === null) {
      this.setBodyAttr(attr, null)
      this.removeRootVar(variable)
    } else {
      this.setBodyAttr(attr, '')
      this.setRootVar(variable, hex)
    }
  }

  /**
   * Scope inputAlpha-baked button tokens to the composer card and arm the
   * gate attribute only while `inputAlpha < 1`.
   */
  private applyComposerButtons(btns: ReturnType<typeof composerButtonColors>): void {
    this.setBodyAttr('data-dsw-translucent-input', btns.active ? '' : null)
    for (const mode of ['light', 'dark'] as const) {
      const m = btns[mode]
      this.setRootVar(`--dsw-theme-composer-primary-fill-${mode}`, m.primaryFill)
      this.setRootVar(`--dsw-theme-composer-primary-hover-${mode}`, m.primaryHover)
      this.setRootVar(`--dsw-theme-composer-info-fill-${mode}`, m.infoFill)
      this.setRootVar(`--dsw-theme-composer-info-hover-${mode}`, m.infoHover)
    }
  }

  // ── Media layers ──────────────────────────────────────────────────────────

  /** True while playback should be paused (reduced effects, system reduced motion unless ignored, hidden, or blurred). */
  private isPaused(): boolean {
    const snapshot = this.snapshot
    if (snapshot === undefined) return false
    if (snapshot.performance.reducedEffects) return true
    if (
      this.reducedMotionQuery?.matches === true
      && snapshot.performance.ignoreSystemReducedMotion !== true
    ) return true
    if (!snapshot.performance.pauseOnBlur) return false
    const hidden = typeof document !== 'undefined' && document.hidden === true
    return hidden || !this.windowFocused
  }

  /** Re-evaluate pause/freeze state without re-reading IndexedDB. */
  private refreshPlayback(): void {
    if (this.disposed) return
    this.renderMedia()
  }

  /** Resolve the media keys for the current snapshot and load changed roles. */
  private syncMedia(): void {
    const media = this.snapshot?.media
    const kind = media?.kind ?? 'none'
    const liveKey = media === undefined || kind === 'none'
      ? ''
      : (media.blobKey !== '' ? `blob:${media.blobKey}` : (media.remoteUrl !== '' ? `remote:${media.remoteUrl}` : ''))
    const posterKey = media === undefined || kind === 'none' ? '' : media.posterKey
    const blurKey = media === undefined || kind === 'none' ? '' : media.blurCacheKey

    const kindChanged = kind !== this.lastKind
    this.lastKind = kind
    if (kindChanged || liveKey !== this.requested.live) {
      // Switching media (or clearing it) retracts any previous decode failure.
      this.videoFailed = false
      this.reportMediaError(false)
    }

    if (liveKey !== this.requested.live) {
      this.requested.live = liveKey
      this.releaseRole('live')
      if (liveKey.startsWith('remote:')) {
        this.roles.live = { key: liveKey, url: liveKey.slice('remote:'.length), owned: false }
      } else if (liveKey.startsWith('blob:')) {
        this.loadRole('live', liveKey, liveKey.slice('blob:'.length))
      }
    }
    if (posterKey !== this.requested.poster) {
      this.requested.poster = posterKey
      this.releaseRole('poster')
      if (posterKey !== '') this.loadRole('poster', posterKey, posterKey)
    }
    if (blurKey !== this.requested.blur) {
      this.requested.blur = blurKey
      this.releaseRole('blur')
      if (blurKey !== '') this.loadRole('blur', blurKey, blurKey)
    }

    this.renderMedia()
  }

  /** Read a blob for one media role, guarding against stale async results. */
  private loadRole(role: MediaRole, key: string, blobKey: string): void {
    const generation = this.mediaGeneration
    void getBlob(blobKey).then((blob) => {
      if (this.disposed || generation !== this.mediaGeneration) return
      if (this.requested[role] !== key) return
      if (blob === null || blob === undefined) {
        this.onRoleMissing(role, key)
        return
      }
      const url = safeCreateObjectUrl(blob)
      if (url === undefined) {
        this.onRoleMissing(role, key)
        return
      }
      if (this.disposed || generation !== this.mediaGeneration || this.requested[role] !== key) {
        safeRevoke(url)
        return
      }
      this.setRole(role, { key, url, owned: true })
      this.renderMedia()
    }).catch(() => {
      if (this.disposed || generation !== this.mediaGeneration) return
      if (this.requested[role] !== key) return
      this.onRoleMissing(role, key)
    })
  }

  /** Handle a blob that could not be resolved for a role. */
  private onRoleMissing(role: MediaRole, key: string): void {
    if (this.requested[role] !== key) return
    this.roles[role] = undefined
    if (role === 'live') {
      // Optional remote URL fallback when the locally cached blob is gone.
      const remoteUrl = this.snapshot?.media.remoteUrl ?? ''
      if (remoteUrl !== '') {
        this.roles.live = { key, url: remoteUrl, owned: false }
      }
    }
    this.renderMedia()
  }

  private setRole(role: MediaRole, value: ResolvedRole): void {
    this.releaseRole(role)
    this.roles[role] = value
  }

  private releaseRole(role: MediaRole): void {
    const current = this.roles[role]
    this.roles[role] = undefined
    if (current?.owned === true) safeRevoke(current.url)
  }

  /** Project the current media roles + pause state onto the DOM layers. */
  private renderMedia(): void {
    const snapshot = this.snapshot
    if (snapshot === undefined) {
      this.setRootVar('--dsw-theme-bg-image', 'none')
      this.layer.removeAttribute('data-dct-video')
      this.layer.removeAttribute('data-dct-tiling')
      this.hideBlurBackdrop()
      this.stopVideo()
      return
    }

    const { media, visuals, performance } = snapshot
    const kind = media.kind
    const paused = this.isPaused()
    const reduced = performance.reducedEffects
    const liveUrl = this.roles.live?.url
    const posterUrl = this.roles.poster?.url
    const blurUrl = this.roles.blur?.url

    // ── Image layer: static image, live animated image, or paused poster ───
    let imageUrl: string | undefined
    if (kind === 'image') {
      imageUrl = liveUrl
    } else if (kind === 'animated-image') {
      if (paused && posterUrl !== undefined) imageUrl = posterUrl
      else if (reduced) imageUrl = posterUrl
      else imageUrl = liveUrl
    } else if (kind === 'video') {
      if (paused && posterUrl !== undefined) imageUrl = posterUrl
    }
    this.setRootVar('--dsw-theme-bg-image', imageUrl !== undefined ? cssUrl(imageUrl) : 'none')

    // ── Video element ──────────────────────────────────────────────────────
    const wantVideo = kind === 'video' && !reduced && !this.videoFailed && liveUrl !== undefined
    if (wantVideo) {
      if (this.videoSrc !== liveUrl) {
        this.videoSrc = liveUrl ?? ''
        this.videoEl.setAttribute('src', liveUrl ?? '')
      }
      this.videoEl.muted = performance.forceMute
      this.videoEl.loop = true
      this.videoEl.playsInline = true
      this.layer.setAttribute('data-dct-video', '')
      this.videoActive = true
      if (paused) this.pauseVideo()
      else this.playVideo()
    } else {
      this.layer.removeAttribute('data-dct-video')
      this.stopVideo()
    }

    // ── contain-blur backdrop (pre-rendered blob, else CSS blur fallback) ──
    this.layer.setAttribute('data-dct-tiling', visuals.tilingMode)
    if (visuals.tilingMode === 'contain-blur') {
      let backdropSrc: string | undefined
      let mode: BlurBackdropMode = 'none'
      if (blurUrl !== undefined) {
        backdropSrc = blurUrl
        mode = 'pre'
      } else {
        const cssFallback = kind === 'video'
          ? posterUrl
          : (paused && posterUrl !== undefined ? posterUrl : liveUrl)
        if (cssFallback !== undefined) {
          backdropSrc = cssFallback
          mode = 'css'
        }
      }
      if (backdropSrc === undefined) {
        this.hideBlurBackdrop()
      } else {
        if (this.blurSrc !== backdropSrc) {
          this.blurSrc = backdropSrc
          this.blurEl.setAttribute('src', backdropSrc)
        }
        this.blurEl.setAttribute('data-dct-blur', mode)
      }
    } else {
      this.hideBlurBackdrop()
    }
  }

  private hideBlurBackdrop(): void {
    this.blurSrc = ''
    this.blurEl.removeAttribute('src')
    this.blurEl.setAttribute('data-dct-blur', 'none')
  }

  private playVideo(): void {
    try {
      void Promise.resolve(this.videoEl.play()).catch(() => {
        // Autoplay policy or unsupported codec: onerror owns decode failures.
      })
    } catch {
      // Synchronous play() rejection (detached element, test stub): ignore.
    }
  }

  private pauseVideo(): void {
    if (!this.videoActive) return
    try {
      this.videoEl.pause()
    } catch {
      // Ignore: a paused/detached video has nothing to pause.
    }
  }

  private stopVideo(): void {
    this.pauseVideo()
    this.videoActive = false
    if (this.videoSrc !== '') {
      this.videoSrc = ''
      this.videoEl.removeAttribute('src')
    }
  }

  /** Report a change in background video playability at most once per state. */
  private reportMediaError(failed: boolean, reason?: string): void {
    if (this.mediaErrorFailed === failed) return
    this.mediaErrorFailed = failed
    if (reason === undefined) this.onMediaError?.(failed)
    else this.onMediaError?.(failed, reason)
  }

  // ── Cleanup ───────────────────────────────────────────────────────────────

  /** Remove every gate attribute and `--dsw-theme-*` variable this applier owns. */
  private resetDocumentState(): void {
    this.restoreHostThemePreference()
    this.restoreOwnedDom()
    this.rootVarCache.clear()
    this.bodyVarCache.clear()
    this.derivedProjection = undefined
    this.layer.removeAttribute('data-dct-video')
    this.layer.removeAttribute('data-dct-tiling')
    this.stopScrimTracking()
    this.hideScrimBlocks()
    this.hideBlurBackdrop()
  }

  /** Remove every `data-dsw-*` attribute and `--dsw-theme-*` / host glass var. */
  private clearDocumentState(): void {
    this.restoreOwnedDom()
  }

  /**
   * Retract the token override layer, stylesheet, background layer, media
   * ObjectURLs, listeners, gate attributes and CSS variables. Restores stock
   * DSH completely.
   */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (APPLIER_BY_DOCUMENT.get(document) === this) APPLIER_BY_DOCUMENT.delete(document)
    this.mediaGeneration += 1
    this.restoreHostThemePreference()
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    window.removeEventListener('blur', this.onWindowBlur)
    window.removeEventListener('focus', this.onWindowFocus)
    this.reducedMotionQuery?.removeEventListener?.('change', this.onReducedMotionChange)
    this.videoEl.removeEventListener('error', this.onVideoError)
    this.videoEl.removeEventListener('loadeddata', this.onVideoLoaded)
    this.stopScrimTracking()

    this.removeOverrides?.()
    this.removeOverrides = undefined
    this.lastTokenInputKey = ''
    this.lastTokensSignature = ''
    this.rootVarCache.clear()
    this.bodyVarCache.clear()
    this.derivedProjection = undefined

    this.requested.live = ''
    this.requested.poster = ''
    this.requested.blur = ''
    this.releaseRole('live')
    this.releaseRole('poster')
    this.releaseRole('blur')
    this.stopVideo()
    this.videoFailed = false
    this.mediaErrorFailed = false
    this.snapshot = undefined
    this.lastKind = 'none'

    this.style.remove()
    this.layer.remove()
    this.clearDocumentState()
  }
}
