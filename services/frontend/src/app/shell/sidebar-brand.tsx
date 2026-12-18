import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { ChevronsLeft, ChevronsRight, Network } from 'lucide-react'
import { REPO_URL } from '@/shared/config/Project'
import { cn } from '@/shared/lib/utils'
import { Button } from '@/shared/ui/button'
import { SidebarHeader, SidebarMenu, SidebarMenuItem, SidebarMenuButton } from '@/shared/ui/sidebar'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/shared/ui/tooltip'
import { SidebarTriggerWithBadge } from './sidebar-trigger-with-badge'
import { VersionBadge } from './version-badge'

type BrandProps = {
  isRTL: boolean
  canReadSystem: boolean
  hasUpdate: boolean
  normalizedVersion: string | null
  displayVersion: string
  toggleSidebar: () => void
}

export function MobileSidebarBar({ isRTL, showUpdateBadge }: { isRTL: boolean; showUpdateBadge: boolean }) {
  const { t } = useTranslation()
  return (
    <div className="sticky top-0 z-30 shrink-0 lg:hidden">
      <div className="bg-sidebar h-[env(safe-area-inset-top)]" />
      <div className="border-sidebar-border bg-sidebar/80 supports-[backdrop-filter]:bg-sidebar/65 flex items-center justify-between border-b px-4 py-3 backdrop-blur-md">
        <Link to="/" className="flex items-center gap-2">
          <Network className="h-8 w-8 object-contain" aria-label="WayLane" />
          <span dir={isRTL ? 'rtl' : 'ltr'} className="text-sm font-bold">
            {t('waylane')}
          </span>
        </Link>
        <SidebarTriggerWithBadge showUpdateBadge={showUpdateBadge} />
      </div>
    </div>
  )
}

function CollapsedBrand({ isRTL, canReadSystem, hasUpdate, normalizedVersion, toggleSidebar }: BrandProps) {
  const { t } = useTranslation()
  const [showCollapseButton, setShowCollapseButton] = useState(false)
  return (
    <div className="group relative" onMouseEnter={() => setShowCollapseButton(true)} onMouseLeave={() => setShowCollapseButton(false)}>
      {/* Badge - always visible, positioned on top layer */}
      {canReadSystem && (
        <div className="pointer-events-none absolute inset-0 z-30">
          <div className="relative h-full w-full">
            <VersionBadge currentVersion={normalizedVersion} />
          </div>
        </div>
      )}
      {/* Logo - fades out on hover */}
      <SidebarMenuButton
        size="lg"
        asChild
        className={cn('relative w-full justify-center !gap-0 transition-opacity duration-200 ease-in-out', showCollapseButton ? 'pointer-events-none opacity-0' : 'opacity-100')}
      >
        <a href={REPO_URL} target="_blank">
          <Network className="h-6 w-6 flex-shrink-0 object-contain" aria-label="WayLane" />
          {canReadSystem && hasUpdate && (
            <TooltipProvider>
              <VersionBadge currentVersion={normalizedVersion} />
            </TooltipProvider>
          )}
        </a>
      </SidebarMenuButton>
      {/* Expand button - fades in on hover */}
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className={cn(
                'hover:bg-sidebar-accent/70 absolute inset-0 w-full cursor-pointer justify-center !gap-0 rounded-full transition-opacity duration-200 ease-in-out',
                showCollapseButton ? 'opacity-100' : 'pointer-events-none opacity-0 focus-visible:opacity-100',
              )}
              onClick={toggleSidebar}
            >
              <ChevronsRight className={cn('h-5 w-5 flex-shrink-0', isRTL && 'scale-x-[-1]')} />
              <span className="sr-only">{t('sidebar.expand')}</span>
              {canReadSystem && hasUpdate && <VersionBadge currentVersion={normalizedVersion} />}
            </SidebarMenuButton>
          </TooltipTrigger>
          <TooltipContent side={isRTL ? 'left' : 'right'}>
            <p>{t('sidebar.expand')}</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  )
}

function BrandVersion({ normalizedVersion, displayVersion }: Pick<BrandProps, 'normalizedVersion' | 'displayVersion'>) {
  return (
  <div className="flex min-w-0 flex-wrap items-center gap-0.75 leading-none">
    <span className="max-w-full truncate text-xs leading-none opacity-45">{displayVersion}</span>
    <div className="max-w-full">
      <TooltipProvider>
        <VersionBadge currentVersion={normalizedVersion} className="leading-none" />
      </TooltipProvider>
    </div>
  </div>
  )
}

function ExpandedBrand({ isRTL, canReadSystem, normalizedVersion, displayVersion, toggleSidebar }: BrandProps) {
  const { t } = useTranslation()
  return (
    <div className={cn('relative', isRTL ? 'pl-10' : 'pr-10')}>
      <SidebarMenuButton size="lg" className={cn('w-full !gap-2')}>
        <a href={REPO_URL} target="_blank" className="flex min-w-0 flex-1 items-center gap-2">
          <Network className="h-8 w-8 flex-shrink-0 object-contain" aria-label="WayLane" />
          <div className="flex min-w-0 flex-1 flex-col items-start overflow-hidden">
            <span className={cn(isRTL ? 'text-right' : 'text-left', 'truncate text-sm leading-tight font-semibold')}>{t('waylane')}</span>
            {canReadSystem && <BrandVersion normalizedVersion={normalizedVersion} displayVersion={displayVersion} />}
          </div>
        </a>
      </SidebarMenuButton>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className={cn(
                'hover:border-sidebar-border hover:bg-sidebar-accent/70 absolute top-1/2 z-10 h-8 w-8 shrink-0 -translate-y-1/2 cursor-pointer rounded-full border border-transparent transition-colors',
                isRTL ? 'left-2' : 'right-2',
              )}
              onClick={e => {
                e.preventDefault()
                e.stopPropagation()
                toggleSidebar()
              }}
            >
              <ChevronsLeft className={cn('h-4 w-4', isRTL && 'scale-x-[-1]')} />
              <span className="sr-only">{t('sidebar.collapse')}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side={isRTL ? 'left' : 'right'}>
            <p>{t('sidebar.collapse')}</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  )
}

function MobileSidebarBrand({ isRTL, canReadSystem, normalizedVersion, displayVersion }: BrandProps) {
  const { t } = useTranslation()
  return (
    <SidebarMenuButton size="lg" asChild className="!gap-2">
      <a href={REPO_URL} target="_blank">
        <Network className="h-8 w-8 flex-shrink-0 object-contain" aria-label="WayLane" />
        <div className="flex min-w-0 flex-col overflow-hidden">
          <span className={cn(isRTL ? 'text-right' : 'text-left', 'truncate text-sm leading-tight font-semibold')}>{t('waylane')}</span>
          {canReadSystem && <BrandVersion normalizedVersion={normalizedVersion} displayVersion={displayVersion} />}
        </div>
      </a>
    </SidebarMenuButton>
  )
}

export function SidebarBrandHeader({ isMobile, collapsed, ...brand }: BrandProps & { isMobile: boolean; collapsed: boolean }) {
  const Brand = isMobile ? MobileSidebarBrand : collapsed ? CollapsedBrand : ExpandedBrand
  return (
    <SidebarHeader>
      <SidebarMenu>
        <SidebarMenuItem><Brand {...brand} /></SidebarMenuItem>
      </SidebarMenu>
    </SidebarHeader>
  )
}
