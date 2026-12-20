import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { DndContext, closestCenter, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, rectSortingStrategy, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { ArrowUpToLine } from 'lucide-react'
import { selectedAssignments, wssObservationState, type NodeRegistration, type NodeTelemetrySummary, type ServerAssignment, type validRegistrationFilter } from '@/entities/node'
import { ListGenerator, type ListColumn } from '@/shared/ui/list-generator'
import { ListGeneratorGrid } from '@/shared/ui/list-generator-grid'
import { SortableGridItem } from '@/shared/ui/sortable-grid-item'
import { BulkActionsBar } from '@/shared/ui/bulk-actions-bar'
import type { ViewMode } from '@/shared/ui/view-toggle'
import { Identity, NodeActions, NodeCard, NodeDetails, Usage, useNodeFields, type ServerRow } from './server-row'

type Props = {
  nodes: NodeRegistration[]
  filter: ReturnType<typeof validRegistrationFilter>
  profiles?: Map<string, ServerAssignment[]>
  checkedAt: number | null
  observations: NodeTelemetrySummary['nodes'] | null
  mode: ViewMode
  filtered: boolean
  editable: boolean
}

const storage = 'view-order:nodes'
const rowId = (row: ServerRow) => row.node.node_uuid

function initialOrder(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(storage) ?? '[]')
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []
  } catch { return [] }
}

function serverRows({ nodes, filter, profiles, observations, checkedAt }: Props, order: string[]): ServerRow[] {
  const ranks = new Map(order.map((id, index) => [id, index]))
  const stats = new Map(observations?.map(item => [item.node_uuid, item]))
  const suffix = filter === 'all' ? '' : '?returnStatus=' + encodeURIComponent(filter)
  return nodes.map(node => {
    const observation = stats.get(node.node_uuid)
    const assignments = selectedAssignments(profiles?.get(node.node_uuid) ?? [])
    return {
      node, observation, assignments, known: !!profiles, presence: wssObservationState(observation, checkedAt),
      path: '/nodes/registry/' + encodeURIComponent(node.node_uuid) + suffix,
    }
  }).sort((a, b) => (ranks.get(rowId(a)) ?? Infinity) - (ranks.get(rowId(b)) ?? Infinity))
}

function useColumns(): ListColumn<ServerRow>[] {
  const { t } = useTranslation()
  const fields = useNodeFields()
  return [
    { id: 'name', header: t('name'), width: '1.4fr', mobileWidth: 'minmax(0, 1fr)', cell: row => <div className="w-full min-w-0">
      <Identity row={row} />
      <div className="mt-2 md:hidden"><NodeDetails row={row} /><Usage row={row} card /></div>
    </div> },
    ...fields.map(({ id, header, width, value: Value }) => ({
      id, header, width, hideOnMobile: true, hideInMobileDetails: true, className: 'text-xs',
      cell: (row: ServerRow) => <Value row={row} />,
    })),
    { id: 'usage', header: t('dataUsage'), width: '1fr', hideOnMobile: true, hideInMobileDetails: true, cell: row => <Usage row={row} /> },
    { id: 'actions', header: '', width: '32px', align: 'end', hideOnMobile: true, cell: row => <NodeActions row={row} /> },
  ]
}

function useOrdering(props: Props) {
  const [order, setOrder] = useState(initialOrder)
  const data = serverRows(props, order)
  const ids = data.map(rowId)
  const sortingDisabled = props.filtered || ids.length < 2
  function save(next: string[]) {
    setOrder(next)
    try { localStorage.setItem(storage, JSON.stringify(next)) } catch { /* Session-only ordering. */ }
  }
  function move({ active, over }: DragEndEvent) {
    if (sortingDisabled || !over || active.id === over.id) return
    const from = ids.indexOf(String(active.id))
    const to = ids.indexOf(String(over.id))
    if (from >= 0 && to >= 0) save(arrayMove(ids, from, to))
  }
  return { data, ids, sortingDisabled, save, move }
}

export function NodeInventoryTable(props: Props) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const columns = useColumns()
  const { data, ids, sortingDisabled, save, move } = useOrdering(props)
  const [selected, select] = useState<string[]>([])
  const grid = props.mode === 'grid'
  const selection = {
    enableSelection: props.editable, selectedRowIds: selected,
    onSelectionChange: (values: (string | number)[]) => select(values.map(String)),
  }
  function moveSelected() {
    const chosen = new Set(selected)
    save([...ids.filter(id => chosen.has(id)), ...ids.filter(id => !chosen.has(id))])
    select([])
  }
  return <>
    {props.editable && <BulkActionsBar selectedCount={selected.length} onClear={() => select([])}
      actions={[{ key: 'first', label: t('nodeInventory.moveFirst'), icon: ArrowUpToLine, direct: true,
        disabled: props.filtered, onClick: moveSelected }]} />}
    <DndContext collisionDetection={closestCenter} onDragEnd={move}>
      <SortableContext items={ids} strategy={grid ? rectSortingStrategy : verticalListSortingStrategy}>
        {grid ? <ListGeneratorGrid data={data} getRowId={rowId} {...selection} injectSelectionProps className="gap-4"
          renderItem={row => props.editable
            ? <SortableGridItem id={rowId(row)} disabled={sortingDisabled}><NodeCard row={row} /></SortableGridItem>
            : <NodeCard row={row} />} />
          : <ListGenerator data={data} columns={columns} getRowId={rowId} {...selection} className="@container gap-1.5"
            headerClassName="@max-[60rem]:gap-1.5 @max-[60rem]:text-[11px]" rowClassName="py-2 @max-[60rem]:gap-1.5"
            enableSorting={props.editable} sortingDisabled={sortingDisabled} onRowClick={row => navigate(row.path)} />}
      </SortableContext>
    </DndContext>
  </>
}
