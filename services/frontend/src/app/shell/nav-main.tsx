import { useEffect, useState } from 'react'
import { ChevronRight, type LucideIcon } from 'lucide-react'

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/shared/ui/collapsible'
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from '@/shared/ui/sidebar'
import { NavLink, useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'

type NavMatch = { url: string; matchPrefix?: boolean; matchPaths?: readonly string[] }

export function navigationItemActive(pathname: string, item: NavMatch) {
  const match = (base: string) => pathname === base || pathname.startsWith(base.replace(/\/$/, '') + '/')
  return pathname === item.url || (!!item.matchPrefix && match(item.url)) || !!item.matchPaths?.some(match)
}

type NavChildItem = NavMatch & { title: string; icon: LucideIcon }
type NavItem = NavChildItem & { isActive?: boolean; items?: NavChildItem[] }
type NavContext = { pathname: string; onNavigate: () => void }

function NavSubtree({ items, section, pathname, onNavigate }: NavContext & { items: NavChildItem[]; section: string }) {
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
          {items.map(item => (
            <SidebarMenuSubItem key={item.title}>
              <SidebarMenuSubButton asChild className="flex h-8 items-center gap-2" isActive={navigationItemActive(pathname, item)}>
                <NavLink to={item.url} end={!item.matchPrefix} onClick={onNavigate}>
                  <item.icon />
                  <span>{t(item.title)}</span>
                </NavLink>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          ))}
        </SidebarMenuSub>
      </CollapsibleContent>
    </>
  )
}

function NavMainItem({ item, pathname, onNavigate }: NavContext & { item: NavItem }) {
  const { t } = useTranslation()
  const childActive = item.items?.some(sub => navigationItemActive(pathname, sub))
  const active = navigationItemActive(pathname, item) || !!childActive
  const [open, setOpen] = useState(item.isActive || active)
  useEffect(() => { if (active) setOpen(true) }, [pathname, active])
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <SidebarMenuItem>
        <SidebarMenuButton asChild tooltip={t(item.title)} isActive={active}>
          <NavLink to={item.url} onClick={onNavigate}>
            <item.icon aria-hidden="true" />
            <span>{t(item.title)}</span>
          </NavLink>
        </SidebarMenuButton>
        {item.items?.length ? <NavSubtree items={item.items} section={item.title} pathname={pathname} onNavigate={onNavigate} /> : null}
      </SidebarMenuItem>
    </Collapsible>
  )
}

export function NavMain({ items }: { items: NavItem[] }) {
  const { pathname } = useLocation()
  const { t } = useTranslation()
  const { setOpenMobile } = useSidebar()
  const handleNavigation = () => setOpenMobile(false)
  return (
    <SidebarGroup>
      <SidebarGroupLabel>{t('platform')}</SidebarGroupLabel>
      <SidebarMenu>
        {items.map(item => <NavMainItem key={item.title} item={item} pathname={pathname} onNavigate={handleNavigation} />)}
      </SidebarMenu>
    </SidebarGroup>
  )
}
