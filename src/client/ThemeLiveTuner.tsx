/**
 * Draggable floating Live Theme Tuner (`shell.overlay`).
 *
 * Lets the user tune every visual parameter while watching the live chat,
 * sidebar, composer, and header update at 60fps — no switching back and forth
 * between Theme Studio and conversations. Self-contained React + CSS Modules
 * driven exclusively by `--dsw-alias-*` tokens.
 */
import {
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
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
  SCALE_MAX,
  SCALE_MIN,
  SCRIM_DIRECTIONS,
  SCRIM_MODES,
  SCRIM_RANGE_MAX,
  SCRIM_RANGE_MIN,
  THEME_COLOR_ROLES,
  TILING_MODES,
  isModeRoleOverridden,
  isScalarOverridden,
  mergeVisualSettings,
  type ChatAlign,
  type ColorSchemeBinding,
  type ScalarVisualKey,
  type ThemeMode,
  type VisualSettings,
} from '../theme-schema.ts'
import type { ThemeLocaleKey } from './locales.ts'
import type { ThemeStudioPageProps } from './ThemeStudioPage.tsx'
import { DARK_PRESETS, LIGHT_PRESETS, type ThemePreset } from './tokens.ts'
import { SCRIM_REGION_ROWS, STOCK_COLOR_SEEDS, cx, formatPercent, formatSignedPercent } from './ui-shared.ts'
import styles from './ThemeLiveTuner.module.css'

type TunerTab = 'scrim' | 'glass' | 'framing' | 'colors'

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

const TABS: ReadonlyArray<{ id: TunerTab; labelKey: ThemeLocaleKey }> = [
  { id: 'scrim', labelKey: 'tuner.tabScrim' },
  { id: 'glass', labelKey: 'tuner.tabGlass' },
  { id: 'framing', labelKey: 'tuner.tabFraming' },
  { id: 'colors', labelKey: 'tuner.tabColors' },
]

function clampOffset(x: number, y: number, panel: HTMLDivElement | null): { x: number; y: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const width = panel?.offsetWidth || 348
  const height = panel?.offsetHeight || 420
  // Default anchor is top: 56px, right: 20px. Keep the panel fully inside the viewport horizontally.
  const minX = -Math.max(0, vw - Math.min(width, vw - 24) - 20)
  const maxX = 0
  const minY = -44
  const maxY = Math.max(0, vh - 56 - Math.min(height, 72))
  return {
    x: Math.min(maxX, Math.max(minX, x)),
    y: Math.min(maxY, Math.max(minY, y)),
  }
}

