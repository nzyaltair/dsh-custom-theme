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
  DEFAULT_SCRIM_RANGE,
  SCRIM_RANGE_MAX,
  SCRIM_RANGE_MIN,
  type AnchorPosition,
  type ResolvedThemeSnapshot,
  type ScrimDirection,
  type TilingMode,
  type VisualSettings,
} from '../theme-schema.ts'
import { mixHex, withAlpha } from './color.ts'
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

/** Background layer element id (the stylesheet targets it). */
export const BG_LAYER_ID = 'dsw-theme-bg'
/** Stylesheet element id owned by this plugin. */
export const STYLE_ID = 'dsw-theme-styles'

/** Host dark-mode gate: DSH marks both `<html>` / `<body>` depending on shell. */
const DARK = ':is(html[data-ds-dark-theme], html[data-theme="dark"], body[data-ds-dark-theme], body[data-theme="dark"])'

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
 * Build the directional readability scrim gradient. Light mode uses a white
 * veil (`255, 255, 255`) and dark mode a near-black veil (`8, 10, 18`).
 * `range` (`SCRIM_RANGE_MIN`–`SCRIM_RANGE_MAX`) expands directional & vignette
 * coverage so peak readability can span across the main canvas before fading.
 * A zero (or negative) alpha always yields `none`.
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
  const clear = `rgba(${rgb}, 0)`
  const solidHold = Math.round(Math.max(0, (clampedRange - 0.4) * 125))
  const fadeEnd = Math.round(Math.min(100, 20 + clampedRange * 100))
  const fadeStart = 100 - fadeEnd
  const solidStart = 100 - solidHold
  switch (direction) {
    case 'left':
      return solidHold > 0
        ? `linear-gradient(to right, ${solid} 0%, ${solid} ${solidHold}%, ${clear} ${fadeEnd}%)`
        : `linear-gradient(to right, ${solid} 0%, ${clear} ${fadeEnd}%)`
    case 'right':
      return solidHold > 0
        ? `linear-gradient(to right, ${clear} ${fadeStart}%, ${solid} ${solidStart}%, ${solid} 100%)`
        : `linear-gradient(to right, ${clear} ${fadeStart}%, ${solid} 100%)`
    case 'top':
      return solidHold > 0
        ? `linear-gradient(to bottom, ${solid} 0%, ${solid} ${solidHold}%, ${clear} ${fadeEnd}%)`
        : `linear-gradient(to bottom, ${solid} 0%, ${clear} ${fadeEnd}%)`
    case 'bottom':
      return solidHold > 0
        ? `linear-gradient(to bottom, ${clear} ${fadeStart}%, ${solid} ${solidStart}%, ${solid} 100%)`
        : `linear-gradient(to bottom, ${clear} ${fadeStart}%, ${solid} 100%)`
    case 'vignette': {
      const innerClear = Math.round(Math.max(0, (1 - clampedRange) * 65))
      const outerSolid = Math.round(Math.min(100, 120 - clampedRange * 55))
      return `radial-gradient(ellipse at center, ${clear} ${innerClear}%, ${solid} ${outerSolid}%)`
    }
    case 'uniform':
      return `linear-gradient(${solid} 0%, ${solid} 100%)`
    default:
      return `linear-gradient(${solid} 0%, ${solid} 100%)`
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
 * 3. `.dct-bg-scrim`: directional readability veil.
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
  filter: blur(var(--dsw-theme-bg-blur, 0px));
  transform: translate(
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
  filter: blur(var(--dsw-theme-bg-blur, 0px));
  transform: translate(
    calc(var(--dsw-theme-narrow-offset-x, var(--dsw-theme-offset-x, 0%))),
    calc(var(--dsw-theme-narrow-offset-y, var(--dsw-theme-offset-y, 0%)))
  ) scale(var(--dsw-theme-scale, 1));
  background: transparent;
}
#${BG_LAYER_ID}[data-dct-video] .dct-bg-video {
  display: block;
}
#${BG_LAYER_ID} .dct-bg-scrim {
  inset: 0;
  background: var(--dsw-theme-scrim-light, none);
}
${DARK} #${BG_LAYER_ID} .dct-bg-scrim {
  background: var(--dsw-theme-scrim-dark, none);
}

