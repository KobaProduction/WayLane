import { useTranslation } from 'react-i18next'
import { CoreEditorSelect } from './core-editor-select'

type Props = {
  presets: readonly { id: string; name: string; revision: number }[]
  value: string
  onValueChange: (id: string) => void
  disabled: boolean
}

export function PresetSelect({ presets, value, onValueChange, disabled }: Props) {
  const { t } = useTranslation()
  const label = t('coreEditor.presets.choosePreset')
  return <CoreEditorSelect label={label} placeholder={label} value={value}
    disabled={disabled || !presets.length} onValueChange={onValueChange}
    options={presets.map(item => ({ value: item.id, label: item.name + ' · v' + item.revision }))} />
}
