import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { ColumnDef } from '@tanstack/react-table'
import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { CopyButton } from '@/components/common/copy-button'
import { CoreEditorDataTable } from '@/features/core-editor/components/shared/core-editor-data-table'
import { $fetch } from '@/service/http'

export type CompatibleBlock = {
  id: string
  name: string
  kind: string
  engine: 'any' | 'xray' | 'blazecore' | 'wg'
  revision: number
  dependencies: Array<{ kind: string; id: string }>
}

type TlsResource = { id: string; name: string; revision: number }

/** A matching preset catalog inside PasarGuard; not another editor or a fake native binding. */
export function BlazeCorePresetsSection() {
  const { t } = useTranslation()
  const tx = (key: string) => t(`nodes.presets.blocks.${key}`)
  const bx = (key: string) => t(`coreEditor.blaze.${key}`)
  const [items, setItems] = useState<CompatibleBlock[]>([])
  const [certificates, setCertificates] = useState<TlsResource[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const request = useRef(0)

  const refresh = useCallback(async () => {
    const current = ++request.current
    setLoading(true)
    setError(false)
    try {
      const [blocks, tls] = await Promise.all([
        $fetch<CompatibleBlock[]>('/api/composable-presets', { retry: 0 }),
        $fetch<TlsResource[]>('/api/tls-presets', { retry: 0 }),
      ])
      if (current !== request.current) return
      setItems(blocks.filter(item => item.engine === 'any' || item.engine === 'blazecore'))
      setCertificates(tls)
    } catch { if (current === request.current) { setError(true); setItems([]); setCertificates([]) } }
    finally { if (current === request.current) setLoading(false) }
  }, [])

  useEffect(() => { void refresh(); return () => { request.current += 1 } }, [refresh])

  const columns = useMemo((): ColumnDef<CompatibleBlock, unknown>[] => [
    { accessorKey: 'name', header: tx('name'), cell: ({ row }) => <span className="break-words font-medium">{row.original.name}</span> },
    { accessorKey: 'kind', header: tx('kind'), cell: ({ row }) => <span className="break-all font-mono text-xs">{row.original.kind}</span> },
    { accessorKey: 'engine', header: tx('engine'), cell: ({ row }) => <Badge variant="outline">{row.original.engine}</Badge> },
    { accessorKey: 'revision', header: tx('revision'), cell: ({ row }) => `v${row.original.revision}` },
  ], [t])
  const selected = items.find(item => item.id === selectedId)
  return <section className="min-w-0 space-y-3" aria-label={tx('title')}>
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{tx('title')}</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">{bx('presetDescription')}</p>
      </div>
      <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void refresh()}>
        <RefreshCw className="me-2 size-4" aria-hidden />{tx('reload')}
      </Button>
    </div>
    {loading && <p role="status" className="text-sm text-muted-foreground">{tx('loading')}</p>}
    {error && <p role="alert" className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{tx('loadError')}</p>}
    {!error && !loading && <>
      <CoreEditorDataTable columns={columns} data={items} enableSelection={false}
        getRowId={block => block.id} getSearchableText={block => `${block.name} ${block.engine} ${block.kind}`}
        onRowClick={item => setSelectedId(item.id)} canEditRow={() => false}
        searchPlaceholder={tx('search')} emptyLabel={tx('empty')} />
      {selected && <div className="space-y-2 rounded-md border p-3">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h3 className="min-w-0 break-words font-medium">{selected.name}</h3>
          <Badge variant="outline">{selected.engine} / {selected.kind} · v{selected.revision}</Badge>
        </div>
        <p className="text-xs text-muted-foreground">{tx('secretNote')}</p>
        <div className="flex min-w-0 items-center gap-2">
          <code className="min-w-0 flex-1 select-all break-all text-xs">%preset:block:{selected.id}%</code>
          <CopyButton value={`%preset:block:${selected.id}%`} />
        </div>
        <p className="text-xs text-muted-foreground">{bx('presetNativeUnsupported')}</p>
      </div>}
      {certificates.length > 0 && <div className="space-y-2 border-t pt-3">
        <h3 className="text-sm font-semibold">{tx('tlsHeading')}</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {certificates.map(cert => <div key={cert.id} className="min-w-0 space-y-1 rounded-md border p-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 break-words font-medium">{cert.name} · v{cert.revision}</span>
              <CopyButton value={`%preset:tls:${cert.id}%`} />
            </div>
            <code className="block break-all text-xs text-muted-foreground">%preset:tls:{cert.id}%</code>
          </div>)}
        </div>
      </div>}
    </>}
    <Link to="/nodes/presets?section=blocks" className="inline-block text-sm text-primary hover:underline">{bx('presetCatalog')}</Link>
  </section>
}
