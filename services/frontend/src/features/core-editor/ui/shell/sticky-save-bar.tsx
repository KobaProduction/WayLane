import { LoaderButton } from '@/shared/ui/loader-button'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/lib/utils'
import { useTranslation } from 'react-i18next'

interface StickySaveBarProps {
  dirty: boolean
  canSave?: boolean
  saveLabel?: string
  onSave: () => void
  onDiscard?: () => void
  onCancel: () => void
  saving: boolean
  className?: string
}

export function StickySaveBar({ dirty, canSave = dirty, saveLabel, onSave, onDiscard, onCancel, saving, className }: StickySaveBarProps) {
  const { t } = useTranslation()
  const statusLabel = saving ? t('coreEditor.session.savingTitle') : dirty ? t('coreEditor.unsaved') : saveLabel ? t('coreEditor.session.newDraft') : t('coreEditor.saved')

  return (
    <div
      className={cn(
        'bg-background/95 supports-[backdrop-filter]:bg-background/80 sticky bottom-0 z-20 mb-3 flex flex-col gap-3 border-t px-4 py-3 backdrop-blur sm:flex-row sm:items-center sm:justify-end',
        className,
      )}
    >
      <span role="status" className="me-auto text-xs text-muted-foreground">{statusLabel}</span>
        <div className="flex flex-wrap items-center justify-end gap-3">
          {dirty ? (
            <Button type="button" variant="outline" size="sm" disabled={saving || !onDiscard} onClick={onDiscard}>
              {t('coreEditor.discard')}
            </Button>
          ) : (
            <Button type="button" variant="outline" size="sm" onClick={onCancel}>
              {t('cancel', { defaultValue: 'Cancel' })}
            </Button>
          )}
          <LoaderButton type="button" size="sm" disabled={!canSave || saving} isLoading={saving} onClick={onSave}>
            {saveLabel ?? t('save', { defaultValue: 'Save' })}
          </LoaderButton>
        </div>

    </div>
  )
}
