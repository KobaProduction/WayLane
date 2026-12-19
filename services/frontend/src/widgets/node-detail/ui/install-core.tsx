import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Download } from 'lucide-react'
import { NODE_CORES, type NodeRegistration, type ServerAssignment, type StandaloneCoreId } from '@/entities/node'
import { useInstallImages } from '../model/use-install-images'
import { RuntimeConfirmation, useRuntimeCommand } from '@/features/manage-server-runtime'
import { Button } from '@/shared/ui/button'
import { Card, CardContent } from '@/shared/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { preferredEngine, supportsSelection } from '../model/server-selection'

type Props = { node: NodeRegistration; rows: ServerAssignment[]; canManage: boolean }
type VersionProps = Props & { engine: StandaloneCoreId; setEngine: (value: StandaloneCoreId) => void }

function ReleasePicker({ node, engine, rows, canManage, setEngine }: VersionProps) {
  const { t } = useTranslation()
  const catalog = useInstallImages(node.node_uuid, engine)
  const command = useRuntimeCommand()
  const [id, setId] = useState('')
  const [confirm, setConfirm] = useState(false)
  const generation = rows.find(row => row.engine === engine)?.generation ?? 0
  const images = catalog.data ?? []
  const available = images.filter(row => !row.blocked)
  const release = available.find(row => row.id === id) ?? available.find(row => row.channel === 'stable') ?? available[0]
  const locked = !canManage || command.isPending || !node.capabilities.includes('core.runtime.v1')
  const install = () => {
    if (!release || locked) return
    command.mutate({ uuid: node.node_uuid, operation: 'install', target: { engine, expected_generation: generation },
      choice: release.choice })
  }
  const title = NODE_CORES.find(core => core.id === engine)?.name
  return <Card><CardContent className="space-y-3 p-4">
    <div className="flex flex-wrap items-end gap-3">
      <div className="min-w-36 flex-1 space-y-1.5">
        <label htmlFor="server-engine" className="text-sm font-medium">{t('nodes.workspace.core')}</label>
        <Select disabled={locked} value={engine} onValueChange={value => setEngine(value as StandaloneCoreId)}>
          <SelectTrigger id="server-engine" className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>{NODE_CORES.map(core => <SelectItem key={core.id} value={core.id}
            disabled={!supportsSelection(node, core.id)}>{core.name}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <div className="min-w-48 flex-[2] space-y-1.5">
        <label htmlFor="server-version" className="text-sm font-medium">{t('runtime.version')}</label>
        <Select disabled={locked || !images.length} value={release?.id ?? ''} onValueChange={setId}>
          <SelectTrigger id="server-version" className="w-full"><SelectValue placeholder={t(catalog.isPending ? 'nodes.workspace.loading' : 'runtime.unavailable')} /></SelectTrigger>
          <SelectContent>{images.map(item => <SelectItem key={item.id} value={item.id} disabled={item.blocked}>
            {item.tag} · {t('serverInfo.' + item.channel)}{item.blocked && ' · ' + t('serverInfo.unavailable')}
          </SelectItem>)}</SelectContent>
        </Select>
      </div>
      <Button disabled={locked || !release || !supportsSelection(node, engine)} onClick={() => setConfirm(true)}>
        <Download className="size-4" />{t(command.isPending ? 'serverCore.waiting' : 'runtime.install')}
      </Button>
    </div>
    <p className="text-sm text-muted-foreground">{t(node.capabilities.includes('core.runtime.v1') ? 'runtime.first' : 'runtime.updateNode')}</p>
    {!release && images.length > 0 && <p className="text-sm text-amber-600">{t(engine === 'blazecore' ? 'serverInfo.registry' : 'serverInfo.unverified')}</p>}
    {!catalog.isPending && !release && <Button variant="outline" onClick={() => void catalog.refetch()}>{t('nodes.workspace.refresh')}</Button>}
    {confirm && <RuntimeConfirmation action="install" disabled={locked || !release} cancel={() => setConfirm(false)} submit={install}
      name={node.display_name + ' · ' + title + ' ' + release?.tag} />}
  </CardContent></Card>
}

export function InstallCore(props: Props) {
  const [engine, setEngine] = useState(() => preferredEngine(props.node, props.rows))
  return <ReleasePicker key={engine} {...props} engine={engine} setEngine={setEngine} />
}
