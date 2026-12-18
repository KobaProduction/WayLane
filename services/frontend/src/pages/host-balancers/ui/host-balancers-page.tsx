import { useQuery } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { hasPermission, useAdmin } from '@/entities/administrator'
import { HostBalancerPanel } from '@/features/manage-host-balancer'
import { getGetHostsQueryKey, getHosts } from '@/shared/api/generated'
import { Button } from '@/shared/ui/button'
import PageHeader from '@/shared/ui/page-header'

export default function HostBalancersPage() {
  const { t } = useTranslation()
  const { admin } = useAdmin()
  const hosts = useQuery({ queryKey: getGetHostsQueryKey(), queryFn: ({ signal }) => getHosts(undefined, { signal }), retry: false })
  return <section aria-label={t('hostBalancer.title')} className="w-full space-y-3 pb-8">
    <PageHeader title="hostBalancer.title" description="hostBalancer.description" />
    <div className="space-y-4 px-4">
      <Button asChild size="sm" variant="outline"><Link to="/subscriptions/hosts"><ArrowLeft />{t('hostBalancer.back')}</Link></Button>
      {hosts.isPending && <p role="status">{t('loading')}</p>}
      {hosts.isError && <div role="alert" className="space-y-2"><p>{t('hostBalancer.hostsFailed')}</p>
        <Button type="button" size="sm" variant="outline" disabled={hosts.isFetching} onClick={() => void hosts.refetch()}>
          {t('subscriptionOperator.refresh')}
        </Button></div>}
      {hosts.isSuccess && <HostBalancerPanel hosts={hosts.data} canCreate={hasPermission(admin, 'hosts', 'create')}
        canUpdate={hasPermission(admin, 'hosts', 'update')} />}
    </div>
  </section>
}