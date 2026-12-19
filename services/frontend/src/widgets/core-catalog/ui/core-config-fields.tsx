import { CodeEditorPanel } from '@/shared/ui/code-editor-panel'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { useTranslation } from 'react-i18next'
import { type CoreForm } from '../model/core-modal-model'
import { type CoreDocument } from '../model/use-core-document'

export function CoreJsonPane({ form, document, isDialogOpen, setIsCodeEditorFullscreen }: { form: CoreForm; document: CoreDocument; isDialogOpen: boolean; setIsCodeEditorFullscreen: (full: boolean) => void }) {
  const { validation, handleAceEditorChange, handleEditorValidation } = document
  return (
    <div className="flex flex-col">
      <div className="flex flex-col space-y-4 md:h-full">
        {/* Form: Core configuration JSON */}
        <FormField
          control={form.control}
          name="config"
          render={({ field }) => (
            <FormItem className="md:flex md:h-full md:flex-col">
              <FormControl className="md:flex md:flex-1">
                <CodeEditorPanel
                  value={field.value || ''}
                  language="json"
                  onChange={value => handleAceEditorChange(value, field.onChange)}
                  onValidate={handleEditorValidation}
                  enableFullscreen
                  dialogOpen={isDialogOpen}
                  onFullscreenChange={setIsCodeEditorFullscreen}
                  embeddedContainerClassName="h-[calc(50vh-1rem)] sm:h-[calc(55vh-1rem)] md:h-[600px]"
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

function CoreNameField({ form }: { form: CoreForm }) {
  const { t } = useTranslation()
  return (
    <FormField
      control={form.control}
      name="name"
      render={({ field }) => (
        <FormItem>
          <FormLabel>{t('coreConfigModal.name')}</FormLabel>
          <FormControl>
            <Input
              isError={!!form.formState.errors.name}
              placeholder={form.formState.errors.name ? t('coreConfigModal.nameRequired', { defaultValue: 'Core name is required' }) : t('coreConfigModal.namePlaceholder')}
              {...field}
            />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

export function CoreIdentityFields({ form }: { form: CoreForm }) {
  const { t } = useTranslation()
  return <>
    <CoreNameField form={form} />
    <div className="space-y-1">
      <span className="text-sm font-medium">{t('coreConfigModal.backendType')}</span>
      <p>Xray</p>
    </div>
  </>
}
