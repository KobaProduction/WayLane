import { CodeXml, Eye } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ToggleGroup, ToggleGroupItem } from '@/shared/ui/toggle-group'
import type { JsonBinding, JsonMode } from '../../model/use-json-mode'
import { JsonCodeEditorPanel } from './json-code-editor-panel'

export function JsonModePanel({ binding, mode }: { binding: JsonBinding; mode: JsonMode }) {
  const { t } = useTranslation()
  const { busy, invalid, stale, text, showPreview, change, apply, showSource } = mode
  if (!binding.source && !mode.dirty) return binding.fallback
  return <section className="min-w-0 space-y-3">
    <ToggleGroup type="single" variant="outline" size="sm" value={showPreview ? 'preview' : 'source'}
      disabled={busy} aria-label={t('coreEditor.presentation.jsonMode')}
      onValueChange={value => {
        if (value === 'preview') void apply('preview')
        if (value === 'source') showSource()
      }}>
      <ToggleGroupItem value="source" aria-label={t('coreEditor.presentation.source')} className="gap-1.5 px-3">
        <CodeXml aria-hidden />{t('coreEditor.presentation.source')}
      </ToggleGroupItem>
      <ToggleGroupItem value="preview" aria-label={t('coreEditor.presentation.preview')} className="gap-1.5 px-3">
        <Eye aria-hidden />{t('coreEditor.presentation.preview')}
      </ToggleGroupItem>
    </ToggleGroup>
    {(stale || invalid) && <p role="alert" className="text-sm text-destructive">
      {t(stale ? 'coreEditor.session.serverChanged' : 'coreEditor.blaze.jsonInvalid')}
    </p>}
    {showPreview ? binding.preview : <JsonCodeEditorPanel
      className="h-[max(22rem,calc(100dvh-19rem))] overflow-hidden rounded-md border"
      readOnly={!binding.stage || busy} value={text} onChange={change} />}
  </section>
}
