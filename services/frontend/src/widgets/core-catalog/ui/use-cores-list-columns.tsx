import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { ListColumn } from '@/shared/ui/list-generator'
import { CoreResponse } from '@/shared/api/generated'
import { CatalogDocumentName, catalogCreatedColumn, catalogIdentityColumn } from './core-catalog-columns'
import CoreActionsMenu from './core-actions-menu'
import { configurationTypeLabel } from '@/entities/core-config'

interface UseCoresListColumnsProps {
  onEdit: (core: CoreResponse) => void
  onDuplicate?: (coreId: number | string) => void
  onDelete?: (coreName: string, coreId: number) => void
  canUpdate?: boolean
  canCreate?: boolean
  canDelete?: boolean
}


type Translate = (key: string) => string

function catalogNameColumn(t: Translate, open?: UseCoresListColumnsProps['onEdit']): ListColumn<CoreResponse> {
  return catalogIdentityColumn(t, core => <CatalogDocumentName name={core.name} open={open ? () => open(core) : undefined} />,
    core => configurationTypeLabel(core.type, core.config) ?? t('nodes.infrastructure.configurationTypeUnknown'))
}

function catalogActionsColumn({ onEdit, onDuplicate, onDelete, canCreate, canDelete, canUpdate }: UseCoresListColumnsProps): ListColumn<CoreResponse> {
  return {
    id: 'actions', header: '', width: '32px', align: 'end', hideOnMobile: false,
    cell: core => <CoreActionsMenu
      core={core}
      onEdit={onEdit}
      onDuplicate={canCreate && onDuplicate ? () => onDuplicate(core.id) : undefined}
      onDelete={canDelete && onDelete ? () => onDelete(core.name, core.id) : undefined}
      canUpdate={canUpdate}
      canCreate={canCreate}
      canDelete={canDelete}
    />,
  }
}

export function useCoresListColumns({ onEdit, onDuplicate, onDelete, canUpdate = true, canCreate = true, canDelete = true }: UseCoresListColumnsProps) {
  const { t } = useTranslation()
  return useMemo<ListColumn<CoreResponse>[]>(() => {
    const name = catalogNameColumn(t, canUpdate ? onEdit : undefined)
    const created = catalogCreatedColumn<CoreResponse>(t, core => core.created_at)
    if (!canUpdate && !canCreate && !canDelete) return [name, created]
    return [name, created, catalogActionsColumn({ onEdit, onDuplicate, onDelete, canUpdate, canCreate, canDelete })]
  }, [t, onEdit, onDuplicate, onDelete, canUpdate, canCreate, canDelete])
}
