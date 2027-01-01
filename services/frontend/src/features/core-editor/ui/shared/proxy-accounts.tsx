import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { PasswordInput } from '@/shared/ui/password-input'

import type { ProxyAccount as Account } from '../../lib/proxy-accounts'
type Labels = Record<'username' | 'password' | 'add' | 'remove' | 'empty', string>
type Props = {
  accounts: Account[]
  labels: Labels
  disabled?: boolean
  keep?: string
  minimum?: number
  renderActions?: (source: number) => React.ReactNode
  onAdd: () => void
  onEdit: (index: number, patch: Partial<Pick<Account, 'user' | 'pass'>>) => void
  onRemove: (index: number) => void
}

export function ProxyAccounts({ accounts, labels, keep, disabled, renderActions, minimum = 0, onAdd, onEdit, onRemove }: Props) {
  return <div className="space-y-2 sm:col-span-2">
    <div className="text-muted-foreground grid grid-cols-[1fr_1fr_auto] items-center gap-2 text-sm">
      <span>{labels.username}</span>
      <span>{labels.password}</span>
      <Button type="button" variant="outline" size="icon" className="size-9" disabled={disabled}
        title={labels.add} aria-label={labels.add} onClick={onAdd}>
        <Plus className="size-4" aria-hidden />
      </Button>
    </div>
    <div className="divide-y rounded-md border">
      {!accounts.length && <p className="text-muted-foreground px-3 py-2 text-xs">{labels.empty}</p>}
      {accounts.map((account, index) => {
        const placeholder = account.source === undefined ? undefined : `#${account.source + 1} · ${keep}`
        return <div key={account.source === undefined ? 'new-' + index : 'saved-' + account.source}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 p-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          <Input dir="ltr" className="h-9" autoComplete="off" disabled={disabled}
            aria-label={labels.username + ' ' + (index + 1)} value={account.user} placeholder={placeholder}
            onChange={event => onEdit(index, { user: event.target.value })} />
          <div className="col-start-1 sm:col-start-2">
            <PasswordInput dir="ltr" className="h-9" autoComplete="new-password" disabled={disabled}
              aria-label={labels.password + ' ' + (index + 1)} value={account.pass} placeholder={placeholder}
              onChange={event => onEdit(index, { pass: event.target.value })} />
          </div>
          <Button type="button" variant="ghost" size="icon" disabled={disabled || accounts.length <= minimum}
            className="text-destructive hover:text-destructive col-start-2 row-start-1 size-9 sm:col-start-3"
            title={labels.remove} aria-label={labels.remove + ' ' + (index + 1)} onClick={() => onRemove(index)}>
            <Trash2 className="size-4" aria-hidden />
          </Button>
          {account.source !== undefined && renderActions?.(account.source)}
        </div>
      })}
    </div>
  </div>
}
