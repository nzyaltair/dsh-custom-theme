import { memo, useEffect, useMemo, useState } from 'react'
import type { MediaKind, ThemeProfile } from '../theme-schema.ts'
import { getBlob } from './media-db.ts'
import { cx } from './ui-shared.ts'
import styles from './ThemeStudioPage.module.css'

type ThumbnailIcon = 'palette' | 'image' | 'film' | 'video'

export type ThumbnailTranslate = (key: string) => string

export const MEDIA_KIND_LABEL: Record<MediaKind, string> = {
  none: 'card.mediaNone',
  image: 'card.mediaImage',
  'animated-image': 'card.mediaAnimated',
  video: 'card.mediaVideo',
}

const MEDIA_KIND_ICON: Record<MediaKind, ThumbnailIcon> = {
  none: 'palette',
  image: 'image',
  'animated-image': 'film',
  video: 'video',
}

function Icon({ name, size = 16 }: { name: ThumbnailIcon; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {name === 'palette' && <><path d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z" /><circle cx="6.5" cy="12.5" r="1" fill="currentColor" stroke="none" /><circle cx="8.5" cy="7.5" r="1" fill="currentColor" stroke="none" /><circle cx="13.5" cy="6.5" r="1" fill="currentColor" stroke="none" /><circle cx="17.5" cy="10.5" r="1" fill="currentColor" stroke="none" /></>}
      {name === 'image' && <><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-5-5L5 21" /></>}
      {name === 'film' && <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M7 3v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4" /></>}
      {name === 'video' && <><rect x="3" y="5" width="13" height="14" rx="2" /><path d="m16 10 5-3v10l-5-3z" /></>}
    </svg>
  )
}

/** Library thumbnail with IndexedDB/object URL lifecycle isolated per profile card. */
function ProfileThumbnailView({ profile }: { profile: ThemeProfile }) {
  const { media } = profile
  const idbKeys = useMemo(
    () => [media.thumbKey, media.posterKey, media.blobKey].filter((key) => key !== ''),
    [media.thumbKey, media.posterKey, media.blobKey],
  )
  const [resolved, setResolved] = useState<{ key: string; url: string | null } | null>(null)
  const [remoteFailed, setRemoteFailed] = useState(false)

  useEffect(() => {
    setRemoteFailed(false)
    if (idbKeys.length === 0) {
      setResolved(null)
      return
    }
    let cancelled = false
    let objectUrl: string | null = null
    setResolved(null)
    void (async () => {
      for (const key of idbKeys) {
        try {
          const blob = await getBlob(key)
          if (cancelled) return
          if (blob === null) continue
          if (typeof URL.createObjectURL === 'function') {
            objectUrl = URL.createObjectURL(blob)
            setResolved({ key, url: objectUrl })
            return
          }
        } catch {
          if (cancelled) return
        }
      }
      if (!cancelled) setResolved({ key: idbKeys[0] ?? '', url: null })
    })()
    return () => {
      cancelled = true
      if (objectUrl !== null && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(objectUrl)
    }
  }, [idbKeys])

  const kindIcon = MEDIA_KIND_ICON[media.kind]
  const fallbackGradient = media.fallbackGradient.trim()
  const accent = profile.overrides.light?.accent || profile.overrides.dark?.accent || media.dominantAccent
  const placeholderStyle = fallbackGradient !== ''
    ? { background: fallbackGradient }
    : accent !== ''
      ? { backgroundImage: `linear-gradient(135deg, ${accent} 0%, transparent 100%)` }
      : undefined

  if (idbKeys.length > 0) {
    if (resolved !== null && idbKeys.includes(resolved.key) && resolved.url !== null) {
      return <img className={styles.thumbImage} src={resolved.url} alt="" draggable={false} />
    }
    if (resolved === null) {
      return <span className={cx(styles.thumbImage, styles.thumbFallback)} aria-hidden="true"><Icon name={kindIcon} size={22} /></span>
    }
  }

  if (media.kind !== 'none' && media.remoteUrl !== '' && !remoteFailed) {
    return <img className={styles.thumbImage} src={media.remoteUrl} alt="" loading="lazy" draggable={false} onError={() => setRemoteFailed(true)} />
  }

  return <span className={cx(styles.thumbImage, styles.thumbFallback)} style={placeholderStyle} aria-hidden="true"><Icon name={kindIcon} size={22} /></span>
}

export const ProfileThumbnail = memo(ProfileThumbnailView)
