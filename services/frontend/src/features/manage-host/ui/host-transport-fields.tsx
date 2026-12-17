import useDirDetection from '@/shared/lib/use-dir-detection'
import { AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Switch } from '@/shared/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { Network } from 'lucide-react'
import { UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { type HostFormValues } from '@/entities/host'
import { ArrayInput } from './array-input'
import { type BaseHost } from '@/shared/api/generated'
import { HostXhttpFields } from './host-xhttp-fields'
import { HostTcpFields } from './host-tcp-fields'

interface HostTransportFieldsProps {
  form: UseFormReturn<HostFormValues>
  isDialogOpen: boolean
  hosts: BaseHost[]
  isLoadingHosts: boolean
  xPaddingObfsEnabled: boolean
}

const masqueMuxRanges = [
  ['max_connections', 'hostsDialog.xhttp.maxConnections', '1 or 1-3'],
  ['max_concurrency', 'hostsDialog.xhttp.maxConcurrency', '8 or 8-16'],
  ['c_max_reuse_times', 'hostsDialog.xhttp.cMaxReuseTimes', '1 or 1-3'],
  ['h_max_reusable_secs', 'hostsDialog.xhttp.hMaxReusableSecs', '1800-3000'],
] as const

function MasqueMuxRangeField({ form, range: [name, label, placeholder] }: { form: UseFormReturn<HostFormValues>; range: (typeof masqueMuxRanges)[number] }) {
  const { t } = useTranslation()
  return (
    <FormField control={form.control} name={`transport_settings.masque_settings.xmux.${name}`} render={({ field }) => (
      <FormItem>
        <FormLabel>{t(label)}</FormLabel>
        <FormControl>
          <Input {...field} value={field.value ?? ''} placeholder={placeholder} />
        </FormControl>
        <FormMessage />
      </FormItem>
    )} />
  )
}

function MasqueTransportTab({ form }: { form: UseFormReturn<HostFormValues> }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  return (
    <TabsContent dir={dir} value="masque" className="space-y-4 p-2">
      <FormField
        control={form.control}
        name="transport_settings.masque_settings.remote_dns"
        render={({ field }) => (
          <ArrayInput
            field={{ ...field, value: field.value ?? [] }}
            placeholder="1.1.1.1"
            label={t('hostsDialog.masque.remoteDns', { defaultValue: 'MASQUE remote DNS servers' })}
            infoContent={<p className="text-muted-foreground text-[11px]">{t('hostsDialog.masque.remoteDnsHint', { defaultValue: 'Leave empty to use the inbound DNS servers' })}</p>}
          />
        )}
      />
      <div className="space-y-3">
        <h4 className="text-sm font-medium">{t('hostsDialog.xhttp.xmux')}</h4>
        <p className="text-muted-foreground text-xs">{t('hostsDialog.masque.xmuxHint')}</p>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {masqueMuxRanges.map(range => <MasqueMuxRangeField key={range[0]} form={form} range={range} />)}
          <FormField
            control={form.control}
            name="transport_settings.masque_settings.xmux.h_keep_alive_period"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('hostsDialog.xhttp.hKeepAlivePeriod')}</FormLabel>
                <FormControl>
                  <Input
                    type="number"
                    {...field}
                    value={field.value ?? ''}
                    onChange={event => field.onChange(event.target.value === '' ? null : Number(event.target.value))}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>
      </div>
    </TabsContent>
  )
}

function GrpcTransportTab({ form }: { form: UseFormReturn<HostFormValues> }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  return (
    <TabsContent dir={dir} value="grpc" className="space-y-4 p-2">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <FormField
          control={form.control}
          name="transport_settings.grpc_settings.multi_mode"
          render={({ field }) => (
            <FormItem className="flex cursor-pointer flex-row items-center justify-between space-y-0 rounded-lg border p-4" onClick={() => field.onChange(!field.value)}>
              <div className="space-y-0.5">
                <FormLabel className="text-base">{t('hostsDialog.grpc.multiMode')}</FormLabel>
              </div>
              <FormControl>
                <div onClick={e => e.stopPropagation()}>
                  <Switch checked={field.value} onCheckedChange={field.onChange} />
                </div>
              </FormControl>
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="transport_settings.grpc_settings.idle_timeout"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.grpc.idleTimeout')}</FormLabel>
              <FormControl>
                <Input type="number" {...field} onChange={e => field.onChange(e.target.value ? Number(e.target.value) : 0)} value={field.value} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="transport_settings.grpc_settings.health_check_timeout"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.grpc.healthCheckTimeout')}</FormLabel>
              <FormControl>
                <Input type="number" {...field} onChange={e => field.onChange(e.target.value ? Number(e.target.value) : 0)} value={field.value} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="transport_settings.grpc_settings.permit_without_stream"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.grpc.permitWithoutStream')}</FormLabel>
              <FormControl>
                <Switch checked={Boolean(field.value)} onCheckedChange={field.onChange} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="transport_settings.grpc_settings.initial_windows_size"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.grpc.initialWindowsSize')}</FormLabel>
              <FormControl>
                <Input type="number" {...field} onChange={e => field.onChange(e.target.value ? Number(e.target.value) : 0)} value={field.value} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
    </TabsContent>
  )
}

function KcpPacketSizing({ form }: { form: UseFormReturn<HostFormValues> }) {
  const { t } = useTranslation()
  return (
    <>
      <FormField
        control={form.control}
        name="transport_settings.kcp_settings.mtu"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t('hostsDialog.kcp.mtu')}</FormLabel>
            <FormControl>
              <Input type="number" {...field} onChange={e => field.onChange(e.target.value === '' ? null : Number(e.target.value))} value={field.value ?? ''} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={form.control}
        name="transport_settings.kcp_settings.tti"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t('hostsDialog.kcp.tti')}</FormLabel>
            <FormControl>
              <Input type="number" {...field} onChange={e => field.onChange(e.target.value ? Number(e.target.value) : 0)} value={field.value} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </>
  )
}

