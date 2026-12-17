import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { canMovePolicyReference, movePolicyReference, type PolicyReferenceDirection } from '../../model/blaze/named-policy-references'

type ReferenceProps = {
  references: string[]
  available: string[]
  disabled: boolean
  onChange: (references: string[]) => void
}

type ReferenceFocus = { destination: number; focusDirection: PolicyReferenceDirection }
type MoveCommand = (index: number, direction: PolicyReferenceDirection) => void

function useReferenceFocus(references: string[]) {
  const list = useRef<HTMLOListElement>(null)
  const target = useRef<ReferenceFocus | null>(null)
  useLayoutEffect(() => {
    const next = target.current
    if (!next) return
    target.current = null
    const row = list.current?.children.item(next.destination)
    row?.querySelector<HTMLButtonElement>(`[data-move-direction="${next.focusDirection}"]:not(:disabled)`)?.focus()
  }, [references])
  return { list, target }
}

function usePolicyReferenceActions({ references, disabled, onChange }: ReferenceProps) {
  const { t } = useTranslation()
  const [announcement, setAnnouncement] = useState('')
  const { list, target } = useReferenceFocus(references)
  const move: MoveCommand = (index, direction) => {
    const next = movePolicyReference(references, index, direction, disabled)
    if (!next) return
    target.current = next
    onChange(next.ordered)
    setAnnouncement(t('coreEditor.blaze.policyReferenceMoved', {
      defaultValue: '{{name}} moved to position {{position}} of {{total}}.',
      name: next.moved, position: next.destination + 1, total: references.length,
    }))
  }
  const add = (name: string) => { if (!disabled && !references.includes(name)) { onChange([...references, name]); setAnnouncement('') } }
  const remove = (index: number) => { if (!disabled) { onChange(references.filter((_, n) => n !== index)); setAnnouncement('') } }
  return { list, announcement, move, add, remove }
}

function PolicyReferenceMove({ index, count, name, direction, disabled, move }: {
  index: number; count: number; name: string; direction: PolicyReferenceDirection; disabled: boolean; move: MoveCommand
}) {
  const { t } = useTranslation()
  const up = direction === -1
  const title = up
    ? t('coreEditor.blaze.policyReferenceMoveUp', { defaultValue: 'Move {{name}} up', name })
    : t('coreEditor.blaze.policyReferenceMoveDown', { defaultValue: 'Move {{name}} down', name })
  const Icon = up ? ArrowUp : ArrowDown
  return <Button type="button" size="icon" variant="outline" aria-label={title} title={title}
    data-move-direction={direction} disabled={!canMovePolicyReference(count, index, direction, disabled)}
    onClick={() => move(index, direction)}><Icon aria-hidden="true" /></Button>
}

function PolicyReferenceRow({ name, index, count, disabled, move, remove }: {
  name: string; index: number; count: number; disabled: boolean; move: MoveCommand; remove: (index: number) => void
}) {
  const { t } = useTranslation()
  const removeTitle = t('coreEditor.blaze.policyReferenceRemove', { defaultValue: 'Remove rule-set reference {{name}}', name })
  return <li className="flex flex-wrap items-center gap-1">
    <Button type="button" size="sm" variant="secondary" disabled={disabled} aria-label={removeTitle}
      onClick={() => remove(index)}>{index + 1}. {name} ×</Button>
    <PolicyReferenceMove index={index} count={count} name={name} disabled={disabled} move={move} direction={-1} />
    <PolicyReferenceMove index={index} count={count} name={name} disabled={disabled} move={move} direction={1} />
  </li>
}

export function NamedPolicyReferences(props: ReferenceProps) {
  const { references, available, disabled } = props
  const { list, announcement, move, add, remove } = usePolicyReferenceActions(props)
  return <>
    <div className="flex flex-wrap gap-2">
      {available.filter(name => !references.includes(name)).map(name =>
        <Button type="button" key={name} size="sm" variant="outline" disabled={disabled}
          onClick={() => add(name)}>+ {name}</Button>)}
    </div>
    <ol className="space-y-1" ref={list}>
      {references.map((name, index) => <PolicyReferenceRow key={index} name={name} index={index} count={references.length}
        disabled={disabled} move={move} remove={remove} />)}
    </ol>
    <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
  </>
}
