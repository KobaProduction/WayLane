'use client'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/shared/ui/sidebar'
import { Button } from '@/shared/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { type AdminDetails } from '@/shared/api/generated'
import { ChevronsUpDown, LogOut, UserRoundKey, UserCircle, UserRound } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { Badge } from '@/shared/ui/badge'
import { clearPanelSession } from '@/app/routing/session'
import { ThemeToggle } from '@/shared/ui/theme-toggle'
import { Language } from '@/shared/ui/language'
import { isOwner, roleLabel } from '@/entities/administrator'
import { AdminSubscriptionDialog } from '@/features/admins'
import { SelfPasskeyDialog } from '@/features/manage-own-passkeys'
import { AccountUsage, HeaderAccountUsage } from './account-usage'
import type { MouseEvent } from 'react'

type AccountIdentity = { admin: AdminDetails | null; name: string }
type AccountControls = AccountIdentity & { logout: (event: MouseEvent) => void }

function AccountRole({ admin, presentation }: { admin: AdminDetails; presentation: 'compact' | 'trigger' | 'menu' }) {
  const owner = isOwner(admin)
  const Icon = owner ? UserRoundKey : UserRound
  const label = roleLabel(admin)
  const classes = {
    compact: 'h-4 px-1 py-0 text-[10px]',
    trigger: 'hidden h-4 px-1 py-0 text-[10px] lg:hidden',
    menu: 'flex h-4 items-center gap-2 py-0 text-[10px]',
  }
  return <Badge variant={owner ? 'secondary' : 'outline'} className={classes[presentation]}>
    <Icon className={presentation === 'menu' ? 'size-3' : 'mr-1 size-3'} />
    {presentation === 'menu' ? <span>{label}</span> : label}
  </Badge>
}

function CollapsedAccount({ admin, name, logout }: AccountControls) {
  const { t } = useTranslation()
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8 rounded-md">
              <UserCircle className="text-sidebar-foreground h-4 w-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-64 p-3" side="right" align="start">
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <UserCircle className="text-primary h-4 w-4" />
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">{name}</span>
                  {admin && <AccountRole admin={admin} presentation="compact" />}
                </div>
              </div>
              {admin && <AccountUsage admin={admin} compact />}
              <div className="flex gap-1 border-t pt-2">
                <ThemeToggle />
                <Language />
              </div>
              {admin?.id != null && <AdminSubscriptionDialog adminId={admin.id} username={admin.username} compact />}
            {admin?.id != null && <SelfPasskeyDialog admin={admin} compact />}
              <Button variant="destructive" size="sm" onClick={logout} className="mt-2 w-full">
                <LogOut className="mr-2 h-4 w-4" />
                {t('header.logout')}
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

function AccountTriggerContent({ admin, name }: AccountIdentity) {
  return <>
    <div className="grid flex-1 text-left text-sm leading-tight">
      <div className="flex items-center gap-2">
        <span className="truncate font-semibold">{name}</span>
        {admin && <AccountRole admin={admin} presentation="trigger" />}
      </div>
      {admin && <div className="text-muted-foreground flex items-center gap-2 text-xs">
        <HeaderAccountUsage admin={admin} />
      </div>}
    </div>
    <ChevronsUpDown className="ml-auto size-4" />
  </>
}

function ExpandedAccount({ admin, name, logout }: AccountControls) {
  const { t } = useTranslation()
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground pl-3">
              <AccountTriggerContent admin={admin} name={name} />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg" side="bottom" align="end" sideOffset={4}>
            <DropdownMenuLabel className="p-0 font-normal">
              <div className="flex flex-col gap-2 px-1 py-1.5 text-left text-sm">
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-semibold">{name}</span>
                    {admin && <AccountRole admin={admin} presentation="menu" />}
                  </div>
                </div>
                {admin && <AccountUsage admin={admin} />}
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {admin?.id != null && <AdminSubscriptionDialog adminId={admin.id} username={admin.username} />}
            {admin?.id != null && <SelfPasskeyDialog admin={admin} />}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={logout} className="text-destructive focus:text-destructive cursor-pointer">
              <LogOut className="mr-2 size-4" />
              {t('header.logout')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

export function NavAdmin({ username, admin }: { username: { name: string }; admin: AdminDetails | null }) {
  const { state, isMobile } = useSidebar()
  const navigate = useNavigate()
  const logout = (event: MouseEvent) => {
    event.preventDefault()
    clearPanelSession()
    navigate('/login', { replace: true })
  }
  const Account = state === 'collapsed' && !isMobile ? CollapsedAccount : ExpandedAccount
  return <Account admin={admin} name={username.name} logout={logout} />
}
