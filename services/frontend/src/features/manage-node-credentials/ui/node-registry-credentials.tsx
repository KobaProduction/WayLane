import { useState, type Dispatch, type SetStateAction } from 'react'
import { Link } from 'react-router'
import { MoreHorizontal, Plus } from 'lucide-react'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/shared/ui/dropdown-menu'
import { OFFICIAL_NODE_REPOSITORY } from '@/entities/node'

export type NodeRegistryProfile = {
  repository: string
  username: string
  has_credentials: boolean
  credential_scope?: 'node' | 'shared' | 'none'
  official: boolean
  is_default: boolean
}

export type RegistryDraft = { repository: string; username: string; password: string }
type Props = {
  profiles: NodeRegistryProfile[] | undefined
  draft: RegistryDraft
  setDraft: Dispatch<SetStateAction<RegistryDraft>>
  busy: boolean
  canUpdate: boolean
  onSave: (draft: RegistryDraft) => Promise<boolean>
  onSetDefault: (repository: string) => void
  onDelete: (repository: string) => void
  onRefresh: () => void
}

function NodeRegistryRow({ profile, canUpdate, busy, onSetDefault, onDelete, onEdit }: {
  profile: NodeRegistryProfile; canUpdate: boolean; busy: boolean;
  onSetDefault: Props['onSetDefault']; onDelete: Props['onDelete']; onEdit: (profile: NodeRegistryProfile) => void;
}) {
  return <TableRow>
            <TableCell className="break-all font-medium">{profile.repository}</TableCell>
            <TableCell className="text-sm">{profile.has_credentials
              ? profile.credential_scope === 'shared' ? 'Общий' : 'Индивидуальный'
              : 'Без авторизации'}</TableCell>
            <TableCell>{profile.is_default ? <Badge variant="secondary">Основной</Badge> : '—'}</TableCell>
            {canUpdate && <TableCell className="text-end">
              {(!profile.is_default || !profile.official || profile.credential_scope === 'node') && <DropdownMenu>
                <DropdownMenuTrigger asChild><Button size="icon-md" variant="ghost" disabled={busy} aria-label={'Действия: ' + profile.repository}><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {!profile.is_default && <DropdownMenuItem onSelect={() => onSetDefault(profile.repository)}>Сделать основным</DropdownMenuItem>}
                  {!profile.official && <DropdownMenuItem onSelect={() => { onEdit(profile) }}>Изменить</DropdownMenuItem>}
                  {(!profile.official || profile.credential_scope === 'node') && <DropdownMenuItem onSelect={() => onDelete(profile.repository)}>{profile.official ? 'Сбросить локальный доступ' : 'Удалить'}</DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>}
            </TableCell>}
          </TableRow>
}

/** Registry settings for one server. Never infer credential state before a successful read. */
export function NodeRegistryCredentials({ profiles, draft, setDraft, busy, canUpdate, onSave, onSetDefault, onDelete, onRefresh }: Props) {
  const [adding, setAdding] = useState(false)
  const editing = adding || !!draft.repository
  function editProfile(profile: NodeRegistryProfile) {
    setAdding(false)
    setDraft({ repository: profile.repository, username: profile.username, password: '' })
  }
  const clearDraft = () => { setAdding(false); setDraft({ repository: '', username: '', password: '' }) }
  return <section className="min-w-0 space-y-3" aria-label="Реестры образов сервера">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Link to="/nodes/registries" className="text-sm text-primary hover:underline">Общий доступ к образам</Link>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={onRefresh}>Обновить</Button>
        {canUpdate && <Button size="sm" disabled={busy || !profiles || editing} onClick={() => setAdding(true)}><Plus className="size-4" />Добавить реестр</Button>}
      </div>
    </div>
    {!profiles ? <p role="status" className="text-sm text-muted-foreground">Сведения о реестрах ещё не получены.</p> :
      <div className="min-w-0 rounded-md border">
        <Table className="min-w-[530px]"><TableHeader><TableRow>
          <TableHead>Репозиторий</TableHead><TableHead>Доступ</TableHead><TableHead>Назначение</TableHead>
          {canUpdate && <TableHead className="text-end">Действия</TableHead>}
        </TableRow></TableHeader><TableBody>
          {profiles.map(profile => <NodeRegistryRow key={profile.repository} profile={profile} canUpdate={canUpdate} busy={busy}
            onSetDefault={onSetDefault} onDelete={onDelete} onEdit={editProfile} />)}
        </TableBody></Table>
      </div>}
    {canUpdate && profiles && editing && <form className="max-w-3xl space-y-3 rounded-md border p-3" onSubmit={event => {
      event.preventDefault()
      if (!busy && draft.repository.trim() && draft.repository.trim() !== OFFICIAL_NODE_REPOSITORY) { void onSave(draft).then(saved => { if (saved) setAdding(false) }) }
    }}>
      <h3 className="text-sm font-medium">{adding ? 'Новый реестр' : 'Изменить реестр'}</h3>
      <Input aria-label="Репозиторий Registry этой Node" placeholder="registry.example.com/waylane/node"
        value={draft.repository} maxLength={55} disabled={busy || !adding}
        onChange={event => setDraft(previous => ({ ...previous, repository: event.target.value }))} />
      <div className="grid gap-2 sm:grid-cols-2">
        <Input aria-label="Логин Registry этой Node" placeholder="Имя пользователя" value={draft.username}
          maxLength={128} autoComplete="off" disabled={busy} onChange={event => setDraft(previous => ({ ...previous, username: event.target.value }))} />
        <Input aria-label="Пароль Registry этой Node" type="password" autoComplete="new-password" maxLength={1024}
          placeholder="Пароль (пусто — сохранить прежний)" value={draft.password} disabled={busy}
          onChange={event => setDraft(previous => ({ ...previous, password: event.target.value }))} />
      </div>
      <div className="flex justify-end gap-2">
        <Button size="sm" type="button" variant="outline" disabled={busy} onClick={clearDraft}>Отмена</Button>
        <Button size="sm" type="submit" disabled={busy || !draft.repository.trim() || draft.repository.trim() === OFFICIAL_NODE_REPOSITORY}>Сохранить</Button>
      </div>
    </form>}
  </section>
}
