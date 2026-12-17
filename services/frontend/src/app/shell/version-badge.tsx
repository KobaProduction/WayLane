import { Tooltip, TooltipContent, TooltipTrigger } from '@/shared/ui/tooltip'
import { useVersionCheck } from '@/shared/lib/use-version-check'
import { cn } from '@/shared/lib/utils'
import { useTranslation } from 'react-i18next'
import { useSidebar } from '@/shared/ui/sidebar'

type Translate = ReturnType<typeof useTranslation>['t']

function VersionAvailableContent({ currentVersion, latestVersion, t }: { currentVersion: string; latestVersion: string; t: Translate }) {
  return (
    <TooltipContent side="bottom" className="p-1.5">
      <div className="space-y-0.5 text-[10px]">
        <p className="font-medium">{t('version.newVersionAvailable')}</p>
        <p>
          {t('version.currentVersion')}: v{currentVersion} → {t('version.latestVersion')}: v{latestVersion}
        </p>
        <p className="text-[9px]">{t('version.clickToUpdate')}</p>
      </div>
    </TooltipContent>
  )
}

function VersionCurrentContent({ currentVersion, t }: { currentVersion: string; t: Translate }) {
  return (
    <TooltipContent side="bottom" className="p-1.5">
      <div className="space-y-0.5 text-[10px]">
        <p className="font-medium">{t('version.runningLatest', { version: `v${currentVersion}` })}</p>
        <p className="text-[9px]">{t('version.upToDate')}</p>
      </div>
    </TooltipContent>
  )
}

interface VersionBadgeProps {
  currentVersion: string | null
  className?: string
}

export function VersionBadge({ currentVersion, className }: VersionBadgeProps) {
  const { t } = useTranslation()
  const { hasUpdate, latestVersion, releaseUrl, isLoading } = useVersionCheck(currentVersion)
  const { state, isMobile } = useSidebar()

  if (isLoading || !currentVersion || !latestVersion) {
    return null
  }

  const releaseLink = releaseUrl || 'https://github.com/KobaProduction/waylane/releases'
  const showText = isMobile || state === 'expanded'
  const showBadge = state === 'collapsed' && !isMobile

  // Show badge when collapsed on desktop
  if (showBadge && hasUpdate) {
    return (
      <span
        className={cn('absolute right-0 bottom-0 h-2.5 w-2.5 rounded-full', 'bg-amber-500 dark:bg-amber-400', 'border-background border-2', 'translate-x-1/2 translate-y-1/2', 'z-20', 'shadow-sm')}
        aria-label="Update available"
      />
    )
  }

  // Show text on mobile or when expanded with tooltip
  if (showText && hasUpdate && latestVersion) {
    return (
      <Tooltip delayDuration={100}>
        <TooltipTrigger asChild>
          <a
            href={releaseLink}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              'inline-flex min-w-max items-center gap-0.5 text-[10px] leading-none whitespace-nowrap text-amber-600 opacity-70 transition-opacity hover:underline hover:opacity-100 dark:text-amber-400',
              className,
            )}
            onClick={e => e.stopPropagation()}
          >
            <span className="h-1 w-1 shrink-0 rounded-full bg-amber-500 dark:bg-amber-400" />
            <span className="leading-none whitespace-nowrap">{t('version.needsUpdate')}</span>
          </a>
        </TooltipTrigger>
        <VersionAvailableContent currentVersion={currentVersion} latestVersion={latestVersion} t={t} />
      </Tooltip>
    )
  }

  // Show "Up to date" text when expanded on desktop or mobile and there's no update
  if (showText && !hasUpdate) {
    return (
      <Tooltip delayDuration={100}>
        <TooltipTrigger asChild>
          <span className={cn('inline-flex min-w-max items-center gap-0.5 text-[10px] leading-none whitespace-nowrap text-emerald-600 opacity-70 dark:text-emerald-400', className)}>
            <span className="h-1 w-1 shrink-0 rounded-full bg-emerald-500 dark:bg-emerald-400" />
            <span className="leading-none whitespace-nowrap">{t('version.upToDate')}</span>
          </span>
        </TooltipTrigger>
        <VersionCurrentContent currentVersion={currentVersion} t={t} />
      </Tooltip>
    )
  }

  // Default: show dot with tooltip (for collapsed desktop state when no update)
  if (!hasUpdate) {
    return (
      <Tooltip delayDuration={100}>
        <TooltipTrigger asChild>
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500/50 dark:bg-emerald-400/50" />
        </TooltipTrigger>
        <VersionCurrentContent currentVersion={currentVersion} t={t} />
      </Tooltip>
    )
  }

  return (
    <Tooltip delayDuration={100}>
      <TooltipTrigger asChild>
        <a href={releaseLink} target="_blank" rel="noopener noreferrer" className={cn('inline-flex', className)} onClick={e => e.stopPropagation()}>
          <span className="h-1.5 w-1.5 rounded-full bg-amber-500 dark:bg-amber-400" />
        </a>
      </TooltipTrigger>
      <VersionAvailableContent currentVersion={currentVersion} latestVersion={latestVersion} t={t} />
    </Tooltip>
  )
}
