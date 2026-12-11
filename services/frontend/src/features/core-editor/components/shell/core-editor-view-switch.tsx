import { Braces, PanelsTopLeft } from 'lucide-react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslation } from 'react-i18next'

/** A single form/JSON affordance for all supported engines. The adapter owns
 * what Advanced JSON can safely edit; BlazeCore currently owns fragments only. */
export function CoreEditorViewSwitch({ mode, onChange, disabled = false, fragments = false }: {
  mode: 'visual' | 'json'
  onChange: (mode: 'visual' | 'json') => void
  disabled?: boolean
  fragments?: boolean
}) {
  const { t } = useTranslation()
  return <ToggleGroup type="single" variant="outline" size="sm" value={mode}
    disabled={disabled} onValueChange={value => { if (value === 'visual' || value === 'json') onChange(value) }}
    aria-label={t('coreEditor.presentation.label')} className="shrink-0 gap-0.5">
    <ToggleGroupItem value="visual" aria-label={t('coreEditor.presentation.form')}
      className="h-8 min-w-0 gap-1 px-2 text-xs sm:px-2.5">
      <PanelsTopLeft className="size-3.5 shrink-0" aria-hidden />
      <span>{t('coreEditor.presentation.form')}</span>
    </ToggleGroupItem>
    <ToggleGroupItem value="json" aria-label={t(fragments ? 'coreEditor.presentation.jsonFragments' : 'coreEditor.presentation.json')}
      className="h-8 min-w-0 gap-1 px-2 text-xs sm:px-2.5">
      <Braces className="size-3.5 shrink-0" aria-hidden />
      <span>{t(fragments ? 'coreEditor.presentation.jsonFragments' : 'coreEditor.presentation.json')}</span>
    </ToggleGroupItem>
  </ToggleGroup>
}
