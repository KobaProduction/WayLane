import { Outlet, useLocation } from 'react-router'
import { canReadResourcePage, useAdmin } from '@/entities/administrator'
import { TabbedWorkspace, templateNavigation } from '@/widgets/tabbed-workspace'

export default function TemplatesLayout() {
  const { pathname } = useLocation()
  const { admin } = useAdmin()
  const navigation = templateNavigation(pathname, canReadResourcePage(admin, 'templates'), canReadResourcePage(admin, 'client_templates'))
  return (
    <TabbedWorkspace {...navigation}>
      <Outlet />
    </TabbedWorkspace>
  )
}
