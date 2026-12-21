import { useId, useState } from 'react'
import { PathTable } from '../shared/path-table'
import { SectionAddButton } from '../shared/section-add-button'
import type { CoreEditorRowAction } from '../shared/core-editor-row-actions-menu'
import { describePath, pathRemoval, pathRemovalBlockers, pathRowId, type RoutePath } from '../../lib/route-paths'
import { ArrowDown, ArrowUp, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Checkbox } from '@/shared/ui/checkbox'
import { Label } from '@/shared/ui/label'
import { CoreEditorSelect, coreEditorOptions } from '../shared/core-editor-select'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import type { BlazeEntryChange, EntryRemoval, PathChange } from '../../lib/blaze-document-draft'
import type { NamedPath, NativeGroup, NativeRoutingGraph } from '../../model/blaze/runtime-snapshots'

const strategies = ['round-robin', 'selector', 'url-test'] as const
const sections = { chains: ['chains'], balancers: ['groups', 'probes'] } as const

function initialPath(section: PathChange['section'], item: NamedPath | undefined, remove: boolean): PathChange {
  const operation = remove ? 'path_remove' : 'path_set'
  const basics = { operation, section, name: item?.name ?? '', create: !item } as const
  if (section === 'probes') return {
    ...basics, interval: item?.interval ?? 300, timeout: item?.timeout ?? 5000,
    tolerance: item?.tolerance ?? 50, lazy: item?.lazy ?? true,
  }
  const members = item?.members ?? []
  if (section !== 'groups') return { ...basics, members }
  return { ...basics, members, strategy: item?.strategy ?? 'round-robin', default: item?.default, probe: item?.probe }
}

function validPathDraft(draft: PathChange) {
  if (!draft.name.trim()) return false
  if (draft.operation === 'path_remove') return true
  if (draft.section === 'probes') {
    return (!draft.create || draft.url?.startsWith('https://')) && !!draft.interval && !!draft.timeout && draft.tolerance != null
  }
  const members = draft.members ?? []
  if (!members.length) return false
  if (draft.strategy === 'selector' && !members.includes(draft.default ?? '')) return false
  return draft.strategy !== 'url-test' || (members.length > 1 && !!draft.probe)
}

type EditorTranslation = (key: string) => string
type PathFieldsProps = {
  draft: PathChange
  setDraft: (next: PathChange) => void
  tr: EditorTranslation
  disabled: boolean
}
function ProbeSettings({ draft, setDraft, tr, disabled }: PathFieldsProps) {
  const lazyId = useId()
  const { t } = useTranslation()
  return <>
          <label className="block">URL<Input type="url" dir="ltr" value={draft.url ?? ''}
            placeholder={draft.create ? 'https://example.org/' : t('coreEditor.presentation.keep')}
            onChange={event => setDraft({ ...draft, url: event.target.value || undefined })} /></label>
          <div className="grid gap-2 sm:grid-cols-3">
            {(['interval', 'timeout', 'tolerance'] as const).map(field => <label key={field}>{tr('path_' + field)}
              <Input type="number" value={draft[field] ?? ''} onChange={e => setDraft({ ...draft, [field]: e.target.value ? Number(e.target.value) : undefined })} />
            </label>)}
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id={lazyId} checked={draft.lazy ?? false} disabled={disabled}
              onCheckedChange={checked => setDraft({ ...draft, lazy: checked === true })} />
            <Label htmlFor={lazyId}>{tr('path_lazy')}</Label>
          </div>
  </>
}

function GroupStrategy({ draft, setDraft, tr, disabled }: PathFieldsProps) {
  if (draft.section !== 'groups') return null
  return <CoreEditorSelect label={tr('path_strategy')} value={draft.strategy} disabled={disabled}
    options={coreEditorOptions(strategies)} onValueChange={strategy => setDraft({ ...draft, strategy })} />
}

function GroupSettings({ draft, setDraft, tr, probes, disabled }: PathFieldsProps & { probes: NamedPath[] }) {
  const members = draft.members ?? []
  if (draft.strategy === 'selector') return <CoreEditorSelect label={tr('dnsDefault')} value={draft.default ?? ''}
    options={[{ value: '', label: '—' }, ...coreEditorOptions(members)]} disabled={disabled}
    onValueChange={value => setDraft({ ...draft, default: value })} />
  if (draft.strategy !== 'url-test') return null
  return <div className="space-y-1">
    <CoreEditorSelect label={tr('path_probes')} value={draft.probe ?? ''} disabled={disabled}
      options={[{ value: '', label: '—' }, ...coreEditorOptions(probes.map(probe => probe.name))]}
      onValueChange={value => setDraft({ ...draft, probe: value })} />
    <p className="text-xs text-muted-foreground">{tr('path_require')}</p>
  </div>
}