export function ThemeLiveTuner(props: ThemeStudioPageProps) {
  const { useStore, t } = props
  const liveTunerOpen = useStore((s) => s.liveTunerOpen)
  const workspace = useStore((s) => s.workspace)
  const editingTarget = useStore((s) => s.editingTarget)

  const [tab, setTab] = useState<TunerTab>('scrim')
  const [colorMode, setColorMode] = useState<ThemeMode>('dark')
  const [minimized, setMinimized] = useState(false)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)

  const panelRef = useRef<HTMLDivElement | null>(null)
  const dragOriginRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number } | null>(null)
  const slidingRef = useRef(false)
  const sliderTargetRef = useRef<string | null>(null)

  // Always clear data-dsw-sliding on close or unmount.
  useEffect(() => {
    if (!liveTunerOpen && slidingRef.current) {
      slidingRef.current = false
      document.body.removeAttribute('data-dsw-sliding')
    }
    return () => {
      if (slidingRef.current) {
        slidingRef.current = false
        document.body.removeAttribute('data-dsw-sliding')
      }
    }
  }, [liveTunerOpen])

  // Escape closes the tuner when focus is not inside a text input.
  useEffect(() => {
    if (!liveTunerOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      const activeEl = document.activeElement
      if (activeEl !== null && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
        if ((activeEl as HTMLInputElement).type !== 'range' && (activeEl as HTMLInputElement).type !== 'color') return
      }
      props.closeLiveTuner()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [liveTunerOpen, props.closeLiveTuner])

  // Keep dragged panel inside viewport on window resize.
  useEffect(() => {
    if (!liveTunerOpen) return
    const onResize = (): void => {
      setOffset((prev) => clampOffset(prev.x, prev.y, panelRef.current))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [liveTunerOpen])

  const activeProfile = useMemo(
    () =>
      workspace.activeProfileId !== null
        ? workspace.profiles.find((p) => p.id === workspace.activeProfileId) ?? null
        : null,
    [workspace.activeProfileId, workspace.profiles],
  )

  const editingProfile = useMemo(() => {
    if (editingTarget === 'global') return null
    return workspace.profiles.find((p) => p.id === editingTarget) ?? activeProfile
  }, [editingTarget, workspace.profiles, activeProfile])

  const visuals: VisualSettings = useMemo(
    () => mergeVisualSettings(workspace.globalDefaults, editingProfile?.overrides),
    [workspace.globalDefaults, editingProfile],
  )

  if (!liveTunerOpen) return null

  const editingProfileId = editingProfile?.id ?? null
  const canRotate = workspace.profiles.some((p) => p.inRotation)

  const startSliding = (): void => {
    slidingRef.current = true
    sliderTargetRef.current = editingProfileId ?? 'global'
    document.body.setAttribute('data-dsw-sliding', '')
  }

  const endSliding = (): void => {
    if (!slidingRef.current) return
    slidingRef.current = false
    document.body.removeAttribute('data-dsw-sliding')
    sliderTargetRef.current = null
    props.setEditingTarget(activeProfile?.id ?? 'global')
  }

  const overridden = (key: ScalarVisualKey): boolean =>
    editingProfile !== null && isScalarOverridden(editingProfile, key)

  const setScalar = <K extends ScalarVisualKey>(key: K, value: VisualSettings[K]): void => {
    const target = sliderTargetRef.current ?? editingProfileId ?? 'global'
    if (target === 'global') props.setGlobalScalar(key, value)
    else props.setProfileScalar(target, key, value)
  }

  const resetScalar = (key: ScalarVisualKey): void => {
    if (editingProfileId !== null) props.resetProfileScalar(editingProfileId, key)
  }

  const setNumeric = (key: NumericScalarKey, value: number): void => {
    setScalar(key, value)
  }

  const handleDragStart = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    if ((event.target as HTMLElement).closest('button')) return
    dragOriginRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      baseX: offset.x,
      baseY: offset.y,
    }
    setDragging(true)
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const handleDragMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const origin = dragOriginRef.current
    if (origin === null) return
    const next = clampOffset(
      origin.baseX + (event.clientX - origin.startX),
      origin.baseY + (event.clientY - origin.startY),
      panelRef.current,
    )
    setOffset(next)
  }

  const handleDragEnd = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (dragOriginRef.current === null) return
    dragOriginRef.current = null
    setDragging(false)
    event.currentTarget.releasePointerCapture?.(event.pointerId)
  }

  const handleProfileChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const nextId = event.target.value
    if (nextId === '') {
      props.applyStockDefault()
    } else if (nextId === '__global__') {
      props.selectProfile(null)
    } else {
      props.selectProfile(nextId)
    }
  }

  const sliderRow = (
    field: NumericScalarKey,
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    display: string,
    onChange?: (next: number) => void,
  ) => {
    const isOverridden = overridden(field)
    return (
      <div className={styles.controlGroup} key={field}>
        <div className={styles.controlHeader}>
          <span className={styles.controlLabelWrap}>
            {isOverridden && <span className={styles.overrideDot} title={t('override.badge')} />}
            <span className={styles.controlLabel}>{label}</span>
          </span>
          <span className={styles.controlRight}>
            <span className={styles.valuePill}>{display}</span>
            {isOverridden && (
              <button
                type="button"
                className={styles.resetBtn}
                aria-label={t('override.resetAria', { label })}
                onClick={() => resetScalar(field)}
              >
                {t('override.resetShort')}
              </button>
            )}
          </span>
        </div>
        <input
          type="range"
          className={styles.range}
          aria-label={label}
          aria-valuetext={display}
          min={min}
          max={max}
          step={step}
          value={value}
          onPointerDown={startSliding}
          onPointerUp={endSliding}
          onPointerCancel={endSliding}
          onKeyDown={(event) => {
            if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) {
              if (!slidingRef.current) startSliding()
            }
          }}
          onKeyUp={endSliding}
          onBlur={endSliding}
          onChange={(e) => {
            const next = Number(e.target.value)
            if (onChange !== undefined) onChange(next)
            else setNumeric(field, next)
          }}
        />
      </div>
    )
  }

  const palette = visuals[colorMode]
  const presets: ThemePreset[] = colorMode === 'light' ? LIGHT_PRESETS : DARK_PRESETS

  return (
    <aside
      ref={panelRef}
      data-dct-studio=""
      data-dct-live-tuner=""
      data-testid="live-tuner"
      role="region"
      aria-label={t('tuner.title')}
      className={cx(styles.panel, minimized && styles.panelMinimized)}
      style={{ transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }}
    >
      <div
        className={cx(styles.header, dragging && styles.headerDragging)}
        title={t('tuner.dragHint')}
        data-testid="live-tuner-drag-handle"
        onPointerDown={handleDragStart}
        onPointerMove={handleDragMove}
        onPointerUp={handleDragEnd}
        onPointerCancel={handleDragEnd}
      >
        <div className={styles.titleGroup}>
          <span className={styles.grip} aria-hidden="true">
            <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
              <circle cx="3.5" cy="2.5" r="1.1" />
              <circle cx="8.5" cy="2.5" r="1.1" />
              <circle cx="3.5" cy="6" r="1.1" />
              <circle cx="8.5" cy="6" r="1.1" />
              <circle cx="3.5" cy="9.5" r="1.1" />
              <circle cx="8.5" cy="9.5" r="1.1" />
            </svg>
          </span>
          <h2 className={styles.title}>
            {minimized && activeProfile !== null ? activeProfile.name : t('tuner.title')}
          </h2>
        </div>
        <div className={styles.headerActions}>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label={minimized ? t('tuner.expand') : t('tuner.minimize')}
            title={minimized ? t('tuner.expand') : t('tuner.minimize')}
            onClick={() => setMinimized((prev) => !prev)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              {minimized ? <polyline points="6 9 12 15 18 9" /> : <line x1="5" y1="12" x2="19" y2="12" />}
            </svg>
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            aria-label={t('tuner.close')}
            title={t('tuner.close')}
            onClick={props.closeLiveTuner}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>

      {!minimized && (
        <>
          <div className={styles.quickBar}>
            <div className={styles.profileRow}>
              <select
                className={styles.profileSelect}
                aria-label={t('tuner.profileSelect')}
                value={activeProfile?.id ?? (workspace.stockMode ? '' : '__global__')}
                onChange={handleProfileChange}
              >
                <option value="">{t('tuner.noProfile')}</option>
                <option value="__global__">{t('tuner.globalDefaults')}</option>
                {workspace.profiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={styles.navBtn}
                disabled={!canRotate}
                aria-label={t('rotation.prev')}
                title={t('rotation.prev')}
                onClick={() => props.rotateNow('prev')}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>
              <button
                type="button"
                className={styles.navBtn}
                disabled={!canRotate}
                aria-label={t('rotation.next')}
                title={t('rotation.next')}
                onClick={() => props.rotateNow('next')}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </button>
            </div>

            {editingProfile !== null && activeProfile !== null && editingProfile.id !== activeProfile.id && (
              <p className={styles.inlineNote} role="status">
                {t('tuner.editingOther', { editing: editingProfile.name, active: activeProfile.name })}
              </p>
            )}

            <div className={styles.segmented} role="group" aria-label={t('tuner.targetLabel')}>
              <button
                type="button"
                className={cx(styles.segBtn, editingProfileId === null && styles.segBtnActive)}
                aria-pressed={editingProfileId === null}
                onClick={() => props.setEditingTarget('global')}
              >
                {t('tuner.targetGlobal')}
              </button>
              <button
                type="button"
                disabled={activeProfile === null}
                className={cx(styles.segBtn, editingProfileId !== null && styles.segBtnActive)}
                aria-pressed={editingProfileId !== null}
                onClick={() => {
                  if (activeProfile !== null) props.setEditingTarget(activeProfile.id)
                }}
              >
                {t('tuner.targetProfile')}
              </button>
            </div>
          </div>

          <div className={styles.tabBar} role="tablist" aria-label={t('tuner.title')}>
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                aria-controls={`tuner-panel-${item.id}`}
                id={`tuner-tab-${item.id}`}
                data-tuner-tab={item.id}
                tabIndex={tab === item.id ? 0 : -1}
                className={cx(styles.tabBtn, tab === item.id && styles.tabBtnActive)}
                onClick={() => setTab(item.id)}
                onKeyDown={(event) => {
                  const currentIndex = TABS.findIndex((candidate) => candidate.id === item.id)
                  let nextIndex: number | null = null
                  if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % TABS.length
                  else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + TABS.length) % TABS.length
                  else if (event.key === 'Home') nextIndex = 0
                  else if (event.key === 'End') nextIndex = TABS.length - 1
                  if (nextIndex === null) return
                  event.preventDefault()
                  const nextTab = TABS[nextIndex]!
                  setTab(nextTab.id)
                  panelRef.current?.querySelector<HTMLButtonElement>(`[data-tuner-tab="${nextTab.id}"]`)?.focus()
                }}
              >
                {t(item.labelKey)}
              </button>
            ))}
          </div>

          <div
            className={styles.body}
            role="tabpanel"
            id={`tuner-panel-${tab}`}
            aria-labelledby={`tuner-tab-${tab}`}
          >
            {tab === 'scrim' && (
              <>
                {sliderRow('backgroundOpacity', t('slider.backgroundOpacity'), visuals.backgroundOpacity, 0, 1, 0.01, formatPercent(visuals.backgroundOpacity))}
                {sliderRow('backgroundBlur', t('slider.backgroundBlur'), visuals.backgroundBlur, 0, BACKGROUND_BLUR_MAX, 1, `${Math.round(visuals.backgroundBlur)}px`)}
                <div className={styles.controlGroup}>
                  <div className={styles.controlHeader}>
                    <span className={styles.controlLabelWrap}>
                      {overridden('scrimMode') && <span className={styles.overrideDot} title={t('override.badge')} />}
                      <span className={styles.controlLabel}>{t('scrim.mode.label')}</span>
                    </span>
                    {overridden('scrimMode') && (
                      <button type="button" className={styles.resetBtn} onClick={() => resetScalar('scrimMode')}>
                        {t('override.resetShort')}
                      </button>
                    )}
                  </div>
                  <div className={styles.segmented} role="group" aria-label={t('scrim.mode.label')}>
                    {SCRIM_MODES.map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={visuals.scrimMode === mode}
                        className={cx(styles.segBtn, visuals.scrimMode === mode && styles.segBtnActive)}
                        onClick={() => setScalar('scrimMode', mode)}
                      >
                        {t(`scrim.mode.${mode}`)}
                      </button>
                    ))}
                  </div>
                </div>

                {visuals.scrimMode === 'gradient' ? (
                  <>
                    {sliderRow('scrim', t('slider.scrim'), visuals.scrim, 0, 1, 0.01, formatPercent(visuals.scrim))}
                    <div className={styles.controlGroup}>
                      <div className={styles.controlHeader}>
                        <span className={styles.controlLabelWrap}>
                          {overridden('scrimDirection') && <span className={styles.overrideDot} title={t('override.badge')} />}
                          <span className={styles.controlLabel}>{t('scrim.label')}</span>
                        </span>
                        {overridden('scrimDirection') && (
                          <button type="button" className={styles.resetBtn} onClick={() => resetScalar('scrimDirection')}>
                            {t('override.resetShort')}
                          </button>
                        )}
                      </div>
                      <div className={styles.grid3} role="group" aria-label={t('scrim.label')}>
                        {SCRIM_DIRECTIONS.map((direction) => (
                          <button
                            key={direction}
                            type="button"
                            aria-pressed={visuals.scrimDirection === direction}
                            className={cx(styles.chipBtn, visuals.scrimDirection === direction && styles.chipBtnActive)}
                            onClick={() => setScalar('scrimDirection', direction)}
                          >
                            {t(`scrim.${direction}`)}
                          </button>
                        ))}
                      </div>
                    </div>
                    {visuals.scrimDirection === 'uniform' ? (
                      <p className={styles.inlineNote}>{t('scrim.uniformRangeNote')}</p>
                    ) : (
                      sliderRow('scrimRange', t('slider.scrimRange'), visuals.scrimRange, SCRIM_RANGE_MIN, SCRIM_RANGE_MAX, 0.01, formatPercent(visuals.scrimRange))
                    )}
                  </>
                ) : (
                  SCRIM_REGION_ROWS.map(({ field, labelKey }) =>
                    sliderRow(field, t(labelKey), visuals[field], 0, 1, 0.01, formatPercent(visuals[field])),
                  )
                )}
              </>
            )}

            {tab === 'glass' && (
              <>
                {sliderRow('chatBackdropAlpha', t('slider.chatBackdropAlpha'), visuals.chatBackdropAlpha, 0, 1, 0.01, formatPercent(visuals.chatBackdropAlpha))}
                {sliderRow('surfaceAlpha', t('slider.surfaceAlpha'), visuals.surfaceAlpha, 0, 1, 0.01, formatPercent(visuals.surfaceAlpha))}
                {sliderRow('sidebarAlpha', t('slider.sidebarAlpha'), visuals.sidebarAlpha, 0, 1, 0.01, formatPercent(visuals.sidebarAlpha))}
                {sliderRow('glassBlur', t('slider.glassBlur'), visuals.glassBlur, 0, GLASS_BLUR_MAX, 1, `${Math.round(visuals.glassBlur)}px`)}
                {sliderRow('inputAlpha', t('slider.inputAlpha'), visuals.inputAlpha, 0, 1, 0.01, formatPercent(visuals.inputAlpha))}
                {sliderRow('codeAlpha', t('slider.codeAlpha'), visuals.codeAlpha, 0, 1, 0.01, formatPercent(visuals.codeAlpha))}
                {sliderRow('modalAlpha', t('slider.modalAlpha'), visuals.modalAlpha, 0, 1, 0.01, formatPercent(visuals.modalAlpha))}
                {sliderRow('popoverAlpha', t('slider.popoverAlpha'), visuals.popoverAlpha, 0, 1, 0.01, formatPercent(visuals.popoverAlpha))}
                {sliderRow('emphasisAlpha', t('slider.emphasisAlpha'), visuals.emphasisAlpha, EMPHASIS_ALPHA_MIN, EMPHASIS_ALPHA_MAX, 0.01, formatPercent(visuals.emphasisAlpha))}
              </>
            )}

            {tab === 'framing' && (
              <>
                <div className={styles.controlGroup}>
                  <div className={styles.controlHeader}>
                    <span className={styles.controlLabelWrap}>
                      {overridden('tilingMode') && <span className={styles.overrideDot} title={t('override.badge')} />}
                      <span className={styles.controlLabel}>{t('tiling.label')}</span>
                    </span>
                    {overridden('tilingMode') && (
                      <button type="button" className={styles.resetBtn} onClick={() => resetScalar('tilingMode')}>
                        {t('override.resetShort')}
                      </button>
                    )}
                  </div>
                  <div className={styles.grid3} role="group" aria-label={t('tiling.label')}>
                    {TILING_MODES.map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={visuals.tilingMode === mode}
                        className={cx(styles.chipBtn, visuals.tilingMode === mode && styles.chipBtnActive)}
                        onClick={() => setScalar('tilingMode', mode)}
                      >
                        {t(`tiling.${mode}`)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className={styles.controlGroup}>
                  <div className={styles.controlHeader}>
                    <span className={styles.controlLabelWrap}>
                      {overridden('anchor') && <span className={styles.overrideDot} title={t('override.badge')} />}
                      <span className={styles.controlLabel}>{t('anchor.label')}</span>
                    </span>
                    {overridden('anchor') && (
                      <button type="button" className={styles.resetBtn} onClick={() => resetScalar('anchor')}>
                        {t('override.resetShort')}
                      </button>
                    )}
                  </div>
                  <div className={styles.anchorGrid} role="group" aria-label={t('anchor.label')}>
                    {ANCHOR_POSITIONS.map((position) => (
                      <button
                        key={position}
                        type="button"
                        aria-label={t(`anchor.${position}`)}
                        title={t(`anchor.${position}`)}
                        aria-pressed={visuals.anchor === position}
                        className={cx(styles.anchorBtn, visuals.anchor === position && styles.anchorBtnActive)}
                        onClick={() => setScalar('anchor', position)}
                      >
                        <span className={styles.anchorDot} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </div>

                {sliderRow('scale', t('slider.scale'), visuals.scale, SCALE_MIN, SCALE_MAX, 0.01, formatPercent(visuals.scale))}
                {sliderRow('offsetX', t('slider.offsetX'), visuals.offsetX, OFFSET_MIN, OFFSET_MAX, 1, formatSignedPercent(visuals.offsetX))}
                {sliderRow('offsetY', t('slider.offsetY'), visuals.offsetY, OFFSET_MIN, OFFSET_MAX, 1, formatSignedPercent(visuals.offsetY))}

                <div className={styles.controlGroup}>
                  <div className={styles.controlHeader}>
                    <span className={styles.controlLabelWrap}>
                      {overridden('chatAlign') && <span className={styles.overrideDot} title={t('override.badge')} />}
                      <span className={styles.controlLabel}>{t('chatAlign.label')}</span>
                    </span>
                    {overridden('chatAlign') && (
                      <button type="button" className={styles.resetBtn} onClick={() => resetScalar('chatAlign')}>
                        {t('override.resetShort')}
                      </button>
                    )}
                  </div>
                  <div className={styles.segmented} role="group" aria-label={t('chatAlign.label')}>
                    {CHAT_ALIGNS.map((align: ChatAlign) => (
                      <button
                        key={align}
                        type="button"
                        aria-pressed={visuals.chatAlign === align}
                        className={cx(styles.segBtn, visuals.chatAlign === align && styles.segBtnActive)}
                        onClick={() => setScalar('chatAlign', align)}
                      >
                        {t(`chatAlign.${align}`)}
                      </button>
                    ))}
                  </div>
                </div>
                {visuals.chatAlign === 'wide' ? (
                  <p className={styles.inlineNote}>{t('chatWidth.wideNote')}</p>
                ) : (
                  sliderRow(
                    'chatMaxWidth',
                    t('slider.chatMaxWidth'),
                    visuals.chatMaxWidth > 0 ? visuals.chatMaxWidth : CHAT_MAX_WIDTH_MIN - CHAT_MAX_WIDTH_STEP,
                    CHAT_MAX_WIDTH_MIN - CHAT_MAX_WIDTH_STEP,
                    CHAT_MAX_WIDTH_MAX,
                    CHAT_MAX_WIDTH_STEP,
                    visuals.chatMaxWidth > 0 ? `${Math.round(visuals.chatMaxWidth)}%` : t('chatWidth.auto'),
                    (next) => setNumeric('chatMaxWidth', next < CHAT_MAX_WIDTH_MIN ? 0 : next),
                  )
                )}
              </>
            )}

            {tab === 'colors' && (
              <>
                <div className={styles.controlGroup}>
                  <div className={styles.controlHeader}>
                    <span className={styles.controlLabelWrap}>
                      {overridden('colorSchemeBinding') && <span className={styles.overrideDot} title={t('override.badge')} />}
                      <span className={styles.controlLabel}>{t('colors.schemeBinding')}</span>
                    </span>
                    {overridden('colorSchemeBinding') && (
                      <button type="button" className={styles.resetBtn} onClick={() => resetScalar('colorSchemeBinding')}>
                        {t('override.resetShort')}
                      </button>
                    )}
                  </div>
                  <div className={styles.segmented} role="group" aria-label={t('colors.schemeBinding')}>
                    {COLOR_SCHEME_BINDINGS.map((binding: ColorSchemeBinding) => (
                      <button
                        key={binding}
                        type="button"
                        aria-pressed={visuals.colorSchemeBinding === binding}
                        className={cx(styles.segBtn, visuals.colorSchemeBinding === binding && styles.segBtnActive)}
                        onClick={() => setScalar('colorSchemeBinding', binding)}
                      >
                        {t(`colors.binding.${binding}`)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className={styles.segmented} role="tablist" aria-label={t('colors.modeTabs')}>
                  {(['light', 'dark'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="tab"
                      aria-selected={colorMode === mode}
                      className={cx(styles.segBtn, colorMode === mode && styles.segBtnActive)}
                      onClick={() => setColorMode(mode)}
                    >
                      {t(mode === 'light' ? 'colors.modeLight' : 'colors.modeDark')}
                    </button>
                  ))}
                </div>

                {activeProfile !== null && activeProfile.media.dominantAccent !== '' && (
                  <div className={styles.actionRow}>
                    <button
                      type="button"
                      className={styles.actionBtn}
                      onClick={() => props.extractPaletteFromProfile(activeProfile.id)}
                    >
                      {t('inspector.extractPalette')}
                    </button>
                  </div>
                )}

                <div className={styles.presetRow}>
                  {presets.map((preset) => {
                    const activePreset =
                      (preset.id === 'default' && (palette.preset === '' || palette.preset === 'default'))
                      || palette.preset === preset.id
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-pressed={activePreset}
                        className={cx(styles.presetBtn, activePreset && styles.presetBtnActive)}
                        onClick={() => props.applyPreset(editingProfileId ?? 'global', colorMode, preset.id)}
                      >
                        <span
                          className={styles.swatchDot}
                          style={{ background: preset.colors.accent ?? 'var(--dct-accent)' }}
                          aria-hidden="true"
                        />
                        {t(preset.labelKey)}
                      </button>
                    )
                  })}
                </div>

                <div className={styles.colorGrid}>
                  {THEME_COLOR_ROLES.map((role) => {
                    const hex = palette[role]
                    const roleOverridden = editingProfile !== null && isModeRoleOverridden(editingProfile, colorMode, role)
                    const roleLabel = t(`colors.role.${role}`)
                    return (
                      <label key={role} className={styles.colorCell}>
                        <span className={styles.controlLabelWrap}>
                          {roleOverridden && <span className={styles.overrideDot} title={t('override.badge')} />}
                          <span className={styles.controlLabel}>{roleLabel}</span>
                        </span>
                        <input
                          type="color"
                          className={styles.colorInput}
                          aria-label={roleLabel}
                          value={hex !== '' ? hex : STOCK_COLOR_SEEDS[colorMode][role]}
                          onChange={(e) => {
                            if (editingProfileId === null) props.setGlobalModeRole(colorMode, role, e.target.value)
                            else props.setProfileModeRole(editingProfileId, colorMode, role, e.target.value)
                          }}
                        />
                      </label>
                    )
                  })}
                </div>
              </>
            )}
          </div>
        </>
      )}
    </aside>
  )
}
