import type { HostFormValues } from '@/entities/host'
import type { BaseHost } from '@/shared/api/generated'
import { getGetHostsQueryKey } from '@/shared/api/generated'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { useIsMobile } from '@/shared/lib/use-mobile'
import { queryClient } from '@/shared/lib/query-client'
import { Button } from '@/shared/ui/button'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { TabsContent } from '@/shared/ui/tabs'
import { Info, Loader2 } from 'lucide-react'
import type { Control, FieldPathByValue, UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { SessionIdTableField } from './session-id-table-field'

type HostControl = Control<HostFormValues>
type StringField = Extract<FieldPathByValue<HostFormValues, string | undefined>, `transport_settings.xhttp_settings.${string}`>
type SwitchField = Extract<FieldPathByValue<HostFormValues, boolean | undefined>, `transport_settings.xhttp_settings.${string}`>
type Options = ReadonlyArray<readonly [string, string]>
const grid = 'grid grid-cols-1 gap-4 md:grid-cols-2'
const defaultMode = '__default'

const modes = [['auto', 'Auto'], ['packet-up', 'Packet Up'], ['stream-up', 'Stream Up'], ['stream-one', 'Stream One']] as const
const paddingLocations = [['queryInHeader', 'Query In Header'], ['query', 'Query'], ['header', 'Header'], ['cookie', 'Cookie']] as const
const paddingMethods = [['repeat-x', 'Repeat-X'], ['tokenish', 'Tokenish']] as const
const uplinkLocations = [['body', 'Body'], ['header', 'Header'], ['cookie', 'Cookie']] as const
const sequenceLocations = [['path', 'Path'], ['query', 'Query'], ['header', 'Header'], ['cookie', 'Cookie']] as const

interface TextProps { control: HostControl; name: StringField; label: string }
interface SelectProps extends TextProps { options: Options }
interface ControlledChoiceProps { value: string | undefined; onChange: (value: string | undefined) => void; options: Options }
interface DownloadProps { control: HostControl; hosts: BaseHost[]; isLoadingHosts: boolean }
interface DownloadSelectProps extends Omit<DownloadProps, 'control'> { value?: number; onChange: (value: number) => void }
interface HostXhttpFieldsProps extends Omit<DownloadProps, 'control'> {
  form: UseFormReturn<HostFormValues>
  isDialogOpen: boolean
  xPaddingObfsEnabled: boolean
}

function XhttpChoice({ value, onChange, options }: ControlledChoiceProps) {
  const { t } = useTranslation()
  return (
    <Select value={value || defaultMode} onValueChange={choice => onChange(choice === defaultMode ? undefined : choice)}>
      <FormControl>
        <SelectTrigger><SelectValue /></SelectTrigger>
      </FormControl>
      <SelectContent>
        <SelectItem value={defaultMode}>{t('hostsDialog.xhttp.defaultMode', { defaultValue: 'Inbound default' })}</SelectItem>
        {options.map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

function XhttpSelect({ control, name, label, options }: SelectProps) {
  const { t } = useTranslation()
  return <FormField control={control} name={name} render={({ field }) => (
    <FormItem>
      <FormLabel>{t(label)}</FormLabel>
      <XhttpChoice value={field.value} onChange={field.onChange} options={options} />
      <FormMessage />
    </FormItem>
  )} />
}

function XhttpText({ control, name, label }: TextProps) {
  const { t } = useTranslation()
  return <FormField control={control} name={name} render={({ field }) => (
    <FormItem>
      <FormLabel>{t(label)}</FormLabel>
      <FormControl><Input {...field} /></FormControl>
      <FormMessage />
    </FormItem>
  )} />
}

function XhttpSwitch({ control, name, label }: { control: HostControl; name: SwitchField; label: string }) {
  const { t } = useTranslation()
  return <FormField control={control} name={name} render={({ field }) => (
    <FormItem className="flex cursor-pointer flex-row items-center justify-between space-y-0 rounded-lg border p-4" onClick={() => field.onChange(!field.value)}>
      <div className="space-y-0.5">
        <FormLabel className="text-base">{t(label)}</FormLabel>
      </div>
      <FormControl>
        <div onClick={e => e.stopPropagation()}>
          <Switch checked={field.value} onCheckedChange={field.onChange} />
        </div>
      </FormControl>
    </FormItem>
  )} />
}

function XhttpBasics({ control }: { control: HostControl }) {
  return <>
    <div className={grid}>
      <XhttpSelect control={control} name={'transport_settings.xhttp_settings.mode'} label="hostsDialog.xhttp.mode" options={modes} />
      <XhttpSwitch control={control} name={'transport_settings.xhttp_settings.no_grpc_header'} label="hostsDialog.xhttp.noGrpcHeader" />
    </div>
    <div className={grid}>
      <XhttpSwitch control={control} name={'transport_settings.xhttp_settings.x_padding_obfs_mode'} label="hostsDialog.xhttp.xPaddingObfsMode" />
    </div>
    <div className={grid}>
      <XhttpText control={control} name={'transport_settings.xhttp_settings.x_padding_bytes'} label="hostsDialog.xhttp.xPaddingBytes" />
      <XhttpText control={control} name={'transport_settings.xhttp_settings.sc_max_each_post_bytes'} label="hostsDialog.xhttp.scMaxEachPostBytes" />
      <XhttpText control={control} name={'transport_settings.xhttp_settings.sc_min_posts_interval_ms'} label="hostsDialog.xhttp.scMinPostsIntervalMs" />
    </div>
  </>
}

function XhttpAdvancedPadding({ control }: { control: HostControl }) {
  const { t } = useTranslation()
  return <div className="space-y-4 rounded-lg border border-dashed p-4">
    <div className="space-y-1">
      <h4 className="text-sm font-medium">{t('hostsDialog.xhttp.xPaddingAdvanced')}</h4>
      <p className="text-muted-foreground text-xs">{t('hostsDialog.xhttp.xPaddingAdvancedHint', { defaultValue: 'Shown only when X-Padding Obfs Mode is enabled.' })}</p>
    </div>
    <div className={grid}>
      <XhttpText control={control} name={'transport_settings.xhttp_settings.x_padding_key'} label="hostsDialog.xhttp.xPaddingKey" />
      <XhttpText control={control} name={'transport_settings.xhttp_settings.x_padding_header'} label="hostsDialog.xhttp.xPaddingHeader" />
      <XhttpSelect control={control} name={'transport_settings.xhttp_settings.x_padding_placement'} label="hostsDialog.xhttp.xPaddingPlacement" options={paddingLocations} />
      <XhttpSelect control={control} name={'transport_settings.xhttp_settings.x_padding_method'} label="hostsDialog.xhttp.xPaddingMethod" options={paddingMethods} />
    </div>
  </div>
}

function XhttpChunkSize({ control }: { control: HostControl }) {
  const { t } = useTranslation()
  return <FormField control={control} name={'transport_settings.xhttp_settings.uplink_chunk_size'} render={({ field }) => (
    <FormItem>
      <FormLabel>{t('hostsDialog.xhttp.uplinkChunkSize')}</FormLabel>
      <FormControl>
        <Input type="text" {...field} value={field.value ?? ''} onChange={e => field.onChange(e.target.value === '' ? undefined : e.target.value)} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )} />
}

function XhttpUplink({ control }: { control: HostControl }) {
  const { t } = useTranslation()
  return <div className="space-y-4">
    <h4 className="text-sm font-medium">{t('hostsDialog.xhttp.uplinkSettings')}</h4>
    <div className={grid}>
      <XhttpText control={control} name={'transport_settings.xhttp_settings.uplink_http_method'} label="hostsDialog.xhttp.uplinkHttpMethod" />
      <XhttpSelect control={control} name={'transport_settings.xhttp_settings.uplink_data_placement'} label="hostsDialog.xhttp.uplinkDataPlacement" options={uplinkLocations} />
      <XhttpText control={control} name={'transport_settings.xhttp_settings.uplink_data_key'} label="hostsDialog.xhttp.uplinkDataKey" />
      <XhttpChunkSize control={control} />
    </div>
  </div>
}

function XhttpSessionIdLength({ control }: { control: HostControl }) {
  const { t } = useTranslation()
  return <FormField control={control} name={'transport_settings.xhttp_settings.session_id_length'} render={({ field }) => (
    <FormItem>
      <FormLabel>{t('hostsDialog.xhttp.sessionIdLength', { defaultValue: 'Session ID Length' })}</FormLabel>
      <FormControl>
        <Input {...field} value={field.value ?? ''} placeholder={t('hostsDialog.xhttp.sessionIdLengthPlaceholder', { defaultValue: 'e.g. 8 or 8-16' })} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )} />
}

function XhttpSession({ control, isDialogOpen }: { control: HostControl; isDialogOpen: boolean }) {
  const { t } = useTranslation()
  return <div className="space-y-4">
    <h4 className="text-sm font-medium">{t('hostsDialog.xhttp.sessionSettings')}</h4>
    <div className={grid}>
      <XhttpSelect control={control} name={'transport_settings.xhttp_settings.session_placement'} label="hostsDialog.xhttp.sessionPlacement" options={sequenceLocations} />
      <XhttpText control={control} name={'transport_settings.xhttp_settings.session_key'} label="hostsDialog.xhttp.sessionKey" />
      <SessionIdTableField control={control} t={t} isDialogOpen={isDialogOpen} />
      <XhttpSessionIdLength control={control} />
      <XhttpSelect control={control} name={'transport_settings.xhttp_settings.seq_placement'} label="hostsDialog.xhttp.seqPlacement" options={sequenceLocations} />
      <XhttpText control={control} name={'transport_settings.xhttp_settings.seq_key'} label="hostsDialog.xhttp.seqKey" />
    </div>
  </div>
}

const xmuxFields = [
  ['transport_settings.xhttp_settings.xmux.max_concurrency', 'hostsDialog.xhttp.maxConcurrency'],
  ['transport_settings.xhttp_settings.xmux.max_connections', 'hostsDialog.xhttp.maxConnections'],
  ['transport_settings.xhttp_settings.xmux.c_max_reuse_times', 'hostsDialog.xhttp.cMaxReuseTimes'],
  ['transport_settings.xhttp_settings.xmux.h_max_reusable_secs', 'hostsDialog.xhttp.hMaxReusableSecs'],
  ['transport_settings.xhttp_settings.xmux.h_max_request_times', 'hostsDialog.xhttp.hMaxRequestTimes'],
] as const satisfies readonly (readonly [StringField, string])[]

function XhttpMuxText({ control, name, label }: TextProps) {
  const { t } = useTranslation()
  return <FormField control={control} name={name} render={({ field }) => (
    <FormItem className="col-span-2 md:col-span-1">
      <FormLabel>{t(label)}</FormLabel>
      <FormControl><Input {...field} value={field.value || ''} /></FormControl>
      <FormMessage />
    </FormItem>
  )} />
}

function XhttpKeepAlive({ control }: { control: HostControl }) {
  const { t } = useTranslation()
  return <FormField control={control} name={'transport_settings.xhttp_settings.xmux.h_keep_alive_period'} render={({ field }) => (
    <FormItem className="col-span-2 md:col-span-1">
      <FormLabel>{t('hostsDialog.xhttp.hKeepAlivePeriod')}</FormLabel>
      <FormControl>
        <Input type="number" {...field} value={field.value ?? ''} onChange={e => field.onChange(e.target.value === '' ? null : parseInt(e.target.value, 10))} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )} />
}

function DownloadInfo() {
  const { t } = useTranslation()
  const dir = useDirDetection()
  const isMobile = useIsMobile()
  const side = isMobile ? 'bottom' : dir === 'rtl' ? 'left' : 'right'
  return <div className="flex items-center gap-2">
    <FormLabel>{t('hostsDialog.xhttp.downloadSettings')}</FormLabel>
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="h-4 w-4 p-0 hover:bg-transparent">
          <Info className="text-muted-foreground h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(90vw,20rem)] p-3 sm:w-80" side={side} align={isMobile ? 'center' : 'start'} sideOffset={5}>
        <p className="text-muted-foreground text-[11px]">{t('hostsDialog.xhttp.downloadSettingsInfo')}</p>
      </PopoverContent>
    </Popover>
  </div>
}

function LoadingHostOption() {
  const { t } = useTranslation()
  return <SelectItem value="__loading_hosts__" disabled>
    <span className="flex items-center gap-2">
      <Loader2 className="h-3 w-3 animate-spin" />
      {t('loading', { defaultValue: 'Loading...' })}
    </span>
  </SelectItem>
}

function DownloadOptions({ hosts, isLoadingHosts }: Omit<DownloadProps, 'control'>) {
  const { t } = useTranslation()
  return <SelectContent className="w-full">
    <SelectItem value="0">{t('none')}</SelectItem>
    {isLoadingHosts ? <LoadingHostOption /> : hosts.map(host => (
      <SelectItem key={host.id} value={host.id?.toString() ?? ''}>{host.remark}</SelectItem>
    ))}
  </SelectContent>
}

function refreshHostsOnOpen(open: boolean) {
  if (open) void queryClient.invalidateQueries({ queryKey: getGetHostsQueryKey() })
}

function DownloadSelect({ value, onChange, hosts, isLoadingHosts }: DownloadSelectProps) {
  const { t } = useTranslation()
  const placeholder = isLoadingHosts ? t('loading', { defaultValue: 'Loading...' }) : t('hostsDialog.xhttp.selectDownloadSettings')
  return <Select value={value?.toString() ?? '0'} disabled={isLoadingHosts}
    onValueChange={selected => onChange(selected ? parseInt(selected) : 0)} onOpenChange={refreshHostsOnOpen}>
    <FormControl><SelectTrigger className="w-full"><SelectValue placeholder={placeholder} /></SelectTrigger></FormControl>
    <DownloadOptions hosts={hosts} isLoadingHosts={isLoadingHosts} />
  </Select>
}

function XhttpDownloads({ control, hosts, isLoadingHosts }: DownloadProps) {
  return <FormField control={control} name={'transport_settings.xhttp_settings.download_settings'} render={({ field }) => (
    <FormItem className="col-span-2 w-full">
      <DownloadInfo />
      <DownloadSelect value={field.value} onChange={field.onChange} hosts={hosts} isLoadingHosts={isLoadingHosts} />
      <FormMessage />
    </FormItem>
  )} />
}

function XhttpMux({ control, hosts, isLoadingHosts }: DownloadProps) {
  const { t } = useTranslation()
  return <div className="space-y-4">
    <h4 className="text-sm font-medium">{t('hostsDialog.xhttp.xmux')}</h4>
    <div className={grid}>
      {xmuxFields.map(([name, label]) => <XhttpMuxText key={name} control={control} name={name} label={label} />)}
      <XhttpKeepAlive control={control} />
      <XhttpDownloads control={control} hosts={hosts} isLoadingHosts={isLoadingHosts} />
    </div>
  </div>
}

export function HostXhttpFields({ form, isDialogOpen, hosts, isLoadingHosts, xPaddingObfsEnabled }: HostXhttpFieldsProps) {
  const dir = useDirDetection()
  const { control } = form
  return <TabsContent dir={dir} value="xhttp" className="space-y-4 p-2">
    <XhttpBasics control={control} />
    {xPaddingObfsEnabled && <XhttpAdvancedPadding control={control} />}
    <XhttpUplink control={control} />
    <XhttpSession control={control} isDialogOpen={isDialogOpen} />
    <XhttpMux control={control} hosts={hosts} isLoadingHosts={isLoadingHosts} />
  </TabsContent>
}
