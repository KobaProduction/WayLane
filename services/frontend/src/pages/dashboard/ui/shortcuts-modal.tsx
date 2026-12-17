import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Card, CardDescription, CardHeader, CardTitle } from '@/shared/ui/card'
import { useTranslation } from 'react-i18next'
import { UsersIcon, Group, LayoutTemplate, ListTodo, Share2Icon, Cpu, UserCog, Bookmark } from 'lucide-react'

interface QuickAction {
  id: string
  name: string
  description: string
  icon: React.ReactNode
  action: () => void
  disabled?: boolean
  category: 'users' | 'system' | 'management'
}

interface QuickActionsModalProps {
  open: boolean
  onClose: () => void
  onCreateUser: () => void
  onCreateGroup: () => void
  onCreateHost: () => void
  onCreateNode: () => void
  onCreateAdmin?: () => void
  onCreateTemplate?: () => void
  onCreateCore?: () => void
  canCreateUser?: boolean
  canCreateGroup?: boolean
  canCreateHost?: boolean
  canCreateNode?: boolean
  canCreateAdmin?: boolean
  canCreateTemplate?: boolean
  canCreateCore?: boolean
}

const actionDefinitions = [
  { id: '1', show: 'canCreateUser', handler: 'onCreateUser', category: 'users', Icon: UsersIcon,
    name: 'createUser', description: 'emptyState.noUsers.description', fallback: 'Get started by creating your first user account' },
  { id: '2', show: 'canCreateGroup', handler: 'onCreateGroup', category: 'users', Icon: Group,
    name: 'createGroup', description: 'manageGroups' },
  { id: '3', show: 'canCreateTemplate', handler: 'onCreateTemplate', category: 'users', Icon: LayoutTemplate,
    name: 'templates.addTemplate', description: 'templates.description', fallback: 'Manage your Templates.' },
  { id: '4', show: 'canCreateHost', handler: 'onCreateHost', category: 'system', Icon: ListTodo,
    name: 'hostsDialog.addHost', description: 'manageHosts' },
  { id: '5', show: 'canCreateNode', handler: 'onCreateNode', category: 'system', Icon: Share2Icon,
    name: 'nodes.addNode', description: 'manageNodes' },
  { id: '6', show: 'canCreateCore', handler: 'onCreateCore', category: 'system', Icon: Cpu,
    name: 'coreConfigModal.addConfig', description: 'settings.cores.description', fallback: 'Manage Your Cores' },
  { id: '7', show: 'canCreateAdmin', handler: 'onCreateAdmin', category: 'management', Icon: UserCog,
    name: 'admins.createAdmin', description: 'admins.description', fallback: 'Manage system administrators' },
] as const

type QuickTranslation = ReturnType<typeof useTranslation>['t']

function visibleQuickActions(props: QuickActionsModalProps, t: QuickTranslation) {
  const groups = {} as Record<QuickAction['category'], QuickAction[]>
  for (const draft of actionDefinitions) {
    if (!props[draft.show]) continue
    const action = props[draft.handler]
    const { category, Icon } = draft
    const row: QuickAction = {
      id: draft.id, name: t(draft.name), category, icon: <Icon className="h-5 w-5" />,
      description: 'fallback' in draft ? t(draft.description, { defaultValue: draft.fallback }) : t(draft.description),
      action: action ?? (() => {}), disabled: !action,
    }
    const group = groups[category] ??= []
    group.push(row)
  }
  return groups
}

function QuickActionCard({ action, onClose }: { action: QuickAction; onClose: () => void }) {
  const { t } = useTranslation()
  const run = () => {
    if (action.disabled) return
    action.action()
    onClose()
  }
  return <Card className={action.disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'} onClick={run}>
    <CardHeader className="px-3 py-3 pb-2">
      <div className="flex items-center gap-3">
        <div className="bg-muted text-muted-foreground rounded-md p-1.5">{action.icon}</div>
        <div className="min-w-0 flex-1">
          <CardTitle className="truncate text-sm font-medium">{action.name}</CardTitle>
          <CardDescription className="line-clamp-1 text-xs">{action.description}</CardDescription>
        </div>
        {action.disabled && <div className="bg-muted text-muted-foreground rounded px-2 py-0.5 text-center text-xs">{t('quickActions.comingSoon')}</div>}
      </div>
    </CardHeader>
  </Card>
}

function QuickActionGroup({ category, actions, onClose }: { category: string; actions: QuickAction[]; onClose: () => void }) {
  const { t } = useTranslation()
  const categories = {
    users: { title: t('users', { defaultValue: 'Users' }), icon: <UsersIcon className="h-4 w-4" /> },
    system: { title: t('statistics.system', { defaultValue: 'System' }), icon: <Share2Icon className="h-4 w-4" /> },
    management: { title: t('admins.title', { defaultValue: 'Admins' }), icon: <UserCog className="h-4 w-4" /> },
  }
  const header = categories[category as keyof typeof categories]
  return <div className="space-y-2">
    <div className="text-muted-foreground flex items-center gap-2 px-1 text-sm font-medium">{header?.icon}{header?.title}</div>
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {actions.map(action => <QuickActionCard key={action.id} action={action} onClose={onClose} />)}
    </div>
  </div>
}

export default function QuickActionsModal(props: QuickActionsModalProps) {
  const { t } = useTranslation()
  const groupedActions = visibleQuickActions(props, t)
  return (
    <Dialog open={props.open} onOpenChange={props.onClose}>
      <DialogContent className="max-h-[100dvh] max-w-3xl overflow-hidden">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bookmark className="h-5 w-5" />
            {t('quickActions.title')}
          </DialogTitle>
        </DialogHeader>
        <div className="max-h-[calc(100dvh-100px)] space-y-4 overflow-y-auto pr-1">
          {Object.entries(groupedActions).map(([category, actions]) =>
            <QuickActionGroup key={category} category={category} actions={actions} onClose={props.onClose} />,
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
