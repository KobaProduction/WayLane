import type { LucideIcon } from 'lucide-react'
import type { PropsWithChildren } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { cn } from '@/shared/lib/utils'
import PageHeader from '@/shared/ui/page-header'

type SectionTab = { id: string; label: string; url: string; icon: LucideIcon }
type WorkspaceProps = PropsWithChildren<{ title: string; description?: string; tabs: readonly SectionTab[]; activeId?: string }>

function WorkspaceTabs({ tabs, activeId }: Pick<WorkspaceProps, 'tabs' | 'activeId'>) {
  const { t } = useTranslation()
  if (tabs.length === 0) return null
  return (
    <nav aria-label={t('navigationUX.workspaceSections')} className="scrollbar-hide flex overflow-x-auto border-b px-4 lg:flex-wrap">
      {tabs.map(({ id, label, url, icon: Icon }) => (
        <Link key={id} to={url} aria-current={activeId === id ? 'page' : undefined} className={cn(
          'flex shrink-0 items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm font-medium whitespace-nowrap',
          activeId === id ? 'border-primary text-foreground' : 'text-muted-foreground hover:text-foreground',
        )}>
          <Icon className="size-4" aria-hidden="true" />
          {t(label)}
        </Link>
      ))}
    </nav>
  )
}

export function TabbedWorkspace({ title, description, tabs, activeId, children }: WorkspaceProps) {
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <PageHeader title={title} description={description} />
      <WorkspaceTabs tabs={tabs} activeId={activeId} />
      {children}
    </div>
  )
}
