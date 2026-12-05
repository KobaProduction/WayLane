import { LoaderButton } from '@/components/ui/loader-button'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import { useTranslation } from 'react-i18next'

interface StickySaveBarProps {
  dirty: boolean
  canSave?: boolean
  saveLabel?: string
  onSave: () => void
  onDiscard: () => void
  onCancel: () => void
  saving: boolean
  showRestart?: boolean
  restartNodes: boolean
  onRestartChange: (v: boolean) => void
  className?: string
}

export function StickySaveBar({ dirty, canSave = dirty, saveLabel, onSave, onDiscard, onCancel, saving, showRestart, restartNodes, onRestartChange, className }: StickySaveBarProps) {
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
          {showRestart && (
            <div className="flex items-center gap-2 pr-2">
              <Checkbox id="restart-nodes" disabled={saving} checked={restartNodes} onCheckedChange={v => onRestartChange(v === true)} />
              <Label htmlFor="restart-nodes" className="text-sm font-normal">
                {t('coreConfigModal.restartNodes', { defaultValue: 'Sync nodes' })}
              </Label>
            </div>
          )}
          {dirty ? (
            <Button type="button" variant="outline" size="sm" disabled={saving} onClick={onDiscard}>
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
