import { isCoreConfigurationEditor } from '../routing/core-configuration-path'
import { Footer } from '@/shared/ui/footer'
import { AppSidebar } from './sidebar'
import PageTransition from '@/shared/ui/page-transition'
import RouteGuard from '@/app/routing/route-guard'
import { TopLoadingBar } from './top-loading-bar'
import { VersionUpdateBanner } from './version-update-banner'
import { SidebarInset, SidebarProvider } from '@/shared/ui/sidebar'
import { Outlet, useLocation } from 'react-router'
import { CommandPalette } from './command-palette'
import { NavigationBreadcrumbs } from './navigation-breadcrumbs'

export default function DashboardLayout() {
  const { pathname } = useLocation()
  const isCoreEditorPage = isCoreConfigurationEditor(pathname)
  const isDraftWorkspace = isCoreEditorPage || pathname === '/nodes/presets'
  return (
    <SidebarProvider>
      <RouteGuard>
        <TopLoadingBar />
        <CommandPalette />
        <div className="flex w-full flex-col lg:flex-row">
          <AppSidebar />
          <SidebarInset className="dashboard-scroll scroll-smooth">
            <VersionUpdateBanner />
            {!isDraftWorkspace && <NavigationBreadcrumbs pathname={pathname} />}
            <div className="flex min-h-0 w-full flex-1 flex-col justify-between gap-y-4">
              {isDraftWorkspace ? <div className="flex min-h-0 flex-1 flex-col"><Outlet /></div> : (
                <PageTransition duration={250} className="flex min-h-0 flex-1 flex-col">
                  <Outlet />
                </PageTransition>
              )}
              <Footer />
            </div>
          </SidebarInset>
        </div>
      </RouteGuard>
    </SidebarProvider>
  )
}
