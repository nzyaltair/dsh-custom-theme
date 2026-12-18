/**
 * Conversation header utility button that toggles the floating Live Theme Tuner.
 *
 * Mounted in `conversation.session.header.utilities` without a root store handle
 * so it stays scope-independent while still reflecting active pressed state via
 * `useSyncExternalStore`.
 */
import { useSyncExternalStore } from 'react'
import type { ThemeTranslate } from './ThemeStudioPage.tsx'
import styles from './ThemeLiveTuner.module.css'

export interface ThemeHeaderTunerButtonProps {
  toggleLiveTuner: () => void
  subscribeLiveTunerOpen: (listener: () => void) => () => void
  getLiveTunerOpen: () => boolean
  t: ThemeTranslate
}

export function ThemeHeaderTunerButton({
  toggleLiveTuner,
  subscribeLiveTunerOpen,
  getLiveTunerOpen,
  t,
}: ThemeHeaderTunerButtonProps) {
  const open = useSyncExternalStore(subscribeLiveTunerOpen, getLiveTunerOpen, getLiveTunerOpen)
  const label = t('tuner.headerButtonAria')

  return (
    <button
      type="button"
      className={open ? `${styles.headerTrigger} ${styles.headerTriggerActive}` : styles.headerTrigger}
      aria-label={label}
      aria-pressed={open}
      title={`${label} (Alt+Shift+E)`}
      data-testid="live-tuner-header-trigger"
      onClick={toggleLiveTuner}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <line x1="4" y1="6" x2="20" y2="6" />
        <circle cx="9" cy="6" r="2.2" fill="currentColor" />
        <line x1="4" y1="12" x2="20" y2="12" />
        <circle cx="15" cy="12" r="2.2" fill="currentColor" />
        <line x1="4" y1="18" x2="20" y2="18" />
        <circle cx="11" cy="18" r="2.2" fill="currentColor" />
      </svg>
    </button>
  )
}
