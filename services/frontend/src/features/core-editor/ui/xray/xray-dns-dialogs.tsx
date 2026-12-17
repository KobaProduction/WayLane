
import { Button } from '@/shared/ui/button'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { StringArrayPopoverInput } from '@/shared/ui/string-array-popover-input'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import { Pencil, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { QUERY_STRATEGY_OPTIONS, QUERY_STRATEGY_INHERIT, entryToForm, type XrayDnsEditor, type ServerFormValues } from '../../model/use-xray-dns-editor'
import type { ControllerRenderProps } from 'react-hook-form'

type DnsPart = { editor: XrayDnsEditor }
type ServerForm = XrayDnsEditor['server']['serverForm']

function DnsServerIdentityFields({ serverForm }: { serverForm: ServerForm }) {
  const { t } = useTranslation()
  return (
    <>
      <FormField
        control={serverForm.control}
        name="address"
        render={({ field }) => (
          <FormItem className="min-w-0 sm:col-span-2">
            <FormLabel className="text-xs font-medium">{t('coreEditor.dns.server.address', { defaultValue: 'Address' })}</FormLabel>
            <FormControl>
              <Input {...field} dir="ltr" placeholder="8.8.8.8 / https://1.1.1.1/dns-query / tcp://1.1.1.1" className="text-xs" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={serverForm.control}
        name="port"
        render={({ field }) => (
          <FormItem className="min-w-0">
            <FormLabel className="text-xs font-medium">{t('coreEditor.dns.server.port', { defaultValue: 'Port' })}</FormLabel>
            <FormControl>
              <Input {...field} dir="ltr" inputMode="numeric" placeholder="53" className="text-xs" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={serverForm.control}
        name="tag"
        render={({ field }) => (
          <FormItem className="min-w-0">
            <FormLabel className="text-xs font-medium">{t('coreEditor.dns.server.tag', { defaultValue: 'Tag' })}</FormLabel>
            <FormControl>
              <Input {...field} dir="ltr" placeholder={t('coreEditor.dns.server.tagPlaceholder', { defaultValue: 'optional' })} className="text-xs" />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={serverForm.control}
        name="queryStrategy"
        render={({ field }) => (
          <FormItem className="min-w-0 sm:col-span-2">
            <FormLabel className="text-xs font-medium">{t('coreEditor.dns.server.queryStrategy', { defaultValue: 'Query Strategy' })}</FormLabel>
            <Select value={field.value} onValueChange={v => field.onChange(v)}>
              <SelectTrigger className="h-10" dir="ltr">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={QUERY_STRATEGY_INHERIT}>{t('coreEditor.dns.server.inheritGlobal', { defaultValue: 'Inherit global' })}</SelectItem>
                {QUERY_STRATEGY_OPTIONS.map(opt => (
                  <SelectItem key={opt} value={opt}>
                    {opt}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        )}
      />
    </>
  )
}

function DnsDomainsField({ field }: { field: ControllerRenderProps<ServerFormValues, 'domains'> }) {
  const { t } = useTranslation()
  return (
    <FormItem className="min-w-0 sm:col-span-2">
      <FormLabel className="text-xs font-medium">{t('coreEditor.dns.server.domains', { defaultValue: 'Domains' })}</FormLabel>
      <FormControl>
        <StringArrayPopoverInput
          value={field.value}
          onChange={field.onChange}
          placeholder={t('coreEditor.dns.server.domainsPlaceholder', {
            defaultValue: 'Add domain (e.g. geosite:netflix)',
          })}
          addPlaceholder={t('coreEditor.dns.server.domainsAddPlaceholder', {
            defaultValue: 'domain:example.com',
          })}
          addButtonLabel={t('add', { defaultValue: 'Add' })}
          itemsLabel={t('coreEditor.dns.server.domainsItemsLabel', { defaultValue: 'Domains' })}
          emptyMessage={t('coreEditor.dns.server.domainsEmpty', { defaultValue: 'No domains added.' })}
        />
      </FormControl>
      <FormMessage />
    </FormItem>
  )
}

function DnsServerMatchingFields({ serverForm }: { serverForm: ServerForm }) {
  const { t } = useTranslation()
  return (
    <>
      <FormField control={serverForm.control} name="domains" render={({ field }) => <DnsDomainsField field={field} />} />
      <FormField
        control={serverForm.control}
        name="expectedIPs"
        render={({ field }) => (
          <FormItem className="min-w-0 sm:col-span-2">
            <FormLabel className="text-xs font-medium">{t('coreEditor.dns.server.expectedIPs', { defaultValue: 'Expected IPs' })}</FormLabel>
            <FormControl>
              <StringArrayPopoverInput
                value={field.value}
                onChange={field.onChange}
                placeholder={t('coreEditor.dns.server.expectedIPsPlaceholder', {
                  defaultValue: 'Add IP / CIDR (e.g. geoip:cn)',
                })}
                addPlaceholder="geoip:cn"
                addButtonLabel={t('add', { defaultValue: 'Add' })}
                itemsLabel={t('coreEditor.dns.server.expectedIPsItemsLabel', { defaultValue: 'IPs' })}
                emptyMessage={t('coreEditor.dns.server.expectedIPsEmpty', { defaultValue: 'No IPs added.' })}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={serverForm.control}
        name="skipFallback"
        render={({ field }) => (
          <FormItem className="flex flex-row items-start justify-between gap-3 rounded-md border p-3 sm:col-span-2">
            <div className="min-w-0 space-y-1">
              <FormLabel className="text-xs font-medium">{t('coreEditor.dns.server.skipFallback', { defaultValue: 'Skip fallback' })}</FormLabel>
              <p className="text-muted-foreground text-[11px]">
                {t('coreEditor.dns.server.skipFallbackHint', {
                  defaultValue: 'Skip this server during DNS fallback queries.',
                })}
              </p>
            </div>
            <FormControl>
              <Switch checked={!!field.value} onCheckedChange={field.onChange} />
            </FormControl>
          </FormItem>
        )}
      />
    </>
  )
}

export function DnsServerDialog({ editor }: DnsPart) {
  const { t } = useTranslation()
  const { profile } = editor
  const { dialogMode, serverDialogOpen, selectedServerIdx, serverForm, initialDraftRef, commitServer, onServerDialogChange } = editor.server
  return (
    <CoreEditorFormDialog
      persistValidationPathPrefix={dialogMode === 'edit' ? `/dns/servers/${selectedServerIdx}` : undefined}
      isDialogOpen={serverDialogOpen}
      onOpenChange={onServerDialogChange}
      initialData={dialogMode === 'add' ? entryToForm(initialDraftRef.current) : entryToForm(profile?.dns?.servers?.[selectedServerIdx] ?? null)}
      getCurrentData={() => serverForm.getValues()}
      discardTitle={dialogMode === 'add' ? t('coreEditor.dns.discardDraftTitle', { defaultValue: 'Discard new DNS server?' }) : t('coreEditor.dns.discardDraftTitle', { defaultValue: 'Discard changes?' })}
      discardDescription={dialogMode === 'add' ? t('coreEditor.dns.discardDraftDescription', { defaultValue: 'This server is not in the list yet. Closing without adding will discard your changes.' }) : t('coreEditor.dns.discardDraftDescription', { defaultValue: 'Your modifications will be lost if you close now.' })}
      discardActionLabel={t('coreEditor.dns.discardDraftAction', { defaultValue: 'Discard' })}
      leadingIcon={dialogMode === 'add' ? <Plus className="h-5 w-5 shrink-0" /> : <Pencil className="h-5 w-5 shrink-0" />}
      title={dialogMode === 'add' ? t('coreEditor.dns.dialogAddServer', { defaultValue: 'Add DNS server' }) : t('coreEditor.dns.dialogEditServer', { defaultValue: 'Edit DNS server' })}
      size="md"
      footerExtra={
        <Button type="button" className="sm:min-w-[88px]" onClick={commitServer}>
          {dialogMode === 'add' ? t('coreEditor.dns.addToList', { defaultValue: 'Add to list' }) : t('modify')}
        </Button>
      }
    >
      <Form {...serverForm}>
        <form className="grid gap-4 pb-2 sm:grid-cols-2" onSubmit={e => e.preventDefault()}>
          <DnsServerIdentityFields serverForm={serverForm} />
          <DnsServerMatchingFields serverForm={serverForm} />
        </form>
      </Form>
    </CoreEditorFormDialog>
  )
}

export function DnsHostDialog({ editor }: DnsPart) {
  const { t } = useTranslation()
  const { hostDialogOpen, setHostDialogOpen, hostInitialDraftRef, hostForm, hostDialogMode, commitHost } = editor.host
  return (
    <CoreEditorFormDialog
      isDialogOpen={hostDialogOpen}
      onOpenChange={setHostDialogOpen}
      initialData={hostInitialDraftRef.current}
      getCurrentData={() => hostForm.getValues()}
      discardTitle={hostDialogMode === 'add' ? t('coreEditor.dns.discardDraftTitle', { defaultValue: 'Discard new host?' }) : t('coreEditor.dns.discardDraftTitle', { defaultValue: 'Discard changes?' })}
      discardDescription={hostDialogMode === 'add' ? t('coreEditor.dns.discardDraftDescription', { defaultValue: 'This host mapping is not saved yet. Closing without adding will discard your changes.' }) : t('coreEditor.dns.discardDraftDescription', { defaultValue: 'Your modifications to this host mapping will be lost if you close now.' })}
      discardActionLabel={t('coreEditor.dns.discardDraftAction', { defaultValue: 'Discard' })}
      leadingIcon={hostDialogMode === 'add' ? <Plus className="h-5 w-5 shrink-0" /> : <Pencil className="h-5 w-5 shrink-0" />}
      title={hostDialogMode === 'add' ? t('coreEditor.dns.dialogAddHost', { defaultValue: 'Add host mapping' }) : t('coreEditor.dns.dialogEditHost', { defaultValue: 'Edit host mapping' })}
      size="md"
      footerExtra={
        <Button type="button" className="sm:min-w-[88px]" onClick={commitHost}>
          {hostDialogMode === 'add' ? t('coreEditor.dns.addToList', { defaultValue: 'Add to list' }) : t('modify')}
        </Button>
      }
    >
      <Form {...hostForm}>
        <form className="grid gap-4 pb-2" onSubmit={e => e.preventDefault()}>
          <FormField
            control={hostForm.control}
            name="domain"
            render={({ field }) => (
              <FormItem className="min-w-0">
                <FormLabel className="text-xs font-medium">{t('coreEditor.dns.host.domain', { defaultValue: 'Domain' })}</FormLabel>
                <FormControl>
                  <Input {...field} dir="ltr" placeholder="domain:example.com / dns.google" className="text-xs" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={hostForm.control}
            name="addresses"
            render={({ field }) => (
              <FormItem className="min-w-0">
                <FormLabel className="text-xs font-medium">{t('coreEditor.dns.host.addresses', { defaultValue: 'Addresses' })}</FormLabel>
                <FormControl>
                  <StringArrayPopoverInput
                    value={field.value}
                    onChange={field.onChange}
                    placeholder={t('coreEditor.dns.host.addressesPlaceholder', {
                      defaultValue: 'Add IP or domain (one or more)',
                    })}
                    addPlaceholder="8.8.8.8 / 127.0.0.1"
                    addButtonLabel={t('add', { defaultValue: 'Add' })}
                    itemsLabel={t('coreEditor.dns.host.addressesItemsLabel', { defaultValue: 'Addresses' })}
                    emptyMessage={t('coreEditor.dns.host.addressesEmpty', { defaultValue: 'No addresses added.' })}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </form>
      </Form>
    </CoreEditorFormDialog>
  )
}
