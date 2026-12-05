import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { ListColumn } from '@/components/common/list-generator'
import { CoreResponse } from '@/service/api'
import CoreActionsMenu from '@/features/nodes/components/cores/core-actions-menu'
import { configurationTypeLabel } from './configuration-catalog'

interface UseCoresListColumnsProps {
  onEdit: (core: CoreResponse) => void
  onDuplicate?: (coreId: number | string) => void
  onDelete?: (coreName: string, coreId: number) => void
  canUpdate?: boolean
  canCreate?: boolean
  canDelete?: boolean
}

export const useCoresListColumns = ({ onEdit, onDuplicate, onDelete, canUpdate = true, canCreate = true, canDelete = true }: UseCoresListColumnsProps) => {
  const { t } = useTranslation()

  return useMemo<ListColumn<CoreResponse>[]>(
    () => [
      {
        id: 'name',
        header: <div className="grid w-full min-w-0 grid-cols-1 gap-2 md:grid-cols-[minmax(0,1fr)_120px]"><span>{t('name')}</span><span className="hidden md:block">{t('nodes.infrastructure.configurationType')}</span></div>,
        width: 'minmax(0, 1fr)',
        cell: core => (
          <div className="grid w-full min-w-0 grid-cols-1 gap-1 md:grid-cols-[minmax(0,1fr)_120px] md:gap-2">
            <div className="min-w-0 break-words font-medium">{core.name}</div>
            <div className="text-xs text-muted-foreground md:text-sm">{configurationTypeLabel(core.type, core.config) ?? t('nodes.infrastructure.configurationTypeUnknown')}</div>
          </div>
        ),
      },
      ...(canUpdate || canCreate || canDelete
        ? [
            {
              id: 'actions',
              header: '',
              width: '32px',
              align: 'end' as const,
              hideOnMobile: false,
              cell: (core: CoreResponse) => (
                <CoreActionsMenu
                  core={core}
                  onEdit={onEdit}
                  onDuplicate={canCreate && onDuplicate ? () => onDuplicate(core.id) : undefined}
                  onDelete={canDelete && onDelete ? () => onDelete(core.name, core.id) : undefined}
                  canUpdate={canUpdate}
                  canCreate={canCreate}
                  canDelete={canDelete}
                />
              ),
            },
          ]
        : []),
    ],
    [t, onEdit, onDuplicate, onDelete, canUpdate, canCreate, canDelete],
  )
}
