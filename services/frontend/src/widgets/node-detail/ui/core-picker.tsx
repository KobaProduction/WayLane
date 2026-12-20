import { useTranslation } from 'react-i18next'
import { NODE_CORES, type NodeRegistration, type ServerAssignment, type StandaloneCoreId } from '@/entities/node'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { supportsSelection } from '../model/server-selection'

export type CorePickerProps = {
  node: NodeRegistration
  current?: ServerAssignment
  engine: StandaloneCoreId
  setEngine: (engine: StandaloneCoreId) => void
}

export function CorePicker({ node, current, engine, setEngine, disabled }: CorePickerProps & { disabled: boolean }) {
  const { t } = useTranslation()
  return <div className="min-w-0 space-y-1.5">
    <label htmlFor="server-engine" className="text-sm font-medium">{t('nodes.workspace.core')}</label>
    <Select disabled={disabled} value={engine} onValueChange={value => setEngine(value as StandaloneCoreId)}>
      <SelectTrigger id="server-engine" className="w-full"><SelectValue /></SelectTrigger>
      <SelectContent>{NODE_CORES.map(core => <SelectItem key={core.id} value={core.id}
        disabled={current?.engine !== core.id && !supportsSelection(node, core.id)}>
        {core.name}
      </SelectItem>)}</SelectContent>
    </Select>
  </div>
}
