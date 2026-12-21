import type { ColumnDef } from '@tanstack/react-table'
import { Plus } from 'lucide-react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { endpointSearchText, orderedProtocols, type EndpointSummary, type ProtocolAction } from '../../model/endpoint-catalog'
import { CoreEditorDataTable, type CoreEditorDataTableProps } from './core-editor-data-table'

type Direction = 'inbound' | 'outbound'

type Props<Row> = Omit<CoreEditorDataTableProps<Row>, 'columns' | 'getSearchableText' | 'emptyLabel' | 'searchPlaceholder'> & {
  direction: Direction
  describe: (row: Row) => EndpointSummary
  protocols?: readonly ProtocolAction[]
}

function AddEndpoint({ label, protocols }: { label: string; protocols: readonly ProtocolAction[] }) {
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button type="button" size="sm"><Plus className="me-2 size-4" aria-hidden />{label}</Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="max-h-[min(70vh,32rem)] overflow-y-auto">
      {orderedProtocols(protocols).map(option =>
        <DropdownMenuItem key={option.value} disabled={option.disabled} onSelect={option.create}>
          {option.label}
        </DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>
}

function ProtocolBadges({ values }: { values: readonly string[] }) {
  return <div dir="ltr" className="flex min-w-0 flex-wrap gap-1">
    {values.map((text, index) => <Badge key={index} variant="outline">{text}</Badge>)}
  </div>
}

function useEndpointColumns<Row>(direction: Direction, describe: Props<Row>['describe']) {
  const { t } = useTranslation()
  return useMemo(() => {
    const columns: ColumnDef<Row, unknown>[] = [
      { id: 'name', header: t('coreEditor.blaze.outboundName'), cell: ({ row }) =>
        <span className="break-all font-medium">{describe(row.original).name || '—'}</span> },
      { id: 'protocol', header: t('coreEditor.field.protocol'), cell: ({ row }) =>
        <ProtocolBadges values={describe(row.original).protocols} /> },
    ]
    if (direction === 'inbound') columns.push(
      { id: 'address', header: t('coreEditor.blaze.inboundAddress'), cell: ({ row }) =>
        <span dir="ltr" className="break-all font-mono text-xs">{describe(row.original).address || '—'}</span> },
      { id: 'detail', header: t('coreEditor.blaze.inboundSettings'), cell: ({ row }) =>
        <span className="break-words text-xs text-muted-foreground">{describe(row.original).detail || '—'}</span> },
    )
    else columns.push({ id: 'used', header: t('coreEditor.blaze.outboundUsed'), cell: ({ row }) => describe(row.original).usage ?? '—' })
    return columns
  }, [describe, direction, t])
}

export function EndpointTable<Row>({ direction, protocols, describe, toolbarActions, ...table }: Props<Row>) {
  const { t } = useTranslation()
  const columns = useEndpointColumns(direction, describe)
  const controls = protocols?.length ? <div className="flex items-center gap-2">
    {toolbarActions}
    <AddEndpoint label={t(`coreEditor.blaze.${direction}Add`)} protocols={protocols} />
  </div> : toolbarActions
  return <CoreEditorDataTable {...table} columns={columns} toolbarActions={controls}
    getSearchableText={row => endpointSearchText(describe(row))}
    emptyLabel={t(`coreEditor.blaze.${direction}Empty`)}
    searchPlaceholder={t(`coreEditor.blaze.${direction}Search`)} />
}
