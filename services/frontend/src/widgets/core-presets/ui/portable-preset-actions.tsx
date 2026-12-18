import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { $fetch } from '@/shared/api/http'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import type { Block, BlockTranslate, PortableCapability } from './composable-preset-state'

type ActionsProps = { block: Block; capability: PortableCapability; canCreate: boolean; tx: BlockTranslate }

function pinLink(kind: string, id: string) {
  const query = new URLSearchParams({ kind, tab: 'details', preset: id })
  return '/nodes/presets?' + query
}

export default function PortablePresetActions({ block, capability, canCreate, tx }: ActionsProps) {
  const [name, setName] = useState(block.name)
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (creating || !canCreate || !name.trim()) return
    setCreating(true)
    setFailed(false)
    try {
      const response = await $fetch<{ id: string }>('/api/core-presets/from-reusable', {
        method: 'POST', body: { name: name.trim(), block_id: block.id, expected_block_revision: block.revision },
      })
      setCreated(response.id)
    } catch { setFailed(true) }
    finally { setCreating(false) }
  }
  return <section className="grid gap-2 rounded-md border p-3">
    <h4 className="text-sm font-medium">{tx('portableTitle')}</h4>
    <p className="text-xs text-muted-foreground">{tx('portableModeDescription')}</p>
    {canCreate && !created && <form onSubmit={event => void create(event)} className="flex flex-wrap items-end gap-2">
      <label className="grid min-w-0 gap-1 text-sm"><span>{tx('portableXrayName')}</span>
        <Input value={name} onChange={event => setName(event.target.value)} maxLength={120} disabled={creating} />
      </label>
      <Button type="submit" size="sm" disabled={creating || !name.trim()}>{tx('portableXrayCreate')}</Button>
    </form>}
    {failed && <p role="alert" className="text-sm text-destructive">{tx('portableXrayFailed')}</p>}
    {created && <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
      <span>{tx('portableXrayCreated')}</span>
      <Link className="font-medium text-primary underline" to={pinLink(capability.xray.kind, created)}>{tx('portableXrayOpen')}</Link>
    </div>}
  </section>
}
