import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { previewText } from '../../lib/configuration-preview'
import { useJsonDocument, type JsonRequest } from '../../model/use-json-document'
import { JsonCodeEditorPanel } from './json-code-editor-panel'

export function ConfigurationPreview({ document, plaintext = false }: { document: unknown; plaintext?: boolean }) {
  const { t } = useTranslation()
  const text = useMemo(() => previewText(document, plaintext), [document, plaintext])
  return <section className="min-w-0 space-y-3">
    {!plaintext && <p className="text-sm text-muted-foreground">{t('coreEditor.presentation.previewHint')}</p>}
    <JsonCodeEditorPanel readOnly className="h-[max(22rem,calc(100dvh-17rem))] overflow-hidden rounded-md border"
      value={text} onChange={() => {}} />
  </section>
}

export function ResolvedPreview(props: JsonRequest & { plaintext: boolean }) {
  const { t } = useTranslation()
  const result = useJsonDocument(props)
  if (result.loading) return <p role="status">{t('coreEditor.blaze.pageLoading')}</p>
  if (result.stale) return props.onConflict ? null : <p role="alert">{t('coreEditor.session.serverChanged')}</p>
  if (!result.document) return <div role="alert" className="space-y-2">
    <p>{t('coreEditor.presentation.previewError')}</p>
    <Button variant="outline" onClick={result.retry}>{t('retry')}</Button>
  </div>
  return <ConfigurationPreview document={result.document} plaintext={props.plaintext} />
}
