import { useTranslation } from 'react-i18next'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Textarea } from '@/shared/ui/textarea'
import { Button } from '@/shared/ui/button'
import { LoaderButton } from '@/shared/ui/loader-button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { DatePicker } from '@/shared/ui/date-picker'
import { serializeDatePickerValue, toDatePickerDisplayDate } from '@/shared/lib/datePickerUtils'
import { Key, KeyRound, Pencil } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/shared/ui/alert'
import { Switch } from '@/shared/ui/switch'
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/shared/ui/accordion'
import { PermissionCountBadge, PermissionEditor } from '@/entities/admin-role'
import { useApiKeyModal, type ApiKeyModalProps } from '../model/use-api-key-modal'
import { ApiKeySecretRow } from './api-key-secret-row'

type ApiKeyModalModel = ReturnType<typeof useApiKeyModal>

function NewApiKeySecret({ createdKey, copied, copyToClipboard, handleOpenChange }: ApiKeyModalModel) {
  const { t } = useTranslation()
  return (
    <div className="space-y-4">
      <div className="-mr-4 max-h-[75dvh] space-y-4 overflow-y-auto px-2 pr-4 sm:max-h-[70dvh]">
        <Alert>
          <Key className="h-4 w-4" />
          <AlertTitle>{t('apiKeys.apiKey')}</AlertTitle>
          <AlertDescription>{t('apiKeys.apiKeyShowWarning')}</AlertDescription>
        </Alert>
        <ApiKeySecretRow secret={createdKey} copied={copied} onCopy={copyToClipboard} />
      </div>
      <DialogFooter className="pt-2">
        <Button onClick={() => handleOpenChange(false)}>
          {t('close')}
        </Button>
      </DialogFooter>
    </div>
  )
}