function NamedPathMembers({ draft, setDraft, tr, graph, disabled }: PathFieldsProps & { graph: NativeRoutingGraph }) {
  const { t } = useTranslation()
  const members = draft.members ?? []
  const chains = graph.paths?.filter(path => path.section === 'chains') ?? []
  const candidates = ['direct', ...graph.groups.map(v => v.name), ...chains.map(v => v.name)]
    .filter(v => v !== draft.name && !members.includes(v))

  function move(i: number, offset: number) {
    const next = members.slice()
    next.splice(i + offset, 0, ...next.splice(i, 1))
    setDraft({ ...draft, members: next })
  }

  return <>
          <ol className="space-y-2">{members.map((member, index) => <li key={member} className="flex items-center gap-1">
            <span className="me-auto min-w-0 break-all">{index + 1}. {member}</span>
            <Button type="button" size="icon" variant="ghost" disabled={!index} aria-label={tr('nativeRuleMoveUp') + ' ' + member}
              onClick={() => move(index, -1)}><ArrowUp /></Button>
            <Button type="button" size="icon" variant="ghost" disabled={index === members.length - 1} aria-label={tr('nativeRuleMoveDown') + ' ' + member}
              onClick={() => move(index, 1)}><ArrowDown /></Button>
            <Button type="button" size="icon" variant="ghost" aria-label={t('delete') + ' ' + member}
              onClick={() => setDraft({ ...draft, members: members.filter(v => v !== member) })}><X /></Button>
          </li>)}</ol>
          <CoreEditorSelect label={tr('path_add')} hideLabel placeholder={tr('path_add')}
            disabled={disabled || members.length >= 16 || candidates.length === 0} options={coreEditorOptions(candidates)}
            onValueChange={value => setDraft({ ...draft, members: [...members, value] })} />
  </>
}
type DraftFormProps = {
  initial: PathChange
  graph: NativeRoutingGraph
  onStage: (change: BlazeEntryChange) => Promise<boolean>
  close: () => void
}

function NamedPathDialog({ initial, graph, onStage, close }: DraftFormProps) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  const [draft, setDraft] = useState(initial)
  const [busy, setBusy] = useState(false)
  const remove = draft.operation === 'path_remove'
  const valid = validPathDraft(draft)
  const fields = { draft, setDraft, tr, disabled: busy }
  const probes = graph.paths?.filter(path => path.section === 'probes') ?? []

  async function submit() {
    if (!valid || busy) return
    setBusy(true)
    try {
      if (await onStage({ ...draft, name: draft.name.trim() })) close()
    } finally { setBusy(false) }
  }
  return <CoreEditorFormDialog isDialogOpen onOpenChange={v => { if (!v && !busy) close() }}
    title={remove ? tr('nativeEntryRemove') : tr('path_' + draft.section)}
    size="md" description={draft.name} showDescription={!!draft.name}
    initialData={initial} getCurrentData={() => draft} inlinePersistValidation={false}
    footerExtra={<Button type="button" variant={remove ? 'destructive' : 'default'} disabled={busy || !valid}
      onClick={() => void submit()}>{remove ? t('delete') : tr('draftStage')}</Button>}>
    {remove ? <p>{tr('nativeEntryRemoveDescription')}</p> : <fieldset disabled={busy} className="min-w-0 space-y-3 text-sm">
      <label className="block">{tr('outboundName')}<Input disabled={!draft.create} maxLength={128}
        value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
      {draft.section === 'probes' ? <ProbeSettings {...fields} /> : <>
        <GroupStrategy {...fields} />
        <NamedPathMembers graph={graph} {...fields} />
        <GroupSettings probes={probes} {...fields} />
      </>}
    </fieldset>}
  </CoreEditorFormDialog>
}

type InlinePaths = {
  rows: NativeGroup[]
  open: (group: NativeGroup) => void
  actions: (group: NativeGroup) => CoreEditorRowAction[]
  blockers: (group: NativeGroup) => string[]
}

export function NamedPaths({ tab, graph, editable, onStage, onDirty, inline, onBulkRemove }: {
  tab: keyof typeof sections
  inline: InlinePaths
  onBulkRemove: (removals: EntryRemoval[]) => void
  graph: NativeRoutingGraph
  editable: boolean
  onStage: (change: BlazeEntryChange) => Promise<boolean>
  onDirty: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)

  const [initial, setInitial] = useState<PathChange | null>(null)
  const visible = sections[tab]
  const paths = (graph.paths ?? []).filter(path => visible.some(section => section === path.section))
  function open(section: PathChange['section'], item?: NamedPath, remove = false) {
    setInitial(initialPath(section, item, remove))
    onDirty(true)
  }
  function close() { setInitial(null); onDirty(false) }
  const rows: RoutePath[] = [...paths, ...inline.rows]
  const disabledReason = tr('routeWhyDisabled')
  const blockers = (row: RoutePath) => pathRemovalBlockers(row, inline.blockers, disabledReason)
  function actions(row: RoutePath) {
    if (!('section' in row)) return inline.actions(row)
    if (!editable || !row.editable) return []
    return [{ key: 'remove', label: t('delete'), icon: <Trash2 className="size-4" />, disabled: !!row.used_by.length,
      onSelect: () => open(row.section, row, true) }]
  }
  return <section className="space-y-3 text-sm">
    <PathTable section={tab} data={rows} describe={row => describePath(row, tr('path_probes'))}
      getRowId={pathRowId} enableSelection={editable && rows.some(row => !blockers(row).length)}
      removalBlockers={index => blockers(rows[index])}
      onBulkRemove={indices => onBulkRemove(indices.map(index => pathRemoval(rows[index])))}
      toolbarActions={editable && <div className="flex flex-wrap gap-2">
        {visible.map(section => <SectionAddButton key={section} label={'coreEditor.blaze.add_' + section}
          variant={section === 'probes' ? 'outline' : 'default'} onClick={() => open(section)} />)}
      </div>}
      emptyLabel={tr(tab === 'chains' ? 'chainsEmpty' : 'balancersEmpty')}
      canEditRow={row => editable && 'section' in row && row.editable}
      onRowClick={row => {
        if (!('section' in row)) inline.open(row)
        else if (editable && row.editable) open(row.section, row)
      }}
      getRowActions={actions} />
    {initial && <NamedPathDialog initial={initial} graph={graph} onStage={onStage} close={close} />}
  </section>
}
