import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { archiveComparison, type ArchiveAmount, type ArchiveComparison, type ArchiveHistory } from '@/entities/usage-analytics'
import { formatBytes } from '@/shared/lib/formatByte'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'

type VisibleNode = { id: number; name: string }

function MeasuredAmount({ amount, intervals }: { amount: ArchiveAmount | null; intervals: number }) {
  const { t } = useTranslation()
  if (!amount) return <span aria-label={t('trafficHistory.archiveUnknown')}>—</span>
  return <>
    {formatBytes(amount.bytes, 2)}
    {amount.intervals < intervals && <span className="ms-1 text-xs text-muted-foreground">
      {t('trafficHistory.archivePartialValue', { measured: amount.intervals, total: intervals })}
    </span>}
  </>
}

function ComparisonRow({ row, directional }: { row: ArchiveComparison; directional: boolean }) {
  return <TableRow>
    <th scope="row" className="p-2 text-start font-medium">{row.name || '#' + row.id}</th>
    <TableCell className="tabular-nums">{row.intervals || '—'}</TableCell>
    <TableCell className="tabular-nums"><MeasuredAmount amount={row.total} intervals={row.intervals} /></TableCell>
    {directional && <>
      <TableCell className="tabular-nums"><MeasuredAmount amount={row.upload} intervals={row.intervals} /></TableCell>
      <TableCell className="tabular-nums"><MeasuredAmount amount={row.download} intervals={row.intervals} /></TableCell>
    </>}
  </TableRow>
}

export function ArchiveNodeComparison({ history, selectedNodes }: { history: ArchiveHistory; selectedNodes: VisibleNode[] }) {
  const { t } = useTranslation()
  const rows = useMemo(() => archiveComparison(history.rows, selectedNodes), [history.rows, selectedNodes])
  if (!rows.length) return null
  return <section className="space-y-2 border-t pt-3" aria-label={t('trafficHistory.archiveComparison')}>
    <h3 className="text-sm font-semibold">{t('trafficHistory.archiveComparison')}</h3>
    <p className="text-xs text-muted-foreground">{t('trafficHistory.archiveCoverageNote')}</p>
    <Table>
      <TableHeader><TableRow>
        <TableHead>{t('trafficHistory.archiveNode')}</TableHead>
        <TableHead>{t('trafficHistory.archiveIntervals')}</TableHead>
        <TableHead>{t('trafficHistory.archiveTotal')}</TableHead>
        {history.direction_available && <>
          <TableHead>{t('trafficHistory.archiveUpload')}</TableHead>
          <TableHead>{t('trafficHistory.archiveDownload')}</TableHead>
        </>}
      </TableRow></TableHeader>
      <TableBody>{rows.map(row => <ComparisonRow key={row.id} row={row} directional={history.direction_available} />)}</TableBody>
    </Table>
  </section>
}
