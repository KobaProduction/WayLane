import PageHeader from '@/shared/ui/page-header'
import PageTransition from '@/shared/ui/page-transition'
import { useAdmin } from '@/entities/administrator'
import { getDocsUrl } from '@/shared/lib/docs-url'
import { hasPermission } from '@/entities/administrator'
import { FileCode2, FileUser, LucideIcon, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Outlet, useLocation, useNavigate } from 'react-router'

interface Tab {
  id: string
  label: string
  icon: LucideIcon
  url: string
}

const tabs: Tab[] = [
  { id: 'templates.subscriptionTemplates', label: 'templates.subscriptionTemplates', icon: FileUser, url: '/templates/subscriptions' },
  { id: 'templates.clientTemplates', label: 'templates.clientTemplates', icon: FileCode2, url: '/templates/client' },
]

export default function TemplatesLayout() {
  const location = useLocation()
  const navigate = useNavigate()
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const canReadSubscriptionTemplates = hasPermission(admin, 'templates', 'read')
  const canCreateSubscriptionTemplates = hasPermission(admin, 'templates', 'create')
  const canReadClientTemplates = hasPermission(admin, 'client_templates', 'read')
  const canCreateClientTemplates = hasPermission(admin, 'client_templates', 'create')
  const visibleTabs = tabs.filter(tab => {
    if (tab.url === '/templates/subscriptions') return canReadSubscriptionTemplates
    if (tab.url === '/templates/client') return canReadClientTemplates
    return false
  })
  const [activeTab, setActiveTab] = useState<string>(tabs[0].id)

  useEffect(() => {
    const currentTab = tabs.find(tab => location.pathname === tab.url)
    if (currentTab) {
      setActiveTab(currentTab.id)
    }
  }, [location.pathname])

  useEffect(() => {
    if (visibleTabs.length === 0) return
    const currentTab = visibleTabs.find(tab => location.pathname === tab.url)
    if (!currentTab) {
      navigate(visibleTabs[0].url, { replace: true })
    }
  }, [location.pathname, navigate, visibleTabs])

  const clientTab = location.pathname === '/templates/client'
  const canCreate = clientTab ? canCreateClientTemplates : canCreateSubscriptionTemplates
  const title = clientTab ? 'clientTemplates.title' : 'templates.title'
  const description = clientTab ? 'clientTemplates.description' : 'templates.description'
  const createLabel = clientTab ? 'clientTemplates.addTemplate' : 'templates.addTemplate'
  const createEvent = clientTab ? 'openClientTemplateDialog' : 'openSubscriptionTemplateDialog'
  const createTemplate = () => window.dispatchEvent(new CustomEvent(createEvent))

  return (
    <div className="flex w-full flex-col items-start gap-0">
      <PageTransition isContentTransition={true}>
        <PageHeader title={title} description={description} buttonIcon={canCreate ? Plus : undefined}
          buttonText={canCreate ? createLabel : undefined} onButtonClick={canCreate ? createTemplate : undefined}
          tutorialUrl={getDocsUrl(location.pathname)} />
      </PageTransition>
      <div className="w-full">
        <div className="flex border-b px-4">
          {visibleTabs.map(tab => (
            <button
              key={tab.id}
              onClick={() => navigate(tab.url)}
              className={`relative px-3 py-2 text-sm font-medium transition-colors ${
                activeTab === tab.id ? 'border-primary text-foreground border-b-2' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <tab.icon className="h-4 w-4" />
                <span>{t(tab.label, { defaultValue: tab.label === 'templates.subscriptionTemplates' ? 'Subscription Templates' : 'Client Templates' })}</span>
              </div>
            </button>
          ))}
        </div>
        <div>
          <PageTransition isContentTransition={true}>
            <Outlet />
          </PageTransition>
        </div>
      </div>
    </div>
  )
}
