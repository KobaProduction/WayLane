
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { FormField, FormItem, FormLabel } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Separator } from '@/shared/ui/separator'
import { Switch } from '@/shared/ui/switch'
import { FieldRow } from './outbound-field-row'
import type { StreamParts } from './outbound-stream-settings-model'

import { Textarea } from '@/shared/ui/textarea'
import { XrayParityFormControl } from '../shared/xray-parity-form-control'
import { outboundSettingToString, parseOutboundSettingValue } from '../../lib/xray-parity-value'
import type { XrayGeneratedFormField } from '@waylane/xray-config-kit'
import type { ControllerRenderProps } from 'react-hook-form'
import { KeyRound, Shield } from 'lucide-react'

/** Same ALPN editor as inbound stream/TLS (`XrayParityFormControl` treats `alpn` specially). */
const OUTBOUND_TLS_ALPN_PARITY_FIELD = {
  go: 'alpn',
  json: 'alpn',
  type: '[]string',
} as XrayGeneratedFormField
const FINGERPRINTS = ['chrome', 'firefox', 'safari', 'ios', 'android', 'edge', '360', 'qq', 'random', 'randomized']

function EchForceQuery({ props, model, field }: StreamParts & { field: ControllerRenderProps<Record<string, string>> }) {
  const { t } = props
  const { tlsSettings, patchTls } = model
  return (
                            <FormItem className="w-full min-w-0">
                              <FormLabel className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.ech.forceQuery', { defaultValue: 'ECH Force Query' })}</FormLabel>
                              <Select
                                value={field.value && String(field.value).trim() !== '' ? field.value : '__default'}
                                onValueChange={v => {
                                  field.onChange(v === '__default' ? '' : v)
                                  const current = tlsSettings?.echSockopt as any
                                  patchTls({
                                    echSockopt: {
                                      ...current,
                                      forceQuery: v === '__default' ? undefined : v,
                                    },
                                  })
                                }}
                              >
                                <SelectTrigger className="h-10 w-full min-w-0">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="__default">{t('coreEditor.outbound.ech.forceQueryDefault', { defaultValue: 'Default' })}</SelectItem>
                                  <SelectItem value="none">none</SelectItem>
                                  <SelectItem value="half">half</SelectItem>
                                  <SelectItem value="full">full</SelectItem>
                                </SelectContent>
                              </Select>
                            </FormItem>
  )
}

function EchConfiguration({ props, model }: StreamParts) {
  const { form, t } = props
  const { tlsSettings, patchTls } = model
  if (!tlsSettings?.echSockopt) return null
  return (
                <Accordion type="single" collapsible className="w-full min-w-0 sm:col-span-2">
                  <AccordionItem value="ech" className="rounded-sm border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline">
                    <AccordionTrigger>
                      <div className="flex min-w-0 items-center gap-2">
                        <KeyRound className="text-muted-foreground h-4 w-4 shrink-0" aria-hidden />
                        <span className="truncate text-left">
                          {t('coreEditor.outbound.ech.sectionTitle', {
                            defaultValue: 'ECH (Encrypted Client Hello)',
                          })}
                        </span>
                      </div>
                    </AccordionTrigger>
                    <AccordionContent className="space-y-4 px-2 pb-4">
                      <p className="text-muted-foreground text-xs leading-relaxed">
                        {t('coreEditor.outbound.ech.sectionHint', {
                          defaultValue: 'Configure ECH client keys and behavior.',
                        })}
                      </p>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <FormItem className="w-full min-w-0">
                          <FormLabel className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.ech.configList', { defaultValue: 'ECH Config List' })}</FormLabel>
                          <Textarea
                            dir="ltr"
                            rows={3}
                            className="min-h-[72px] w-full min-w-0 resize-y text-xs"
                            placeholder="ECH configs (base64 or JSON)"
                            value={typeof (tlsSettings.echSockopt as any)?.configList === 'string' ? (tlsSettings.echSockopt as any).configList : ''}
                            onChange={e => {
                              const current = tlsSettings?.echSockopt as any
                              patchTls({
                                echSockopt: {
                                  ...current,
                                  configList: e.target.value || undefined,
                                },
                              })
                            }}
                          />
                        </FormItem>

      <FormField control={form.control} name="tls_ech_forceQuery" render={({ field }) => <EchForceQuery props={props} model={model} field={field} />} />
                      </div>
                    </AccordionContent>
                  </AccordionItem>
                </Accordion>
  )
}

