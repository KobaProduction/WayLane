import { Language } from '@/shared/ui/language'
import Snowfall from '@/shared/ui/snowfall'
import { ThemeToggle } from '@/shared/ui/theme-toggle'
import { Sidebar, SidebarContent, SidebarFooter, SidebarRail, useSidebar } from '@/shared/ui/sidebar'
import { isOwner, useAdmin } from '@/entities/administrator'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useSystemVersion } from '@/shared/lib/use-system-version'
import { useVersionCheck } from '@/shared/lib/use-version-check'
import type { ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { NavAdmin } from './nav-admin'
import { NavMain } from './nav-main'
import { NavSecondary } from './nav-secondary'
import { MobileSidebarBar, SidebarBrandHeader } from './sidebar-brand'
import { sidebarNavigation } from './sidebar-navigation'
import { SourceLink } from './source-link'
import { useSidebarSwipe } from './use-sidebar-swipe'

function SidebarControls({ visible }: { visible: boolean }) {
  return (
    <div className="flex items-center justify-between px-2 [&>:first-child]:[direction:ltr]">
      {visible && <>
        <SourceLink />
        <div className="flex items-start gap-2">
          <Language />
          <ThemeToggle />
        </div>
      </>}
    </div>
  )
}

export function AppSidebar(props: ComponentProps<typeof Sidebar>) {
  const isRTL = useDirDetection() === 'rtl'
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const { canReadSystem, navMain, navSecondary, community } = sidebarNavigation(admin)
  const { currentVersion: systemVersion } = useSystemVersion({ enabled: canReadSystem })
  const { setOpenMobile, openMobile, state, isMobile, toggleSidebar } = useSidebar()
  const hasVersion = canReadSystem && !!systemVersion
  const normalizedVersion = hasVersion ? systemVersion.replace(/[^0-9.]/g, '') : null
  const displayVersion = hasVersion ? `(v${systemVersion})` : ''
  const { hasUpdate } = useVersionCheck(normalizedVersion, { enabled: canReadSystem })
  const collapsed = state === 'collapsed'
  useSidebarSwipe(openMobile, setOpenMobile)

  return (
    <>
      <MobileSidebarBar isRTL={isRTL} showUpdateBadge={canReadSystem && hasUpdate} />
      <Sidebar variant="sidebar" collapsible="icon" {...props} className="border-sidebar-border p-0" side={isRTL ? 'right' : 'left'}>
        <Snowfall className="snowfall--sidebar" />
        <SidebarRail />
        <SidebarBrandHeader isMobile={isMobile} collapsed={collapsed} isRTL={isRTL} canReadSystem={canReadSystem}
          normalizedVersion={normalizedVersion} displayVersion={displayVersion} hasUpdate={hasUpdate} toggleSidebar={toggleSidebar} />
        <SidebarContent>
          <NavMain items={navMain} />
          {isOwner(admin) && <NavSecondary items={community} label={t('community')} />}
          <NavSecondary items={navSecondary} className="mt-auto" />
          <SidebarControls visible={!collapsed || isMobile} />
        </SidebarContent>
        <SidebarFooter>
          <NavAdmin admin={admin} username={{ name: admin?.username || 'Admin' }} />
        </SidebarFooter>
      </Sidebar>
    </>
  )
}
