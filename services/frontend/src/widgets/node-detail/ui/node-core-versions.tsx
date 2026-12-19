import { useTranslation } from 'react-i18next'
import { useServerAssignments, type NodeRegistration, type StandaloneCoreId } from '@/entities/node'
import { RuntimeActions } from '@/features/manage-server-runtime'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import type { BlazeArchiveTarget } from '../model/use-blaze-archive-replacement'
import { XrayVersionSelection } from './xray-version-selection'

type Props = { node: NodeRegistration; engine: StandaloneCoreId; canManage: boolean; unresolved: BlazeArchiveTarget['unresolved'] }

export function NodeCoreVersions({ node, engine, canManage, unresolved }: Props) {
  const { t } = useTranslation()
  const assignments = useServerAssignments(true)
  const row = assignments.data?.get(node.node_uuid)?.find(item => item.engine === engine)
  return <section aria-label={t('nodeCoreVersions.title')}>
    <Card>
      <CardHeader className="p-4 pb-3 sm:p-5 sm:pb-4">
        <h2 className="text-base font-semibold">{t('nodeCoreVersions.title')}</h2>
      </CardHeader>
      <CardContent className="max-w-2xl space-y-4 px-4 pb-4 sm:px-5 sm:pb-5">
        {engine === 'xray' ? <XrayVersionSelection node={node} canManage={canManage} configurationHref="?tab=xray" />
          : <>
            <p className="font-medium">BlazeCore {row?.core_version ?? '—'}</p>
            <p className="text-sm text-muted-foreground">{t('serverInfo.changeHint')}</p>
            {canManage && !unresolved && <div className="flex gap-2"><RuntimeActions row={row} node={node} /></div>}
          </>}
      </CardContent>
    </Card>
  </section>
}
