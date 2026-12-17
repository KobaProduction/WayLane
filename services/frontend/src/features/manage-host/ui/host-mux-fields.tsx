import type { HostFormValues } from '@/entities/host'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { Cable } from 'lucide-react'
import type { FieldPathByValue, UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'

type HostForm = UseFormReturn<HostFormValues>
type MuxName = 'xray' | 'sing_box' | 'clash'
type ProxyMux = Exclude<MuxName, 'xray'>
type MuxToggleName = Extract<FieldPathByValue<HostFormValues, boolean | null | undefined>, `mux_settings.${string}`>
type MuxNumberName = Extract<FieldPathByValue<HostFormValues, number | null | undefined>, `mux_settings.${string}`>
const engines = ['xray', 'sing_box', 'clash'] as const
const enableFields = {
  xray: 'mux_settings.xray.enabled',
  sing_box: 'mux_settings.sing_box.enable',
  clash: 'mux_settings.clash.enable',
} as const satisfies Record<MuxName, MuxToggleName>
const grid = 'grid grid-cols-1 gap-4 md:grid-cols-2'

interface MuxToggleProps {
  form: HostForm
  name: MuxToggleName
  label: string
  onSwitch?: (checked: boolean) => void
}

function MuxToggle({ form, name, label, onSwitch }: MuxToggleProps) {
  const { t } = useTranslation()
  return <FormField control={form.control} name={name} render={({ field }) => (
    <FormItem className="flex cursor-pointer flex-row items-center justify-between space-y-0 rounded-lg border p-4" onClick={() => field.onChange(!field.value)}>
      <div className="space-y-0.5">
        <FormLabel className="text-base">{t(label)}</FormLabel>
      </div>
      <FormControl>
        <div onClick={e => e.stopPropagation()}>
          <Switch checked={field.value ?? false} onCheckedChange={checked => {
            field.onChange(checked)
            onSwitch?.(checked)
          }} />
        </div>
      </FormControl>
    </FormItem>
  )} />
}

function EnableMux({ form, engine }: { form: HostForm; engine: MuxName }) {
  function disableOtherEngines(checked: boolean) {
    if (!checked) return
    for (const other of engines) {
      if (other !== engine) form.setValue(enableFields[other], false)
    }
  }
  return <MuxToggle form={form} name={enableFields[engine]} label="hostsDialog.enableMux" onSwitch={disableOtherEngines} />
}

interface MuxNumberProps { form: HostForm; name: MuxNumberName; label: string; empty: null | 0 }

function MuxNumber({ form, name, label, empty }: MuxNumberProps) {
  const { t } = useTranslation()
  return <FormField control={form.control} name={name} render={({ field }) => (
    <FormItem>
      <FormLabel>{t(label)}</FormLabel>
      <FormControl>
        <Input type="number" {...field}
          value={empty === 0 ? field.value || '' : field.value ?? ''}
          onChange={event => field.onChange(event.target.value ? parseInt(event.target.value) : empty)} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )} />
}

function XudpProxyChoice({ form }: { form: HostForm }) {
  const { t } = useTranslation()
  const name = 'mux_settings.xray.xudp_proxy_443'
  return <FormField control={form.control} name={name} render={() => (
    <FormItem>
      <FormLabel>{t('hostsDialog.xudpProxy443')}</FormLabel>
      <Select value={form.watch(name) ?? 'reject'} onValueChange={value => form.setValue(name, value)}>
        <SelectTrigger><SelectValue placeholder={t('host.xudp_proxy_443')} /></SelectTrigger>
        <SelectContent>
          <SelectItem value="reject">{t('host.reject')}</SelectItem>
          <SelectItem value="allow">{t('host.allow')}</SelectItem>
          <SelectItem value="skip">{t('host.skip')}</SelectItem>
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )} />
}

function XrayMuxTab({ form }: { form: HostForm }) {
  const dir = useDirDetection()
  return <TabsContent dir={dir} value="xray">
    <div className="space-y-4">
      <EnableMux form={form} engine="xray" />
      {form.watch('mux_settings.xray.enabled') === true && <div className={grid}>
        <MuxNumber form={form} name="mux_settings.xray.concurrency" label="hostsDialog.concurrency" empty={null} />
        <MuxNumber form={form} name="mux_settings.xray.xudp_concurrency" label="hostsDialog.xudpConcurrency" empty={null} />
        <XudpProxyChoice form={form} />
      </div>}
    </div>
  </TabsContent>
}

interface ProxyMuxProps { form: HostForm; engine: ProxyMux }

function MuxProtocolSelect({ form, engine }: ProxyMuxProps) {
  const { t } = useTranslation()
  return <FormField control={form.control} name={`mux_settings.${engine}.protocol`} render={({ field }) => (
    <FormItem>
      <FormLabel>{t('hostsDialog.protocol')}</FormLabel>
      <Select value={field.value ?? 'smux'} onValueChange={value => field.onChange(value === 'null' ? undefined : value)}>
        <FormControl><SelectTrigger><SelectValue placeholder={t('hostsDialog.selectProtocol')} /></SelectTrigger></FormControl>
        <SelectContent>
          <SelectItem value="smux">smux</SelectItem>
          <SelectItem value="yamux">yamux</SelectItem>
          <SelectItem value="h2mux">h2mux</SelectItem>
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )} />
}

function StreamLimits({ form, engine }: ProxyMuxProps) {
  const empty = engine === 'sing_box' ? 0 : null
  return <div className={grid}>
    <MuxNumber form={form} name={`mux_settings.${engine}.max_connections`} label="hostsDialog.maxConnections" empty={empty} />
    <MuxNumber form={form} name={`mux_settings.${engine}.min_streams`} label="hostsDialog.minStreams" empty={empty} />
    <MuxNumber form={form} name={`mux_settings.${engine}.max_streams`} label="hostsDialog.maxStreams" empty={empty} />
  </div>
}

function BrutalMuxOptions({ form, engine }: ProxyMuxProps) {
  const { t } = useTranslation()
  const empty = engine === 'sing_box' ? 0 : null
  return <div className="space-y-4">
    <h4 className="text-sm font-medium">{t('hostsDialog.brutal.title')}</h4>
    <MuxToggle form={form} name={`mux_settings.${engine}.brutal.enable`} label="hostsDialog.brutal.enable" />
    {form.watch(`mux_settings.${engine}.brutal.enable` as const) === true && <div className={grid}>
      <MuxNumber form={form} name={`mux_settings.${engine}.brutal.up_mbps`} label="hostsDialog.brutal.upMbps" empty={empty} />
      <MuxNumber form={form} name={`mux_settings.${engine}.brutal.down_mbps`} label="hostsDialog.brutal.downMbps" empty={empty} />
    </div>}
  </div>
}

function ProxyMuxTab({ form, engine }: ProxyMuxProps) {
  const dir = useDirDetection()
  return <TabsContent dir={dir} value={engine}>
    <div className="space-y-4">
      <EnableMux form={form} engine={engine} />
      {form.watch(enableFields[engine]) === true && <>
        <MuxProtocolSelect form={form} engine={engine} />
        <StreamLimits form={form} engine={engine} />
        <BrutalMuxOptions form={form} engine={engine} />
        <MuxToggle form={form} name={`mux_settings.${engine}.padding`} label="hostsDialog.padding" />
        {engine === 'clash' && <>
          <MuxToggle form={form} name="mux_settings.clash.statistic" label="hostsDialog.statistic" />
          <MuxToggle form={form} name="mux_settings.clash.only_tcp" label="hostsDialog.onlyTcp" />
        </>}
      </>}
    </div>
  </TabsContent>
}

export function HostMuxFields({ form }: { form: HostForm }) {
  const { t } = useTranslation()
  return (
    <AccordionItem className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline" value="mux">
      <AccordionTrigger>
        <div className="flex items-center gap-2">
          <Cable className="h-4 w-4" />
          <span>{t('hostsDialog.muxSettings')}</span>
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-2">
        <div className="space-y-4">
          <Tabs defaultValue="xray" className="w-full">
            <TabsList className="mb-4 grid grid-cols-3">
              <TabsTrigger value="xray">Xray</TabsTrigger>
              <TabsTrigger value="sing_box">Sing-box</TabsTrigger>
              <TabsTrigger value="clash">Clash</TabsTrigger>
            </TabsList>
            <XrayMuxTab form={form} />
            <ProxyMuxTab form={form} engine="sing_box" />
            <ProxyMuxTab form={form} engine="clash" />
          </Tabs>
        </div>
      </AccordionContent>
    </AccordionItem>
  )
}
