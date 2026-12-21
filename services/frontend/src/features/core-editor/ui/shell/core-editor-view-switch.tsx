import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { Switch } from '@/shared/ui/switch'

export function CoreEditorViewSwitch({ json, onChange, disabled }: {
  json: boolean
  onChange: (json: boolean) => void
  disabled: boolean
}) {
  const { t } = useTranslation()
  const id = useId()
  return <div className="flex h-9 shrink-0 items-center gap-2 px-1">
    <label htmlFor={id} className="cursor-pointer select-none text-sm font-medium">
      {t('coreEditor.presentation.json')}
    </label>
    <Switch id={id} checked={json} onCheckedChange={onChange} disabled={disabled} />
  </div>
}
