import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { ListColumn } from '@/shared/ui/list-generator'
import { ClientTemplateResponse } from '@/shared/api/generated'
import ClientTemplateActionsMenu from './client-template-actions-menu'
import { Badge } from '@/shared/ui/badge'
import ClientTemplateMarkers from './client-template-markers'

const TEMPLATE_TYPE_LABELS: Record<string, string> = {
  clash_subscription: 'Clash',
  xray_subscription: 'Xray',
  singbox_subscription: 'SingBox',
  user_agent: 'User Agent',
  grpc_user_agent: 'gRPC UA',
}

interface UseClientTemplatesListColumnsProps {
  onEdit: (template: ClientTemplateResponse) => void
  canCreate?: boolean
  canUpdate?: boolean
  canDelete?: boolean
}

type Text = ReturnType<typeof useTranslation>['t']
const compactBadgeClassName = 'h-5 shrink-0 px-1.5 text-[10px] leading-none'

function nameColumn(t: Text, onEdit: Required<UseClientTemplatesListColumnsProps>['onEdit'], canUpdate: Required<UseClientTemplatesListColumnsProps>['canUpdate']): ListColumn<ClientTemplateResponse> {
  return {
    id: 'name',
    header: t('name', { defaultValue: 'Name' }),
    width: '2.5fr',
    cell: template => (
      <div
        className={`flex min-w-0 items-center gap-2 ${canUpdate ? 'cursor-pointer' : ''}`}
        onClick={event => {
          event.stopPropagation()
          if (canUpdate) onEdit(template)
        }}
      >
        <span className="truncate font-medium">{template.name}</span>
        <ClientTemplateMarkers isDefault={template.is_default} isSystem={template.is_system} />
      </div>
    ),
  }
}

function typeColumn(t: Text): ListColumn<ClientTemplateResponse> {
  return {
    id: 'type',
    header: t('clientTemplates.templateType', { defaultValue: 'Type' }),
    width: '1fr',
    cell: template => (
      <Badge variant="secondary" className={`${compactBadgeClassName} capitalize`}>
        {TEMPLATE_TYPE_LABELS[template.template_type] || template.template_type.replace(/_/g, ' ')}
      </Badge>
    ),
    hideOnMobile: true,
  }
}

function actionsColumn(onEdit: Required<UseClientTemplatesListColumnsProps>['onEdit'], canCreate: Required<UseClientTemplatesListColumnsProps>['canCreate'], canUpdate: Required<UseClientTemplatesListColumnsProps>['canUpdate'], canDelete: Required<UseClientTemplatesListColumnsProps>['canDelete']): ListColumn<ClientTemplateResponse> {
  return {
    id: 'actions',
    header: '',
    width: '24px',
    align: 'end' as const,
    hideOnMobile: false,
    cell: (template: ClientTemplateResponse) => <ClientTemplateActionsMenu template={template} onEdit={onEdit} canCreate={canCreate} canUpdate={canUpdate} canDelete={canDelete} />,
  }
}

export const useClientTemplatesListColumns = ({ onEdit, canCreate = true, canUpdate = true, canDelete = true }: UseClientTemplatesListColumnsProps) => {
  const { t } = useTranslation()
  return useMemo(() => [
    nameColumn(t, onEdit, canUpdate),
    typeColumn(t),
    ...(canCreate || canUpdate || canDelete ? [actionsColumn(onEdit, canCreate, canUpdate, canDelete)] : []),
  ], [t, onEdit, canCreate, canUpdate, canDelete])
}
