
import { Button } from '@/shared/ui/button'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { EndpointIdentity } from '../shared/endpoint-identity'
import { OutboundSpecialProtocolSettings } from './outbound-special-protocol-settings'
import { EndpointForm } from '../shared/endpoint-form'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { cn } from '@/shared/lib/utils'
import { ArrowDownToLine } from 'lucide-react'
import { useController } from 'react-hook-form'
import type { Outbound } from '@waylane/xray-config-kit'
import { outboundOptions } from '../../lib/numeric-endpoints'
import { K_TAG, K_SEND, K_PROTO, PROXY_ENDPOINT_PROTOCOLS } from './outbound-section-values'
import type { XrayOutboundsEditor } from './use-xray-outbounds-editor'
import { OutboundProxyEndpointSection } from './outbound-proxy-endpoint-section'
import { ProtocolSettingsGrid } from './outbound-protocol-settings-grid'
import { OutboundStreamSettingsAccordion } from './outbound-stream-settings-view'
import { OutboundStackedAccordion, OutboundSockoptAccordion, OutboundFinalmaskAccordion, OutboundAdvancedAccordion } from './outbound-advanced-accordions'

type Part = { model: XrayOutboundsEditor }
type FormPart = Part & { ob: Outbound }

function OutboundImportLink({ model }: Part) {
  const dir = useDirDetection()
  const { t, uriDraft, setUriDraft, handleUriImport } = model
  return (
            <div className="space-y-1.5">
              <p className="text-muted-foreground text-xs font-medium">{t('coreEditor.outbound.linkLabel', { defaultValue: 'Import from share link' })}</p>
              <div className={cn('flex items-center gap-2', dir === 'rtl' && 'flex-row-reverse')}>
                <Input
                  value={uriDraft}
                  onChange={e => setUriDraft(e.target.value)}
                  placeholder={t('coreEditor.outbound.linkPlaceholder', {
                    defaultValue: 'vmess:// vless:// trojan:// ss:// hysteria2:// ...',
                  })}
                  className="text-xs"
                  dir="ltr"
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      handleUriImport()
                    }
                  }}
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  className="shrink-0"
                  onClick={handleUriImport}
                  aria-label={t('coreEditor.outbound.linkImportApply', { defaultValue: 'Apply share link' })}
                >
                  <ArrowDownToLine className="h-4 w-4" />
                </Button>
              </div>
            </div>
  )
}

function OutboundDialogContent({ model }: Part) {
  const { ob } = model
  if (!ob || ob.protocol === 'unmanaged') return null
  return <>
    <OutboundImportLink model={model} />
    <OutboundFormPanel model={model} ob={ob} />
  </>
}