function ApiKeyOwnerField({ value, onChange, admins, loading }: {
  value?: number | null; onChange: (value: number) => void; admins: ApiKeyModalModel['admins']; loading: boolean
}) {
  const { t } = useTranslation()
  return (
    <FormItem>
      <FormLabel>{t('apiKeys.admin')}</FormLabel>
      <Select
        value={value ? String(value) : ''}
        onValueChange={value => onChange(Number(value))}
        disabled={loading}
      >
        <FormControl>
          <SelectTrigger>
            <SelectValue placeholder={t('apiKeys.selectAdmin')} />
          </SelectTrigger>
        </FormControl>
        <SelectContent>
          {admins.map(item => (
            <SelectItem key={item.id} value={String(item.id)}>
              {item.username}
            </SelectItem>
          ))}
          {loading && (
            <SelectItem value="__loading_admins__" disabled>
              {t('loading', { defaultValue: 'Loading...' })}
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      <FormDescription>
        {t('apiKeys.adminDescription', { defaultValue: 'The key will authenticate as this admin.' })}
      </FormDescription>
      <FormMessage />
    </FormItem>
  )
}

function ApiKeyBasics({ model, editingApiKey }: { model: ApiKeyModalModel; editingApiKey: ApiKeyModalProps['editingApiKey'] }) {
  const { t } = useTranslation()
  const { form, isOwner, admins, adminsQuery } = model
  return (
    <div className="grid grid-cols-1 items-stretch gap-4 sm:grid-cols-2">
      {isOwner && <FormField control={form.control} name="admin_id" render={({ field }) =>
        <ApiKeyOwnerField value={field.value} onChange={field.onChange} admins={admins} loading={adminsQuery.isLoading} />
      } />}

      <FormField
        control={form.control}
        name="name"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t('apiKeys.name')}</FormLabel>
            <FormControl>
              <Input placeholder={t('apiKeys.name')} autoComplete="off" {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={form.control}
        name="expire_date"
        render={({ field }) => (
          <FormItem className="flex flex-col">
            <FormLabel>{t('apiKeys.expireDate')}</FormLabel>
            <FormControl>
              <DatePicker
                mode="single"
                showTime
                useUtcTimestamp
                date={toDatePickerDisplayDate(field.value)}
                onDateChange={(date) => {
                  const value = date ? serializeDatePickerValue(date, { useUtcTimestamp: true }) : null
                  field.onChange(value)
                }}
                placeholder={t('apiKeys.expireDate')}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      {editingApiKey && (
        <FormField
          control={form.control}
          name="status"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('apiKeys.status')}</FormLabel>
              <Select value={field.value} onValueChange={field.onChange}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue placeholder={t('apiKeys.status')} />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  <SelectItem value="active">{t('status.active', { defaultValue: 'Active' })}</SelectItem>
                  <SelectItem value="disabled">{t('status.disabled', { defaultValue: 'Disabled' })}</SelectItem>
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />
      )}
    </div>
  )
}

function ApiKeyPermissionSection({ form, inheritPermissions, permissionState, visiblePermissionsValue, visiblePermissionCeiling }: ApiKeyModalModel) {
  const { t } = useTranslation()
  return (
    <Accordion type="single" collapsible className="!mt-0 flex w-full flex-col gap-y-3">
      <AccordionItem className="rounded-md border px-4 [&_[data-state=closed]]:no-underline [&_[data-state=open]]:no-underline" value="permissions">
        <AccordionTrigger>
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4" />
            <span>{t('adminRoles.permissions', { defaultValue: 'Permissions' })}</span>
            {!inheritPermissions && permissionState === 'ready' && <PermissionCountBadge permissions={visiblePermissionsValue} />}
          </div>
        </AccordionTrigger>
        <AccordionContent className="px-1 pt-1">
          <div className="space-y-3">
            <FormField
              control={form.control}
              name="inherit_permissions"
              render={({ field }) => (
                <FormItem className="flex cursor-pointer flex-row items-center justify-between space-y-0 rounded-lg border p-4" onClick={() => field.onChange(!field.value)}>
                  <div className="space-y-0.5">
                    <FormLabel className="text-base">{t('apiKeys.inheritPermissions', { defaultValue: 'Inherit admin permissions' })}</FormLabel>
                    <FormDescription>
                      {t('apiKeys.inheritPermissionsDescription', { defaultValue: "Use the owning admin's current role permissions. Disable to store custom permissions on this key." })}
                    </FormDescription>
                  </div>
                  <FormControl>
                    <div onClick={e => e.stopPropagation()}>
                      <Switch checked={!!field.value} onCheckedChange={field.onChange} />
                    </div>
                  </FormControl>
                </FormItem>
              )}
            />
            {!inheritPermissions && permissionState === 'ready' && (
              <PermissionEditor
                permissions={visiblePermissionsValue}
                onPermissionsChange={next => form.setValue('permissions', next, { shouldDirty: true })}
                allowedPermissions={visiblePermissionCeiling}
              />
            )}
          </div>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  )
}

function ApiKeyNoteField({ form }: Pick<ApiKeyModalModel, 'form'>) {
  const { t } = useTranslation()
  return (
    <div className="pt-0.5">
      <FormField
        control={form.control}
        name="note"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t('apiKeys.note')}</FormLabel>
            <FormControl>
              <Textarea placeholder={t('apiKeys.note')} rows={4} className="min-h-[96px] resize-y" {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  )
}

function PermissionLookupNotice({ permissionState, retryPermissions }: ApiKeyModalModel) {
  const { t } = useTranslation()
  if (permissionState === 'ready') return null
  return permissionState === 'loading' ? <p role="status">{t('loading')}</p> : (
    <div role="alert" className="space-y-2 text-sm text-destructive">
      <p>{t('catalogFeedback.permissionLoadFailed')}</p>
      <Button type="button" variant="outline" onClick={() => void retryPermissions()}>{t('catalogFeedback.retry')}</Button>
    </div>
  )
}

function ApiKeyEditorForm({ model, editingApiKey }: { model: ApiKeyModalModel; editingApiKey: ApiKeyModalProps['editingApiKey'] }) {
  const { t } = useTranslation()
  const { form, onSubmit, handleOpenChange, isSaving, permissionState } = model
  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <div className="-mr-4 max-h-[75dvh] space-y-4 overflow-y-auto px-2 pr-4 sm:max-h-[70dvh]">
          <ApiKeyBasics model={model} editingApiKey={editingApiKey} />
          <ApiKeyPermissionSection {...model} />
          <PermissionLookupNotice {...model} />
          <ApiKeyNoteField form={form} />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" disabled={isSaving} onClick={() => handleOpenChange(false)}>{t('cancel')}</Button>
          <LoaderButton type="submit" isLoading={isSaving} loadingText={editingApiKey ? t('modifying') : t('creating')} disabled={permissionState !== 'ready'}>
            {editingApiKey ? t('modify') : t('create')}
          </LoaderButton>
        </div>
      </form>
    </Form>
  )
}

export default function ApiKeyModal(props: ApiKeyModalProps) {
  const { t } = useTranslation()
  const model = useApiKeyModal(props)
  const { isDialogOpen, editingApiKey } = props
  return (
    <Dialog open={isDialogOpen} onOpenChange={open => { if (!model.isSaving) model.handleOpenChange(open) }}>
      <DialogContent className="h-auto max-w-[640px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {editingApiKey ? <Pencil className="h-5 w-5" /> : <KeyRound className="h-5 w-5" />}
            <span>{editingApiKey ? t('apiKeys.editKey') : t('apiKeys.createKey')}</span>
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t('apiKeys.description', { defaultValue: 'Manage API keys for programmatic access' })}
          </DialogDescription>
        </DialogHeader>
        {model.createdKey ? <NewApiKeySecret {...model} /> : <ApiKeyEditorForm model={model} editingApiKey={editingApiKey} />}
      </DialogContent>
    </Dialog>
  )
}
