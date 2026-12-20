import { Spinner } from '@/shared/ui/spinner'
import { LoadingSpinner } from '@/shared/ui/loading-spinner'
import PageHeader from '@/shared/ui/page-header'
import { getDocsUrl } from '@/shared/lib/docs-url'
import { useAdmin } from '@/entities/administrator'
import { settingsNavigation, settingsTabAccess, TabbedWorkspace } from '@/widgets/tabbed-workspace'
import { useLocation } from 'react-router'

function nodesHeader(pathname: string): { title: string; description: string } {
  if (pathname.startsWith('/nodes/tokens')) {
    return { title: 'nodes.infrastructure.invitations', description: 'nodes.infrastructure.invitationsHint' }
  }
  if (pathname === '/nodes/registries') return { title: 'nodes.infrastructure.registries', description: 'nodes.infrastructure.registriesHint' }
  if (pathname === '/nodes/connections') return { title: 'connections.title', description: '' }
  if (pathname.startsWith('/nodes/logs')) {
    return { title: 'nodes.logs.title', description: '' }
  }
  return { title: 'nodes.directoryTitle', description: '' }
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
    const { canReadSettings, canReadGeneral, canManageTls } = settingsTabAccess(admin)
    const { tabs, activeTab, title } = settingsNavigation(pathname, canReadSettings, canReadGeneral, canManageTls)
    return (
      <TabbedWorkspace title={title} description="manageSettings" tabs={tabs} activeId={activeTab}>
        <ContentSpinner />
      </TabbedWorkspace>
    )
  }
  return <LoadingSpinner />
}
