import { X } from 'lucide-react'
import type { MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/lib/utils'
import { useVersionCheck } from '@/shared/lib/use-version-check'
import { useTheme } from '@/shared/lib/theme-provider'
import { getGradientByColorTheme, getIndicatorColorByTheme } from '@/shared/config/ThemeGradients'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useSystemVersion } from '@/shared/lib/use-system-version'
import { isOwner, useAdmin } from '@/entities/administrator'
import { useVersionBannerVisibility } from './version-banner-visibility'

function versionBannerMotion(closing: boolean, open: boolean) {
  const visible = !closing && open
  return {
    transition: closing ? 'opacity 300ms ease-in-out, transform 300ms ease-in-out' : 'opacity 400ms ease-out, transform 400ms ease-out',
    opacity: visible ? 1 : 0,
    transform: visible ? 'translateY(0) scale(1)' : 'translateY(8px) scale(0.95)',
  }
}

export function VersionUpdateBanner() {
  const { t } = useTranslation()
  const isRTL = useDirDetection() === 'rtl'
  const { resolvedTheme, colorTheme } = useTheme()
  const isDark = resolvedTheme === 'dark'
  const { admin } = useAdmin()
  const isOwnerAdmin = isOwner(admin)
  const { currentVersion } = useSystemVersion({ enabled: isOwnerAdmin })
  const normalizedVersion = currentVersion ? currentVersion.replace(/[^0-9.]/g, '') : null
  const { hasUpdate, latestVersion, releaseUrl, isLoading } = useVersionCheck(normalizedVersion, { enabled: isOwnerAdmin })

  const gradientBg = getGradientByColorTheme(colorTheme, isDark, 'banner')
  const indicatorColor = getIndicatorColorByTheme(colorTheme, isDark)

  const eligible = isOwnerAdmin && !isLoading && hasUpdate && !!normalizedVersion
  const { isVisible, isClosing, isAnimating, dismiss } = useVersionBannerVisibility(eligible ? latestVersion ?? null : null, normalizedVersion)

  function handleClose(event: MouseEvent) {
    event.preventDefault()
    event.stopPropagation()
    dismiss()
  }

  if (!eligible || !isVisible || !latestVersion) return null

  const releaseLink = releaseUrl || 'https://github.com/KobaProduction/waylane/releases'

  return (
    <div
      className={cn(
        'fixed bottom-3 z-[50] max-w-[calc(100vw-1rem)] sm:bottom-4 sm:max-w-sm',
        isRTL ? 'right-2 left-2 sm:right-auto sm:left-4 sm:w-96' : 'right-2 left-2 sm:right-4 sm:left-auto sm:w-96',
        'overflow-hidden rounded-lg shadow-xl backdrop-blur-md',
        gradientBg,
        'border',
        isClosing ? 'pointer-events-none translate-y-2 scale-95 opacity-0' : 'translate-y-0 scale-100 opacity-100',
      )}
      style={versionBannerMotion(isClosing, isAnimating)}
      dir={isRTL ? 'rtl' : 'ltr'}
    >
      <a
        href={releaseLink}
        target="_blank"
        rel="noopener noreferrer"
        className={cn('block w-full cursor-pointer transition-all duration-200 ease-in-out hover:opacity-95', isRTL ? 'pr-4 pl-10 sm:pr-4 sm:pl-10' : 'pr-10 pl-4 sm:pr-10 sm:pl-4')}
      >
        <div className="flex items-start gap-2 py-2.5 sm:gap-3 sm:py-3">
          <span className={cn('mt-1.5 flex h-2 w-2 shrink-0 rounded-full sm:mt-1.5 sm:h-2.5 sm:w-2.5', indicatorColor)} />
          <div className="min-w-0 flex-1 overflow-hidden">
            <p className={cn('text-foreground/90 text-xs leading-tight font-semibold break-words sm:text-sm', isRTL ? 'text-right' : 'text-left')}>{t('version.newVersionAvailable')}</p>
            <p className={cn('text-foreground/70 mt-0.5 text-[11px] leading-relaxed break-words sm:mt-1 sm:text-xs', isRTL ? 'text-right' : 'text-left')}>
              {t('version.updateBanner', { current: `v${normalizedVersion}`, latest: `v${latestVersion}` })}
            </p>
            <p className="text-foreground/60 mt-1.5 text-[11px]">Read the release notes before upgrading.</p>
          </div>
        </div>
      </a>

      <Button
        variant="ghost"
        size="icon"
        onClick={handleClose}
        className={cn(
          'hover:bg-muted/40 absolute top-1.5 z-10 h-7 w-7 shrink-0 rounded transition-all sm:top-2 sm:h-6 sm:w-6',
          'text-muted-foreground/70 hover:text-foreground touch-manipulation',
          isRTL ? 'left-1.5 sm:left-2' : 'right-1.5 sm:right-2',
        )}
        aria-label={t('version.closeBanner')}
      >
        <X className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
      </Button>
    </div>
  )
}
