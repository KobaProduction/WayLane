import type { ColumnDef } from '@tanstack/react-table'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/shared/ui/badge'
import { CoreEditorDataTable, type CoreEditorDataTableProps } from './core-editor-data-table'

type RouteSummary = {
  source: string
  protocol?: string
  destination: string
  balancer?: string
  domain?: string
  port?: string
}

type Props<Row> = Omit<CoreEditorDataTableProps<Row>, 'columns'> & {
  describe: (row: Row) => RouteSummary
  conditions?: boolean
}

function Destination({ destination, balancer }: RouteSummary) {
  const { t } = useTranslation()
  return <div className="break-all text-sm">
    {destination || (!balancer && '—')}
    {balancer && <div>{t('coreEditor.routing.balancer')} · {balancer}</div>}
  </div>
}

export function RouteTable<Row>({ describe, conditions, ...table }: Props<Row>) {
  const { t } = useTranslation()
  const columns = useMemo(() => {
    const result: ColumnDef<Row, unknown>[] = [
      { id: 'source', header: t('coreEditor.blaze.routeInbound'), cell: ({ row }) =>
        <span className="break-all font-medium">{describe(row.original).source || '—'}</span> },
      { id: 'protocol', header: t('coreEditor.field.protocol'), cell: ({ row }) => {
        const value = describe(row.original).protocol
        return value ? <Badge variant="outline">{value}</Badge> : '—'
      } },
      { id: 'destination', header: t('coreEditor.blaze.routeEgress'), cell: ({ row }) => <Destination {...describe(row.original)} /> },
    ]
    if (conditions) result.push(
      { id: 'domain', header: t('coreEditor.routing.domain'), cell: ({ row }) =>
        <span className="line-clamp-2 max-w-56 text-xs">{describe(row.original).domain || '—'}</span> },
      { id: 'port', header: t('coreEditor.routing.port'), cell: ({ row }) => describe(row.original).port || '—' },
    )
    return result
  }, [conditions, describe, t])
  return <CoreEditorDataTable {...table} columns={columns} />
}
