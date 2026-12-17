import { useTranslation } from 'react-i18next'
import { Plus, X } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { Textarea } from '@/shared/ui/textarea'
import { condition, isGroup, kinds, type Condition, type ConditionKind } from '../../lib/blaze-conditions'

export function ConditionBuilder({ node, change, depth = 0, path = '1', remove }: {
  node: Condition
  change: (next: Condition) => void
  depth?: number
  path?: string
  remove?: () => void
}) {
  const { t } = useTranslation()
  const tr = (key: string) => t('coreEditor.blaze.' + key)
  const nested = isGroup(node.kind)
  function switchKind(kind: ConditionKind) {
    const next = condition(kind)
    if (nested && isGroup(kind)) next.children = node.children
    else if (!nested && !isGroup(kind)) next.text = node.text
    else if (!nested && node.text) next.children = [node]
    else if (node.children.length === 1 && !isGroup(node.children[0].kind)) next.text = node.children[0].text
    change(next)
  }
  return <div className={depth ? 'min-w-0 space-y-2 border-s-2 ps-2' : 'min-w-0 space-y-2'}>
    <div className="flex items-center gap-2">
      <span className="text-xs tabular-nums text-muted-foreground">{path}</span>
      <select className="h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm"
        aria-label={tr('nativeRuleCondition') + ' ' + path} value={node.kind}
        onChange={event => switchKind(event.target.value as ConditionKind)}>
        {kinds.map(key => <option key={key} value={key}
          disabled={(depth >= 8 && isGroup(key)) || (node.children.length > 1 && !['any', 'all'].includes(key))}>
          {tr('nativeRuleKind_' + key)}
        </option>)}
      </select>
      {remove && <Button type="button" size="icon" className="size-8" variant="ghost"
        aria-label={tr('conditionRemove') + ' ' + path} onClick={remove}><X className="size-4" /></Button>}
    </div>
    {nested ? <>
      {node.children.map((child, i) => <ConditionBuilder key={i} node={child} depth={depth + 1}
        path={path + '.' + (i + 1)}
        change={next => change({ ...node, children: node.children.map((value, index) => i === index ? next : value) })}
        remove={node.children.length > 1 ? () => change({ ...node, children: node.children.filter((_, n) => n !== i) }) : undefined} />)}
      {node.kind !== 'not' && <Button type="button" variant="outline" size="sm" disabled={node.children.length >= 16}
        onClick={() => change({ ...node, children: [...node.children, condition()] })}>
        <Plus className="size-4" />{tr('conditionAdd')}
      </Button>}
    </> : <label className="block space-y-1 text-xs text-muted-foreground">
      <span>{tr('nativeRuleMatches')}</span>
      <Textarea value={node.text} dir="ltr" rows={depth ? 2 : 4} className="min-h-16 font-mono text-foreground"
        placeholder={node.kind === 'ip_cidr' ? '10.0.0.0/8' : 'example.org'}
        onChange={event => change({ ...node, text: event.target.value })} />
    </label>}
  </div>
}
