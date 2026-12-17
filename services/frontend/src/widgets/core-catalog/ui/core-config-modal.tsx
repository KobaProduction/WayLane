import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Form } from '@/shared/ui/form'
import { useIsMobile } from '@/shared/lib/use-mobile'
import { Pencil, Cpu } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { type CoreConfigModalProps } from '../model/core-modal-model'
import { useCoreKeyTools } from '../model/use-core-key-tools'
import { useCoreDocument } from '../model/use-core-document'
import { useCoreTemplates } from '../model/use-core-templates'
import { useCoreConfigActions } from '../model/use-core-config-actions'
import { useCoreModalClose, useInitializeCoreModal, useCoreEditorEnvironment } from '../model/use-core-modal-lifecycle'
import { CoreKeyDialogs } from './core-key-dialogs'
import { CoreIdentityFields, CoreJsonPane, CoreWireGuardOptions } from './core-config-fields'
import { CoreXrayOptions } from './core-xray-options'
import { CoreGenerationTabs } from './core-generation-tabs'
import { CoreConfigActions, CoreDiscardDialog } from './core-config-actions'

export default function CoreConfigModal(props: CoreConfigModalProps) {
  const { t } = useTranslation()
  const { form, editingCore, isDialogOpen } = props
  const isMobile = useIsMobile()
  const tools = useCoreKeyTools()
  const document = useCoreDocument(form)
  const templates = useCoreTemplates(form, document, tools.setGeneratedWireGuardKeyPair)
  const actions = useCoreConfigActions(props)
  const { isCodeEditorFullscreen, setIsCodeEditorFullscreen } = useCoreModalClose(isDialogOpen, document, tools)
  useInitializeCoreModal(isDialogOpen, form, editingCore, isMobile)
  useCoreEditorEnvironment(isMobile)
  const canSave = !props.saveBlockedReason && document.validation.isValid && document.unknownApiServices.length === 0

  return (
    <>
      <CoreKeyDialogs tools={tools} />
      <Dialog open={isDialogOpen} onOpenChange={actions.handleDialogOpenChange}>
        <DialogContent className="h-full w-full max-w-5xl md:h-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {editingCore ? <Pencil className="h-5 w-5" /> : <Cpu className="h-5 w-5" />}
              <span>{editingCore ? t('coreConfigModal.editCore') : t('coreConfigModal.addConfig')}</span>
            </DialogTitle>
          </DialogHeader>

          <Form {...form}>
          <form onSubmit={form.handleSubmit(actions.onSubmit, actions.onInvalidSubmit)} className="space-y-4">
            <div className="-mr-4 max-h-[78dvh] space-y-4 overflow-y-auto px-2 pr-4 sm:max-h-[75dvh]">
              <div className="grid grid-cols-1 gap-4 md:h-full md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:gap-6">
                <CoreJsonPane form={form} document={document} isDialogOpen={isDialogOpen} setIsCodeEditorFullscreen={setIsCodeEditorFullscreen} />
                <div className="space-y-4">
                  <CoreIdentityFields form={form} applyBackendTemplate={templates.applyBackendTemplate} />
                  <CoreWireGuardOptions isXrayBackend={document.isXrayBackend} tools={tools} {...templates} />
                  {document.isXrayBackend && <>
                    <CoreXrayOptions form={form} document={document} />
                    <CoreGenerationTabs tools={tools} />
                  </>}
                </div>
              </div>
            </div>
            {!isCodeEditorFullscreen && (
              <CoreConfigActions {...props} isSaving={actions.isSaving} handleDialogOpenChange={actions.handleDialogOpenChange} canSave={canSave} />
            )}
          </form>
        </Form>
        </DialogContent>
      </Dialog>
      <CoreDiscardDialog {...actions} />
    </>
  )
}
