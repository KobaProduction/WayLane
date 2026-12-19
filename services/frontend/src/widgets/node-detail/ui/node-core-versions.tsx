import { useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import type { NodeRegistration } from '@/entities/node'
import { CoreVersionSelect, type CoreEngine } from '@/features/manage-core-versions'
import { SelectItem } from '@/shared/ui/select'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { useBlazeVersionTarget } from '../model/use-blaze-version-target'
import type { BlazeArchiveTarget } from '../model/use-blaze-archive-replacement'
import { BlazeArchiveReplacement } from './blaze-archive-replacement'
import { XrayVersionSelection } from './xray-version-selection'

type Props = { node: NodeRegistration; canManage: boolean; unresolved: BlazeArchiveTarget['unresolved'] }
type BlazeVersionProps = Props & { configurationHref?: string }

function BlazeVersionSelection({ node, canManage, unresolved, configurationHref }: BlazeVersionProps) {
  const state = useBlazeVersionTarget(node, canManage, unresolved)
  return <BlazeArchiveReplacement state={state} configurationHref={configurationHref} />
}

function configurationRoute(engine: CoreEngine, parameters: URLSearchParams) {
  const next = new URLSearchParams({ tab: engine })
  const status = parameters.get('returnStatus')
  if (status) next.set('returnStatus', status)
  return '?' + next.toString()
}

export function NodeCoreVersions(props: Props) {
  const { t } = useTranslation()
  const [parameters, setParameters] = useSearchParams()
  const engine = parameters.get('core') === 'blazecore' ? 'blazecore' : 'xray'
  const select = (value: string) => setParameters(current => {
    const next = new URLSearchParams(current)
    next.set('core', value === 'blazecore' ? 'blazecore' : 'xray')
    return next
  })
  const href = configurationRoute(engine, parameters)
  return <section aria-label={t('nodeCoreVersions.title')}>
    <Card>
      <CardHeader className="p-4 pb-3 sm:p-5 sm:pb-4">
        <h2 className="text-base font-semibold">{t('nodeCoreVersions.title')}</h2>
      </CardHeader>
      <CardContent className="max-w-2xl space-y-4 px-4 pb-4 sm:px-5 sm:pb-5">
        <CoreVersionSelect label={t('nodeCoreVersions.engine')} value={engine} onChange={select}>
          <SelectItem value="xray">Xray</SelectItem><SelectItem value="blazecore">BlazeCore</SelectItem>
        </CoreVersionSelect>
        {engine === 'xray'
          ? <XrayVersionSelection node={props.node} canManage={props.canManage} configurationHref={href} />
          : <BlazeVersionSelection {...props} configurationHref={href} />}
      </CardContent>
    </Card>
  </section>
}
