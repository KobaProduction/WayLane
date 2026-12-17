import type { UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { Input } from '@/shared/ui/input'
import { Switch } from '@/shared/ui/switch'
import { FormField, FormItem, FormLabel, FormControl } from '@/shared/ui/form'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { FinalmaskStringArrayField, JsonObjectField, XdnsObjectArrayField } from './xray-stream-finalmask-fields'
import { SudokuSettingsForm } from './xray-stream-finalmask-packet-masks'
import { XrayNoiseSettingsList } from './xray-stream-finalmask-noise'

type Translate = ReturnType<typeof useTranslation>['t']
type SettingsProps = { form: UseFormReturn<any>; prefix: string; t: Translate }

const legacyHeaders = ['dns', 'dtls', 'srtp', 'utp', 'wechat', 'wireguard']
const UDPHOP_MODES = ['intervalRemote', 'intervalLocal', 'intervalLocal,intervalRemote', 'perConnRemote', 'perConnRemote,intervalLocal']
const udpPasswordMasks = ['header-dtls', 'header-srtp', 'header-utp', 'header-wechat', 'header-wireguard', 'mkcp-original', 'mkcp-aes128gcm']

export function isUdpPasswordMask(type: string): boolean {
  return udpPasswordMasks.includes(type)
}

function UdpHopModeOptions({ value }: { value: unknown }) {
  const unknownMode = typeof value === 'string' && value && !UDPHOP_MODES.includes(value)
  return (
    <>
      {UDPHOP_MODES.map(mode => <SelectItem key={mode} value={mode}>{mode}</SelectItem>)}
      {unknownMode && <SelectItem value={value}>{value}</SelectItem>}
    </>
  )
}

function MkcpLegacySettings({ form, prefix, t }: SettingsProps) {
  return (
    <div className="bg-background grid grid-cols-2 gap-3 rounded-md border p-3">
      <FormField
        control={form.control}
        name={`${prefix}.header`}
        render={({ field: selectField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.header')}</FormLabel>
            <Select onValueChange={selectField.onChange} value={selectField.value || 'wechat'}>
              <FormControl>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder={t('hostsDialog.finalmask.header')} />
                </SelectTrigger>
              </FormControl>
              <SelectContent side="top">
                {legacyHeaders.map(header => <SelectItem key={header} value={header}>{header}</SelectItem>)}
                <SelectItem value="">{t('hostsDialog.finalmask.headerNone')}</SelectItem>
              </SelectContent>
            </Select>
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name={`${prefix}.value`}
        render={({ field: inputField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.valueDomainPassword')}</FormLabel>
            <FormControl>
              <Input placeholder={t('hostsDialog.finalmask.valueDomainPasswordPlaceholder')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
            </FormControl>
          </FormItem>
        )}
      />
    </div>
  )
}

function RealmSettings({ form, prefix, t }: SettingsProps) {
  return (
    <div className="bg-background space-y-3 rounded-md border p-3">
      <FormField
        control={form.control}
        name={`${prefix}.url`}
        render={({ field: inputField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.realmUrl')}</FormLabel>
            <FormControl>
              <Input placeholder={t('hostsDialog.finalmask.realmUrlPlaceholder')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
            </FormControl>
          </FormItem>
        )}
      />
      <FinalmaskStringArrayField form={form} name={`${prefix}.stunServers`} label={t('hostsDialog.finalmask.stunServers')} placeholder={t('hostsDialog.finalmask.stunServersPlaceholder')} t={t} />
      <JsonObjectField form={form} name={`${prefix}.tlsConfig`} label={t('hostsDialog.finalmask.tlsConfig')} />
    </div>
  )
}

function UdpHopSettings({ form, prefix, t }: SettingsProps) {
  return (
    <div className="bg-background grid grid-cols-2 gap-3 rounded-md border p-3">
      <p className="text-muted-foreground col-span-2 text-[11px] leading-relaxed">{t('hostsDialog.finalmask.udphopLastLayerHint')}</p>
      <p className="text-muted-foreground col-span-2 text-[11px] leading-relaxed">{t('hostsDialog.finalmask.udphopVersionHint')}</p>
      <FormField
        control={form.control}
        name={`${prefix}.mode`}
        render={({ field: selectField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.udphopMode')}</FormLabel>
            <Select onValueChange={selectField.onChange} value={selectField.value || 'intervalRemote'}>
              <FormControl>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder={t('hostsDialog.finalmask.udphopMode')} />
                </SelectTrigger>
              </FormControl>
              <SelectContent side="top">
                <UdpHopModeOptions value={selectField.value} />
              </SelectContent>
            </Select>
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name={`${prefix}.interval`}
        render={({ field: inputField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.interval')}</FormLabel>
            <FormControl>
              <Input placeholder={t('hostsDialog.finalmask.intervalPlaceholder')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
            </FormControl>
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name={`${prefix}.remotePorts`}
        render={({ field: inputField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.udphopRemotePorts')}</FormLabel>
            <FormControl>
              <Input placeholder={t('hostsDialog.finalmask.portsPlaceholder')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
            </FormControl>
          </FormItem>
        )}
      />
      <FinalmaskStringArrayField form={form} name={`${prefix}.remoteIPs`} label={t('hostsDialog.finalmask.udphopRemoteIps')} placeholder={t('hostsDialog.finalmask.udphopRemoteIpsPlaceholder')} t={t} />
    </div>
  )
}

function XdnsSettings({ form, prefix, t }: SettingsProps) {
  return (
    <div className="bg-background space-y-3 rounded-md border p-3">
      <XdnsObjectArrayField form={form} name={`${prefix}.domains`} label={t('hostsDialog.finalmask.serverDomains')} hint={t('hostsDialog.finalmask.xdnsDomainsHint')} />
      <XdnsObjectArrayField form={form} name={`${prefix}.resolvers`} label={t('hostsDialog.finalmask.clientResolvers')} hint={t('hostsDialog.finalmask.xdnsResolversHint')} />
      <FormField
        control={form.control}
        name={`${prefix}.extraPoll`}
        render={({ field }) => (
          <FormItem className="w-full sm:w-40">
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.xdnsExtraPoll')}</FormLabel>
            <FormControl>
              <Input type="number" min={0} max={3} step={1} className="h-8 text-xs" {...field} value={field.value ?? ''} onChange={e => field.onChange(e.target.value === '' ? undefined : Number(e.target.value))} />
            </FormControl>
          </FormItem>
        )}
      />
    </div>
  )
}

function DnsHeaderSettings({ form, prefix, t }: SettingsProps) {
  return (
    <div className="bg-background rounded-md border p-3">
      <FormField
        control={form.control}
        name={`${prefix}.domain`}
        render={({ field: inputField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.domain')}</FormLabel>
            <FormControl>
              <Input placeholder={t('hostsDialog.finalmask.domainPlaceholder')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
            </FormControl>
          </FormItem>
        )}
      />
    </div>
  )
}

function PasswordMaskSettings({ form, prefix, t }: SettingsProps) {
  return (
    <div className="bg-background rounded-md border p-3">
      <FormField
        control={form.control}
        name={`${prefix}.password`}
        render={({ field: inputField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.password')}</FormLabel>
            <FormControl>
              <Input placeholder={t('hostsDialog.finalmask.password')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
            </FormControl>
          </FormItem>
        )}
      />
    </div>
  )
}

function SalamanderSettings({ form, prefix, t }: SettingsProps) {
  return (
    <div className="bg-background grid grid-cols-2 gap-3 rounded-md border p-3">
      <FormField
        control={form.control}
        name={`${prefix}.password`}
        render={({ field: inputField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.password')}</FormLabel>
            <FormControl>
              <Input placeholder={t('hostsDialog.finalmask.password')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
            </FormControl>
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name={`${prefix}.packetSize`}
        render={({ field: inputField }) => (
          <FormItem>
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.packetSize')}</FormLabel>
            <FormControl>
              <Input placeholder={t('hostsDialog.finalmask.packetSizePlaceholder')} {...inputField} value={inputField.value || ''} className="h-8 text-xs" />
            </FormControl>
          </FormItem>
        )}
      />
    </div>
  )
}

function XicmpSettings({ form, prefix, t }: SettingsProps) {
  return (
    <div className="bg-background space-y-3 rounded-md border p-3">
      <p className="text-muted-foreground text-[11px]">{t('hostsDialog.finalmask.xicmpIpsHint')}</p>
      <FormField
        control={form.control}
        name={`${prefix}.dgram`}
        render={({ field: inputField }) => (
          <FormItem dir="ltr" className="flex min-h-8 items-center justify-between gap-3 rounded-md border px-3 py-1">
            <FormLabel className="min-w-0 cursor-pointer truncate text-left text-xs font-normal">{t('hostsDialog.finalmask.dgramMode')}</FormLabel>
            <FormControl>
              <Switch checked={!!inputField.value} onCheckedChange={inputField.onChange} className="scale-75" />
            </FormControl>
          </FormItem>
        )}
      />
      <FinalmaskStringArrayField form={form} name={`${prefix}.ips`} label={t('hostsDialog.finalmask.ips')} placeholder={t('hostsDialog.finalmask.ipsPlaceholder')} t={t} />
    </div>
  )
}

function NoiseMaskSettings({ form, prefix, t }: SettingsProps) {
  return (
    <div className="bg-background space-y-4 rounded-md border p-3">
      <FormField
        control={form.control}
        name={`${prefix}.reset`}
        render={({ field: inputField }) => (
          <FormItem className="w-full sm:w-56">
            <FormLabel className="text-xs">{t('hostsDialog.finalmask.reset')}</FormLabel>
            <FormControl>
              <Input
                placeholder={t('hostsDialog.finalmask.resetPlaceholder')}
                {...inputField}
                value={inputField.value ?? ''}
                onChange={e => inputField.onChange(e.target.value === '' ? undefined : e.target.value)}
                className="h-10 text-sm"
              />
            </FormControl>
          </FormItem>
        )}
      />
      <XrayNoiseSettingsList form={form} name={`${prefix}.noise`} label={t('hostsDialog.finalmask.noiseSettings')} allowExp />
    </div>
  )
}

function CustomUdpHeaderSettings({ form, prefix, t }: SettingsProps) {
  return (
    <div className="bg-background space-y-4 rounded-md border p-3">
      <XrayNoiseSettingsList form={form} name={`${prefix}.client`} label={t('hostsDialog.finalmask.clientSettings')} />
      <XrayNoiseSettingsList form={form} name={`${prefix}.server`} label={t('hostsDialog.finalmask.serverSettings')} />
    </div>
  )
}

export function UdpMaskSettings({ type, ...props }: SettingsProps & { type: string }) {
  switch (type) {
    case 'mkcp-legacy': return <MkcpLegacySettings {...props} />
    case 'realm': return <RealmSettings {...props} />
    case 'udphop': return <UdpHopSettings {...props} />
    case 'xdns': return <XdnsSettings {...props} />
    case 'xicmp': return <XicmpSettings {...props} />
    case 'header-dns': return <DnsHeaderSettings {...props} />
    case 'salamander': return <SalamanderSettings {...props} />
    case 'noise': return <NoiseMaskSettings {...props} />
    case 'sudoku': return <SudokuSettingsForm prefix={props.prefix} form={props.form} />
    case 'header-custom': return <CustomUdpHeaderSettings {...props} />
    default: return isUdpPasswordMask(type) ? <PasswordMaskSettings {...props} /> : null
  }
}
