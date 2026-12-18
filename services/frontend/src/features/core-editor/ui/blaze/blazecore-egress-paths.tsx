import { ArrowRight, ArrowUp, ArrowDown, Link2, Plus, Trash2 } from 'lucide-react'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import type { NativeEgressProtocol } from './native-egress-fields'
import { useTranslation } from 'react-i18next'
import type { NativeGroup } from '../../model/blaze/runtime-snapshots'

function EgressHopInsertMenu({ pathName, position, protocols, onInsert, compact = false }: {
  pathName: string
  position: number
  protocols: NativeEgressProtocol[]
  onInsert: (pathName: string, position: number, protocol: NativeEgressProtocol, awg?: boolean) => void
  compact?: boolean
}) {
  const { t } = useTranslation()
  const label = t('coreEditor.blaze.egressInsertHop')
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button type="button" size={compact ? 'icon' : 'sm'} variant="outline"
        className={compact ? 'size-7 shrink-0' : undefined}
        aria-label={`${label} · ${pathName} · ${position + 1}`}>
        <Plus className={compact ? 'size-3.5' : 'me-1.5 size-3.5'} aria-hidden />
        {!compact && label}
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {protocols.includes('wireguard') && <>
        <DropdownMenuItem onSelect={() => onInsert(pathName, position, 'wireguard')}>
          WireGuard
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onInsert(pathName, position, 'wireguard', true)}>
          AmneziaWG 3.1
        </DropdownMenuItem>
      </>}
      {protocols.includes('reality') && <DropdownMenuItem
        onSelect={() => onInsert(pathName, position, 'reality')}>REALITY / VLESS</DropdownMenuItem>}
    </DropdownMenuContent>
  </DropdownMenu>
}

type EgressPathsProps = {
  group: NativeGroup
  onEditHop?: (pathName: string, hopIndex: number, protocol: 'wireguard' | 'reality') => void
  onMoveHop?: (pathName: string, fromIndex: number, toIndex: number) => void
  onRemoveHop?: (pathName: string, hopIndex: number) => void
  onRemovePath?: (pathName: string) => void
  onInsertHop?: (pathName: string, position: number, protocol: NativeEgressProtocol, awg?: boolean) => void
  onBindPreset?: (pathName: string, hopIndex: number, field: 'wg.private_key' | 'reality.public_key') => void
  supportedProtocols?: NativeEgressProtocol[]
  maxHops?: number
}
type Path = NativeGroup['paths'][number]
type Translate = (key: string, values?: Record<string, string | number>) => string
type PathProps = EgressPathsProps & { path: Path; canInsert: boolean; tr: Translate }
type HopProps = PathProps & { layers: string[]; step: number }

function canInsertInto(path: Path, maxHops: number) {
  return path.hops.length < maxHops && path.hops.length > 0 &&
    path.hops.every(layers => layers[0] === 'wireguard' || layers[0] === 'reality')
}

function EgressPathHeader({ group, path, onInsertHop, onRemovePath, supportedProtocols, canInsert, tr }: PathProps) {
  return <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="break-all font-medium">{path.member}</span>
          {group.default === path.member && <Badge variant="secondary">{tr('egressPathDefault')}</Badge>}
        </div>
        <div className="flex min-w-0 flex-wrap gap-2">
          {onInsertHop && supportedProtocols?.length && canInsert &&
            <EgressHopInsertMenu pathName={path.member} position={0}
              protocols={supportedProtocols} onInsert={onInsertHop} />}
          {onRemovePath && group.paths.length > 1 && <Button
          type="button" size="sm" variant="outline" disabled={group.default === path.member}
          title={group.default === path.member ? tr('egressRemovePathHint') : undefined}
          onClick={() => onRemovePath(path.member)}>
          <Trash2 className="me-1.5 size-3.5" aria-hidden />{tr('egressRemovePath')}
        </Button>}
        </div>
      </div>
}

