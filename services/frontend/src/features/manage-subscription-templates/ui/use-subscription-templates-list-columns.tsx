import { subscriptionTemplateTitle } from '../model/subscription-template-title'
import { EditableTitleButton } from '@/shared/ui/editable-title-button'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Infinity } from 'lucide-react'
import { ListColumn } from '@/shared/ui/list-generator'
import { SubscriptionTemplateResponse } from '@/shared/api/generated'
import SubscriptionTemplateActionsMenu from './subscription-template-actions-menu'
import { formatBytes } from '@/shared/lib/formatByte'
import { cn } from '@/shared/lib/utils'

interface UseSubscriptionTemplatesListColumnsProps {
  onEdit: (template: SubscriptionTemplateResponse) => void
  onToggleStatus: (template: SubscriptionTemplateResponse) => void
  canCreate?: boolean
  canUpdate?: boolean
  canDelete?: boolean
}

type Text = ReturnType<typeof useTranslation>['t']

function nameColumn(t: Text, onEdit: Required<UseSubscriptionTemplatesListColumnsProps>['onEdit'], canUpdate: Required<UseSubscriptionTemplatesListColumnsProps>['canUpdate']): ListColumn<SubscriptionTemplateResponse> {
  return {
    id: 'name',
    header: t('name', { defaultValue: 'Name' }),
    width: '3fr',
    cell: template => (
      <div className="flex min-w-0 items-center gap-2">
        <span className={cn('h-2 w-2 shrink-0 rounded-full', template.is_disabled ? 'bg-red-500' : 'bg-green-500')} />
        <EditableTitleButton title={subscriptionTemplateTitle(template, t)} onEdit={canUpdate ? () => onEdit(template) : undefined} />
      </div>
    ),
  }
}

function dataLimitColumn(t: Text): ListColumn<SubscriptionTemplateResponse> {
  return {
    id: 'dataLimit',
    header: t('subscriptionDialog.dataLimit', { defaultValue: 'Data Limit' }),
    width: '1fr',
    cell: template => (
      <span dir="ltr" className="text-muted-foreground text-xs">
        {!template.data_limit || template.data_limit === 0 ? <Infinity className="inline h-4 w-4" /> : formatBytes(template.data_limit)}
      </span>
    ),
    hideOnMobile: true,
  }
}

function expireColumn(t: Text): ListColumn<SubscriptionTemplateResponse> {
  return {
    id: 'expire',
    header: t('expire', { defaultValue: 'Expire' }),
    width: '1fr',
    cell: template => (
      <span className="text-muted-foreground text-xs">
        {!template.expire_duration || template.expire_duration === 0 ? (
          <Infinity className="inline h-4 w-4" />
        ) : (
          `${template.expire_duration / 60 / 60 / 24} ${t('time.days', { defaultValue: 'days' })}`
        )}
      </span>
    ),
    hideOnMobile: true,
  }
}

function hwidLimitColumn(t: Text): ListColumn<SubscriptionTemplateResponse> {
  return {
    id: 'hwidLimit',
    header: t('templates.hwidLimit', { defaultValue: 'HWID' }),
    width: '1fr',
    cell: template => (
      <span dir="ltr" className="text-muted-foreground text-xs">
        {template.hwid_limit === null || template.hwid_limit === undefined ? (
          t('default', { defaultValue: 'Default' })
        ) : template.hwid_limit === 0 ? (
          <Infinity className="inline h-4 w-4" />
        ) : (
          template.hwid_limit
        )}
      </span>
    ),
    hideOnMobile: true,
  }
}

function actionsColumn(onEdit: Required<UseSubscriptionTemplatesListColumnsProps>['onEdit'], onToggleStatus: Required<UseSubscriptionTemplatesListColumnsProps>['onToggleStatus'], canCreate: Required<UseSubscriptionTemplatesListColumnsProps>['canCreate'], canUpdate: Required<UseSubscriptionTemplatesListColumnsProps>['canUpdate'], canDelete: Required<UseSubscriptionTemplatesListColumnsProps>['canDelete']): ListColumn<SubscriptionTemplateResponse> {
  return {
    id: 'actions',
    header: '',
    width: '64px',
    align: 'end' as const,
    hideOnMobile: true,
    cell: (template: SubscriptionTemplateResponse) => (
      <SubscriptionTemplateActionsMenu template={template} onEdit={onEdit} onToggleStatus={onToggleStatus} canCreate={canCreate} canUpdate={canUpdate} canDelete={canDelete} />
    ),
  }
}

export const useSubscriptionTemplatesListColumns = ({ onEdit, onToggleStatus, canCreate = true, canUpdate = true, canDelete = true }: UseSubscriptionTemplatesListColumnsProps) => {
  const { t } = useTranslation()
  return useMemo(() => [
    nameColumn(t, onEdit, canUpdate),
    dataLimitColumn(t),
    expireColumn(t),
    hwidLimitColumn(t),
    ...(canCreate || canUpdate || canDelete ? [actionsColumn(onEdit, onToggleStatus, canCreate, canUpdate, canDelete)] : []),
  ], [t, onEdit, onToggleStatus, canCreate, canUpdate, canDelete])
}
