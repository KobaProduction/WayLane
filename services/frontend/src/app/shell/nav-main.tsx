import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Link, useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/shared/ui/collapsible'
import {
  SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuAction, SidebarMenuButton,
  SidebarMenuItem, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, useSidebar,
} from '@/shared/ui/sidebar'
import { activeNavigationChild, navigationItemActive, type NavigationItem } from './navigation-state'

export { navigationItemActive } from './navigation-state'
type NavContext = { pathname: string; onNavigate: () => void }

function NavChild({ item, active, onNavigate }: { item: NavigationItem; active: boolean; onNavigate: () => void }) {
  const { t } = useTranslation()
  return (
    <SidebarMenuSubItem>
      <SidebarMenuSubButton asChild className="flex h-8 items-center gap-2" isActive={active}>
        <Link to={item.url} aria-current={active ? 'page' : undefined} onClick={onNavigate}>
          <item.icon aria-hidden="true" />
          <span>{t(item.title)}</span>
        </Link>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  )
}

function NavSubtree({ items, section, current, onNavigate }: {
  items: NavigationItem[]; section: string; current?: NavigationItem; onNavigate: () => void
}) {
  const { t } = useTranslation()
  return (
    <>
      <CollapsibleTrigger asChild>
        <SidebarMenuAction aria-label={t('navigationUX.sectionToggle', { section: t(section) })}
          className="data-[state=open]:rotate-90 data-[state=open]:rtl:-rotate-90">
          <ChevronRight aria-hidden="true" className="rtl:rotate-180" />
        </SidebarMenuAction>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <SidebarMenuSub>
          {items.map(item => <NavChild key={item.url} item={item} active={item === current} onNavigate={onNavigate} />)}
        </SidebarMenuSub>
      </CollapsibleContent>
    </>
  )
}

function NavMainItem({ item, pathname, onNavigate }: NavContext & { item: NavigationItem }) {
  const { t } = useTranslation()
  const current = activeNavigationChild(pathname, item.items)
  const active = !!current || navigationItemActive(pathname, item)
  const [open, setOpen] = useState(active)
  useEffect(() => { if (active) setOpen(true) }, [pathname, active])
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <SidebarMenuItem>
        <SidebarMenuButton asChild tooltip={t(item.title)} isActive={active}>
          <Link to={item.url} aria-current={active && !current ? 'page' : undefined} onClick={onNavigate}>
            <item.icon aria-hidden="true" />
            <span>{t(item.title)}</span>
          </Link>
        </SidebarMenuButton>
        {item.items?.length ? <NavSubtree items={item.items} section={item.title} current={current} onNavigate={onNavigate} /> : null}
      </SidebarMenuItem>
    </Collapsible>
  )
}

export function NavMain({ items }: { items: NavigationItem[] }) {
  const { pathname } = useLocation()
  const { t } = useTranslation()
  const { setOpenMobile } = useSidebar()
  const handleNavigation = () => setOpenMobile(false)
  return (
    <SidebarGroup>
      <nav aria-label={t('navigationUX.mainMenu')}>
        <SidebarGroupLabel>{t('platform')}</SidebarGroupLabel>
        <SidebarMenu>
          {items.map(item => <NavMainItem key={item.title} item={item} pathname={pathname} onNavigate={handleNavigation} />)}
        </SidebarMenu>
      </nav>
    </SidebarGroup>
  )
}
