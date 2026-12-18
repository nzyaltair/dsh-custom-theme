/**
 * Theme Studio — the dedicated full page mounted in the `main` slot.
 *
 * Self-contained React controls only: no host UI primitive packages are
 * imported. Every surface, border, text tone, hover/active state, and brand
 * accent is expressed through `--dsw-alias-*` tokens in the co-located CSS
 * Module so the studio inherits the user's live theme, light/dark mode, and
 * translucent surfaces automatically.
 */
import {
  type CSSProperties,
  type ChangeEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  ANCHOR_POSITIONS,
  BACKGROUND_BLUR_MAX,
  CHAT_ALIGNS,
  CHAT_MAX_WIDTH_MAX,
  CHAT_MAX_WIDTH_MIN,
  CHAT_MAX_WIDTH_STEP,
  COLOR_SCHEME_BINDINGS,
  EMPHASIS_ALPHA_MAX,
  EMPHASIS_ALPHA_MIN,
  GLASS_BLUR_MAX,
  OFFSET_MAX,
  OFFSET_MIN,
  ROTATION_INTERVAL_MAX,
  ROTATION_INTERVAL_MIN,
  SCALE_MAX,
  SCALE_MIN,
  SCRIM_DIRECTIONS,
  SCRIM_MODES,
  SCRIM_RANGE_MAX,
  SCRIM_RANGE_MIN,
  THEME_COLOR_ROLES,
  TILING_MODES,
  countProfileOverrides,
  hasProfileMedia,
  isModePaletteOverridden,
  isModeRoleOverridden,
  isScalarOverridden,
  mergeVisualSettings,
  type ColorSchemeBinding,
  type ChatAlign,
  type MediaKind,
  type ModePalette,
  type ScrimDirection,
  type ScalarVisualKey,
  type ThemeColorRole,
  type ThemeMode,
  type ThemeProfile,
  type TilingMode,
  type VisualSettings,
} from '../theme-schema.ts'
import { DARK_PRESETS, LIGHT_PRESETS, type ThemePreset } from './tokens.ts'
import { getBlob } from './media-db.ts'
import { SCRIM_REGION_ROWS, STOCK_COLOR_SEEDS, cx, formatPercent, formatSignedPercent } from './ui-shared.ts'
import { ACCEPTED_MEDIA_MIME } from './media-pipeline.ts'
import type { ThemeStudioActions, ThemeStudioState } from './store.ts'
import styles from './ThemeStudioPage.module.css'

/** Translator bound to the `customTheme` namespace. */
export type ThemeTranslate = (key: string, params?: Record<string, string | number>) => string

export interface ThemeStudioPageProps extends ThemeStudioActions {
  useStore: <R>(selector: (state: ThemeStudioState) => R) => R
  t: ThemeTranslate
}

type IconName =
  | 'palette'
  | 'leaf'
  | 'download'
  | 'upload'
  | 'reset'
  | 'link'
  | 'plus'
  | 'star'
  | 'copy'
  | 'trash'
  | 'edit'
  | 'check'
  | 'x'
  | 'chevron'
  | 'image'
  | 'film'
  | 'video'
  | 'globe'
  | 'layers'
  | 'frame'
  | 'sparkle'
  | 'glass'
  | 'shield'
  | 'arrowLeft'
  | 'arrowRight'
  | 'repeat'
  | 'eyedropper'
  | 'promote'
  | 'sun'
  | 'moon'
  | 'info'
  | 'alert'

/** Numeric scalar settings rendered as sliders. */
type NumericScalarKey =
  | 'scale'
  | 'offsetX'
  | 'offsetY'
  | 'backgroundOpacity'
  | 'backgroundBlur'
  | 'scrim'
  | 'scrimRange'
  | 'scrimChat'
  | 'scrimPanel'
  | 'scrimSidebar'
  | 'scrimRightbar'
  | 'scrimComposer'
  | 'scrimHeader'
  | 'surfaceAlpha'
  | 'sidebarAlpha'
  | 'chatBackdropAlpha'
  | 'chatMaxWidth'
  | 'inputAlpha'
  | 'codeAlpha'
  | 'modalAlpha'
  | 'popoverAlpha'
  | 'glassBlur'
  | 'emphasisAlpha'

type FilterKind = 'all' | 'favorites' | 'rotation'

const MEDIA_KIND_LABEL: Record<MediaKind, string> = {
  none: 'card.mediaNone',
  image: 'card.mediaImage',
  'animated-image': 'card.mediaAnimated',
  video: 'card.mediaVideo',
}

const MEDIA_KIND_ICON: Record<MediaKind, IconName> = {
  none: 'palette',
  image: 'image',
  'animated-image': 'film',
  video: 'video',
}

const FILTER_LABEL: Record<FilterKind, string> = {
  all: 'library.filterAll',
  favorites: 'library.filterFavorites',
  rotation: 'library.filterRotation',
}

const TILING_PREVIEW_CLASS: Record<TilingMode, string> = {
  cover: styles.tilingPreview_cover,
  contain: styles.tilingPreview_contain,
  'contain-blur': styles.tilingPreview_containBlur,
  stretch: styles.tilingPreview_stretch,
  tile: styles.tilingPreview_tile,
  center: styles.tilingPreview_center,
}

const SCRIM_PREVIEW_CLASS: Record<ScrimDirection, string> = {
  uniform: styles.scrimPreview_uniform,
  left: styles.scrimPreview_left,
  right: styles.scrimPreview_right,
  top: styles.scrimPreview_top,
  bottom: styles.scrimPreview_bottom,
  vignette: styles.scrimPreview_vignette,
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function presetSwatchStyle(preset: ThemePreset): CSSProperties {
  const accent = preset.colors.accent ?? 'var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary))'
  const panel = preset.colors.panel ?? 'var(--dsw-alias-bg-layer-3)'
  const background = preset.colors.background ?? 'var(--dsw-alias-bg-layer-2)'
  return {
    background: `linear-gradient(135deg, ${accent} 0% 42%, ${panel} 42% 72%, ${background} 72% 100%)`,
  }
}

function Icon({ name, size = 16, filled = false }: { name: IconName; size?: number; filled?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={name === 'star' && filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {name === 'palette' && (
        <>
          <path d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z" />
          <circle cx="6.5" cy="12.5" r="1" fill="currentColor" stroke="none" />
          <circle cx="8.5" cy="7.5" r="1" fill="currentColor" stroke="none" />
          <circle cx="13.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
          <circle cx="17.5" cy="10.5" r="1" fill="currentColor" stroke="none" />
        </>
      )}
      {name === 'leaf' && (
        <>
          <path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" />
          <path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" />
        </>
      )}
      {name === 'download' && (
        <>
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <path d="M7 10l5 5 5-5" />
          <path d="M12 15V3" />
        </>
      )}
      {name === 'upload' && (
        <>
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <path d="M17 8l-5-5-5 5" />
          <path d="M12 3v12" />
        </>
      )}
      {name === 'reset' && (
        <>
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
        </>
      )}
      {name === 'link' && (
        <>
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </>
      )}
      {name === 'plus' && (
        <>
          <path d="M12 5v14" />
          <path d="M5 12h14" />
        </>
      )}
      {name === 'star' && (
        <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
      )}
      {name === 'copy' && (
        <>
          <rect x="9" y="9" width="13" height="13" rx="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </>
      )}
      {name === 'trash' && (
        <>
          <path d="M3 6h18" />
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
          <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          <path d="M10 11v6" />
          <path d="M14 11v6" />
        </>
      )}
      {name === 'edit' && (
        <>
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </>
      )}
      {name === 'check' && <path d="M20 6L9 17l-5-5" />}
      {name === 'x' && (
        <>
          <path d="M18 6L6 18" />
          <path d="M6 6l12 12" />
        </>
      )}
      {name === 'chevron' && <path d="M6 9l6 6 6-6" />}
      {name === 'image' && (
        <>
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <path d="M21 15l-5-5L5 21" />
        </>
      )}
      {name === 'film' && (
        <>
          <rect x="2" y="2" width="20" height="20" rx="2.18" />
          <path d="M7 2v20" />
          <path d="M17 2v20" />
          <path d="M2 12h20" />
          <path d="M2 7h5" />
          <path d="M2 17h5" />
          <path d="M17 17h5" />
          <path d="M17 7h5" />
        </>
      )}
      {name === 'video' && (
        <>
          <path d="M23 7l-7 5 7 5V7z" />
          <rect x="1" y="5" width="15" height="14" rx="2" />
        </>
      )}
      {name === 'globe' && (
        <>
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </>
      )}
      {name === 'layers' && (
        <>
          <path d="M12 2L2 7l10 5 10-5-10-5z" />
          <path d="M2 17l10 5 10-5" />
          <path d="M2 12l10 5 10-5" />
        </>
      )}
      {name === 'frame' && (
        <>
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <path d="M3 9h18" />
          <path d="M3 15h18" />
          <path d="M9 3v18" />
          <path d="M15 3v18" />
        </>
      )}
      {name === 'sparkle' && (
        <>
          <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z" />
          <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" />
        </>
      )}
      {name === 'glass' && <path d="M12 2.7l5.66 5.66a8 8 0 1 1-11.31 0z" />}
      {name === 'shield' && <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />}
      {name === 'arrowLeft' && (
        <>
          <path d="M19 12H5" />
          <path d="M12 19l-7-7 7-7" />
        </>
      )}
      {name === 'arrowRight' && (
        <>
          <path d="M5 12h14" />
          <path d="M12 5l7 7-7 7" />
        </>
      )}
      {name === 'repeat' && (
        <>
          <path d="M17 1l4 4-4 4" />
          <path d="M3 11V9a4 4 0 0 1 4-4h14" />
          <path d="M7 23l-4-4 4-4" />
          <path d="M21 13v2a4 4 0 0 1-4 4H3" />
        </>
      )}
      {name === 'eyedropper' && (
        <>
          <path d="M2 22l1-6L14 5l5 5L8 21l-6 1z" />
          <path d="M14 5l2-2a2.83 2.83 0 0 1 4 4l-2 2" />
        </>
      )}
      {name === 'promote' && (
        <>
          <path d="M12 19V5" />
          <path d="M5 12l7-7 7 7" />
        </>
      )}
      {name === 'sun' && (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2" />
          <path d="M12 20v2" />
          <path d="M4.93 4.93l1.41 1.41" />
          <path d="M17.66 17.66l1.41 1.41" />
          <path d="M2 12h2" />
          <path d="M20 12h2" />
          <path d="M4.93 19.07l1.41-1.41" />
          <path d="M17.66 6.34l1.41-1.41" />
        </>
      )}
      {name === 'moon' && <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />}
      {name === 'info' && (
        <>
          <circle cx="12" cy="12" r="10" />
          <path d="M12 16v-4" />
          <path d="M12 8h.01" />
        </>
      )}
      {name === 'alert' && (
        <>
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </>
      )}
    </svg>
  )
}

interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  disabled?: boolean
  testId?: string
}

function Switch({ checked, onChange, label, disabled = false, testId }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      data-testid={testId}
      className={cx(styles.switch, checked && styles.switchOn)}
      onClick={() => onChange(!checked)}
    >
      <span className={styles.switchThumb} aria-hidden="true" />
    </button>
  )
}

