import { FileCode2, FileUser } from 'lucide-react'

const tabs = [
  { id: 'subscriptions', label: 'templates.subscriptionTemplates', icon: FileUser, url: '/templates/subscriptions' },
  { id: 'client', label: 'templates.clientTemplates', icon: FileCode2, url: '/templates/client' },
] as const

export function templateNavigation(pathname: string, canReadSubscriptions: boolean, canReadClients: boolean) {
  const visible = tabs.filter(tab => tab.id === 'subscriptions' ? canReadSubscriptions : canReadClients)
  const route = pathname.replace(/\/+$/, '')
  const activeTab = visible.find(tab => tab.url === route) ?? visible[0]
  return {
    tabs: visible,
    activeId: activeTab?.id,
    title: activeTab?.label ?? 'templates.title',
    description: activeTab?.id === 'client' ? 'clientTemplates.description' : 'templates.description',
  }
}
