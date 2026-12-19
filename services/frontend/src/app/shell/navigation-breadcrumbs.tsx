import { ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useAdmin } from '@/entities/administrator'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/shared/ui/breadcrumb'
import { canAccessRoute } from '../routing/route-access'
import { navigationTrail } from './navigation-state'
import { sidebarNavigation } from './sidebar-navigation'

export function NavigationBreadcrumbs({ pathname }: { pathname: string }) {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const trail = navigationTrail(pathname, sidebarNavigation(admin).navMain)
  if (!trail || !canAccessRoute(admin, pathname)) return null
  const { section, page } = trail
  return (
    <Breadcrumb aria-label={t('navigationUX.breadcrumb')} className="px-4 pt-3">
      <BreadcrumbList>
        <BreadcrumbItem>
          {section.url === pathname || !canAccessRoute(admin, section.url) ? t(section.title) : (
            <BreadcrumbLink asChild><Link to={section.url}>{t(section.title)}</Link></BreadcrumbLink>
          )}
        </BreadcrumbItem>
        <BreadcrumbSeparator><ChevronRight className="rtl:rotate-180" /></BreadcrumbSeparator>
        <BreadcrumbItem><BreadcrumbPage role={undefined} aria-disabled={undefined}>{t(page.title)}</BreadcrumbPage></BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  )
}