interface FieldProps {
  field: string
  label: string
  hint?: string
  overridden?: boolean
  onReset?: () => void
  resetLabel?: string
  t: ThemeTranslate
  children: ReactNode
}

function Field({ field, label, hint, overridden = false, onReset, resetLabel, t, children }: FieldProps) {
  return (
    <div
      className={cx(styles.field, overridden && styles.fieldOverridden)}
      data-field={field}
      data-overridden={overridden ? 'true' : 'false'}
    >
      <div className={styles.fieldHeader}>
        <span className={styles.fieldLabel}>{label}</span>
        {overridden && <span className={styles.overrideBadge}>{t('override.badge')}</span>}
        {overridden && onReset !== undefined && (
          <button
            type="button"
            className={styles.resetOverrideButton}
            onClick={onReset}
            aria-label={t('override.resetAria', { label: resetLabel ?? label })}
          >
            ↺ {t('override.resetShort')}
          </button>
        )}
      </div>
      {children}
      {hint !== undefined && <p className={styles.fieldHint}>{hint}</p>}
    </div>
  )
}

interface SliderRowProps {
  field: NumericScalarKey
  label: string
  hint?: string
  value: number
  min: number
  max: number
  step: number
  display: string
  onChange: (value: number) => void
  overridden?: boolean
  onReset?: () => void
  t: ThemeTranslate
}

function SliderRow({
  field,
  label,
  hint,
  value,
  min,
  max,
  step,
  display,
  onChange,
  overridden = false,
  onReset,
  t,
}: SliderRowProps) {
  const hintId = useId()
  const fill = clamp(((value - min) / (max - min)) * 100, 0, 100)
  const beginSlide = () => {
    document.body.setAttribute('data-dsw-sliding', '')
  }
  const endSlide = () => {
    document.body.removeAttribute('data-dsw-sliding')
  }
  return (
    <div
      className={cx(styles.sliderRow, overridden && styles.fieldOverridden)}
      data-field={field}
      data-overridden={overridden ? 'true' : 'false'}
    >
      <div className={styles.sliderTop}>
        <span className={styles.fieldLabel}>{label}</span>
        {overridden && <span className={styles.overrideBadge}>{t('override.badge')}</span>}
        {overridden && onReset !== undefined && (
          <button
            type="button"
            className={styles.resetOverrideButton}
            onClick={onReset}
            aria-label={t('override.resetAria', { label })}
          >
            ↺ {t('override.resetShort')}
          </button>
        )}
        <span className={styles.sliderValue}>{display}</span>
      </div>
      <input
        type="range"
        className={styles.slider}
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        aria-valuetext={display}
        aria-describedby={hint !== undefined ? hintId : undefined}
        style={{ '--fill': `${fill}%` } as CSSProperties}
        onChange={(event) => onChange(Number(event.target.value))}
        onPointerDown={beginSlide}
        onPointerUp={endSlide}
        onPointerCancel={endSlide}
        onBlur={endSlide}
      />
      {hint !== undefined && (
        <p id={hintId} className={styles.fieldHint}>
          {hint}
        </p>
      )}
    </div>
  )
}

interface RenameEditorProps {
  draft: string
  onDraftChange: (value: string) => void
  onSubmit: () => void
  onCancel: () => void
  t: ThemeTranslate
}

/** Inline rename form shared by profile cards and the inspector; focuses itself on mount. */
function RenameEditor({ draft, onDraftChange, onSubmit, onCancel, t }: RenameEditorProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    const input = inputRef.current
    if (input === null) return
    input.focus()
    input.select()
  }, [])
  return (
    <form
      className={styles.renameForm}
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <input
        ref={inputRef}
        className={styles.renameInput}
        value={draft}
        onChange={(event) => onDraftChange(event.target.value)}
        aria-label={t('card.renamePlaceholder')}
        maxLength={80}
      />
      <button type="submit" className={styles.renameAction} aria-label={t('card.renameSave')}>
        <Icon name="check" size={14} />
      </button>
      <button type="button" className={styles.renameAction} onClick={onCancel} aria-label={t('actions.cancel')}>
        <Icon name="x" size={14} />
      </button>
    </form>
  )
}

interface SectionCardProps {
  id: string
  icon: IconName
  title: string
  subtitle?: string
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: ReactNode
}

function SectionCard({
  id,
  icon,
  title,
  subtitle,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  children,
}: SectionCardProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const open = controlledOpen ?? uncontrolledOpen
  const bodyId = useId()
  const toggle = () => {
    const next = !open
    if (onOpenChange !== undefined) onOpenChange(next)
    else setUncontrolledOpen(next)
  }
  return (
    <section className={styles.section} data-section={id}>
      <button
        type="button"
        className={styles.sectionHeader}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={toggle}
      >
        <span className={styles.sectionIcon} aria-hidden="true">
          <Icon name={icon} size={16} />
        </span>
        <span className={styles.sectionHeading}>
          <span className={styles.sectionTitle}>{title}</span>
          {subtitle !== undefined && <span className={styles.sectionSubtitle}>{subtitle}</span>}
        </span>
        <span className={cx(styles.chevron, open && styles.chevronOpen)} aria-hidden="true">
          <Icon name="chevron" size={16} />
        </span>
      </button>
      {open && (
        <div id={bodyId} className={styles.sectionBody}>
          {children}
        </div>
      )}
    </section>
  )
}

interface ExpanderProps {
  field: string
  title: string
  hint: string
  defaultOpen?: boolean
  overridden?: boolean
  onReset?: () => void
  resetLabel?: string
  t: ThemeTranslate
  children: ReactNode
}

