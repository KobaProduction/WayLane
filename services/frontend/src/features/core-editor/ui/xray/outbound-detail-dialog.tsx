
import { Button } from '@/shared/ui/button'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { OutboundSpecialProtocolSettings } from './outbound-special-protocol-settings'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { JsonCodeEditorPanel } from '../shared/json-code-editor-panel'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { cn } from '@/shared/lib/utils'
import { ArrowDownToLine, Pencil, Plus } from 'lucide-react'
import type { ControllerRenderProps } from 'react-hook-form'
import type { Outbound } from '@waylane/xray-config-kit'
import { K_TAG, K_SEND, K_PROTO, PROXY_ENDPOINT_PROTOCOLS, proxyProtocols } from './outbound-section-values'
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
  const dir = useDirDetection()
  const { t, ob, outboundDialogTab, changeTab, outboundJsonText, setOutboundJsonText, detailOpen } = model
  if (!ob || ob.protocol === 'unmanaged') return null
  return (
    <Tabs dir={dir} value={outboundDialogTab} onValueChange={changeTab} className="w-full space-y-4">
      <OutboundImportLink model={model} />
            <TabsList className="mx-auto grid h-11 w-full max-w-xs grid-cols-2 gap-1 p-1">
              <TabsTrigger value="form" className="h-9 rounded-sm px-4 py-1 text-xs">
                {t('coreEditor.outbound.tabForm', { defaultValue: 'Form' })}
              </TabsTrigger>
              <TabsTrigger value="json" className="h-9 rounded-sm px-4 py-1 text-xs">
                {t('coreEditor.outbound.tabJson', { defaultValue: 'Advanced' })}
              </TabsTrigger>
            </TabsList>
      {/* Only mount the active panel; the other editor does not own this draft. */}
      {outboundDialogTab === 'form' ? <OutboundFormPanel model={model} ob={ob} /> : (
              <div key="outbound-json-panel" className="ring-offset-background focus-visible:ring-ring mt-2 pb-1 focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none">
                <JsonCodeEditorPanel value={outboundJsonText} onChange={setOutboundJsonText} dialogOpen={detailOpen} />
              </div>
      )}
    </Tabs>
  )
}