/* ── Windows desktop host frame punch-out ──────────────────────────────────
   In DSH desktop on Windows, [data-windows-titlebar] adds an opaque
   "background: var(--dsw-specific-sidebar-fill)" to the three-column outer
   frame (._frame) and its titlebar drag strip (:before). Because that frame
   encloses the whole viewport it hides the wallpaper on the main canvas until
   surfaceAlpha lowers the sidebar fill. When background media is active
   (data-dsw-has-bg), punch out the frame and its drag strip to transparent so
   the wallpaper reveals through, aligning Windows desktop with Web / macOS. */
html[data-dsw-has-bg][data-windows-titlebar] [class*="_frame"],
html[data-dsw-has-bg] [data-windows-titlebar] [class*="_frame"] {
  background: transparent !important;
}
html[data-dsw-has-bg][data-windows-titlebar] [class*="_frame"]:before,
html[data-dsw-has-bg] [data-windows-titlebar] [class*="_frame"]:before {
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
/* Freeze transitions during active slider / color-picker drags so rapid token
   updates render at 60fps without jitter. data-dsw-sliding is set by the
   studio's drag handlers; the :active rules cover the native color picker. */
body:has(input[type="range"]:active) *,
body:has(input[type="color"]:active) *,
body[data-dsw-sliding] * {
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
:is(#root, body) :is([class*="_sidebarCol"], [class*="sidebarCol" i])::before {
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
:where(#root, body) :is([data-composer-card], [class*="_card"]:has([class*="_input"]))::before {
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
:where(#root, body) :is(
  [class*="_fileCard"],
  [class*="_bubble"]:not([data-side]):not([data-portal]),
  [data-code-block]
) {
  backdrop-filter: ${GLASS_FILTER};
  -webkit-backdrop-filter: ${GLASS_FILTER};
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
}
`

/** Gate attributes the applier owns (removed on reset and dispose). */
const OWNED_ATTRIBUTES = [
  'data-dsw-has-bg',
  'data-dsw-translucent-surface',
  'data-dsw-translucent-modal',
  'data-dsw-narrow-degrade',
  'data-dsw-translucent-sidebar',
  'data-dsw-translucent-input',
  'data-dsw-bubble-ink-light',
  'data-dsw-bubble-ink-dark',
  'data-dsw-accent-ink-light',
  'data-dsw-accent-ink-dark',
] as const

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

  private snapshot: ResolvedThemeSnapshot | undefined
  private removeOverrides: (() => void) | undefined
  private windowFocused = true
  private disposed = false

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

  /**
   * @param ctx - client context providing the theme service.
   */
  constructor(private readonly ctx: ClientContext) {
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

    this.layer.append(this.fallbackEl, this.blurEl, this.imageEl, this.videoEl, this.scrimEl)
    document.body.prepend(this.layer)

    this.windowFocused = typeof document.hasFocus === 'function' ? document.hasFocus() : true
    document.addEventListener('visibilitychange', this.onVisibilityChange)
    window.addEventListener('blur', this.onWindowBlur)
    window.addEventListener('focus', this.onWindowFocus)
    this.videoEl.addEventListener('error', this.onVideoError)
    this.videoEl.addEventListener('loadeddata', this.onVideoLoaded)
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

    // Replace the token override layer (add the new one before dropping the
    // old one so there is never an un-styled frame).
    const oldRemove = this.removeOverrides
    const tokens = snapshot === undefined ? undefined : buildTokenOverrides(snapshot)
    this.removeOverrides = tokens !== undefined && Object.keys(tokens).length > 0
      ? this.ctx.theme.overrideTokens(OVERRIDE_SOURCE, tokens)
      : undefined
    oldRemove?.()

    if (snapshot === undefined) {
      this.resetDocumentState()
      this.syncMedia()
      return
    }

    const root = document.documentElement
    const body = document.body
    const { visuals, media, performance } = snapshot
    const isFlip = snapshot.hasMedia && media.isDark

    // ── Gate attributes ────────────────────────────────────────────────────
    root.toggleAttribute('data-dsw-has-bg', snapshot.hasMedia)
    root.toggleAttribute('data-dsw-translucent-surface', visuals.surfaceAlpha < 1)
    root.toggleAttribute('data-dsw-narrow-degrade', performance.narrowDegrade)
    body.toggleAttribute('data-dsw-translucent-sidebar', visuals.sidebarAlpha < 1)

    // ── Background layer knobs ─────────────────────────────────────────────
    const tiling = TILING_CSS[visuals.tilingMode] ?? TILING_CSS.cover
    const anchor = anchorToCssPosition(visuals.anchor)
    const bgBlur = Number.isFinite(visuals.backgroundBlur) ? Math.max(0, visuals.backgroundBlur) : 0
    const bgLight = visuals.light.background !== '' ? visuals.light.background : (isFlip ? '#151517' : '#ffffff')
    const bgDark = visuals.dark.background !== '' ? visuals.dark.background : '#151517'

    root.style.setProperty('--dsw-theme-bg-base-light', bgLight)
    root.style.setProperty('--dsw-theme-bg-base-dark', bgDark)
    root.style.setProperty(
      '--dsw-theme-fallback-image',
      media.fallbackGradient !== '' ? media.fallbackGradient : 'none',
    )
    root.style.setProperty('--dsw-theme-bg-opacity', String(clamp01(visuals.backgroundOpacity)))
    root.style.setProperty('--dsw-theme-bg-blur', `${bgBlur}px`)
    root.style.setProperty('--dsw-theme-bg-size', tiling.size)
    root.style.setProperty('--dsw-theme-bg-repeat', tiling.repeat)
    root.style.setProperty('--dsw-theme-bg-position', anchor)
    root.style.setProperty('--dsw-theme-video-fit', tiling.fit)
    root.style.setProperty('--dsw-theme-offset-x', `${visuals.offsetX}%`)
    root.style.setProperty('--dsw-theme-offset-y', `${visuals.offsetY}%`)
    root.style.setProperty('--dsw-theme-scale', String(visuals.scale))
    // Blur bleeds transparent edges; only expand the media box when blur > 0.
    root.style.setProperty('--dsw-theme-media-inset', bgBlur > 0 ? '-48px' : '0px')
    root.style.setProperty('--dsw-theme-media-grow', bgBlur > 0 ? '96px' : '0px')
    this.layer.setAttribute('data-dct-tiling', visuals.tilingMode)

    // ── Directional readability scrim ──────────────────────────────────────
    root.style.setProperty(
      '--dsw-theme-scrim-light',
      buildScrimGradient(visuals.scrimDirection, visuals.scrim, false, visuals.scrimRange),
    )
    root.style.setProperty(
      '--dsw-theme-scrim-dark',
      buildScrimGradient(visuals.scrimDirection, visuals.scrim, true, visuals.scrimRange),
    )

    // ── Glass blur (decoupled from backgroundBlur) ─────────────────────────
    const glassBlur = Number.isFinite(visuals.glassBlur) ? Math.max(0, visuals.glassBlur) : 0
    const glassFilter = glassBlur > 0 ? `blur(${glassBlur}px) saturate(150%)` : 'none'
    const narrowGlassFilter = glassBlur > 0 ? `blur(${Math.min(glassBlur, 8)}px) saturate(150%)` : 'none'
    root.style.setProperty('--dsw-theme-glass-filter', glassFilter)
    root.style.setProperty('--dsw-theme-glass-filter-narrow', narrowGlassFilter)
    root.style.setProperty('--dsw-theme-glass-blur', `${glassBlur}px`)
    body.style.setProperty('--dsw-mask-blur', `blur(${glassBlur}px)`)
    body.style.setProperty('--dsw-menu-backdrop-filter', glassFilter)

    // ── Modal & popover surfaces (independent alpha, baked per mode) ───────
    this.applyModalAndPopoverTokens(visuals, isFlip)

    // ── Selection, ink and composer scoping ────────────────────────────────
    const sel = selectionColors(snapshot)
    root.style.setProperty('--dsw-theme-selection-bg-light', sel.light.bg)
    root.style.setProperty('--dsw-theme-selection-fg-light', sel.light.fg)
    root.style.setProperty('--dsw-theme-selection-bg-dark', sel.dark.bg)
    root.style.setProperty('--dsw-theme-selection-fg-dark', sel.dark.fg)
    root.style.setProperty('--dsw-theme-bubble-selection-bg-light', sel.bubbleLight.bg)
    root.style.setProperty('--dsw-theme-bubble-selection-fg-light', sel.bubbleLight.fg)
    root.style.setProperty('--dsw-theme-bubble-selection-bg-dark', sel.bubbleDark.bg)
    root.style.setProperty('--dsw-theme-bubble-selection-fg-dark', sel.bubbleDark.fg)

    const ink = bubbleInk(snapshot)
    this.applyBubbleInk('light', ink.light)
    this.applyBubbleInk('dark', ink.dark)

    const accentInk = accentOnInk(snapshot)
    this.applyAccentInk('light', accentInk.light)
    this.applyAccentInk('dark', accentInk.dark)

    const primaryInk = primaryButtonInk(snapshot)
    root.style.setProperty('--dsw-theme-primary-fill-ink-light', primaryInk.light.fill)
    root.style.setProperty('--dsw-theme-primary-fill-ink-dark', primaryInk.dark.fill)
    root.style.setProperty('--dsw-theme-primary-hover-ink-light', primaryInk.light.hover)
    root.style.setProperty('--dsw-theme-primary-hover-ink-dark', primaryInk.dark.hover)

    this.applyComposerButtons(snapshot)

    // ── Color scheme binding (only touch the host theme when needed) ───────
    const binding = visuals.colorSchemeBinding
    if (binding === 'light' || binding === 'dark') {
      const activeScheme = this.ctx.theme.getTheme?.()?.active.colorScheme
      if (activeScheme !== binding) this.ctx.theme.setTheme?.(binding)
    }

    // ── Media layers ───────────────────────────────────────────────────────
    this.syncMedia()
  }

  /** Bake modalAlpha-scoped dialog tokens and popoverAlpha-scoped menu tokens. */
  private applyModalAndPopoverTokens(visuals: VisualSettings, isFlip: boolean): void {
    const root = document.documentElement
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
    root.toggleAttribute('data-dsw-translucent-modal', modalAlpha < 1)
    const bakeModal = (color: string, alpha: number): string => (alpha >= 1 ? color : withAlpha(color, alpha))

    root.style.setProperty('--dsw-theme-modal-l1-light', bakeModal(baseL1Light, modalAlpha))
    root.style.setProperty('--dsw-theme-modal-l1-dark', bakeModal(baseL1Dark, modalAlpha))
    root.style.setProperty('--dsw-theme-modal-l2-light', bakeModal(baseL2Light, modalAlpha))
    root.style.setProperty('--dsw-theme-modal-l2-dark', bakeModal(baseL2Dark, modalAlpha))
    root.style.setProperty('--dsw-theme-modal-l3-light', bakeModal(baseL3Light, modalAlpha))
    root.style.setProperty('--dsw-theme-modal-l3-dark', bakeModal(baseL3Dark, modalAlpha))
    root.style.setProperty('--dsw-theme-modal-overlay-light', bakeModal(baseOvLight, modalAlpha))
    root.style.setProperty('--dsw-theme-modal-overlay-dark', bakeModal(baseOvDark, modalAlpha))
    root.style.setProperty('--dsw-theme-modal-mod-light', bakeModal(baseModLight, modalAlpha))
    root.style.setProperty('--dsw-theme-modal-mod-dark', bakeModal(baseModDark, modalAlpha))
    root.style.setProperty('--dsw-theme-modal-nav-active-light', bakeModal(baseNavActiveLight, modalAlpha))
    root.style.setProperty('--dsw-theme-modal-nav-active-dark', bakeModal(baseNavActiveDark, modalAlpha))
    root.style.setProperty('--dsw-theme-modal-nav-hover-light', bakeModal(baseNavHoverLight, modalAlpha))
    root.style.setProperty('--dsw-theme-modal-nav-hover-dark', bakeModal(baseNavHoverDark, modalAlpha))

    const popoverAlpha = clamp01(visuals.popoverAlpha)
    const basePopoverHoverLight = panelLight !== ''
      ? mixHex(panelLight, '#151517', 0.06)
      : (isFlip ? '#525257' : '#f1f3f5')
    const basePopoverHoverDark = panelDark !== '' ? mixHex(panelDark, '#ffffff', 0.12) : '#43454a'
    const basePopoverModDark = panelDark !== '' ? mixHex(panelDark, '#ffffff', 0.08) : '#43454a'

    root.style.setProperty('--dsw-theme-popover-l1-light', bakeModal(baseL1Light, popoverAlpha))
    root.style.setProperty('--dsw-theme-popover-l1-dark', bakeModal(baseL1Dark, popoverAlpha))
    root.style.setProperty('--dsw-theme-popover-l2-light', bakeModal(baseL2Light, popoverAlpha))
    root.style.setProperty('--dsw-theme-popover-l2-dark', bakeModal(baseL2Dark, popoverAlpha))
    root.style.setProperty('--dsw-theme-popover-l3-light', bakeModal(baseL3Light, popoverAlpha))
    root.style.setProperty('--dsw-theme-popover-l3-dark', bakeModal(baseL3Dark, popoverAlpha))
    root.style.setProperty('--dsw-theme-popover-mod-light', bakeModal(baseModLight, popoverAlpha))
    root.style.setProperty('--dsw-theme-popover-mod-dark', bakeModal(basePopoverModDark, popoverAlpha))
    root.style.setProperty('--dsw-theme-popover-hover-light', bakeModal(basePopoverHoverLight, popoverAlpha))
    root.style.setProperty('--dsw-theme-popover-hover-dark', bakeModal(basePopoverHoverDark, popoverAlpha))
  }

  /**
   * Set or retract the per-mode bubble text ink. Writes the ink (and its
   * contrasting foreground counterpart) plus the gate attribute that arms the
   * scoped bubble rule.
   */
  private applyBubbleInk(mode: 'light' | 'dark', hex: string | null): void {
    const root = document.documentElement
    const body = document.body
    const attr = `data-dsw-bubble-ink-${mode}`
    const variable = `--dsw-theme-bubble-ink-${mode}`
    const fgVariable = `--dsw-theme-bubble-ink-fg-${mode}`
    if (hex === null) {
      body.removeAttribute(attr)
      root.style.removeProperty(variable)
      root.style.removeProperty(fgVariable)
    } else {
      body.setAttribute(attr, '')
      root.style.setProperty(variable, hex)
      root.style.setProperty(fgVariable, onInk(hex))
    }
  }

  /** Set or retract the per-mode ink used on accent-filled controls. */
  private applyAccentInk(mode: 'light' | 'dark', hex: string | null): void {
    const root = document.documentElement
    const body = document.body
    const attr = `data-dsw-accent-ink-${mode}`
    const variable = `--dsw-theme-accent-ink-${mode}`
    if (hex === null) {
      body.removeAttribute(attr)
      root.style.removeProperty(variable)
    } else {
      body.setAttribute(attr, '')
      root.style.setProperty(variable, hex)
    }
  }

  /**
   * Scope inputAlpha-baked button tokens to the composer card and arm the
   * gate attribute only while `inputAlpha < 1`.
   */
  private applyComposerButtons(snapshot: ResolvedThemeSnapshot): void {
    const root = document.documentElement
    const body = document.body
    const btns = composerButtonColors(snapshot)
    body.toggleAttribute('data-dsw-translucent-input', btns.active)
    for (const mode of ['light', 'dark'] as const) {
      const m = btns[mode]
      root.style.setProperty(`--dsw-theme-composer-primary-fill-${mode}`, m.primaryFill)
      root.style.setProperty(`--dsw-theme-composer-primary-hover-${mode}`, m.primaryHover)
      root.style.setProperty(`--dsw-theme-composer-info-fill-${mode}`, m.infoFill)
      root.style.setProperty(`--dsw-theme-composer-info-hover-${mode}`, m.infoHover)
    }
  }

  // ── Media layers ──────────────────────────────────────────────────────────

  /** True while playback should be paused (reduced effects, hidden, or blurred). */
  private isPaused(): boolean {
    const snapshot = this.snapshot
    if (snapshot === undefined) return false
    if (snapshot.performance.reducedEffects) return true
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
    const root = document.documentElement
    const snapshot = this.snapshot
    if (snapshot === undefined) {
      root.style.setProperty('--dsw-theme-bg-image', 'none')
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
      else if (reduced) imageUrl = undefined
      else imageUrl = liveUrl
    } else if (kind === 'video') {
      if (paused && posterUrl !== undefined) imageUrl = posterUrl
    }
    root.style.setProperty('--dsw-theme-bg-image', imageUrl !== undefined ? cssUrl(imageUrl) : 'none')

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
    const root = document.documentElement
    const body = document.body
    for (const attr of OWNED_ATTRIBUTES) {
      root.removeAttribute(attr)
      body.removeAttribute(attr)
    }
    removeThemeVariables(root.style)
    removeThemeVariables(body.style)
    this.layer.removeAttribute('data-dct-video')
    this.layer.removeAttribute('data-dct-tiling')
    this.hideBlurBackdrop()
  }

  /** Remove every `data-dsw-*` attribute and `--dsw-theme-*` / host glass var. */
  private clearDocumentState(): void {
    for (const el of [document.documentElement, document.body]) {
      for (const attr of [...el.attributes]) {
        if (attr.name.startsWith('data-dsw-')) el.removeAttribute(attr.name)
      }
      const style = el.style
      const names: string[] = []
      for (let i = 0; i < style.length; i += 1) {
        const name = style.item(i)
        if (
          name.startsWith('--dsw-theme-')
          || name === '--dsw-mask-blur'
          || name === '--dsw-menu-backdrop-filter'
        ) {
          names.push(name)
        }
      }
      for (const name of names) style.removeProperty(name)
    }
  }

  /**
   * Retract the token override layer, stylesheet, background layer, media
   * ObjectURLs, listeners, gate attributes and CSS variables. Restores stock
   * DSH completely.
   */
  dispose(): void {
    this.disposed = true
    this.mediaGeneration += 1
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    window.removeEventListener('blur', this.onWindowBlur)
    window.removeEventListener('focus', this.onWindowFocus)
    this.videoEl.removeEventListener('error', this.onVideoError)
    this.videoEl.removeEventListener('loadeddata', this.onVideoLoaded)

    this.removeOverrides?.()
    this.removeOverrides = undefined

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

/** Remove every `--dsw-theme-*` and host glass variable from one inline style. */
function removeThemeVariables(style: CSSStyleDeclaration): void {
  const names: string[] = []
  for (let i = 0; i < style.length; i += 1) {
    const name = style.item(i)
    if (
      name.startsWith('--dsw-theme-')
      || name === '--dsw-mask-blur'
      || name === '--dsw-menu-backdrop-filter'
    ) {
      names.push(name)
    }
  }
  for (const name of names) style.removeProperty(name)
}
