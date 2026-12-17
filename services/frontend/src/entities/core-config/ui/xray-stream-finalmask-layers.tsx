import { useFieldArray, type UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { FormField, FormItem, FormControl } from '@/shared/ui/form'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Plus, Trash2 } from 'lucide-react'
import { JsonArrayField } from './xray-stream-finalmask-fields'
import { FragmentSettingsForm, SudokuSettingsForm, XmcSettingsForm } from './xray-stream-finalmask-packet-masks'
import { isUdpPasswordMask, UdpMaskSettings } from './xray-stream-finalmask-udp-settings'

type MaskProtocol = 'tcp' | 'udp'
type Translate = ReturnType<typeof useTranslation>['t']
type MaskSettings = Record<string, unknown>
type MaskForm = UseFormReturn<any>
type MaskContext = { form: MaskForm; t: Translate }

const tcpLayerTypes = ['fragment', 'sudoku', 'header-custom', 'xmc']
const udpLayerTypes = ['mkcp-legacy', 'realm', 'udphop', 'xdns', 'xicmp', 'salamander', 'noise', 'sudoku', 'header-custom']
const legacyUdpLayerTypes = [
  'header-dns', 'header-dtls', 'header-srtp', 'header-utp', 'header-wechat', 'header-wireguard', 'mkcp-original', 'mkcp-aes128gcm',
]

function fragmentDefaults() {
  return { packets: 'tlshello', lengths: [], delays: [], maxSplit: '' }
}

function sudokuDefaults() {
  return { password: '', ascii: '', customTable: '', customTables: [], paddingMin: undefined, paddingMax: undefined }
}

function mkcpLegacyDefaults() {
  return { header: 'wechat', value: '' }
}

const tcpDefaults = new Map<string, () => MaskSettings>([
  ['fragment', fragmentDefaults],
  ['sudoku', sudokuDefaults],
  ['header-custom', () => ({ clients: [], servers: [], errors: [] })],
  ['xmc', () => ({ hostname: '', usernames: [], password: '' })],
])

const udpDefaults = new Map<string, () => MaskSettings>([
  ['mkcp-legacy', mkcpLegacyDefaults],
  ['realm', () => ({ url: '', stunServers: [], tlsConfig: undefined })],
  ['udphop', () => ({ mode: 'intervalRemote', interval: '30', remoteIPs: [], remotePorts: '' })],
  ['xdns', () => ({ domains: [], resolvers: [] })],
  ['xicmp', () => ({ dgram: false, ips: [] })],
  ['header-dns', () => ({ domain: '' })],
  ['salamander', () => ({ password: '', packetSize: '' })],
  ['noise', () => ({ reset: undefined, noise: [] })],
  ['sudoku', sudokuDefaults],
  ['header-custom', () => ({ client: [], server: [] })],
])

function udpMaskDefaults(type: string): MaskSettings | undefined {
  if (isUdpPasswordMask(type)) return { password: '' }
  return udpDefaults.get(type)?.()
}

function updateMaskType(form: MaskForm, protocol: MaskProtocol, path: string, type: string) {
  form.setValue(path + '.type', type)
  const settings = protocol === 'tcp' ? tcpDefaults.get(type)?.() : udpMaskDefaults(type)
  if (settings) form.setValue(path + '.settings', settings)
}

type LayerTypeControl = MaskContext & { protocol: MaskProtocol; path: string; allowClientOnlyMasks?: boolean }
type LayerTypeOptions = Pick<LayerTypeControl, 'protocol' | 'allowClientOnlyMasks' | 't'> & { selected?: string }

export function visibleUdpMaskTypes(selected: string | undefined, allowClientOnlyMasks?: boolean): string[] {
  return udpLayerTypes.filter(type => type !== 'udphop' || allowClientOnlyMasks || selected === 'udphop')
}

function MaskLayerTypeOptions({ protocol, allowClientOnlyMasks, t, selected }: LayerTypeOptions) {
  if (protocol === 'tcp') {
    return <>{tcpLayerTypes.map(type => <SelectItem key={type} value={type}>{type}</SelectItem>)}</>
  }

  return (
    <>
      {visibleUdpMaskTypes(selected, allowClientOnlyMasks).map(type => <SelectItem key={type} value={type}>{type}</SelectItem>)}
      {legacyUdpLayerTypes.map(type => <SelectItem key={type} value={type}>{t('hostsDialog.finalmask.legacyType', { type })}</SelectItem>)}
    </>
  )
}

function MaskLayerTypeField(props: LayerTypeControl) {
  const { form, protocol, path, t } = props
  return (
    <FormField
      control={form.control}
      name={path + '.type'}
      render={({ field }) => (
        <FormItem className={protocol === 'tcp' ? 'w-48' : 'w-56'}>
          <Select onValueChange={value => updateMaskType(form, protocol, path, value)} value={field.value || ''}>
            <FormControl>
              <SelectTrigger className="h-8">
                <SelectValue placeholder={t('hostsDialog.finalmask.selectType')} />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              <MaskLayerTypeOptions protocol={protocol} allowClientOnlyMasks={props.allowClientOnlyMasks} t={t} selected={field.value} />
            </SelectContent>
          </Select>
        </FormItem>
      )}
    />
  )
}

