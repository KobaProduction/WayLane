import { useId, useState } from 'react'
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Checkbox } from '@/shared/ui/checkbox'
import { Label } from '@/shared/ui/label'
import { CoreEditorSelect, coreEditorOptions } from '../shared/core-editor-select'
import { CoreEditorFormDialog } from '../shared/core-editor-form-dialog'
import type { BlazeEntryChange, PathChange } from '../../lib/blaze-document-draft'
import type { NamedPath, NativeRoutingGraph } from '../../model/blaze/runtime-snapshots'

const strategies = ['round-robin', 'selector', 'url-test'] as const
const sections = ['chains', 'groups', 'probes'] as const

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
    size="md" description={draft.name || tr('namedPaths')} showDescription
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

export function NamedPaths({ graph, editable, onStage, onDirty }: {
  graph: NativeRoutingGraph
  editable: boolean
  onStage: (change: BlazeEntryChange) => Promise<boolean>
  onDirty: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)

  const [initial, setInitial] = useState<PathChange | null>(null)
  const paths = graph.paths ?? []
  function open(section: PathChange['section'], item?: NamedPath, remove = false) {
    setInitial(initialPath(section, item, remove))
    onDirty(true)
  }
  function close() { setInitial(null); onDirty(false) }
  return <section className="space-y-2 border-t pt-4 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="me-auto font-medium">{tr('namedPaths')}</h3>
      {editable && sections.map(section => <Button key={section} size="sm" variant="outline" type="button" onClick={() => open(section)}>
        <Plus className="size-4" />{tr('path_' + section)}
      </Button>)}
    </div>
    {paths.map(path => <div key={path.section + '/' + path.name} className="flex flex-wrap items-center gap-2 rounded-md border p-3">
      <div className="me-auto min-w-0 break-all"><strong>{path.name}</strong> · {path.strategy ?? tr('path_' + path.section)}
        {path.members && <div dir="ltr">{path.members.join(path.section === 'chains' ? ' → ' : ' · ')}</div>}
        {path.probe && <div>{tr('path_probes')} · {path.probe}</div>}
        {!!path.used_by.length && <div className="text-xs text-muted-foreground">{tr('usedBy')} {path.used_by.join(', ')}</div>}
      </div>
      {editable && path.editable && <>
        <Button size="sm" variant="outline" onClick={() => open(path.section, path)}>{t('edit')}</Button>
        <Button size="sm" variant="ghost" disabled={path.used_by.length > 0} onClick={() => open(path.section, path, true)}>{t('delete')}</Button>
      </>}
    </div>)}

    {initial && <NamedPathDialog initial={initial} graph={graph} onStage={onStage} close={close} />}
  </section>
}
