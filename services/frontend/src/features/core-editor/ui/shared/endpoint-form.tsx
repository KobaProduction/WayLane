import { Pencil, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { CoreEditorFormDialog, type CoreEditorFormDialogProps } from './core-editor-form-dialog'

type Props = Pick<CoreEditorFormDialogProps, 'isDialogOpen' | 'onOpenChange' | 'initialData' | 'getCurrentData' |
  'persistValidationPathPrefix' | 'children' | 'description' | 'showDescription'> & {
  direction: 'inbound' | 'outbound'
  creating: boolean
  protocol?: string
  submitLabel?: string
  onSubmit?: () => void
  disabled?: boolean
}

export function EndpointForm({ direction, protocol, creating, disabled, onSubmit, submitLabel, ...dialog }: Props) {
  const { t } = useTranslation()
  const label = (key: string) => t(`coreEditor.${direction}.${key}`)
  const Icon = creating ? Plus : Pencil
  const title = creating ? t(`coreEditor.blaze.${direction}Add`) : label('dialogTitleEdit')
  return <CoreEditorFormDialog {...dialog} size="md"
    title={protocol ? `${title} · ${protocol}` : title}
    leadingIcon={<Icon className="size-5 shrink-0" aria-hidden />}
    inlinePersistValidation={!!dialog.persistValidationPathPrefix}
    discardTitle={label(creating ? 'discardDraftTitle' : 'discardEditTitle')}
    discardDescription={label(creating ? 'discardDraftDescription' : 'discardEditDescription')}
    discardActionLabel={t('discard')}
    footerExtra={onSubmit && <Button type="button" disabled={disabled} onClick={onSubmit}>
      {submitLabel ?? t('coreEditor.blaze.draftStage')}
    </Button>} />
}