function OutboundTagField({ model, ob }: FormPart) {
  const { form, t, isTagDuplicate, setDuplicateTagError, patchOutbound } = model
  function updateTag(value: string) {
    if (isTagDuplicate(value)) return setDuplicateTagError(value)
    form.clearErrors(K_TAG)
    patchOutbound({ ...ob, tag: value } as Outbound)
  }
  return (
                      <FormField
                        control={form.control}
                        name={K_TAG}
                        render={({ field, fieldState }) => (
                          <FormItem>
                            <FormLabel>{t('coreEditor.field.tag', { defaultValue: 'Tag' })}</FormLabel>
                            <FormControl>
                              <Input
                                {...field}
                                className="h-10"
                                isError={!!fieldState.error}
                                onChange={event => {
                                  field.onChange(event.target.value)
                                  updateTag(event.target.value)
                                }}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
  )
}

function OutboundProtocolSelect({ model, field }: Part & { field: ControllerRenderProps<Record<string, string>> }) {
  const { t, changeProtocol } = model
  return (
    <FormItem>
      <FormLabel>{t('coreEditor.field.protocol', { defaultValue: 'Protocol' })}</FormLabel>
      <Select
        dir="ltr"
        value={field.value}
        onValueChange={value => {
          field.onChange(value)
          changeProtocol(value)
        }}
      >
        <FormControl>
          <SelectTrigger className="h-10 w-full min-w-0" dir="ltr">
            <SelectValue />
          </SelectTrigger>
        </FormControl>
        <SelectContent dir="ltr">
          <SelectItem value="direct">Freedom — direct</SelectItem>
          <SelectItem value="block">Blackhole — block</SelectItem>
          <SelectItem value="dns">DNS</SelectItem>
          {proxyProtocols.map(p => (
            <SelectItem key={p} value={p}>
              {p}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

function OutboundProtocolField({ model }: Part) {
  return (
    <FormField
      control={model.form.control}
      name={K_PROTO}
      render={({ field }) => <OutboundProtocolSelect model={model} field={field} />}
    />
  )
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
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <OutboundTagField model={model} ob={ob} />
      <OutboundProtocolField model={model} />
      <SendThroughField model={model} ob={ob} />
    </div>
  )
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
    form, patchOutbound, t, outbounds, outboundStreamIssues, reportInvalidStreamInputs } = model
  if (!showOutboundStackedAccordions) return null
  const dialerProxyTagOptions = outbounds.map(row => row.tag).filter((tag): tag is string => typeof tag === 'string' && tag !== ob.tag)
  return (
                      <OutboundStackedAccordion streamBlockingKey={streamAccordionBlockingKey}>
                        {showOutboundStreamSettingsAccordion && (
                          <OutboundStreamSettingsAccordion
                            ob={ob}
                            obStreamSettings={obStreamSettings}
                            form={form}
                            patchOutbound={patchOutbound}
                            t={t}
                            dialerProxyTagOptions={dialerProxyTagOptions}
                            streamIssues={outboundStreamIssues}
                            onInvalidInputsChange={fields => reportInvalidStreamInputs('xdrive', fields)}
                          />
                        )}
                        {showStandaloneOutboundSockoptAccordion && (
                          <OutboundSockoptAccordion
                            ob={ob}
                            patchOutbound={patchOutbound}
                            t={t}
                            dialerProxyTagOptions={dialerProxyTagOptions}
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
    draftOutbound, ob, uriDraft, outboundDialogTab, outboundJsonText, commitAddOutbound, commitEditOutbound } = model
  return (
      <CoreEditorFormDialog
        persistValidationPathPrefix={dialogMode === 'edit' ? `/outbounds/${selected + 1}` : undefined}
        isDialogOpen={detailOpen}
        onOpenChange={handleDetailOpenChange}
        initialData={
          dialogMode === 'add'
            ? { outbound: initialDraftRef.current, uriDraft: '', tab: 'form', json: '' }
            : { outbound: editOriginalOutbound, uriDraft: '', tab: 'form', json: '' }
        }
        getCurrentData={() => ({ outbound: draftOutbound ?? ob, uriDraft, tab: outboundDialogTab, json: outboundJsonText })}
        discardTitle={
          dialogMode === 'add' ? t('coreEditor.outbound.discardDraftTitle', { defaultValue: 'Discard new outbound?' }) : t('coreEditor.outbound.discardEditTitle', { defaultValue: 'Discard changes?' })
        }
        discardDescription={
          dialogMode === 'add'
            ? t('coreEditor.outbound.discardDraftDescription', { defaultValue: 'This outbound is not in the list yet. Closing without adding will discard your changes.' })
            : t('coreEditor.outbound.discardEditDescription', { defaultValue: 'Your modifications to this outbound will be lost if you close now.' })
        }
        discardActionLabel={t('coreEditor.outbound.discardDraftAction', { defaultValue: 'Discard' })}
        leadingIcon={dialogMode === 'add' ? <Plus className="h-5 w-5 shrink-0" /> : <Pencil className="h-5 w-5 shrink-0" />}
        title={dialogMode === 'add' ? t('coreEditor.outbound.dialogTitleAdd', { defaultValue: 'Add outbound' }) : t('coreEditor.outbound.dialogTitleEdit', { defaultValue: 'Edit outbound' })}
        size="md"
        footerExtra={
          dialogMode === 'add' && draftOutbound ? (
            <Button type="button" className="sm:min-w-[88px]" onClick={commitAddOutbound}>
              {t('coreEditor.outbound.addToList', { defaultValue: 'Add to list' })}
            </Button>
          ) : ob?.protocol !== 'unmanaged' && dialogMode === 'edit' ? (
            <Button type="button" className="sm:min-w-[88px]" onClick={commitEditOutbound}>
              {t('modify')}
            </Button>
          ) : undefined
        }
      >
        {ob?.protocol === 'unmanaged' && (
          <p className="text-muted-foreground text-sm">{t('coreEditor.outbound.unmanagedHint', { defaultValue: 'This outbound is managed as raw JSON in Advanced.' })}</p>
        )}
      <OutboundDialogContent model={model} />
    </CoreEditorFormDialog>
  )
}