export function OutboundTlsFields({ props, model }: StreamParts) {
  const { ob, t } = props
  const { streamSecurity, tlsSettings, patchTls } = model
  if (streamSecurity !== 'tls') return null
  return (
            <>
              <Separator className="sm:col-span-2" />
              <div className="flex items-center gap-2 sm:col-span-2">
                <Shield className="text-muted-foreground h-3.5 w-3.5 shrink-0" aria-hidden />
                <p className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">{t('coreEditor.outbound.tlsSettings', { defaultValue: 'TLS Settings' })}</p>
              </div>

              <FieldRow label={t('coreEditor.field.serverName', { defaultValue: 'Server Name (SNI)' })}>
                <Input
                  key={String(tlsSettings?.serverName ?? '')}
                  dir="ltr"
                  className="h-10 w-full min-w-0 text-xs"
                  placeholder="example.com"
                  defaultValue={typeof tlsSettings?.serverName === 'string' ? tlsSettings.serverName : ''}
                  onBlur={e => patchTls({ serverName: e.target.value || undefined })}
                />
              </FieldRow>

              <FieldRow label={t('coreEditor.field.fingerprint', { defaultValue: 'TLS Fingerprint' })}>
                <Select
                  dir="ltr"
                  value={typeof tlsSettings?.fingerprint === 'string' ? tlsSettings.fingerprint : '__none'}
                  onValueChange={v => patchTls({ fingerprint: v === '__none' ? undefined : v })}
                >
                  <SelectTrigger className="h-10 w-full min-w-0" dir="ltr">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent dir="ltr">
                    <SelectItem value="__none">Auto</SelectItem>
                    {FINGERPRINTS.map(fp => (
                      <SelectItem key={fp} value={fp}>
                        {fp}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FieldRow>

              {/* The MASQUE box's HTTP version select owns the ALPN. */}
              {ob.protocol !== 'masque' && (
                <FieldRow label={t('coreEditor.field.alpn', { defaultValue: 'ALPN Protocols' })} wide>
                  <XrayParityFormControl
                    field={OUTBOUND_TLS_ALPN_PARITY_FIELD}
                    value={outboundSettingToString(tlsSettings?.alpn, OUTBOUND_TLS_ALPN_PARITY_FIELD)}
                    className="w-full"
                    onChange={raw => {
                      try {
                        const parsed = parseOutboundSettingValue(OUTBOUND_TLS_ALPN_PARITY_FIELD, raw)
                        patchTls({
                          alpn: Array.isArray(parsed) && parsed.length > 0 ? (parsed as string[]) : undefined,
                        })
                      } catch {
                        /* wait for valid selection */
                      }
                    }}
                  />
                </FieldRow>
              )}

              <div className="flex items-center justify-between rounded-lg border px-3 py-2.5 sm:col-span-2">
                <div>
                  <p className="text-sm font-medium">{t('coreEditor.field.allowInsecure', { defaultValue: 'Allow Insecure' })}</p>
                  <p className="text-muted-foreground text-xs">{t('coreEditor.field.allowInsecureHint', { defaultValue: 'Skip certificate verification (not recommended)' })}</p>
                </div>
                <Switch checked={tlsSettings?.allowInsecure === true} onCheckedChange={checked => patchTls({ allowInsecure: checked || undefined })} />
              </div>

        <EchConfiguration props={props} model={model} />
    </>
  )
}

export function OutboundRealityFields({ props, model }: StreamParts) {
  const { t } = props
  const { streamSecurity, realitySettings, patchReality } = model
  if (streamSecurity !== 'reality') return null
  return (
            <>
              <Separator className="sm:col-span-2" />
              <div className="flex items-center gap-2 sm:col-span-2">
                <Shield className="text-muted-foreground h-3.5 w-3.5 shrink-0" aria-hidden />
                <p className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">{t('coreEditor.outbound.realitySettings', { defaultValue: 'Reality Settings' })}</p>
              </div>

              <FieldRow label={t('coreEditor.field.serverName', { defaultValue: 'Server Name (SNI)' })}>
                <Input
                  key={String(realitySettings?.serverName ?? '')}
                  dir="ltr"
                  className="h-10 w-full min-w-0 text-xs"
                  placeholder="example.com"
                  defaultValue={typeof realitySettings?.serverName === 'string' ? realitySettings.serverName : ''}
                  onBlur={e => patchReality({ serverName: e.target.value || undefined })}
                />
              </FieldRow>

              <FieldRow label={t('coreEditor.field.fingerprint', { defaultValue: 'TLS Fingerprint' })}>
                <Select
                  dir="ltr"
                  value={typeof realitySettings?.fingerprint === 'string' ? realitySettings.fingerprint : '__none'}
                  onValueChange={v => patchReality({ fingerprint: v === '__none' ? undefined : v })}
                >
                  <SelectTrigger className="h-10 w-full min-w-0" dir="ltr">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent dir="ltr">
                    <SelectItem value="__none">Auto</SelectItem>
                    {FINGERPRINTS.map(fp => (
                      <SelectItem key={fp} value={fp}>
                        {fp}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FieldRow>

              <FieldRow label={t('coreEditor.field.publicKey', { defaultValue: 'Server Public Key' })} wide>
                <Input
                  key={String(realitySettings?.publicKey ?? '')}
                  dir="ltr"
                  className="h-10 w-full min-w-0 text-xs"
                  placeholder="Base64 encoded public key"
                  defaultValue={typeof realitySettings?.publicKey === 'string' ? realitySettings.publicKey : ''}
                  onBlur={e => patchReality({ publicKey: e.target.value || undefined })}
                />
              </FieldRow>

              <FieldRow label={t('coreEditor.field.shortId', { defaultValue: 'Short ID' })}>
                <Input
                  key={String(realitySettings?.shortId ?? '')}
                  dir="ltr"
                  className="h-10 w-full min-w-0 text-xs"
                  placeholder="Hex string (0–8 bytes)"
                  defaultValue={typeof realitySettings?.shortId === 'string' ? realitySettings.shortId : ''}
                  onBlur={e => patchReality({ shortId: e.target.value || undefined })}
                />
              </FieldRow>

              <FieldRow label={t('coreEditor.field.spiderX', { defaultValue: 'SpiderX Path' })}>
                <Input
                  key={String(realitySettings?.spiderX ?? '')}
                  dir="ltr"
                  className="h-10 w-full min-w-0 text-xs"
                  placeholder="/path?query"
                  defaultValue={typeof realitySettings?.spiderX === 'string' ? realitySettings.spiderX : ''}
                  onBlur={e => patchReality({ spiderX: e.target.value || undefined })}
                />
              </FieldRow>
            </>
  )
}
