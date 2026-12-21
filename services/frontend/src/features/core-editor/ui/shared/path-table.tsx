import type { ColumnDef } from '@tanstack/react-table'
import { useTranslation } from 'react-i18next'
import { useMemo } from 'react'
import { CoreEditorDataTable, type CoreEditorDataTableProps } from './core-editor-data-table'

type PathSummary = {
  name: string
  members: readonly string[]
  strategy?: string
  fallback?: string
  probe?: string
  usedBy?: readonly string[]
  detail?: string
}

type Props<Row> = Omit<CoreEditorDataTableProps<Row>, 'columns' | 'getSearchableText'> & {
  section: 'chains' | 'balancers'
  describe: (row: Row) => PathSummary
}

function pathSearch({ name, members, strategy, fallback, probe, usedBy, detail }: PathSummary) {
  return [name, ...members, strategy, fallback, probe, ...usedBy ?? [], detail].filter(Boolean).join(' ')
}

function PathName({ path }: { path: PathSummary }) {
  const { t } = useTranslation()
  return <div className="min-w-0 break-all">
    <strong>{path.name}</strong>
    {!!path.usedBy?.length && <div className="text-xs text-muted-foreground">
      {t('coreEditor.blaze.usedBy')} {path.usedBy.join(', ')}
    </div>}
  </div>
}

function PathDetails({ path }: { path: PathSummary }) {
  const { t } = useTranslation()
  return <div className="break-all text-xs">
    {path.strategy || '—'}
    {path.fallback && <div>{t('coreEditor.balancer.fallback')} · {path.fallback}</div>}
    {path.probe && <div>{t('coreEditor.blaze.path_probes')} · {path.probe}</div>}
  </div>
}

function usePathColumns<Row>(section: Props<Row>['section'], describe: Props<Row>['describe']) {
  const { t } = useTranslation()
  return useMemo(() => {
    const chain = section === 'chains'
    const columns: ColumnDef<Row, unknown>[] = [
      { id: 'name', header: t('coreEditor.blaze.outboundName'), cell: ({ row }) => <PathName path={describe(row.original)} /> },
      { id: 'members', header: t('coreEditor.section.outbounds'), cell: ({ row }) => {
        const { members, detail } = describe(row.original)
        return <div dir="ltr" className="break-words text-xs">
          {members.join(chain ? ' → ' : ' · ') || '—'}
          {detail && <div className="text-muted-foreground">{detail}</div>}
        </div>
      } },
    ]
    if (!chain) columns.push({ id: 'strategy', header: t('coreEditor.blaze.path_strategy'),
      cell: ({ row }) => <PathDetails path={describe(row.original)} /> })
    return columns
  }, [describe, section, t])
}

export function PathTable<Row>({ section, describe, ...table }: Props<Row>) {
  const columns = usePathColumns(section, describe)
  return <CoreEditorDataTable {...table} columns={columns} getSearchableText={row => pathSearch(describe(row))} />
}