function KcpTransportTab({ form }: { form: UseFormReturn<HostFormValues> }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  return (
    <TabsContent dir={dir} value="kcp" className="space-y-4 p-2">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <KcpPacketSizing form={form} />

        <FormField
          control={form.control}
          name="transport_settings.kcp_settings.uplink_capacity"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.kcp.uplinkCapacity')}</FormLabel>
              <FormControl>
                <Input type="number" {...field} onChange={e => field.onChange(e.target.value ? Number(e.target.value) : 0)} value={field.value} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="transport_settings.kcp_settings.downlink_capacity"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.kcp.downlinkCapacity')}</FormLabel>
              <FormControl>
                <Input type="number" {...field} onChange={e => field.onChange(e.target.value ? Number(e.target.value) : 0)} value={field.value} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="transport_settings.kcp_settings.congestion"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.kcp.congestion')}</FormLabel>
              <FormControl>
                <Switch checked={Boolean(field.value)} onCheckedChange={field.onChange} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="transport_settings.kcp_settings.read_buffer_size"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.kcp.readBufferSize')}</FormLabel>
              <FormControl>
                <Input type="number" {...field} onChange={e => field.onChange(e.target.value ? Number(e.target.value) : 0)} value={field.value} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="transport_settings.kcp_settings.write_buffer_size"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.kcp.writeBufferSize')}</FormLabel>
              <FormControl>
                <Input type="number" {...field} onChange={e => field.onChange(e.target.value ? Number(e.target.value) : 0)} value={field.value} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
    </TabsContent>
  )
}

function WebsocketTransportTab({ form }: { form: UseFormReturn<HostFormValues> }) {
  const { t } = useTranslation()
  const dir = useDirDetection()
  return (
    <TabsContent dir={dir} value="websocket" className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <FormField
          control={form.control}
          name="transport_settings.websocket_settings.heartbeatPeriod"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.websocket.heartbeatPeriod')}</FormLabel>
              <FormControl>
                <Input type="number" {...field} onChange={e => field.onChange(e.target.value ? Number(e.target.value) : 0)} value={field.value} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
    </TabsContent>
  )
}

export function HostTransportFields({ form, isDialogOpen, hosts, isLoadingHosts, xPaddingObfsEnabled }: HostTransportFieldsProps) {
  const { t } = useTranslation()

  return (
    <AccordionItem className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline" value="transport">
      <AccordionTrigger>
        <div className="flex items-center gap-2">
          <Network className="h-4 w-4" />
          <span>{t('hostsDialog.transportSettingsAccordion')}</span>
        </div>
      </AccordionTrigger>
      <AccordionContent>
        <div className="space-y-4">
          <Tabs defaultValue="xhttp" className="w-full">
            <div className="flex w-full items-center justify-center">
              <TabsList className="mb-4 flex h-auto w-full flex-wrap gap-1 overflow-x-auto px-1 sm:w-fit sm:flex-nowrap sm:gap-4">
                <TabsTrigger className="flex-1 px-1 text-xs sm:flex-none sm:px-2 sm:text-sm" value="xhttp">
                  <span className="hidden sm:inline">XHTTP</span>
                  <span className="text-[11.5px] sm:hidden">XHTTP</span>
                </TabsTrigger>
                <TabsTrigger className="flex-1 px-1 text-xs sm:flex-none sm:px-2 sm:text-sm" value="grpc">
                  <span className="hidden sm:inline">gRPC</span>
                  <span className="text-[11.5px] sm:hidden">gRPC</span>
                </TabsTrigger>
                <TabsTrigger className="flex-1 px-1 text-xs sm:flex-none sm:px-2 sm:text-sm" value="kcp">
                  <span className="hidden sm:inline">KCP</span>
                  <span className="text-[11.5px] sm:hidden">KCP</span>
                </TabsTrigger>
                <TabsTrigger className="flex-1 px-1 text-xs sm:flex-none sm:px-2 sm:text-sm" value="tcp">
                  <span className="hidden sm:inline">TCP</span>
                  <span className="text-[11.5px] sm:hidden">TCP</span>
                </TabsTrigger>
                <TabsTrigger className="flex-1 px-1 text-xs sm:flex-none sm:px-2 sm:text-sm" value="websocket">
                  <span className="hidden sm:inline">WebSocket</span>
                  <span className="text-[11.5px] sm:hidden">WS</span>
                </TabsTrigger>
                <TabsTrigger className="flex-1 px-1 text-xs sm:flex-none sm:px-2 sm:text-sm" value="masque">
                  MASQUE
                </TabsTrigger>
              </TabsList>
            </div>

            <MasqueTransportTab form={form} />

            {/* XHTTP Settings */}
            <HostXhttpFields form={form} isDialogOpen={isDialogOpen} hosts={hosts} isLoadingHosts={isLoadingHosts} xPaddingObfsEnabled={xPaddingObfsEnabled} />

            {/* gRPC Settings */}
            <GrpcTransportTab form={form} />

            {/* KCP Settings */}
            <KcpTransportTab form={form} />

            {/* TCP Settings */}
            <HostTcpFields form={form} />

            {/* WebSocket Settings */}
            <WebsocketTransportTab form={form} />
          </Tabs>
        </div>
      </AccordionContent>
    </AccordionItem>
  )
}