function Expander({
  field,
  title,
  hint,
  defaultOpen = false,
  overridden = false,
  onReset,
  resetLabel,
  t,
  children,
}: ExpanderProps) {
  const [open, setOpen] = useState(defaultOpen)
  const bodyId = useId()
  return (
    <div
      className={cx(styles.expander, overridden && styles.fieldOverridden)}
      data-field={field}
      data-overridden={overridden ? 'true' : 'false'}
    >
      <div className={styles.expanderHeader}>
        <button
          type="button"
          className={styles.expanderToggle}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((value) => !value)}
        >
          <span className={cx(styles.chevron, open && styles.chevronOpen)} aria-hidden="true">
            <Icon name="chevron" size={14} />
          </span>
          <span className={styles.expanderTitle}>{title}</span>
        </button>
        {overridden && <span className={styles.overrideBadge}>{t('override.badge')}</span>}
        {overridden && onReset !== undefined && (
          <button
            type="button"
            className={styles.resetOverrideButton}
            onClick={onReset}
            aria-label={t('override.resetAria', { label: resetLabel ?? title })}
          >
            ↺ {t('override.resetShort')}
          </button>
        )}
      </div>
      {open && (
        <div id={bodyId} className={styles.expanderBody}>
          <p className={styles.fieldHint}>{hint}</p>
          {children}
        </div>
      )}
    </div>
  )
}

interface SwitchRowProps {
  title: string
  hint: string
  checked: boolean
  onChange: (checked: boolean) => void
  testId?: string
}

function SwitchRow({ title, hint, checked, onChange, testId }: SwitchRowProps) {
  return (
    <div className={styles.switchRow}>
      <span className={styles.switchRowText}>
        <span className={styles.switchRowTitle}>{title}</span>
        <span className={styles.fieldHint}>{hint}</span>
      </span>
      <Switch checked={checked} onChange={onChange} label={title} testId={testId} />
    </div>
  )
}

/**
 * Library card thumbnail. Resolves the preview in priority order:
 * IndexedDB `thumbKey → posterKey → blobKey`, then `remoteUrl`, then the
 * stored `fallbackGradient` (or a token-tinted placeholder). Object URLs are
 * always revoked when the source changes or the card unmounts.
 */
