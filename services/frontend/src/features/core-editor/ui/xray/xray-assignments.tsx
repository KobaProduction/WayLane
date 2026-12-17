import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Button } from '@/shared/ui/button'
import { readXrayAssignments } from '../../api/xray-assignments'

/** These are runtime observations, not proof that the saved draft was deployed. */
export function XrayAssignments({ coreId }: { coreId: number }) {
  const { t } = useTranslation()
  const query = useQuery({ queryKey: ['xray-editor-assignments', coreId],
    queryFn: ({ signal }) => readXrayAssignments(coreId, signal), retry: false })

  return <section className="space-y-3" aria-label={t('coreEditor.blaze.assignments')}>
    <Button size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{t('coreEditor.blaze.pageAssignedReload')}</Button>
    {query.isFetching && <p role="status">{t('coreEditor.blaze.pageAssignedLoading')}</p>}
    {query.isError && <p role="alert">{t('coreEditor.blaze.pageAssignedError')}</p>}
    {query.isSuccess && query.data.assignments.length === 0 && <p className="rounded-md border p-4 text-sm">{t('coreEditor.blaze.pageAssignedEmpty')}</p>}
    {query.data?.assignments.map(row => <div data-core-assignment-target={row.node_uuid} key={row.node_uuid} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm">
      <Link to={'/nodes/registry/' + row.node_uuid} className="break-all font-medium text-primary">{row.display_name}</Link>
      <span>{row.runtime_status} · {row.applied_generation}/{row.generation}</span>
    </div>)}
  </section>
}