function EgressHopOrdering({ path, step, onMoveHop, onRemoveHop, onInsertHop, supportedProtocols, canInsert, tr }: HopProps) {
  const showInsert = !!onInsertHop && !!supportedProtocols?.length && canInsert
  const showOrder = path.hops.length > 1 && (onMoveHop || onRemoveHop)
  if (!showOrder && !showInsert) return null
  return <div className="mt-1 flex justify-center gap-1">
    {showInsert && <EgressHopInsertMenu compact pathName={path.member} position={step + 1}
      protocols={supportedProtocols!} onInsert={onInsertHop!} />}
                {onMoveHop && <>
                  <Button type="button" size="icon" variant="ghost" className="size-7"
                    disabled={step === 0} title={tr('egressMoveUp')}
                    aria-label={`${tr('egressMoveUp')} · ${path.member} · ${step + 1}`}
                    onClick={() => onMoveHop(path.member, step, step - 1)}>
                    <ArrowUp className="size-3.5" aria-hidden />
                  </Button>
                  <Button type="button" size="icon" variant="ghost" className="size-7"
                    disabled={step === path.hops.length - 1} title={tr('egressMoveDown')}
                    aria-label={`${tr('egressMoveDown')} · ${path.member} · ${step + 1}`}
                    onClick={() => onMoveHop(path.member, step, step + 1)}>
                    <ArrowDown className="size-3.5" aria-hidden />
                  </Button>
                </>}
                {onRemoveHop && <Button type="button" size="icon" variant="ghost" className="size-7"
                  title={tr('egressHopRemove')}
                  aria-label={`${tr('egressHopRemove')} · ${path.member} · ${step + 1}`}
                  onClick={() => onRemoveHop(path.member, step)}>
                  <Trash2 className="size-3.5" aria-hidden />
                </Button>}
  </div>
}

function EgressHop(props: HopProps) {
  const { path, layers, step, tr, onEditHop, onBindPreset } = props
  const editableHop = layers[0] === 'wireguard' || layers[0] === 'reality'
  return <div className="inline-flex shrink-0 items-center gap-2">
            {step > 0 && <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-label={tr('topologyTo')} />}
            <div className="min-w-20 rounded-md border bg-muted/40 px-2.5 py-2 text-center">
              <span className="block whitespace-nowrap text-xs font-medium">{layers.length ? layers.map(name => name.toUpperCase()).join(' / ') : tr('egressPathUnknownHop')}</span>
              <span className="block text-[11px] text-muted-foreground">{tr('egressPathHop', { number: step + 1 })}</span>
              {onEditHop && (editableHop) && <Button
                type="button" size="sm" variant="outline" className="mt-1 h-auto min-h-7 whitespace-normal px-2 py-1 text-[11px]"
                aria-label={`${tr('egressHopEditTitle')} · ${path.member} · ${step + 1}`}
                onClick={() => onEditHop(path.member, step, layers[0] as 'wireguard' | 'reality')}>{tr('egressHopConfigure')}</Button>}
              {onBindPreset && (editableHop) && <Button
                type="button" size="sm" variant="ghost" className="mt-1 h-auto min-h-7 whitespace-normal px-2 py-1 text-[11px]"
                aria-label={`${tr('egressAttachPreset')} · ${path.member} · ${step + 1}`}
                onClick={() => onBindPreset(path.member, step, layers[0] === 'wireguard' ? 'wg.private_key' : 'reality.public_key')}>
                <Link2 className="me-1 size-3.5" aria-hidden />{tr('egressAttachPreset')}
              </Button>}
              <EgressHopOrdering {...props} />
            </div>
          </div>
}

function EgressPathCard(props: PathProps) {
  const { path, tr } = props
  return <div className="min-w-0 space-y-2 rounded-md border p-3">
    <EgressPathHeader {...props} />
    <div className="min-w-0 overflow-x-auto" role="group" aria-label={tr('egressPathMember', { name: path.member })}>
      <div className="inline-flex min-w-full items-center gap-2 pb-1">
        {path.hops.map((layers, step) => <EgressHop key={step} layers={layers} step={step} {...props} />)}
      </div>
    </div>
  </div>
}

/** A credential-free ordered path graph: each hop is one actual native chain element. */
export function BlazeCoreEgressPaths(props: EgressPathsProps) {
  const { group, maxHops = 3 } = props
  const { t } = useTranslation()
  const tr: Translate = (key, values) => t(`coreEditor.blaze.${key}`, values)
  return <section className="min-w-0 space-y-3" aria-label={tr('egressPathTitle')}>
    <h4 className="text-sm font-semibold">{tr('egressPathTitle')}</h4>
    {!group.paths?.length && <p className="text-xs text-muted-foreground">{tr('egressPathUnknown')}</p>}
    {group.paths?.map((path, index) =>
      <EgressPathCard key={`${index}:${path.member}`} path={path} canInsert={canInsertInto(path, maxHops)} tr={tr} {...props} />)}
    <p className="text-xs text-muted-foreground">{tr('egressPathProtected')}</p>
  </section>
}
