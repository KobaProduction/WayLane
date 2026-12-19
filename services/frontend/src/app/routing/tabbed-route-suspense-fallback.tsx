import { Spinner } from '@/shared/ui/spinner'
import { LoadingSpinner } from '@/shared/ui/loading-spinner'
import PageHeader from '@/shared/ui/page-header'
import { getDocsUrl } from '@/shared/lib/docs-url'
import { canReadResourcePage, useAdmin } from '@/entities/administrator'
import { settingsNavigation, settingsTabAccess, TabbedWorkspace, templateNavigation } from '@/widgets/tabbed-workspace'
import { useLocation } from 'react-router'

function nodesHeader(pathname: string): { title: string; description: string } {
  if (pathname.startsWith('/nodes/presets')) {
    return { title: 'nodes.presets.title', description: 'nodes.presets.description' }
  }
  if (pathname.startsWith('/nodes/tokens')) {
    return { title: 'nodes.infrastructure.invitations', description: 'nodes.infrastructure.invitationsHint' }
  }
  if (pathname === '/nodes/registries') return { title: 'nodes.infrastructure.registries', description: 'nodes.infrastructure.registriesHint' }
  if (pathname.startsWith('/nodes/logs')) {
    return { title: 'nodes.logs.title', description: 'nodes.logs.description' }
  }
  return { title: 'nodes.directoryTitle', description: 'nodes.workspace.listHint' }
}

function ContentSpinner() {
  return (
    <div className="flex min-h-48 flex-1 flex-col items-center justify-center gap-3 px-4 py-10">
      <Spinner size="large" />
    </div>
  )
}

function NodesTabbedFallback({ pathname }: { pathname: string }) {
  const header = nodesHeader(pathname)
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col items-start gap-0">
      <PageHeader title={header.title} description={header.description} tutorialUrl={getDocsUrl(pathname)} />
      <div className="flex min-h-0 w-full flex-1 flex-col">
        <ContentSpinner />
      </div>
    </div>
  )
}

export function TabbedRouteSuspenseFallback() {
  const { pathname } = useLocation()
  const { admin } = useAdmin()
  if (pathname.startsWith('/nodes')) return <NodesTabbedFallback pathname={pathname} />
  if (pathname.startsWith('/settings')) {
    const { canReadSettings, canReadGeneral } = settingsTabAccess(admin)
    const { tabs, activeTab, title } = settingsNavigation(pathname, canReadSettings, canReadGeneral)
    return (
      <TabbedWorkspace title={title} description="manageSettings" tabs={tabs} activeId={activeTab}>
        <ContentSpinner />
      </TabbedWorkspace>
    )
  }
  if (pathname.startsWith('/templates')) {
    const navigation = templateNavigation(pathname, canReadResourcePage(admin, 'templates'), canReadResourcePage(admin, 'client_templates'))
    return <TabbedWorkspace {...navigation}><ContentSpinner /></TabbedWorkspace>
  }
  return <LoadingSpinner />
}
