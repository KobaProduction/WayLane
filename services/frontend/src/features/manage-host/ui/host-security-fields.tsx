import useDirDetection from '@/shared/lib/use-dir-detection'
import { AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { Textarea } from '@/shared/ui/textarea'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { CustomVariablesPopover } from '@/entities/subscription'
import { cn } from '@/shared/lib/utils'
import { Lock, X } from 'lucide-react'
import { type ControllerRenderProps, type UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { type HostFormValues } from '@/entities/host'
import { ArrayInput } from './array-input'
import { HostFieldHelp } from './host-field-help'

interface HostSecurityFieldsProps {
  form: UseFormReturn<HostFormValues>
  selectedFingerprint: HostFormValues['fingerprint']
}

type SecurityFormProps = Pick<HostSecurityFieldsProps, 'form'>

function SecurityChoice({ field }: { field: ControllerRenderProps<HostFormValues, 'security'> }) {
  const { t } = useTranslation()
  return (
    <FormItem>
      <HostFieldHelp label={t('hostsDialog.security')} info={t('hostsDialog.security.info')} />
      <Select onValueChange={field.onChange} value={field.value}>
        <FormControl>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
        </FormControl>
        <SelectContent>
          <SelectItem value="none">None</SelectItem>
          <SelectItem value="tls">TLS</SelectItem>
          <SelectItem value="inbound_default">Inbound's default</SelectItem>
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

function AlpnSelection({ field }: { field: ControllerRenderProps<HostFormValues, 'alpn'> }) {
  const { t } = useTranslation()
  return (
    <FormItem>
      <FormLabel>{t('hostsDialog.alpn')}</FormLabel>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="outline" role="combobox" className="h-auto min-h-[40px] w-full justify-between p-2">
            <div className="flex flex-1 flex-wrap gap-2">
              {field.value && field.value.length > 0 ? (
                field.value.map((protocol: string) => (
                  <Badge key={protocol} variant="secondary" className="flex items-center gap-1">
                    {protocol}
                    <X
                      className="hover:text-destructive h-3 w-3 cursor-pointer"
                      onClick={e => {
                        e.stopPropagation()
                        const newValue = (field.value || []).filter((p: string) => p !== protocol)
                        field.onChange(newValue)
                      }}
                    />
                  </Badge>
                ))
              ) : (
                <span className="text-muted-foreground text-sm">{t('hostsDialog.selectAlpn', 'Select ALPN protocols')}</span>
              )}
            </div>
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-full p-1" align="start">
          <div className="space-y-1">
            {['h3', 'h2', 'http/1.1'].map(protocol => {
              const isSelected = field.value?.includes(protocol)
              return (
                <div
                  key={protocol}
                  onClick={() => {
                    const currentValue = field.value || []
                    const newValue = isSelected ? currentValue.filter((p: string) => p !== protocol) : [...currentValue, protocol]
                    field.onChange(newValue)
                  }}
                  className="hover:bg-accent flex cursor-pointer items-center gap-2 rounded-sm p-2"
                >
                  <div className={cn('mr-2 flex h-4 w-4 items-center justify-center rounded-sm border', isSelected ? 'border-primary bg-primary' : 'border-muted')}>
                    {isSelected && <X className="text-primary-foreground h-3 w-3" />}
                  </div>
                  {protocol}
                </div>
              )
            })}
          </div>
        </PopoverContent>
      </Popover>
      <FormMessage />
    </FormItem>
  )
}

function FingerprintChoice({ field }: { field: ControllerRenderProps<HostFormValues, 'fingerprint'> }) {
  const { t } = useTranslation()
  return (
    <FormItem>
      <FormLabel>{t('hostsDialog.fingerprint')}</FormLabel>
      <Select onValueChange={value => field.onChange(value === 'default' ? '' : value)} value={field.value || 'default'}>
        <FormControl>
          <SelectTrigger>
            <SelectValue placeholder={t('hostsDialog.fingerprint')} />
          </SelectTrigger>
        </FormControl>
        <SelectContent>
          <SelectItem value="default">{t('default')}</SelectItem>
          <SelectItem value="chrome">{t('chrome')}</SelectItem>
          <SelectItem value="firefox">{t('firefox')}</SelectItem>
          <SelectItem value="safari">{t('safari')}</SelectItem>
          <SelectItem value="ios">{t('ios')}</SelectItem>
          <SelectItem value="android">{t('android')}</SelectItem>
          <SelectItem value="edge">{t('edge')}</SelectItem>
          <SelectItem value="360">{t('360')}</SelectItem>
          <SelectItem value="qq">{t('qq')}</SelectItem>
          <SelectItem value="random">{t('random')}</SelectItem>
          <SelectItem value="randomized">{t('randomized')}</SelectItem>
          <SelectItem value="randomizednoalpn">{t('randomizednoalpn')}</SelectItem>
          <SelectItem value="unsafe">{t('unsafe')}</SelectItem>
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

function XrayEchConfig({ field }: { field: ControllerRenderProps<HostFormValues, 'ech_config_list'> }) {
  const { t } = useTranslation()
  return (
    <FormItem>
      <HostFieldHelp label={t('hostsDialog.echConfigList')} info={t('hostsDialog.echConfigList.info')} />
      <FormControl>
        <Input placeholder={t('hostsDialog.echConfigListPlaceholder')} {...field} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function XrayEchStrategy({ field }: { field: ControllerRenderProps<HostFormValues, 'ech_query_strategy'> }) {
  const { t } = useTranslation()
  return (
    <FormItem>
      <HostFieldHelp label={t('hostsDialog.echQueryStrategy', { defaultValue: 'ECH Query Strategy' })} info={t('hostsDialog.echQueryStrategy.info', {
          defaultValue: 'ECH query strategy. Available values: none, half, full.',
        })} />
      <Select onValueChange={value => field.onChange(value === '__default' ? undefined : value)} value={field.value || '__default'}>
        <FormControl>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
        </FormControl>
        <SelectContent>
          <SelectItem value="__default">{t('default')}</SelectItem>
          <SelectItem value="none">none</SelectItem>
          <SelectItem value="half">half</SelectItem>
          <SelectItem value="full">full</SelectItem>
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

function MihomoEchConfig({ field }: { field: ControllerRenderProps<HostFormValues, 'mihomo_ech_config'> }) {
  const { t } = useTranslation()
  return (
    <FormItem>
      <HostFieldHelp label={t('hostsDialog.mihomoEchConfig')} info={t('hostsDialog.mihomoEchConfig.info')} />
      <FormControl>
        <Input placeholder={t('hostsDialog.mihomoEchConfigPlaceholder')} {...field} value={field.value ?? ''} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function MihomoEchServerName({ field }: { field: ControllerRenderProps<HostFormValues, 'mihomo_ech_query_server_name'> }) {
  const { t } = useTranslation()
  return (
    <FormItem>
      <HostFieldHelp label={t('hostsDialog.mihomoEchQueryServerName')} info={t('hostsDialog.mihomoEchQueryServerName.info')} />
      <FormControl>
        <Input maxLength={255} placeholder={t('hostsDialog.echQueryServerNamePlaceholder')} {...field} value={field.value ?? ''} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function SingBoxEchConfig({ field }: { field: ControllerRenderProps<HostFormValues, 'sing_box_ech_config'> }) {
  const { t } = useTranslation()
  return (
    <FormItem>
      <HostFieldHelp label={t('hostsDialog.singBoxEchConfig')} info={t('hostsDialog.singBoxEchConfig.info')} />
      <FormControl>
        <Textarea className="min-h-24 font-mono text-xs" dir="ltr" placeholder={t('hostsDialog.singBoxEchConfigPlaceholder')} {...field} value={field.value ?? ''} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function SingBoxEchServerName({ field }: { field: ControllerRenderProps<HostFormValues, 'sing_box_ech_query_server_name'> }) {
  const { t } = useTranslation()
  return (
    <FormItem>
      <HostFieldHelp label={t('hostsDialog.singBoxEchQueryServerName')} info={t('hostsDialog.singBoxEchQueryServerName.info')} />
      <FormControl>
        <Input maxLength={255} placeholder={t('hostsDialog.echQueryServerNamePlaceholder')} {...field} value={field.value ?? ''} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function PeerCertPin({ field }: { field: ControllerRenderProps<HostFormValues, 'pinned_peer_cert_sha256'> }) {
  const { t } = useTranslation()
  return (
    <FormItem>
      <HostFieldHelp label={t('hostsDialog.pinnedPeerCertSha256', { defaultValue: 'Pinned Peer Cert SHA256' })} info={t('hostsDialog.pinnedPeerCertSha256.info', {
          defaultValue: 'Optional certificate public key pin (SHA-256) used for TLS peer pinning.',
        })} />
      <FormControl>
        <Input maxLength={128} placeholder={t('hostsDialog.pinnedPeerCertSha256Placeholder', { defaultValue: 'Enter SHA-256 pin' })} {...field} value={field.value ?? ''} />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function TlsIdentityChoices({ form }: SecurityFormProps) {
  const { t } = useTranslation()
  return (
    <>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <FormField
          control={form.control}
          name="security"
          render={({ field }) => <SecurityChoice field={field} />}
        />

        <FormField
          control={form.control}
          name="sni"
          render={({ field }) => {
            const infoContent = (
              <div className="space-y-1.5">
                <p className="text-muted-foreground text-[11px]">{t('hostsDialog.sni.info')}</p>
                <p className="text-muted-foreground text-[11px]">{t('hostsDialog.sni.multiHost')}</p>
                <p className="text-muted-foreground text-[11px]">{t('hostsDialog.sni.wildcard')}</p>
              </div>
            )

            return (
              <ArrayInput
                field={field}
                placeholder={t('hostsDialog.sniPlaceholder')}
                label={t('hostsDialog.sni')}
                infoContent={infoContent}
                customVariablesTrigger={<CustomVariablesPopover />}
              />
            )
          }}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <FormField
          control={form.control}
          name="alpn"
          render={({ field }) => <AlpnSelection field={field} />}
        />

        <FormField
          control={form.control}
          name="fingerprint"
          render={({ field }) => <FingerprintChoice field={field} />}
        />
      </div>
    </>
  )
}

function TlsVerificationOverrides({ form, selectedFingerprint }: HostSecurityFieldsProps) {
  const { t } = useTranslation()
  return (
    <>
      {selectedFingerprint === 'unsafe' && (
        <FormField
          control={form.control}
          name="cipher_suites"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('hostsDialog.cipherSuites', { defaultValue: 'Cipher Suites' })}</FormLabel>
              <FormControl>
                <Input placeholder={t('hostsDialog.cipherSuitesPlaceholder', { defaultValue: 'e.g. TLS_AES_128_GCM_SHA256:TLS_CHACHA20_POLY1305_SHA256' })} {...field} value={field.value ?? ''} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      )}

      <FormField
        control={form.control}
        name="allowinsecure"
        render={({ field }) => (
          <FormItem className="flex cursor-pointer flex-row items-center justify-between space-y-0 rounded-lg border p-4" onClick={() => field.onChange(!field.value)}>
            <div className="space-y-0.5">
              <FormLabel className="text-base">{t('hostsDialog.allowInsecure')}</FormLabel>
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
        name="use_sni_as_host"
        render={({ field }) => (
          <FormItem className="flex cursor-pointer flex-row items-center justify-between space-y-0 rounded-lg border p-4" onClick={() => field.onChange(!field.value)}>
            <div className="space-y-0.5">
              <FormLabel className="text-base">{t('hostsDialog.useSniAsHost')}</FormLabel>
            </div>
            <FormControl>
              <div onClick={e => e.stopPropagation()}>
                <Switch checked={field.value} onCheckedChange={field.onChange} />
              </div>
            </FormControl>
          </FormItem>
        )}
      />
    </>
  )
}

function XrayEchTab({ form }: SecurityFormProps) {
  const dir = useDirDetection()
  return (
    <TabsContent dir={dir} value="xray">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <FormField
          control={form.control}
          name="ech_config_list"
          render={({ field }) => <XrayEchConfig field={field} />}
        />

        <FormField
          control={form.control}
          name="ech_query_strategy"
          render={({ field }) => <XrayEchStrategy field={field} />}
        />
      </div>
    </TabsContent>
  )
}

function MihomoEchTab({ form }: SecurityFormProps) {
  const dir = useDirDetection()
  return (
    <TabsContent dir={dir} value="mihomo">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <FormField
          control={form.control}
          name="mihomo_ech_config"
          render={({ field }) => <MihomoEchConfig field={field} />}
        />

        <FormField
          control={form.control}
          name="mihomo_ech_query_server_name"
          render={({ field }) => <MihomoEchServerName field={field} />}
        />
      </div>
    </TabsContent>
  )
}

function SingBoxEchTab({ form }: SecurityFormProps) {
  const dir = useDirDetection()
  return (
    <TabsContent dir={dir} value="singbox">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <FormField
          control={form.control}
          name="sing_box_ech_config"
          render={({ field }) => <SingBoxEchConfig field={field} />}
        />

        <FormField
          control={form.control}
          name="sing_box_ech_query_server_name"
          render={({ field }) => <SingBoxEchServerName field={field} />}
        />
      </div>
    </TabsContent>
  )
}

function PeerCertVerification({ form }: SecurityFormProps) {
  const { t } = useTranslation()
  return (
    <>
      <FormField
        control={form.control}
        name="pinned_peer_cert_sha256"
        render={({ field }) => <PeerCertPin field={field} />}
      />

      <FormField
        control={form.control}
        name="verify_peer_cert_by_name"
        render={({ field }) => {
          const infoContent = (
            <div className="space-y-1.5">
              <p className="text-muted-foreground text-[11px]">
                {t('hostsDialog.verifyPeerCertByName.info', {
                  defaultValue: 'Optional names that must match the peer certificate during TLS verification.',
                })}
              </p>
            </div>
          )

          return (
            <ArrayInput
              field={field}
              placeholder={t('hostsDialog.verifyPeerCertByNamePlaceholder', { defaultValue: 'example.com' })}
              label={t('hostsDialog.verifyPeerCertByName', { defaultValue: 'Verify Peer Cert By Name' })}
              infoContent={infoContent}
            />
          )
        }}
      />
    </>
  )
}

function EchOptions({ form }: SecurityFormProps) {
  const dir = useDirDetection()
  return (
    <Tabs dir={dir} defaultValue="xray" className="w-full">
      <TabsList className="mb-4 grid w-full grid-cols-3">
        <TabsTrigger value="xray">Xray</TabsTrigger>
        <TabsTrigger value="mihomo">Mihomo</TabsTrigger>
        <TabsTrigger value="singbox">Sing-box</TabsTrigger>
      </TabsList>
      <XrayEchTab form={form} />
      <MihomoEchTab form={form} />
      <SingBoxEchTab form={form} />
    </Tabs>
  )
}

export function HostSecurityFields({ form, selectedFingerprint }: HostSecurityFieldsProps) {
  const { t } = useTranslation()

  return (
    <AccordionItem className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline" value="security">
      <AccordionTrigger>
        <div className="flex items-center gap-2">
          <Lock className="h-4 w-4" />
          <span>{t('hostsDialog.securitySettings')}</span>
        </div>
      </AccordionTrigger>
      <AccordionContent className="px-2">
        <div className="space-y-6">
          <TlsIdentityChoices form={form} />
          <TlsVerificationOverrides form={form} selectedFingerprint={selectedFingerprint} />
          <EchOptions form={form} />
          <PeerCertVerification form={form} />
        </div>
      </AccordionContent>
    </AccordionItem>
  )
}