function ProfileThumbnail({ profile }: { profile: ThemeProfile }) {
  const { media } = profile
  const idbKey = media.thumbKey || media.posterKey || media.blobKey
  const [resolved, setResolved] = useState<{ key: string; url: string | null } | null>(null)
  const [remoteFailed, setRemoteFailed] = useState(false)

  useEffect(() => {
    setRemoteFailed(false)
    if (idbKey === '') {
      setResolved(null)
      return
    }
    let cancelled = false
    let objectUrl: string | null = null
    setResolved(null)
    void getBlob(idbKey)
      .then((blob) => {
        if (cancelled) return
        if (blob !== null && typeof URL.createObjectURL === 'function') {
          objectUrl = URL.createObjectURL(blob)
          setResolved({ key: idbKey, url: objectUrl })
        } else {
          setResolved({ key: idbKey, url: null })
        }
      })
      .catch(() => {
        if (!cancelled) setResolved({ key: idbKey, url: null })
      })
    return () => {
      cancelled = true
      if (objectUrl !== null && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(objectUrl)
    }
  }, [idbKey])

  const kindIcon = MEDIA_KIND_ICON[media.kind]
  const fallbackGradient = media.fallbackGradient.trim()
  const accent =
    profile.overrides.light?.accent || profile.overrides.dark?.accent || media.dominantAccent
  const accentStyle: CSSProperties | undefined =
    fallbackGradient === '' && accent !== ''
      ? { backgroundImage: `linear-gradient(135deg, ${accent} 0%, transparent 100%)` }
      : undefined
  const gradientStyle: CSSProperties | undefined =
    fallbackGradient !== '' ? { background: fallbackGradient } : accentStyle

  if (idbKey !== '') {
    if (resolved !== null && resolved.key === idbKey && resolved.url !== null) {
      return <img className={styles.thumbImage} src={resolved.url} alt="" draggable={false} />
    }
    if (resolved === null) {
      return (
        <span className={cx(styles.thumbImage, styles.thumbFallback)} aria-hidden="true">
          <Icon name={kindIcon} size={22} />
        </span>
      )
    }
  }

  const remoteReady = media.kind !== 'none' && media.remoteUrl !== '' && !remoteFailed
  if (remoteReady) {
    return (
      <img
        className={styles.thumbImage}
        src={media.remoteUrl}
        alt=""
        loading="lazy"
        draggable={false}
        onError={() => setRemoteFailed(true)}
      />
    )
  }

  return (
    <span className={cx(styles.thumbImage, styles.thumbFallback)} style={gradientStyle} aria-hidden="true">
      <Icon name={kindIcon} size={22} />
    </span>
  )
}

export function ThemeStudioPage(props: ThemeStudioPageProps) {
  const { t, useStore } = props
  const workspace = useStore((state) => state.workspace)
  const editingTarget = useStore((state) => state.editingTarget)
  const mediaError = useStore((state) => state.mediaError)
  const statusMessage = useStore((state) => state.statusMessage)
  const importProgress = useStore((state) => state.importProgress)
  const { profiles, globalDefaults, rotation, performance, activeProfileId } = workspace

  const activeProfile = useMemo(
    () => profiles.find((profile) => profile.id === activeProfileId) ?? null,
    [profiles, activeProfileId],
  )
  const editingProfile =
    editingTarget !== 'global' ? (profiles.find((profile) => profile.id === editingTarget) ?? null) : null
  const editingGlobal = editingProfile === null
  const visuals = useMemo<VisualSettings>(
    () => (editingProfile === null ? globalDefaults : mergeVisualSettings(globalDefaults, editingProfile.overrides)),
    [editingProfile, globalDefaults],
  )

  const [filter, setFilter] = useState<FilterKind>('all')
  const [urlOpen, setUrlOpen] = useState(false)
  const [urlValue, setUrlValue] = useState('')
  const [urlError, setUrlError] = useState<string | null>(null)
  const [urlBusy, setUrlBusy] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [confirmResetAll, setConfirmResetAll] = useState(false)
  const [modeTab, setModeTab] = useState<ThemeMode>('light')
  const [customInterval, setCustomInterval] = useState(String(rotation.intervalMinutes))
  const [perfOpen, setPerfOpen] = useState(false)
  const importInputRef = useRef<HTMLInputElement | null>(null)
  // While a card's inline rename editor is open, the inspector shows the same form instead of duplicating it.
  const showInspectorRename = editingProfile !== null && renamingId === editingProfile.id

  useEffect(() => {
    setCustomInterval(String(rotation.intervalMinutes))
  }, [rotation.intervalMinutes])

  const rotationPoolCount = useMemo(() => profiles.filter((profile) => profile.inRotation).length, [profiles])
  const favoriteCount = useMemo(() => profiles.filter((profile) => profile.favorite).length, [profiles])
  const visibleProfiles = useMemo(() => {
    const filtered = profiles.filter((profile) => {
      if (filter === 'favorites') return profile.favorite
      if (filter === 'rotation') return profile.inRotation
      return true
    })
    // Favorites float to the top; Array.prototype.sort is stable for equal keys.
    return [...filtered].sort((a, b) => Number(b.favorite) - Number(a.favorite))
  }, [profiles, filter])

  const filterCounts: Record<FilterKind, number> = {
    all: profiles.length,
    favorites: favoriteCount,
    rotation: rotationPoolCount,
  }

  const setScalar = <K extends ScalarVisualKey>(key: K, value: VisualSettings[K]) => {
    if (editingProfile !== null) props.setProfileScalar(editingProfile.id, key, value)
    else props.setGlobalScalar(key, value)
  }
  const setNumber = (key: NumericScalarKey, value: number) => {
    if (editingProfile !== null) props.setProfileScalar(editingProfile.id, key, value)
    else props.setGlobalScalar(key, value)
  }
  const overridden = (key: ScalarVisualKey): boolean =>
    editingProfile !== null && isScalarOverridden(editingProfile, key)
  const resetScalar = (key: ScalarVisualKey) => {
    if (editingProfile !== null) props.resetProfileScalar(editingProfile.id, key)
  }

  const startRename = (profile: ThemeProfile) => {
    setRenamingId(profile.id)
    setRenameDraft(profile.name)
    setConfirmDeleteId(null)
  }
  const cancelRename = () => {
    setRenamingId(null)
    setRenameDraft('')
  }
  const commitRename = (profileId: string) => {
    const name = renameDraft.trim()
    if (name !== '') props.renameProfile(profileId, name)
    cancelRename()
  }

  const handleBatchFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const files = input.files
    if (files === null || files.length === 0) return
    void props.importFiles(Array.from(files))
    input.value = ''
  }

  const handleReplaceMedia = (profileId: string, event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (file !== undefined) void props.replaceProfileMedia(profileId, file)
    input.value = ''
  }

  const handleCustomIntervalChange = (event: ChangeEvent<HTMLInputElement>) => {
    const next = event.target.value
    setCustomInterval(next)
    const parsed = Number.parseInt(next, 10)
    if (Number.isFinite(parsed) && parsed >= ROTATION_INTERVAL_MIN && parsed <= ROTATION_INTERVAL_MAX) {
      props.updateRotation({ intervalMinutes: parsed })
    }
  }

  const handleCustomIntervalBlur = () => {
    const parsed = Number.parseInt(customInterval, 10)
    if (!Number.isFinite(parsed)) {
      setCustomInterval(String(rotation.intervalMinutes))
      return
    }
    const clamped = clamp(Math.round(parsed), ROTATION_INTERVAL_MIN, ROTATION_INTERVAL_MAX)
    if (clamped !== rotation.intervalMinutes) props.updateRotation({ intervalMinutes: clamped })
    setCustomInterval(String(clamped))
  }

  const submitUrl = async () => {
    const value = urlValue.trim()
    if (!isHttpUrl(value)) {
      setUrlError(t('library.importUrlInvalid'))
      return
    }
    setUrlError(null)
    setUrlBusy(true)
    try {
      await props.importUrl(value)
      setUrlValue('')
      setUrlOpen(false)
    } catch (error) {
      void error
    } finally {
      setUrlBusy(false)
    }
  }

  const handleExport = () => {
    const json = props.exportBundle()
    if (typeof URL.createObjectURL !== 'function') return
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `dsh-custom-theme-${new Date().toISOString().slice(0, 10)}.json`
    anchor.style.display = 'none'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleImportFile = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (file === undefined) return
    void file
      .text()
      .then((text) => {
        props.importBundle(text)
      })
      .catch((error) => {
        void error
      })
      .finally(() => {
        input.value = ''
      })
  }

  const handleResetAll = () => {
    props.resetWorkspace()
    setConfirmResetAll(false)
    setConfirmDeleteId(null)
    setRenamingId(null)
    setRenameDraft('')
    setFilter('all')
    setUrlOpen(false)
    setUrlValue('')
    setUrlError(null)
    setModeTab('light')
  }

  const changeModeRole = (role: ThemeColorRole, hex: string) => {
    if (editingProfile !== null) props.setProfileModeRole(editingProfile.id, modeTab, role, hex)
    else props.setGlobalModeRole(modeTab, role, hex)
  }

  const applyPalettePreset = (presetId: string) => {
    props.applyPreset(editingProfile !== null ? editingProfile.id : 'global', modeTab, presetId)
  }

  const presets = modeTab === 'light' ? LIGHT_PRESETS : DARK_PRESETS
  const modePalette: ModePalette = visuals[modeTab]
  const paletteOverridden = editingProfile !== null && isModePaletteOverridden(editingProfile, modeTab)
  const editingProfileId = editingProfile?.id ?? null
  const reducedEffects = performance.reducedEffects

  const tilingRow = (
    field: NumericScalarKey,
    label: string,
    hint: string,
    value: number,
    min: number,
    max: number,
    step: number,
    display: string,
    onChange?: (next: number) => void,
  ) => (
    <SliderRow
      key={field}
      field={field}
      label={label}
      hint={hint}
      value={value}
      min={min}
      max={max}
      step={step}
      display={display}
      onChange={onChange ?? ((next) => setNumber(field, next))}
      overridden={overridden(field)}
      onReset={() => resetScalar(field)}
      t={t}
    />
  )

  return (
    <div className={styles.page} data-dct-studio="">
      <div className={styles.shell}>
        <header className={styles.header}>
          <div className={styles.headerTop}>
            <div className={styles.titleGroup}>
              <span className={styles.logoMark} aria-hidden="true">
                <Icon name="palette" size={22} />
              </span>
              <div className={styles.titleCopy}>
                <h1 className={styles.title}>{t('studio.title')}</h1>
                <p className={styles.subtitle}>{t('studio.subtitle')}</p>
              </div>
            </div>
            <div className={styles.headerActions}>
              <span className={styles.activePill} data-testid="active-pill" title={t('studio.activeProfile', { name: activeProfile?.name ?? '' })}>
                <span className={styles.activeDot} aria-hidden="true" />
                {activeProfile !== null ? t('studio.activeProfile', { name: activeProfile.name }) : t('studio.activeNone')}
              </span>
              <button
                type="button"
                className={cx(styles.button, styles.buttonActive)}
                title={`${t('tuner.openHint')} (Alt+Shift+E)`}
                data-testid="open-live-tuner"
                onClick={() => props.openLiveTuner(true)}
              >
                <Icon name="sparkle" size={15} />
                <span>{t('tuner.open')}</span>
              </button>
              <button
                type="button"
                className={cx(styles.button, reducedEffects && styles.buttonActive)}
                aria-pressed={reducedEffects}
                aria-label={t('actions.reducedEffects')}
                title={t('performance.reducedEffectsHint')}
                data-testid="quick-reduced-effects"
                onClick={() => props.updatePerformance({ reducedEffects: !reducedEffects })}
              >
                <Icon name="leaf" size={15} />
                <span>{t('actions.reducedEffects')}</span>
                <span className={styles.buttonState}>{reducedEffects ? t('common.on') : t('common.off')}</span>
              </button>
              <button type="button" className={styles.button} onClick={handleExport} data-testid="export-button">
                <Icon name="download" size={15} />
                <span>{t('actions.export')}</span>
              </button>
              <button
                type="button"
                className={styles.button}
                onClick={() => importInputRef.current?.click()}
                data-testid="import-button"
              >
                <Icon name="upload" size={15} />
                <span>{t('actions.import')}</span>
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept="application/json,.json"
                className={styles.srOnly}
                onChange={handleImportFile}
                aria-label={t('actions.import')}
                tabIndex={-1}
              />
              {confirmResetAll ? (
                <span className={styles.confirmInline} role="group" aria-label={t('actions.resetAllConfirm')}>
                  <span className={styles.confirmText}>{t('actions.resetAllConfirm')}</span>
                  <button type="button" className={styles.dangerButton} onClick={handleResetAll}>
                    {t('actions.resetAllConfirmYes')}
                  </button>
                  <button type="button" className={styles.ghostButton} onClick={() => setConfirmResetAll(false)}>
                    {t('actions.cancel')}
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className={styles.button}
                  title={t('actions.resetAllHint')}
                  onClick={() => setConfirmResetAll(true)}
                  data-testid="reset-all-button"
                >
                  <Icon name="reset" size={15} />
                  <span>{t('actions.resetAll')}</span>
                </button>
              )}
            </div>
          </div>

          <section className={styles.rotationBar} aria-label={t('rotation.title')}>
            <div className={styles.rotationGroup}>
              <Switch
                checked={rotation.enabled}
                onChange={(enabled) => props.updateRotation({ enabled })}
                label={t('rotation.enable')}
                testId="rotation-switch"
              />
              <span className={styles.rotationTitle}>{t('rotation.title')}</span>
              <span className={styles.poolBadge} data-testid="rotation-pool-count">
                {t('rotation.poolCount', { count: rotationPoolCount })}
              </span>
            </div>

            <div className={styles.rotationGroup}>
              <span className={styles.groupLabel}>{t('rotation.interval')}</span>
              <div className={styles.segmented} role="group" aria-label={t('rotation.interval')}>
                {[5, 15, 30, 60].map((minutes) => (
                  <button
                    key={minutes}
                    type="button"
                    aria-pressed={rotation.intervalMinutes === minutes}
                    className={cx(styles.segmentButton, rotation.intervalMinutes === minutes && styles.segmentButtonActive)}
                    onClick={() => props.updateRotation({ intervalMinutes: minutes })}
                  >
                    {t('rotation.intervalValue', { count: minutes })}
                  </button>
                ))}
              </div>
              <label className={styles.customInterval} title={t('rotation.rangeHint')}>
                <span className={styles.srOnly}>{t('rotation.customInterval')}</span>
                <input
                  type="number"
                  className={styles.numberInput}
                  inputMode="numeric"
                  min={ROTATION_INTERVAL_MIN}
                  max={ROTATION_INTERVAL_MAX}
                  step={1}
                  value={customInterval}
                  aria-label={t('rotation.customInterval')}
                  title={t('rotation.rangeHint')}
                  onChange={handleCustomIntervalChange}
                  onBlur={handleCustomIntervalBlur}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur()
                  }}
                />
                <span className={styles.unit}>{t('rotation.intervalUnit')}</span>
              </label>
            </div>

            <div className={styles.rotationGroup}>
              <span className={styles.groupLabel}>{t('rotation.order')}</span>
              <div className={styles.segmented} role="group" aria-label={t('rotation.order')}>
                <button
                  type="button"
                  aria-pressed={rotation.order === 'sequential'}
                  className={cx(styles.segmentButton, rotation.order === 'sequential' && styles.segmentButtonActive)}
                  onClick={() => props.updateRotation({ order: 'sequential' })}
                >
                  {t('rotation.orderSequential')}
                </button>
                <button
                  type="button"
                  aria-pressed={rotation.order === 'random'}
                  className={cx(styles.segmentButton, rotation.order === 'random' && styles.segmentButtonActive)}
                  onClick={() => props.updateRotation({ order: 'random' })}
                >
                  {t('rotation.orderRandom')}
                </button>
              </div>
              <div className={styles.manualGroup}>
                <button
                  type="button"
                  className={styles.iconTextButton}
                  disabled={rotationPoolCount === 0}
                  onClick={() => props.rotateNow('prev')}
                  aria-label={t('rotation.prev')}
                  title={t('rotation.prev')}
                >
                  <Icon name="arrowLeft" size={15} />
                  <span>{t('rotation.prev')}</span>
                </button>
                <button
                  type="button"
                  className={styles.iconTextButton}
                  disabled={rotationPoolCount === 0}
                  onClick={() => props.rotateNow('next')}
                  aria-label={t('rotation.next')}
                  title={t('rotation.next')}
                >
                  <span>{t('rotation.next')}</span>
                  <Icon name="arrowRight" size={15} />
                </button>
              </div>
            </div>
          </section>
        </header>

        {statusMessage !== null && (
          <div className={styles.status} role="status" data-testid="status-message">
            <span className={styles.statusIcon} aria-hidden="true">
              <Icon name="info" size={15} />
            </span>
            <span className={styles.statusText}>{statusMessage}</span>
            <button
              type="button"
              className={styles.statusDismiss}
              onClick={props.clearStatus}
              aria-label={t('status.dismiss')}
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        )}
        {mediaError && (
          <div className={styles.errorBanner} role="alert" data-testid="media-error">
            <span className={styles.statusIcon} aria-hidden="true">
              <Icon name="alert" size={15} />
            </span>
            <span className={styles.statusText}>{t('status.mediaError')}</span>
            <button
              type="button"
              className={styles.statusDismiss}
              onClick={props.clearMediaError}
              aria-label={t('status.dismiss')}
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        )}

        <div className={styles.columns}>
          <section className={styles.library} aria-label={t('library.title')}>
            <div className={styles.columnHeader}>
              <h2 className={styles.columnTitle}>{t('library.title')}</h2>
              <span className={styles.countPill}>{profiles.length}</span>
            </div>

            <div
              className={cx(styles.globalCard, editingGlobal && styles.globalCardSelected)}
              data-testid="global-card"
            >
              <button
                type="button"
                className={styles.globalCardMain}
                onClick={() => props.setEditingTarget('global')}
                aria-pressed={editingGlobal}
                data-testid="global-card-select"
              >
                <span className={styles.globalIcon} aria-hidden="true">
                  <Icon name="sparkle" size={18} />
                </span>
                <span className={styles.globalCopy}>
                  <span className={styles.globalTitleRow}>
                    <span className={styles.globalTitle}>{t('library.globalCardTitle')}</span>
                    {activeProfileId === null && <span className={styles.activeBadge}>{t('card.active')}</span>}
                  </span>
                  <span className={styles.globalDesc}>{t('library.globalCardDesc')}</span>
                </span>
              </button>
              <button
                type="button"
                className={styles.ghostButton}
                onClick={props.applyStockDefault}
                title={t('library.globalApplyDefaultHint')}
                data-testid="global-apply-default"
              >
                <Icon name="reset" size={14} />
                <span>{t('library.globalApplyDefault')}</span>
              </button>
            </div>

            <div className={styles.importStrip}>
              <label
                className={cx(styles.importButton, styles.importPrimary, importProgress !== null && styles.disabled)}
              >
                <input
                  type="file"
                  multiple
                  accept={ACCEPTED_MEDIA_MIME}
                  className={styles.srOnly}
                  disabled={importProgress !== null}
                  onChange={handleBatchFiles}
                  aria-label={t('library.batchImport')}
                />
                <Icon name="upload" size={15} />
                <span>{t('library.batchImport')}</span>
              </label>
              <button
                type="button"
                className={styles.button}
                aria-expanded={urlOpen}
                onClick={() => setUrlOpen((value) => !value)}
                data-testid="url-import-toggle"
              >
                <Icon name="link" size={15} />
                <span>{t('library.importUrl')}</span>
              </button>
              <button
                type="button"
                className={styles.button}
                onClick={props.createBlankProfile}
                data-testid="new-solid-profile"
              >
                <Icon name="plus" size={15} />
                <span>{t('library.newSolid')}</span>
              </button>
            </div>

            {urlOpen && (
              <form
                className={styles.urlForm}
                onSubmit={(event) => {
                  event.preventDefault()
                  void submitUrl()
                }}
              >
                <input
                  type="url"
                  className={cx(styles.input, styles.urlInput)}
                  value={urlValue}
                  onChange={(event) => {
                    setUrlValue(event.target.value)
                    if (urlError !== null) setUrlError(null)
                  }}
                  placeholder={t('library.importUrlPlaceholder')}
                  aria-label={t('library.importUrlPlaceholder')}
                  aria-invalid={urlError !== null}
                  disabled={urlBusy}
                />
                <button type="submit" className={styles.primaryButton} disabled={urlBusy}>
                  <span>{urlBusy ? t('library.importingSimple') : t('library.importUrlSubmit')}</span>
                </button>
                {urlError !== null && (
                  <p className={styles.fieldError} role="alert">
                    {urlError}
                  </p>
                )}
              </form>
            )}

            {importProgress !== null && (
              <div className={styles.progress} role="status" aria-live="polite" data-testid="import-progress">
                <div className={styles.progressHeader}>
                  <span className={styles.spinner} aria-hidden="true" />
                  <span>{t('library.importing', { current: importProgress.current, total: importProgress.total })}</span>
                </div>
                <div className={styles.progressTrack}>
                  <div
                    className={styles.progressFill}
                    style={{ width: `${Math.round((importProgress.current / importProgress.total) * 100)}%` }}
                  />
                </div>
              </div>
            )}

            <p className={styles.libraryHint}>{t('library.batchImportHint')}</p>

            <div className={styles.filterRow}>
              <div className={styles.filterPills} role="group" aria-label={t('library.filterLabel')}>
                {(['all', 'favorites', 'rotation'] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={filter === kind}
                    className={cx(styles.filterPill, filter === kind && styles.filterPillActive)}
                    onClick={() => setFilter(kind)}
                  >
                    <span>{t(FILTER_LABEL[kind])}</span>
                    <span className={styles.filterCount}>{filterCounts[kind]}</span>
                  </button>
                ))}
              </div>
              <div className={styles.poolHelpers}>
                <button type="button" className={styles.linkButton} onClick={() => props.setAllInRotation(true)}>
                  {t('library.selectAllRotation')}
                </button>
                <button type="button" className={styles.linkButton} onClick={() => props.setAllInRotation(false)}>
                  {t('library.clearRotation')}
                </button>
              </div>
            </div>

            {profiles.length === 0 ? (
              <div className={styles.emptyState}>
                <span className={styles.emptyIcon} aria-hidden="true">
                  <Icon name="palette" size={26} />
                </span>
                <p className={styles.emptyTitle}>{t('library.empty')}</p>
                <p className={styles.emptyHint}>{t('library.emptyHint')}</p>
              </div>
            ) : visibleProfiles.length === 0 ? (
              <div className={styles.emptyState}>
                <p className={styles.emptyHint}>{t('library.emptyFilter')}</p>
              </div>
            ) : (
              <div className={styles.profileGrid}>
                {visibleProfiles.map((profile) => {
                  const isActive = activeProfileId === profile.id
                  const isEditing = editingProfileId === profile.id
                  const overrideCount = countProfileOverrides(profile)
                  const showInspectorRename = isEditing && renamingId === profile.id
                  return (
                    <article
                      key={profile.id}
                      className={cx(styles.card, isActive && styles.cardActive, isEditing && styles.cardEditing)}
                      data-testid={`profile-card-${profile.id}`}
                      data-active={isActive ? 'true' : 'false'}
                    >
                      <button
                        type="button"
                        className={styles.cardPreviewButton}
                        onClick={() => props.selectProfile(profile.id)}
                        aria-label={t('card.activateAria', { name: profile.name })}
                        aria-pressed={isActive}
                        data-testid={`profile-activate-${profile.id}`}
                      >
                        <ProfileThumbnail profile={profile} />
                        <span className={styles.mediaBadge}>{t(MEDIA_KIND_LABEL[profile.media.kind])}</span>
                        {isActive && <span className={cx(styles.activeBadge, styles.cardActiveBadge)}>{t('card.active')}</span>}
                        {overrideCount > 0 && (
                          <span className={styles.overrideCountBadge}>{t('card.overrides', { count: overrideCount })}</span>
                        )}
                      </button>
                      <div className={styles.cardBody}>
                        <div className={styles.cardTitleRow}>
                          {renamingId === profile.id && !showInspectorRename ? (
                            <RenameEditor
                              draft={renameDraft}
                              onDraftChange={setRenameDraft}
                              onSubmit={() => commitRename(profile.id)}
                              onCancel={cancelRename}
                              t={t}
                            />
                          ) : (
                            <button
                              type="button"
                              className={styles.cardName}
                              onClick={() => props.selectProfile(profile.id)}
                              title={t('card.clickToActivate')}
                            >
                              {profile.name}
                            </button>
                          )}
                          <button
                            type="button"
                            className={styles.iconButton}
                            onClick={() => startRename(profile)}
                            aria-label={t('card.rename')}
                            title={t('card.rename')}
                          >
                            <Icon name="edit" size={14} />
                          </button>
                        </div>
                        <div className={styles.cardActions}>
                          <label
                            className={cx(styles.rotationCheck, profile.inRotation && styles.rotationCheckOn)}
                            title={t('card.rotationAria', { name: profile.name })}
                          >
                            <input
                              type="checkbox"
                              className={styles.srOnly}
                              checked={profile.inRotation}
                              onChange={() => props.toggleInRotation(profile.id)}
                              aria-label={t('card.rotationAria', { name: profile.name })}
                              data-testid={`profile-rotation-${profile.id}`}
                            />
                            <span className={styles.checkBox} aria-hidden="true">
                              {profile.inRotation && <Icon name="check" size={11} />}
                            </span>
                            <span>{t('card.rotationLabel')}</span>
                          </label>
                          <span className={styles.cardActionSpacer} />
                          <button
                            type="button"
                            className={cx(styles.iconButton, profile.favorite && styles.starActive)}
                            onClick={() => props.toggleFavorite(profile.id)}
                            aria-pressed={profile.favorite}
                            aria-label={t('card.favoriteAria', { name: profile.name })}
                            title={profile.favorite ? t('card.unfavorite') : t('card.favorite')}
                            data-testid={`profile-favorite-${profile.id}`}
                          >
                            <Icon name="star" size={15} filled={profile.favorite} />
                          </button>
                          <button
                            type="button"
                            className={styles.iconButton}
                            onClick={() => props.duplicateProfile(profile.id)}
                            aria-label={`${t('card.duplicate')}: ${profile.name}`}
                            title={t('card.duplicate')}
                            data-testid={`profile-duplicate-${profile.id}`}
                          >
                            <Icon name="copy" size={15} />
                          </button>
                          <button
                            type="button"
                            className={cx(styles.iconButton, styles.iconButtonDanger)}
                            onClick={() => setConfirmDeleteId(profile.id)}
                            aria-label={`${t('card.delete')}: ${profile.name}`}
                            title={t('card.delete')}
                            data-testid={`profile-delete-${profile.id}`}
                          >
                            <Icon name="trash" size={15} />
                          </button>
                        </div>
                        {confirmDeleteId === profile.id && (
                          <div className={styles.deleteConfirm} role="group" aria-label={t('card.deleteConfirm')}>
                            <span className={styles.deleteConfirmText}>{t('card.deleteConfirm')}</span>
                            <span className={styles.deleteConfirmActions}>
                              <button
                                type="button"
                                className={styles.dangerButton}
                                onClick={() => {
                                  props.deleteProfile(profile.id)
                                  setConfirmDeleteId(null)
                                }}
                                data-testid={`profile-delete-confirm-${profile.id}`}
                              >
                                {t('card.deleteConfirmYes')}
                              </button>
                              <button type="button" className={styles.ghostButton} onClick={() => setConfirmDeleteId(null)}>
                                {t('actions.cancel')}
                              </button>
                            </span>
                          </div>
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </section>

          <aside className={styles.inspector} aria-label={t('inspector.title')}>
            <div className={cx(styles.banner, !editingGlobal && styles.bannerProfile)} data-testid="inspector-banner">
              <div className={styles.bannerTitle}>
                <span className={styles.bannerIcon} aria-hidden="true">
                  <Icon name={editingGlobal ? 'globe' : 'layers'} size={17} />
                </span>
                <h2 className={styles.bannerHeading}>
                  {editingGlobal
                    ? t('inspector.globalBanner')
                    : t('inspector.profileBanner', { name: editingProfile?.name ?? '' })}
                </h2>
              </div>
              <p className={styles.bannerHint}>
                {editingGlobal ? t('inspector.globalBannerHint') : t('inspector.profileBannerHint')}
              </p>
              {editingProfile !== null && (
                <>
                  <div className={styles.bannerMeta}>
                    <span
                      className={cx(styles.overrideSummary, countProfileOverrides(editingProfile) > 0 && styles.overrideSummaryActive)}
                      data-testid="inspector-override-count"
                    >
                      {countProfileOverrides(editingProfile) > 0
                        ? t('inspector.overrideCount', { count: countProfileOverrides(editingProfile) })
                        : t('inspector.noOverrides')}
                    </span>
                  </div>
                  {showInspectorRename && (
                    <RenameEditor
                      draft={renameDraft}
                      onDraftChange={setRenameDraft}
                      onSubmit={() => commitRename(editingProfile.id)}
                      onCancel={cancelRename}
                      t={t}
                    />
                  )}
                  <div className={styles.profileToolbar}>
                    <button
                      type="button"
                      className={styles.primaryButton}
                      onClick={() => props.promoteToGlobal(editingProfile.id)}
                      title={t('inspector.promoteHint')}
                      data-testid="promote-to-global"
                    >
                      <Icon name="promote" size={15} />
                      <span>{t('inspector.promote')}</span>
                    </button>
                    <button
                      type="button"
                      className={styles.button}
                      onClick={() => props.resetAllProfileOverrides(editingProfile.id)}
                      disabled={countProfileOverrides(editingProfile) === 0}
                      title={t('inspector.resetOverridesHint')}
                      data-testid="reset-all-overrides"
                    >
                      <Icon name="reset" size={15} />
                      <span>{t('inspector.resetOverrides')}</span>
                    </button>
                    {editingProfile.media.dominantAccent !== '' && (
                      <button
                        type="button"
                        className={styles.button}
                        onClick={() => props.extractPaletteFromProfile(editingProfile.id)}
                        title={t('inspector.extractPaletteHint')}
                        data-testid="extract-palette"
                      >
                        <Icon name="eyedropper" size={15} />
                        <span>{t('inspector.extractPalette')}</span>
                      </button>
                    )}
                  </div>
                  <div className={styles.profileToolbar}>
                    <button
                      type="button"
                      className={styles.ghostButton}
                      onClick={() => startRename(editingProfile)}
                    >
                      <Icon name="edit" size={14} />
                      <span>{t('inspector.rename')}</span>
                    </button>
                    <label className={cx(styles.ghostButton, styles.fileLabel)}>
                      <input
                        type="file"
                        className={styles.srOnly}
                        accept={ACCEPTED_MEDIA_MIME}
                        onChange={(event) => handleReplaceMedia(editingProfile.id, event)}
                        aria-label={t('inspector.replaceMedia')}
                      />
                      <Icon name="upload" size={14} />
                      <span>{t('inspector.replaceMedia')}</span>
                    </label>
                    {hasProfileMedia(editingProfile.media) && (
                      <button
                        type="button"
                        className={styles.ghostButton}
                        onClick={() => props.clearProfileMedia(editingProfile.id)}
                      >
                        <Icon name="trash" size={14} />
                        <span>{t('inspector.clearMedia')}</span>
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>

            <SectionCard
              id="tiling"
              icon="frame"
              title={t('inspector.sectionTiling')}
              subtitle={t('inspector.sectionTilingHint')}
              key={`tiling-${editingTarget}`}
            >
              <Field
                field="tilingMode"
                label={t('tiling.label')}
                hint={t('tiling.hint')}
                overridden={overridden('tilingMode')}
                onReset={() => resetScalar('tilingMode')}
                t={t}
              >
                <div className={styles.tilingGrid} role="group" aria-label={t('tiling.label')}>
                  {TILING_MODES.map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={visuals.tilingMode === mode}
                      title={t(`tiling.${mode}.hint`)}
                      className={cx(styles.tilingButton, visuals.tilingMode === mode && styles.tilingButtonActive)}
                      onClick={() => setScalar('tilingMode', mode)}
                    >
                      <span className={cx(styles.tilingPreview, TILING_PREVIEW_CLASS[mode])} aria-hidden="true" />
                      <span className={styles.tilingName}>{t(`tiling.${mode}`)}</span>
                      <span className={styles.tilingHint}>{t(`tiling.${mode}.hint`)}</span>
                    </button>
                  ))}
                </div>
                {visuals.tilingMode === 'contain-blur' &&
                  editingProfile !== null &&
                  editingProfile.media.kind !== 'none' &&
                  editingProfile.media.blurCacheKey === '' && (
                    <p className={styles.inlineNote}>{t('tiling.blurPending')}</p>
                  )}
              </Field>

              <Field
                field="anchor"
                label={t('anchor.label')}
                hint={t('anchor.hint')}
                overridden={overridden('anchor')}
                onReset={() => resetScalar('anchor')}
                t={t}
              >
                <div className={styles.anchorGrid} role="group" aria-label={t('anchor.label')}>
                  {ANCHOR_POSITIONS.map((position) => (
                    <button
                      key={position}
                      type="button"
                      aria-label={t(`anchor.${position}`)}
                      title={t(`anchor.${position}`)}
                      aria-pressed={visuals.anchor === position}
                      className={cx(styles.anchorButton, visuals.anchor === position && styles.anchorButtonActive)}
                      onClick={() => setScalar('anchor', position)}
                    >
                      <span className={styles.anchorDot} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </Field>

              {tilingRow('scale', t('slider.scale'), t('slider.scaleHint'), visuals.scale, SCALE_MIN, SCALE_MAX, 0.01, formatPercent(visuals.scale))}
              {tilingRow('offsetX', t('slider.offsetX'), t('slider.offsetHint'), visuals.offsetX, OFFSET_MIN, OFFSET_MAX, 1, formatSignedPercent(visuals.offsetX))}
              {tilingRow('offsetY', t('slider.offsetY'), t('slider.offsetHint'), visuals.offsetY, OFFSET_MIN, OFFSET_MAX, 1, formatSignedPercent(visuals.offsetY))}

              <Field
                field="chatAlign"
                label={t('chatAlign.label')}
                hint={t('chatAlign.hint')}
                overridden={overridden('chatAlign')}
                onReset={() => resetScalar('chatAlign')}
                t={t}
              >
                <div className={styles.segmented} role="group" aria-label={t('chatAlign.label')}>
                  {CHAT_ALIGNS.map((align: ChatAlign) => (
                    <button
                      key={align}
                      type="button"
                      aria-pressed={visuals.chatAlign === align}
                      className={cx(styles.segmentButton, visuals.chatAlign === align && styles.segmentButtonActive)}
                      onClick={() => setScalar('chatAlign', align)}
                    >
                      {t(`chatAlign.${align}`)}
                    </button>
                  ))}
                </div>
              </Field>
              {visuals.chatAlign === 'wide' ? (
                <p className={styles.inlineNote}>{t('chatWidth.wideNote')}</p>
              ) : (
                tilingRow(
                  'chatMaxWidth',
                  t('slider.chatMaxWidth'),
                  t('slider.chatMaxWidthHint'),
                  visuals.chatMaxWidth > 0 ? visuals.chatMaxWidth : CHAT_MAX_WIDTH_MIN - CHAT_MAX_WIDTH_STEP,
                  CHAT_MAX_WIDTH_MIN - CHAT_MAX_WIDTH_STEP,
                  CHAT_MAX_WIDTH_MAX,
                  CHAT_MAX_WIDTH_STEP,
                  visuals.chatMaxWidth > 0 ? `${Math.round(visuals.chatMaxWidth)}%` : t('chatWidth.auto'),
                  (next) => setNumber('chatMaxWidth', next < CHAT_MAX_WIDTH_MIN ? 0 : next),
                )
              )}
            </SectionCard>

            <SectionCard
              id="atmosphere"
              icon="sparkle"
              title={t('inspector.sectionAtmosphere')}
              subtitle={t('inspector.sectionAtmosphereHint')}
              key={`atmosphere-${editingTarget}`}
            >
              {tilingRow('backgroundOpacity', t('slider.backgroundOpacity'), t('slider.backgroundOpacityHint'), visuals.backgroundOpacity, 0, 1, 0.01, formatPercent(visuals.backgroundOpacity))}
              {tilingRow('backgroundBlur', t('slider.backgroundBlur'), t('slider.backgroundBlurHint'), visuals.backgroundBlur, 0, BACKGROUND_BLUR_MAX, 1, `${Math.round(visuals.backgroundBlur)}px`)}
              <Field
                field="scrimMode"
                label={t('scrim.mode.label')}
                hint={t('scrim.mode.hint')}
                overridden={overridden('scrimMode')}
                onReset={() => resetScalar('scrimMode')}
                t={t}
              >
                <div className={styles.segmented} role="group" aria-label={t('scrim.mode.label')}>
                  {SCRIM_MODES.map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={visuals.scrimMode === mode}
                      className={cx(styles.segmentButton, visuals.scrimMode === mode && styles.segmentButtonActive)}
                      onClick={() => setScalar('scrimMode', mode)}
                    >
                      {t(`scrim.mode.${mode}`)}
                    </button>
                  ))}
                </div>
              </Field>
              {visuals.scrimMode === 'gradient' ? (
                <>
                  {tilingRow('scrim', t('slider.scrim'), t('slider.scrimHint'), visuals.scrim, 0, 1, 0.01, formatPercent(visuals.scrim))}
                  <Field
                    field="scrimDirection"
                    label={t('scrim.label')}
                    hint={t('scrim.hint')}
                    overridden={overridden('scrimDirection')}
                    onReset={() => resetScalar('scrimDirection')}
                    t={t}
                  >
                    <div className={styles.scrimGrid} role="group" aria-label={t('scrim.label')}>
                      {SCRIM_DIRECTIONS.map((direction) => (
                        <button
                          key={direction}
                          type="button"
                          aria-pressed={visuals.scrimDirection === direction}
                          title={t(`scrim.${direction}`)}
                          className={cx(styles.scrimButton, visuals.scrimDirection === direction && styles.scrimButtonActive)}
                          onClick={() => setScalar('scrimDirection', direction)}
                        >
                          <span className={cx(styles.scrimPreview, SCRIM_PREVIEW_CLASS[direction])} aria-hidden="true" />
                          <span className={styles.scrimName}>{t(`scrim.${direction}`)}</span>
                        </button>
                      ))}
                    </div>
                  </Field>
                  {visuals.scrimDirection === 'uniform' ? (
                    <p className={styles.inlineNote}>{t('scrim.uniformRangeNote')}</p>
                  ) : (
                    tilingRow(
                      'scrimRange',
                      t('slider.scrimRange'),
                      t('slider.scrimRangeHint'),
                      visuals.scrimRange,
                      SCRIM_RANGE_MIN,
                      SCRIM_RANGE_MAX,
                      0.01,
                      formatPercent(visuals.scrimRange),
                    )
                  )}
                </>
              ) : (
                SCRIM_REGION_ROWS.map(({ field, labelKey, hintKey }) =>
                  tilingRow(field, t(labelKey), t(hintKey), visuals[field], 0, 1, 0.01, formatPercent(visuals[field])),
                )
              )}
            </SectionCard>

            <SectionCard
              id="glass"
              icon="glass"
              title={t('inspector.sectionGlass')}
              subtitle={t('inspector.sectionGlassHint')}
              key={`glass-${editingTarget}`}
            >
              {tilingRow('surfaceAlpha', t('slider.surfaceAlpha'), t('slider.surfaceAlphaHint'), visuals.surfaceAlpha, 0, 1, 0.01, formatPercent(visuals.surfaceAlpha))}
              {tilingRow('sidebarAlpha', t('slider.sidebarAlpha'), t('slider.sidebarAlphaHint'), visuals.sidebarAlpha, 0, 1, 0.01, formatPercent(visuals.sidebarAlpha))}
              {tilingRow('chatBackdropAlpha', t('slider.chatBackdropAlpha'), t('slider.chatBackdropAlphaHint'), visuals.chatBackdropAlpha, 0, 1, 0.01, formatPercent(visuals.chatBackdropAlpha))}
              {tilingRow('glassBlur', t('slider.glassBlur'), t('slider.glassBlurHint'), visuals.glassBlur, 0, GLASS_BLUR_MAX, 1, `${Math.round(visuals.glassBlur)}px`)}
              <Expander
                field="fineAlpha"
                title={t('glass.fineAlpha')}
                hint={t('glass.fineAlphaHint')}
                t={t}
              >
                {tilingRow('inputAlpha', t('slider.inputAlpha'), t('slider.inputAlphaHint'), visuals.inputAlpha, 0, 1, 0.01, formatPercent(visuals.inputAlpha))}
                {tilingRow('codeAlpha', t('slider.codeAlpha'), t('slider.codeAlphaHint'), visuals.codeAlpha, 0, 1, 0.01, formatPercent(visuals.codeAlpha))}
                {tilingRow('modalAlpha', t('slider.modalAlpha'), t('slider.modalAlphaHint'), visuals.modalAlpha, 0, 1, 0.01, formatPercent(visuals.modalAlpha))}
                {tilingRow('popoverAlpha', t('slider.popoverAlpha'), t('slider.popoverAlphaHint'), visuals.popoverAlpha, 0, 1, 0.01, formatPercent(visuals.popoverAlpha))}
                {tilingRow('emphasisAlpha', t('slider.emphasisAlpha'), t('slider.emphasisAlphaHint'), visuals.emphasisAlpha, EMPHASIS_ALPHA_MIN, EMPHASIS_ALPHA_MAX, 0.01, formatPercent(visuals.emphasisAlpha))}
              </Expander>
            </SectionCard>

            <SectionCard
              id="colors"
              icon="palette"
              title={t('inspector.sectionColors')}
              subtitle={t('inspector.sectionColorsHint')}
              key={`colors-${editingTarget}`}
            >
              <Field
                field="colorSchemeBinding"
                label={t('colors.schemeBinding')}
                hint={t('colors.schemeBindingHint')}
                overridden={overridden('colorSchemeBinding')}
                onReset={() => resetScalar('colorSchemeBinding')}
                t={t}
              >
                <div className={styles.segmented} role="group" aria-label={t('colors.schemeBinding')}>
                  {COLOR_SCHEME_BINDINGS.map((binding: ColorSchemeBinding) => (
                    <button
                      key={binding}
                      type="button"
                      aria-pressed={visuals.colorSchemeBinding === binding}
                      className={cx(styles.segmentButton, visuals.colorSchemeBinding === binding && styles.segmentButtonActive)}
                      onClick={() => setScalar('colorSchemeBinding', binding)}
                    >
                      {t(`colors.binding.${binding}`)}
                    </button>
                  ))}
                </div>
              </Field>

              <div className={styles.modeRow}>
                <div className={styles.modeTabs} role="tablist" aria-label={t('colors.modeTabs')}>
                  {(['light', 'dark'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="tab"
                      aria-selected={modeTab === mode}
                      className={cx(styles.modeTab, modeTab === mode && styles.modeTabActive)}
                      onClick={() => setModeTab(mode)}
                    >
                      <Icon name={mode === 'light' ? 'sun' : 'moon'} size={14} />
                      <span>{t(mode === 'light' ? 'colors.modeLight' : 'colors.modeDark')}</span>
                    </button>
                  ))}
                </div>
              </div>

              <Field
                field="palettePresets"
                label={t('colors.presets')}
                hint={t('colors.presetsHint')}
                overridden={paletteOverridden}
                onReset={
                  editingProfileId !== null
                    ? () => props.resetProfileModePalette(editingProfileId, modeTab)
                    : undefined
                }
                resetLabel={t('colors.paletteOverrides')}
                t={t}
              >
                <div className={styles.presetPills} role="group" aria-label={t('colors.presets')}>
                  {presets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={modePalette.preset === preset.id}
                      className={cx(styles.presetPill, modePalette.preset === preset.id && styles.presetPillActive)}
                      onClick={() => applyPalettePreset(preset.id)}
                    >
                      <span className={styles.presetSwatch} style={presetSwatchStyle(preset)} aria-hidden="true" />
                      <span>{t(preset.labelKey)}</span>
                    </button>
                  ))}
                </div>
              </Field>

              <Expander
                field="advancedColors"
                title={t('colors.advanced')}
                hint={t('colors.advancedHint')}
                defaultOpen={false}
                overridden={paletteOverridden}
                onReset={
                  editingProfileId !== null
                    ? () => props.resetProfileModePalette(editingProfileId, modeTab)
                    : undefined
                }
                resetLabel={t('colors.paletteOverrides')}
                t={t}
              >
                <div className={styles.roleList}>
                  {THEME_COLOR_ROLES.map((role) => {
                    const roleOverridden =
                      editingProfileId !== null &&
                      editingProfile !== null &&
                      isModeRoleOverridden(editingProfile, modeTab, role)
                    const hexValue = modePalette[role]
                    const roleLabel = t(`colors.role.${role}`)
                    return (
                      <div
                        key={role}
                        className={cx(styles.roleRow, roleOverridden && styles.fieldOverridden)}
                        data-field={`role.${modeTab}.${role}`}
                        data-overridden={roleOverridden ? 'true' : 'false'}
                      >
                        <div className={styles.roleInfo}>
                          <span className={styles.fieldLabel}>{roleLabel}</span>
                          {roleOverridden && <span className={styles.overrideBadge}>{t('override.badge')}</span>}
                          {roleOverridden && editingProfileId !== null && (
                            <button
                              type="button"
                              className={styles.resetOverrideButton}
                              onClick={() => props.resetProfileModeRole(editingProfileId, modeTab, role)}
                              aria-label={t('override.resetAria', { label: roleLabel })}
                            >
                              ↺ {t('override.resetShort')}
                            </button>
                          )}
                        </div>
                        <div className={styles.roleControl}>
                          <input
                            type="color"
                            className={styles.colorInput}
                            value={hexValue !== '' ? hexValue : STOCK_COLOR_SEEDS[modeTab][role]}
                            onChange={(event) => changeModeRole(role, event.target.value)}
                            aria-label={t('colors.pickColor', { role: roleLabel })}
                          />
                          <span className={styles.hexValue}>
                            {hexValue !== '' ? hexValue.toUpperCase() : t('colors.stockValue')}
                          </span>
                          {editingProfile === null && hexValue !== '' && (
                            <button
                              type="button"
                              className={styles.linkButton}
                              onClick={() => changeModeRole(role, '')}
                              aria-label={t('colors.useStockAria', { role: roleLabel })}
                            >
                              {t('colors.useStock')}
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </Expander>
            </SectionCard>

            <SectionCard
              id="performance"
              icon="shield"
              title={t('inspector.sectionPerformance')}
              subtitle={t('inspector.sectionPerformanceHint')}
              open={perfOpen}
              onOpenChange={setPerfOpen}
            >
              <p className={styles.inlineNote}>{t('performance.globalOnly')}</p>
              <SwitchRow
                title={t('performance.reducedEffects')}
                hint={t('performance.reducedEffectsHint')}
                checked={performance.reducedEffects}
                onChange={(checked) => props.updatePerformance({ reducedEffects: checked })}
                testId="performance-reduced-effects"
              />
              <SwitchRow
                title={t('performance.pauseOnBlur')}
                hint={t('performance.pauseOnBlurHint')}
                checked={performance.pauseOnBlur}
                onChange={(checked) => props.updatePerformance({ pauseOnBlur: checked })}
              />
              <SwitchRow
                title={t('performance.forceMute')}
                hint={t('performance.forceMuteHint')}
                checked={performance.forceMute}
                onChange={(checked) => props.updatePerformance({ forceMute: checked })}
              />
              <SwitchRow
                title={t('performance.codeAlphaFloor')}
                hint={t('performance.codeAlphaFloorHint')}
                checked={performance.codeAlphaFloor}
                onChange={(checked) => props.updatePerformance({ codeAlphaFloor: checked })}
              />
              <SwitchRow
                title={t('performance.narrowDegrade')}
                hint={t('performance.narrowDegradeHint')}
                checked={performance.narrowDegrade}
                onChange={(checked) => props.updatePerformance({ narrowDegrade: checked })}
              />
              {reducedEffects && <p className={styles.inlineNote}>{t('performance.reducedEffectsActive')}</p>}
            </SectionCard>
          </aside>
        </div>

        <footer className={styles.footer}>{t('studio.autoSaved')}</footer>
      </div>
    </div>
  )
}

export default ThemeStudioPage