function MaskLayerCardHeader(props: LayerTypeControl & { index: number; onRemove: () => void }) {
  const { index, onRemove } = props
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex flex-1 items-center gap-2">
        <span className="text-muted-foreground w-6 text-xs font-semibold">#{index + 1}</span>
        <MaskLayerTypeField {...props} />
      </div>
      <Button type="button" variant="ghost" size="icon" className="text-destructive hover:bg-destructive/10 h-8 w-8" onClick={onRemove}>
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  )
}

type TcpMaskSettingsProps = MaskContext & { type: string; prefix: string }

function CustomTcpHeaderSettings({ form, prefix, t }: Omit<TcpMaskSettingsProps, 'type'>) {
  return (
    <div className="bg-background space-y-4 rounded-md border p-3">
      <JsonArrayField form={form} name={prefix + '.clients'} label={t('hostsDialog.finalmask.clientsJson')} />
      <JsonArrayField form={form} name={prefix + '.servers'} label={t('hostsDialog.finalmask.serversJson')} />
      <JsonArrayField form={form} name={prefix + '.errors'} label={t('hostsDialog.finalmask.errorsJson')} />
    </div>
  )
}

function TcpMaskSettings({ form, type, prefix, t }: TcpMaskSettingsProps) {
  switch (type) {
    case 'fragment': return <FragmentSettingsForm form={form} prefix={prefix} />
    case 'sudoku': return <SudokuSettingsForm form={form} prefix={prefix} />
    case 'header-custom': return <CustomTcpHeaderSettings form={form} prefix={prefix} t={t} />
    case 'xmc': return <XmcSettingsForm form={form} prefix={prefix} />
    default: return null
  }
}

function MaskLayerCard(props: Omit<LayerTypeControl, 'path'> & { index: number; onRemove: () => void }) {
  const { form, protocol, index, t } = props
  const path = protocol + '.' + index
  const type = form.watch(path + '.type')
  const prefix = path + '.settings'
  return (
    <div className="bg-muted/5 relative space-y-4 rounded-lg border p-4">
      <MaskLayerCardHeader {...props} path={path} />
      {protocol === 'tcp' ? <TcpMaskSettings {...{ form, type, prefix, t }} /> : <UdpMaskSettings {...{ form, type, prefix, t }} />}
    </div>
  )
}

function MaskLayersForm({ form, protocol, allowClientOnlyMasks }: Omit<LayerTypeControl, 'path' | 't'>) {
  const { t } = useTranslation()
  const { fields, append, remove } = useFieldArray({ control: form.control, name: protocol })
  const tcp = protocol === 'tcp'
  const title = tcp ? t('hostsDialog.finalmask.tcpLayers', { defaultValue: 'TCP Layers' }) : t('hostsDialog.finalmask.udpLayers', { defaultValue: 'UDP Layers' })
  const addLabel = tcp ? t('hostsDialog.finalmask.addTcpLayer', { defaultValue: 'Add TCP Layer' }) : t('hostsDialog.finalmask.addUdpLayer', { defaultValue: 'Add UDP Layer' })
  const handleAddLayer = () => {
    append(tcp ? { type: 'fragment', settings: fragmentDefaults() } : { type: 'mkcp-legacy', settings: mkcpLegacyDefaults() })
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h4 className="text-muted-foreground text-xs font-semibold">{title}</h4>
        <Button type="button" variant="outline" size="sm" onClick={handleAddLayer}>
          <Plus className="mr-1 h-3.5 w-3.5" />
          {addLabel}
        </Button>
      </div>

      <div className="space-y-4">
        {fields.map((field, index) => (
          <MaskLayerCard key={field.id} {...{ form, protocol, index, t, allowClientOnlyMasks }} onRemove={() => remove(index)} />
        ))}

        {fields.length === 0 && (
          <div className="text-muted-foreground bg-muted/10 rounded-lg border border-dashed py-8 text-center text-xs">
            {tcp ? t('hostsDialog.finalmask.noTcpLayers', { defaultValue: 'No TCP layers configured' }) : t('hostsDialog.finalmask.noUdpLayers', { defaultValue: 'No UDP layers configured' })}
          </div>
        )}
      </div>
    </div>
  )
}

export function TcpLayersForm({ form }: { form: MaskForm }) {
  return <MaskLayersForm form={form} protocol="tcp" />
}

export function UdpLayersForm({ form, allowClientOnlyMasks }: { form: MaskForm; allowClientOnlyMasks: boolean }) {
  return <MaskLayersForm form={form} protocol="udp" allowClientOnlyMasks={allowClientOnlyMasks} />
}
