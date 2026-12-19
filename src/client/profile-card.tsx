import { memo, type ComponentType, type ReactNode } from 'react'
import { countProfileOverrides, type ThemeProfile } from '../theme-schema.ts'
import { MEDIA_KIND_LABEL, ProfileThumbnail } from './profile-thumbnail.tsx'
import type { ThemeStudioActions } from './store.ts'
import { cx } from './ui-shared.ts'
import styles from './ThemeStudioPage.module.css'

type CardIconName = 'edit' | 'check' | 'star' | 'copy' | 'trash'
type CardIcon = ComponentType<{ name: CardIconName; size?: number; filled?: boolean }>
type CardTranslate = (key: string, params?: Record<string, string | number>) => string

type ProfileCardActions = Pick<
  ThemeStudioActions,
  'selectProfile' | 'toggleInRotation' | 'toggleFavorite' | 'duplicateProfile'
> & {
  deleteProfile(profileId: string): boolean
}

interface ProfileCardProps {
  profile: ThemeProfile
  actions: ProfileCardActions
  isActive: boolean
  isEditing: boolean
  renameEditor: ReactNode
  isDeleteConfirmOpen: boolean
  onStartRename: (profileId: string, name: string) => void
  onDeleteConfirmChange: (profileId: string | null) => void
  Icon: CardIcon
  t: CardTranslate
}

export const ProfileCard = memo(function ProfileCard({
  profile,
  actions,
  isActive,
  isEditing,
  renameEditor,
  isDeleteConfirmOpen,
  onStartRename,
  onDeleteConfirmChange,
  Icon,
  t,
}: ProfileCardProps) {
  const overrideCount = countProfileOverrides(profile)
  return (
    <article
      className={cx(styles.card, isActive && styles.cardActive, isEditing && styles.cardEditing)}
      data-testid={`profile-card-${profile.id}`}
      data-active={isActive ? 'true' : 'false'}
    >
      <button
        type="button"
        className={styles.cardPreviewButton}
        onClick={() => actions.selectProfile(profile.id)}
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
          {renameEditor ?? (
            <button
              type="button"
              className={styles.cardName}
              onClick={() => actions.selectProfile(profile.id)}
              title={t('card.clickToActivate')}
            >
              {profile.name}
            </button>
          )}
          <button
            type="button"
            className={styles.iconButton}
            onClick={() => onStartRename(profile.id, profile.name)}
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
              onChange={() => actions.toggleInRotation(profile.id)}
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
            onClick={() => actions.toggleFavorite(profile.id)}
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
            onClick={() => actions.duplicateProfile(profile.id)}
            aria-label={`${t('card.duplicate')}: ${profile.name}`}
            title={t('card.duplicate')}
            data-testid={`profile-duplicate-${profile.id}`}
          >
            <Icon name="copy" size={15} />
          </button>
          <button
            type="button"
            className={cx(styles.iconButton, styles.iconButtonDanger)}
            onClick={() => onDeleteConfirmChange(profile.id)}
            aria-label={`${t('card.delete')}: ${profile.name}`}
            title={t('card.delete')}
            data-testid={`profile-delete-${profile.id}`}
          >
            <Icon name="trash" size={15} />
          </button>
        </div>
        {isDeleteConfirmOpen && (
          <div className={styles.deleteConfirm} role="group" aria-label={t('card.deleteConfirm')}>
            <span className={styles.deleteConfirmText}>{t('card.deleteConfirm')}</span>
            <span className={styles.deleteConfirmActions}>
              <button
                type="button"
                className={styles.dangerButton}
                onClick={() => {
                  if (actions.deleteProfile(profile.id)) onDeleteConfirmChange(null)
                }}
                data-testid={`profile-delete-confirm-${profile.id}`}
              >
                {t('card.deleteConfirmYes')}
              </button>
              <button type="button" className={styles.ghostButton} onClick={() => onDeleteConfirmChange(null)}>
                {t('actions.cancel')}
              </button>
            </span>
          </div>
        )}
      </div>
    </article>
  )
})
