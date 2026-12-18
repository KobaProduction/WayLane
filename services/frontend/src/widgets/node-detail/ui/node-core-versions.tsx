import { useId } from 'react'
import { useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import type { NodeRegistration } from '@/entities/node'
import type { CoreEngine } from '@/features/manage-core-versions'
import { useBlazeVersionTarget } from '../model/use-blaze-version-target'
import type { BlazeArchiveTarget } from '../model/use-blaze-archive-replacement'
import { BlazeArchiveReplacement } from './blaze-archive-replacement'
import { XrayVersionSelection } from './xray-version-selection'

type Props = { node: NodeRegistration; canManage: boolean; unresolved: BlazeArchiveTarget['unresolved'] }

function BlazeVersionSelection({ node, canManage, unresolved }: Props) {
  const state = useBlazeVersionTarget(node, canManage, unresolved)
  return <BlazeArchiveReplacement state={state} />
}

function NodeCoreTypePicker({ engine, select }: { engine: CoreEngine; select: (engine: CoreEngine) => void }) {
  const { t } = useTranslation()
  const field = useId()
  return <div className="max-w-md space-y-1">
    <label htmlFor={field} className="block text-sm">{t('nodeCoreVersions.engine')}</label>
    <select id={field} value={engine} className="border-input bg-background min-h-10 w-full rounded-md border px-3 text-sm"
      onChange={event => select(event.target.value === 'blazecore' ? 'blazecore' : 'xray')}>
      <option value="xray">Xray</option>
      <option value="blazecore">BlazeCore</option>
    </select>
  </div>
}

export function NodeCoreVersions(props: Props) {
  const { t } = useTranslation()
  const [parameters, setParameters] = useSearchParams()
  const engine = parameters.get('core') === 'blazecore' ? 'blazecore' : 'xray'
  const select = (value: CoreEngine) => setParameters(current => {
    const next = new URLSearchParams(current)
    next.set('core', value)
    return next
  })
  return <section className="space-y-3 rounded-md border p-3" aria-label={t('nodeCoreVersions.title')}>
    <h2 className="text-base font-semibold">{t('nodeCoreVersions.title')}</h2>
    <NodeCoreTypePicker engine={engine} select={select} />
    {engine === 'xray' ? <XrayVersionSelection node={props.node} canManage={props.canManage} /> : <BlazeVersionSelection {...props} />}
  </section>
}
