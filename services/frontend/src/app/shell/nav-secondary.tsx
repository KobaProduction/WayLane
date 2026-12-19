import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/shared/ui/sidebar'
import { type LucideIcon } from 'lucide-react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

type SecondaryLink = {
  title: string
  url: string
  icon: LucideIcon
  target?: string
}

function SecondaryLinks({ items, iconOnly }: { items: SecondaryLink[]; iconOnly: boolean }) {
  const { t } = useTranslation()
  return (
    <SidebarMenu>
      {items.map(item => (
        <SidebarMenuItem key={item.title}>
          <SidebarMenuButton asChild tooltip={iconOnly ? t(item.title) : undefined}>
            <a href={item.url} target={item.target} rel={item.target === '_blank' ? 'noopener noreferrer' : undefined}
              aria-label={iconOnly ? t(item.title) : undefined}>
              <item.icon aria-hidden="true" />
              {!iconOnly && <span>{t(item.title)}</span>}
            </a>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  )
}

export function NavSecondary({ items, label, ...props }: { label?: string; items: SecondaryLink[] } & React.ComponentPropsWithoutRef<typeof SidebarGroup>) {
  const { t } = useTranslation()
  const { state, isMobile } = useSidebar()
  if (state === 'collapsed' && !isMobile) {
    return <SidebarGroup {...props}><SecondaryLinks items={items} iconOnly /></SidebarGroup>
  }

  return (
    <SidebarGroup {...props}>
      {!!label && <SidebarGroupLabel>{t(label)}</SidebarGroupLabel>}
      <SidebarGroupContent>
        <SecondaryLinks items={items} iconOnly={false} />
      </SidebarGroupContent>
    </SidebarGroup>
  )
}
