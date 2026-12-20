import { HostAdvanceSearchModal, HostFilters } from '@/features/filter-hosts'
import type { HostFormValues } from '@/entities/host'
import type { BaseHost } from '@/shared/api/generated'
import { usePersistedViewMode } from '@/shared/lib/use-persisted-view-mode'
import { useTranslation } from 'react-i18next'
import { HostModal } from '@/features/manage-host'
import { BulkActionsBar } from '@/shared/ui/bulk-actions-bar'
import { BulkActionAlertDialog } from '@/shared/ui/bulk-action-alert-dialog'
import { useHostsListColumns } from './use-hosts-list-columns'
import { hostDisplayStatus, useHostsCollection } from './host-list-display'
import { useHostListFilters } from './use-host-list-filters'
import { refreshHostsData, useHostListEditor, useHostsRefresh } from './use-host-list-editor'
import { useHostReorder } from './use-host-reorder'
import { useHostBulkSelection } from './use-host-bulk-selection'
import { HostsDisplay, HostsEmptyNotice } from './host-list-views'
import { AvailableInbounds } from './host-availability'

export interface HostsListProps {
  data?: BaseHost[]
  isDialogOpen: boolean
  onDialogOpenChange: (open: boolean) => void
  onAddHost: (open: boolean) => void
  onSubmit: (data: HostFormValues) => Promise<{ status: number }>
  editingHost: BaseHost | null
  setEditingHost: (host: BaseHost | null) => void
  onRefresh?: () => Promise<unknown>
  isRefreshing?: boolean
  canCreate?: boolean
  canUpdate?: boolean
}

export default function HostsList(props: HostsListProps) {
  const { data, onAddHost, isDialogOpen, onSubmit, editingHost, setEditingHost, onRefresh, isRefreshing: isRefreshingProp,
    canCreate = true, canUpdate = true } = props
  const { t } = useTranslation()
  const search = useHostListFilters()
  const { filters, isAdvanceSearchOpen, advanceSearchForm, handleFilterChange,
    handleAdvanceSearchOpen, handleClearAdvanceSearch, handleAdvanceSearchSubmit } = search
  const { hosts, setHosts, sortableHosts, sortedHosts, filteredHosts } = useHostsCollection(data, filters)
  const [viewMode, setViewMode] = usePersistedViewMode('view-mode:hosts')
  const { handleRefreshClick, isRefreshing } = useHostsRefresh(onRefresh, isRefreshingProp)
  const selection = useHostBulkSelection(hosts, canUpdate, t)
  const { selectedHostIds, selectedCount, handleSelectionChange, clearSelection, bulkActions, bulkAction, setBulkAction, activeBulkActionConfig } = selection
  const { form, inbounds, isLoadingInbounds, hasInboundData, handleEdit, handleDuplicate, handleSubmit, handleOpenChange } = useHostListEditor({
    hosts, onAddHost, onSubmit, editingHost, setEditingHost, canCreate, canUpdate, t,
  })
  const { isUpdatingPriorities, handleDragEnd } = useHostReorder({ hosts, setHosts, filters, canUpdate, t })
  const { isSortingDisabled, isCurrentlyLoading, isEmpty, isSearchEmpty } = hostDisplayStatus({
    hosts, sortedHosts, filteredHosts, filters, canUpdate, isUpdatingPriorities, isRefreshing,
  })
  const columns = useHostsListColumns({ onEdit: handleEdit, onDuplicate: handleDuplicate, onDataChanged: refreshHostsData, canUpdate, canCreate })

  return (
    <div>
      <div className="mb-4">
        <HostFilters
          filters={filters}
          onFilterChange={handleFilterChange}
          onRefresh={handleRefreshClick}
          isRefreshing={isRefreshing}
          advanceSearchOnOpen={handleAdvanceSearchOpen}
          onClearAdvanceSearch={handleClearAdvanceSearch}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
        />
      </div>
      {canUpdate && <BulkActionsBar selectedCount={selectedCount} onClear={clearSelection} actions={bulkActions} />}
      <AvailableInbounds.Provider value={hasInboundData ? new Set(inbounds.map(item => item.tag)) : null}>
        <HostsDisplay
          {...{ filteredHosts, isCurrentlyLoading, isSortingDisabled, canUpdate, canCreate, selectedHostIds, handleSelectionChange,
            handleEdit, handleDuplicate, columns, viewMode, sortableHosts, handleDragEnd }}
          refresh={refreshHostsData}
        />
      </AvailableInbounds.Provider>
      <HostsEmptyNotice {...{ isEmpty, isSearchEmpty, t }} />
      <HostAdvanceSearchModal
        isDialogOpen={isAdvanceSearchOpen}
        onOpenChange={handleAdvanceSearchOpen}
        form={advanceSearchForm}
        onSubmit={handleAdvanceSearchSubmit}
        inbounds={inbounds.map(inbound => inbound.tag)}
        isLoadingInbounds={isLoadingInbounds}
      />

      {(canCreate || canUpdate) && (
        <HostModal
          isDialogOpen={isDialogOpen}
          onSubmit={handleSubmit}
          onOpenChange={handleOpenChange}
          form={form}
          editingHost={!!editingHost}
          inboundDetails={inbounds}
          isLoadingInbounds={isLoadingInbounds}
        />
      )}
      {activeBulkActionConfig && (
        <BulkActionAlertDialog
          open={!!bulkAction}
          onOpenChange={open => setBulkAction(open ? bulkAction : null)}
          {...activeBulkActionConfig}
        />
      )}
    </div>
  )
}
