import { CodeEditorPanel } from '@/shared/ui/code-editor-panel'
import type { ClientTemplateFormValues } from '../model/client-template-form'
import { DEFAULT_TEMPLATE_CONTENT } from '../model/client-template-form'
import { useDraftExit } from '@/shared/lib/use-draft-exit'
import { useGuardedFormSubmit } from '@/shared/lib/use-guarded-form-submit'
import { DraftExitConfirmation } from '@/shared/ui/draft-exit-confirmation'
import { Button } from '@/shared/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { LoaderButton } from '@/shared/ui/loader-button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import useDirDetection from '@/shared/lib/use-dir-detection'
import { cn } from '@/shared/lib/utils'
import { ClientTemplateType, useCreateClientTemplate, useModifyClientTemplate } from '@/shared/api/generated'
import { queryClient } from '@/shared/lib/query-client'
import { Pencil, FileCode2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { UseFormReturn } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

const TEMPLATE_TYPE_LABELS: Record<string, string> = {
  [ClientTemplateType.clash_subscription]: 'Clash Subscription',
  [ClientTemplateType.xray_subscription]: 'Xray Subscription',
  [ClientTemplateType.singbox_subscription]: 'SingBox Subscription',
  [ClientTemplateType.user_agent]: 'User Agent',
  [ClientTemplateType.grpc_user_agent]: 'gRPC User Agent',
}

const isYamlType = (templateType: string) => templateType === ClientTemplateType.clash_subscription

interface ValidationResult {
  isValid: boolean
  error?: string
}

interface ClientTemplateModalProps {
  isDialogOpen: boolean
  onSaved: () => void
  form: UseFormReturn<ClientTemplateFormValues>
  editingTemplate: boolean
  editingTemplateId?: number
  restoreFocus: () => void
}

type Translate = ReturnType<typeof useTranslation>['t']
type ClientForm = UseFormReturn<ClientTemplateFormValues>

function validateClientContent(value: string, isYaml: boolean, t: Translate): ValidationResult {
  if (!value.trim()) return { isValid: false, error: t('clientTemplates.contentRequired', { defaultValue: 'Content is required' }) }
  if (isYaml) return { isValid: true }
  try {
    JSON.parse(value)
    return { isValid: true }
  } catch (error) {
    return {
      isValid: false,
      error: error instanceof Error ? error.message : t('clientTemplates.invalidJson', { defaultValue: 'Invalid JSON' }),
    }
  }
}

function useClientEditor(props: ClientTemplateModalProps) {
  const { t } = useTranslation()
  const { isDialogOpen, form } = props
  const [isCodeEditorFullscreen, setIsCodeEditorFullscreen] = useState(false)
  const [validation, setValidation] = useState<ValidationResult>({ isValid: true })
  const templateType = form.watch('template_type')
  const isYaml = isYamlType(templateType)
  const { validateContent, handleEditorValidation } = useEditorValidation(form, isYaml, t, setValidation)
  useEditorReset(isDialogOpen, templateType, setValidation, setIsCodeEditorFullscreen)
  const types = useClientTypeDrafts(form, isDialogOpen, templateType)
  return { isCodeEditorFullscreen, setIsCodeEditorFullscreen, validation, setValidation, isYaml, validateContent, handleEditorValidation, ...types }
}

function useEditorValidation(form: ClientForm, isYaml: boolean, t: Translate, setValidation: (value: ValidationResult) => void) {
  const validateContent = useCallback((value: string, showToast = false) => {
    const validation = validateClientContent(value, isYaml, t)
    setValidation(validation)
    if (showToast && validation.error) toast.error(validation.error)
    return validation.isValid
  }, [isYaml, setValidation, t])
  const handleEditorValidation = useCallback((markers: { message: string }[]) => {
    if (!isYaml && markers.length > 0) setValidation({ isValid: false, error: markers[0].message })
    else validateContent(form.getValues().content)
  }, [form, isYaml, setValidation, validateContent])
  return { validateContent, handleEditorValidation }
}

function useEditorReset(
  isDialogOpen: boolean, templateType: ClientTemplateType,
  setValidation: (value: ValidationResult) => void,
  setIsCodeEditorFullscreen: (value: boolean) => void,
) {
  useEffect(() => { setValidation({ isValid: true }) }, [setValidation, templateType])

  useEffect(() => {
    if (!isDialogOpen) {
      setIsCodeEditorFullscreen(false)
      setValidation({ isValid: true })
    }
  }, [isDialogOpen, setIsCodeEditorFullscreen, setValidation])
}

function useClientTypeDrafts(form: ClientForm, open: boolean, type: ClientTemplateType) {
  const drafts = useRef(new Map<ClientTemplateType, string>())
  useEffect(() => { if (!open) drafts.current.clear() }, [open])
  const changeType = (next: ClientTemplateType) => {
    const current = form.getValues('template_type')
    if (next === current) return
    drafts.current.set(current, form.getValues('content'))
    form.setValue('template_type', next, { shouldDirty: true })
    form.setValue('content', drafts.current.get(next) ?? DEFAULT_TEMPLATE_CONTENT[next], { shouldDirty: true })
  }
  const hasAlternateDraft = [...drafts.current].some(([key, value]) => key !== type && value !== DEFAULT_TEMPLATE_CONTENT[key])
  return { changeType, hasAlternateDraft }
}

function formatClientContent(values: ClientTemplateFormValues, editor: ClientEditor, t: Translate) {
  if (!editor.validateContent(values.content, true)) return null
  if (isYamlType(values.template_type)) return values.content
  try {
    return JSON.stringify(JSON.parse(values.content), null, 2)
  } catch {
    const errorMessage = t('clientTemplates.invalidJson', { defaultValue: 'Invalid JSON' })
    editor.setValidation({ isValid: false, error: errorMessage })
    toast.error(errorMessage)
    return null
  }
}

function reportSaveFailure(t: Translate, error: unknown) {
  const response = error as { response?: { _data?: { detail?: unknown }; data?: { detail?: unknown } }; message?: unknown } | undefined
  const detail = response?.response?._data?.detail || response?.response?.data?.detail || response?.message
  toast.error(t('error', { defaultValue: 'Error' }), {
    description: typeof detail === 'string' ? detail : t('clientTemplates.saveFailed', { defaultValue: 'Failed to save template' }),
  })
}

type ClientEditor = ReturnType<typeof useClientEditor>
type ClientMutations = {
  create: ReturnType<typeof useCreateClientTemplate>
  modify: ReturnType<typeof useModifyClientTemplate>
}

async function commitClientTemplate(mutations: ClientMutations, values: ClientTemplateFormValues, content: string, templateId: number | undefined, t: Translate) {
  const data = { name: values.name, content, is_default: values.is_default }
  if (templateId !== undefined) {
    await mutations.modify.mutateAsync({ templateId, data })
    toast.success(t('success', { defaultValue: 'Success' }), {
      description: t('clientTemplates.updateSuccess', { name: values.name, defaultValue: 'Template "{{name}}" updated successfully' }),
    })
  } else {
    await mutations.create.mutateAsync({ data: { ...data, template_type: values.template_type } })
    toast.success(t('success', { defaultValue: 'Success' }), {
      description: t('clientTemplates.createSuccess', { name: values.name, defaultValue: 'Template "{{name}}" created successfully' }),
    })
  }
}

function useClientSubmit(props: ClientTemplateModalProps, editor: ClientEditor, t: Translate) {
  const { form, editingTemplate, editingTemplateId, onSaved } = props
  const create = useCreateClientTemplate()
  const modify = useModifyClientTemplate()
  return useGuardedFormSubmit(form, async values => {
    const content = formatClientContent(values, editor, t)
    if (content === null) return
    try {
      await commitClientTemplate({ create, modify }, values, content, editingTemplate ? editingTemplateId : undefined, t)
      void queryClient.invalidateQueries({ queryKey: ['/api/client_templates'] })
      onSaved()
    } catch (error) {
      reportSaveFailure(t, error)
    }
  })
}

function ClientEditorField({ form, editor, isDialogOpen, readOnly }: { form: ClientForm; editor: ClientEditor; isDialogOpen: boolean; readOnly: boolean }) {
  const { isYaml, validateContent, handleEditorValidation, setIsCodeEditorFullscreen, validation } = editor
  return (
      <div className="flex flex-col md:order-first">
        <div className="flex flex-col space-y-4 md:h-full">
          <FormField
            control={form.control}
            name="content"
            render={({ field }) => (
              <FormItem className="md:flex md:h-full md:flex-col">
                <FormControl className="md:flex md:flex-1">
                  <CodeEditorPanel
                    value={field.value || ''}
                    language={isYaml ? 'yaml' : 'json'}
                    onChange={value => {
                      field.onChange(value)
                      validateContent(value)
                    }}
                    onValidate={handleEditorValidation}
                    readOnly={readOnly} enableFullscreen={!readOnly}
                    dialogOpen={isDialogOpen}
                    onFullscreenChange={setIsCodeEditorFullscreen}
                    embeddedContainerClassName="h-[calc(50vh-1rem)] sm:h-[calc(55vh-1rem)] md:min-h-[450px]"
                  />
                </FormControl>
                {validation.error && !validation.isValid && <FormMessage>{validation.error}</FormMessage>}
              </FormItem>
            )}
          />
        </div>
      </div>
  )
}

function ClientTemplateFields({ form, editingTemplate, changeType }: { form: ClientForm; editingTemplate: boolean; changeType: ClientEditor['changeType'] }) {
  const { t } = useTranslation()
  return (
      <div className="space-y-4">
        <FormField
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('name')}</FormLabel>
              <FormControl>
                <Input {...field} placeholder={t('clientTemplates.namePlaceholder', { defaultValue: 'Template name' })} isError={!!form.formState.errors.name} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="template_type"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t('clientTemplates.templateType', { defaultValue: 'Template Type' })}</FormLabel>
              <Select onValueChange={changeType} value={field.value} disabled={editingTemplate}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue placeholder={t('clientTemplates.selectType', { defaultValue: 'Select type' })} />
                  </SelectTrigger>
                </FormControl>
                <SelectContent>
                  {Object.values(ClientTemplateType).map(type => (
                    <SelectItem key={type} value={type}>
                      {TEMPLATE_TYPE_LABELS[type] || type}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="is_default"
          render={({ field }) => (
            <FormItem className="flex flex-row items-center justify-between rounded-lg border p-3">
              <div className="space-y-1">
                <FormLabel className="cursor-pointer">{t('clientTemplates.isDefault', { defaultValue: 'Set as default' })}</FormLabel>
                <p className="text-muted-foreground text-xs">{t('clientTemplates.isDefaultDescription', { defaultValue: 'Use this template automatically for matching output type.' })}</p>
              </div>
              <FormControl>
                <Switch checked={!!field.value} onCheckedChange={field.onChange} />
              </FormControl>
            </FormItem>
          )}
        />
      </div>
  )
}

export default function ClientTemplateModal(props: ClientTemplateModalProps) {
  const { isDialogOpen, onSaved, form, editingTemplate } = props
  const { t } = useTranslation()
  const dir = useDirDetection()
  const editor = useClientEditor(props)
  const { onSubmit, isPending, isSaving } = useClientSubmit(props, editor, t)
  const exit = useDraftExit({ open: isDialogOpen, dirty: form.formState.isDirty || editor.hasAlternateDraft, busy: isPending, isSaving, finishClose: onSaved })
  const { isCodeEditorFullscreen, validation } = editor
  const title = editingTemplate ? t('clientTemplates.editTemplate', { defaultValue: 'Edit Client Template' }) : t('clientTemplates.addTemplate', { defaultValue: 'Add Client Template' })

  return <>
    <Dialog open={isDialogOpen} onOpenChange={open => { if (!open) exit.requestClose() }}>
      <DialogContent className={cn('h-full w-full max-w-5xl md:h-auto', dir === 'rtl' && 'rtl')}
        showCloseButton={!isPending}
        onOpenAutoFocus={event => { event.preventDefault(); form.setFocus('name') }}
        onCloseAutoFocus={event => { event.preventDefault(); props.restoreFocus() }}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {editingTemplate ? <Pencil className="h-5 w-5" /> : <FileCode2 className="h-5 w-5" />}
            <span>{title}</span>
          </DialogTitle>
          <DialogDescription className="sr-only">{t('clientTemplates.modalDescription', { defaultValue: 'Create or edit a client template and adjust its content.' })}</DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={onSubmit} className="space-y-4">
            <div className="-mr-4 max-h-[80dvh] space-y-4 overflow-y-auto px-2 pr-4 pb-2 sm:max-h-[75dvh]">
              <fieldset disabled={isPending} className="grid min-w-0 grid-cols-1 gap-4 md:h-full md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:gap-6">
                <ClientTemplateFields form={form} editingTemplate={editingTemplate} changeType={editor.changeType} />
                <ClientEditorField form={form} editor={editor} readOnly={isPending} isDialogOpen={isDialogOpen} />
              </fieldset>
            </div>

            {!isCodeEditorFullscreen && (
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={exit.requestClose} disabled={isPending}>
                  {t('cancel')}
                </Button>
                <LoaderButton type="submit" isLoading={isPending} disabled={!validation.isValid || isPending} loadingText={t('saving', { defaultValue: 'Saving...' })}>
                  {editingTemplate ? t('modify') : t('create')}
                </LoaderButton>
              </div>
            )}
          </form>
        </Form>
      </DialogContent>
    </Dialog>
    <DraftExitConfirmation exit={exit} />
  </>
}
