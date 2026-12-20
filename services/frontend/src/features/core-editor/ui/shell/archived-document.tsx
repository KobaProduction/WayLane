import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { ArrowLeft } from 'lucide-react'
import { CORE_CONFIGURATIONS_PATH } from '@/entities/core-config'
import { $fetch } from '@/shared/api/http'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { getCoreEditorAdapter } from '../../lib/core-editor-adapters'
import type { CoreDocumentIdentity } from '../../model/core-document-identity'
import { JsonCodeEditorPanel } from '../shared/json-code-editor-panel'
import { CoreEditorViewSwitch } from './core-editor-view-switch'

type Snapshot = Record<string, unknown>

async function readSnapshot({ engine, documentId }: CoreDocumentIdentity, signal: AbortSignal) {
  const path = '/api/cores/archive/' + engine + '/' + documentId + '/document'
  return (await $fetch<{ document: Snapshot }>(path, { signal, retry: 0 })).document
}

function Fields({ value }: { value: unknown }) {
  if (value === null || typeof value !== 'object') return <span className="break-all font-mono">{String(value)}</span>
  if ('$waylane_protected' in value) return <span className="text-muted-foreground">••••••</span>
  const fields = Object.entries(value)
  if (!fields.length) return <span className="text-muted-foreground">—</span>
  return <div className="min-w-0 divide-y">
    {fields.map(([key, item]) => {
      const label = Array.isArray(value) ? item?.tag ?? item?.name ?? Number(key) + 1 : key
      if (item && typeof item === 'object' && !('$waylane_protected' in item)) {
        return <details key={key} className="py-2">
          <summary className="cursor-pointer break-all font-medium">{String(label)}</summary>
          <div className="mt-1 border-s ps-3"><Fields value={item} /></div>
        </details>
      }
      return <dl key={key} className="grid gap-1 py-2 sm:grid-cols-[minmax(7rem,25%)_1fr] sm:gap-4">
        <dt className="break-all font-medium text-muted-foreground">{String(label)}</dt>
        <dd className="min-w-0"><Fields value={item} /></dd>
      </dl>
    })}
  </div>
}

export function ArchivedDocument({ document, name }: { document: CoreDocumentIdentity; name: string }) {
  const { t } = useTranslation()
  const [mode, setMode] = useState<'visual' | 'json'>('visual')
  const [section, setSection] = useState('inbounds')
  const snapshot = useQuery({
    queryKey: ['archived-document', document.key], gcTime: 0, retry: false,
    queryFn: ({ signal }) => readSnapshot(document, signal),
  })
  const adapter = getCoreEditorAdapter(document.engine)
  const sections = Object.keys(snapshot.data ?? {}).filter(key => key !== 'version')
  const selected = sections.includes(section) ? section : sections[0]
  return <section className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4">
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="ghost" size="icon" asChild><Link to={CORE_CONFIGURATIONS_PATH + '?archive=1'} aria-label={t('vpnLibrary.archive')}>
        <ArrowLeft className="size-5 rtl:rotate-180" />
      </Link></Button>
      <h1 className="break-all text-lg font-semibold">{name}</h1>
      <Badge variant="outline">{adapter.label}{typeof snapshot.data?.version === 'number' && ' v' + snapshot.data.version}</Badge>
      <Badge variant="secondary">{t('vpnLibrary.readOnlyArchive')}</Badge>
      <div className="ms-auto"><CoreEditorViewSwitch mode={mode} onChange={setMode} /></div>
    </div>
    {snapshot.isPending && <p>{t('loading')}</p>}
    {snapshot.isError && <p role="alert">{t('vpnLibrary.viewError')}</p>}
    {snapshot.data && (mode === 'json'
      ? <JsonCodeEditorPanel readOnly className="min-h-96 flex-1" value={JSON.stringify(snapshot.data, null, 2)} onChange={() => {}} />
      : <div className="grid items-start gap-4 md:grid-cols-[13rem_1fr]">
        <nav className="flex flex-wrap gap-1 md:flex-col">
          {sections.map(key => {
            const item = adapter.sections.find(candidate => candidate.id === key)
            return <Button key={key} size="sm" className="justify-start" variant={key === selected ? 'secondary' : 'ghost'}
              onClick={() => setSection(key)}>{item && <item.icon className="size-4" />}{item ? t(item.labelKey) : key}</Button>
          })}
        </nav>
        <div className="min-w-0 rounded-lg border px-4 py-2 text-sm" dir="ltr"><Fields value={snapshot.data[selected]} /></div>
      </div>)}
  </section>
}