function SendThroughField({ model, ob }: FormPart) {
  const { t, form, patchOutbound } = model
  if (!('sendThrough' in ob)) return null
  return (
                        <FormField
                          control={form.control}
                          name={K_SEND}
                          render={({ field }) => (
                            <FormItem className="sm:col-span-2">
                              <FormLabel>{t('coreEditor.field.sendThrough', { defaultValue: 'Send Through (local IP)' })}</FormLabel>
                              <FormControl>
                                <Input
                                  {...field}
                                  dir="ltr"
                                  className="h-10"
                                  placeholder="0.0.0.0"
                                  onChange={e => {
                                    const v = e.target.value
                                    field.onChange(v)
                                    patchOutbound({ ...ob, sendThrough: v || undefined } as Outbound)
                                  }}
                                />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />
  )
}

function OutboundIdentity({ model, ob }: FormPart) {
  const { form, isTagDuplicate, setDuplicateTagError, patchOutbound } = model
  const tag = useController({ control: form.control, name: K_TAG })
  const protocol = useController({ control: form.control, name: K_PROTO })
  function rename(value: string) {
    tag.field.onChange(value)
    if (isTagDuplicate(value)) return setDuplicateTagError(value)
    form.clearErrors(K_TAG)
    patchOutbound({ ...ob, tag: value } as Outbound)
  }
  return <>
    <EndpointIdentity name={{ ...tag.field, onChange: rename, error: tag.fieldState.error?.message }}
      protocol={{ value: protocol.field.value, options: outboundOptions,
        error: protocol.fieldState.error?.message, onValueChange: model.changeProtocol }} />
    <SendThroughField model={model} ob={ob} />
  </>
}

function OutboundSettings({ model, ob }: FormPart) {
  const { dialogMode, selected, patchOutbound, t, outboundStreamIssues, reportInvalidStreamInputs,
    visibility, settingsOrder, outboundCaps, form } = model
  const genericSettings = visibility?.settings && !['freedom', 'blackhole', 'dns'].includes(ob.protocol) && settingsOrder.length > 0
  return <>
                    {/* Keyed per outbound: the MASQUE box keeps its authentication choice in local state. */}
                    <OutboundSpecialProtocolSettings
                      key={`${dialogMode}:${selected}`}
                      ob={ob}
                      patchOutbound={patchOutbound}
                      t={t}
                      streamIssues={outboundStreamIssues}
                      onInvalidInputsChange={fields => reportInvalidStreamInputs('masque', fields)}
                    />

                    {/* ── Server / endpoint (replaces raw `vnext` / `servers` JSON) ── */}
                    {PROXY_ENDPOINT_PROTOCOLS.has(ob.protocol) && <OutboundProxyEndpointSection ob={ob} patchOutbound={patchOutbound} t={t} />}
    {genericSettings && <ProtocolSettingsGrid ob={ob} settingsOrder={settingsOrder} outboundCaps={outboundCaps} form={form} patchOutbound={patchOutbound} />}
  </>
}

function OutboundStreamSections({ model, ob }: FormPart) {
  const { showOutboundStackedAccordions, streamAccordionBlockingKey, showOutboundStreamSettingsAccordion,
    showStandaloneOutboundSockoptAccordion, showOutboundFinalmaskAccordion, obStreamSettings,
    form, patchOutbound, t, outboundStreamIssues, reportInvalidStreamInputs } = model
  if (!showOutboundStackedAccordions) return null
  return (
                      <OutboundStackedAccordion streamBlockingKey={streamAccordionBlockingKey}>
                        {showOutboundStreamSettingsAccordion && (
                          <OutboundStreamSettingsAccordion
                            ob={ob}
                            obStreamSettings={obStreamSettings}
                            form={form}
                            patchOutbound={patchOutbound}
                            t={t}
                            streamIssues={outboundStreamIssues}
                            onInvalidInputsChange={fields => reportInvalidStreamInputs('xdrive', fields)}
                          />
                        )}
                        {showStandaloneOutboundSockoptAccordion && (
                          <OutboundSockoptAccordion
                            ob={ob}
                            patchOutbound={patchOutbound}
                            t={t}
                          />
                        )}
                        {showOutboundFinalmaskAccordion && <OutboundFinalmaskAccordion ob={ob} patchOutbound={patchOutbound} t={t} />}
                        <OutboundAdvancedAccordion ob={ob} patchOutbound={patchOutbound} t={t} />
                      </OutboundStackedAccordion>
  )
}

function OutboundFormPanel({ model, ob }: FormPart) {
  const { settingsFormSeed, form } = model
  return (
              <div
                key={`outbound-form-panel-${ob.protocol}-${settingsFormSeed}`}
                className="ring-offset-background focus-visible:ring-ring mt-2 pb-1 focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
              >
                <Form {...form}>
                  <form className="flex flex-col gap-4" onSubmit={e => e.preventDefault()}>
      <OutboundIdentity model={model} ob={ob} />
      <OutboundSettings model={model} ob={ob} />
      <OutboundStreamSections model={model} ob={ob} />
                  </form>
                </Form>
              </div>
  )
}

export function OutboundDetailDialog({ model }: Part) {
  const { t, dialogMode, selected, detailOpen, handleDetailOpenChange, initialDraftRef, editOriginalOutbound,
    draftOutbound, ob, uriDraft, commitOutbound } = model
  return (
      <EndpointForm direction="outbound" creating={dialogMode === 'add'}
        persistValidationPathPrefix={dialogMode === 'edit' ? `/outbounds/${selected + 1}` : undefined}
        isDialogOpen={detailOpen}
        onOpenChange={handleDetailOpenChange}
        initialData={
          dialogMode === 'add'
            ? { outbound: initialDraftRef.current, uriDraft: '' }
            : { outbound: editOriginalOutbound, uriDraft: '' }
        }
        getCurrentData={() => ({ outbound: draftOutbound ?? ob, uriDraft })}
        onSubmit={draftOutbound && draftOutbound.protocol !== 'unmanaged' ? commitOutbound : undefined}
      >
        {ob?.protocol === 'unmanaged' && (
          <p className="text-muted-foreground text-sm">{t('coreEditor.outbound.unmanagedHint')}</p>
        )}
      <OutboundDialogContent model={model} />
    </EndpointForm>
  )
}
