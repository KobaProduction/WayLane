import type { ReactNode } from 'react'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Plus, Trash2 } from 'lucide-react'

interface HeaderEditorProps<T> {
  label: string
  values: Record<string, T> | undefined
  read: () => Record<string, T> | undefined
  write: (headers: Record<string, T>) => void
  parse: (value: string) => T
  display: (value: T) => string
  firstIndex: 0 | 1
  namePlaceholder: string
  valuePlaceholder: string
  addTitle?: string
  removeTitle?: string
  extraTools?: ReactNode
}

function addHeader<T>({ read, write, parse, firstIndex }: HeaderEditorProps<T>) {
  const values = read() || {}
  const name = 'header_' + (Object.keys(values).length + firstIndex)
  write({ ...values, [name]: parse('') })
}

function renameHeader<T>({ read, write }: HeaderEditorProps<T>, previous: string, next: string) {
  if (previous === next) return
  const headers = { ...read() }
  const value = headers[previous]
  delete headers[previous]
  headers[next] = value
  write(headers)
}

function writeHeaderValue<T>({ read, write, parse }: HeaderEditorProps<T>, key: string, value: string) {
  const headers = { ...read() }
  headers[key] = parse(value)
  write(headers)
}

function deleteHeader<T>({ read, write }: HeaderEditorProps<T>, key: string) {
  const headers = { ...read() }
  delete headers[key]
  write(headers)
}

function HeaderRow<T>({ headerName, value, editor }: { headerName: string; value: T; editor: HeaderEditorProps<T> }) {
  return (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
      <Input placeholder={editor.namePlaceholder} className="min-h-9 min-w-[7rem] flex-1 sm:min-w-[8rem]"
        defaultValue={headerName} onBlur={event => renameHeader(editor, headerName, event.target.value)} />
      <Input placeholder={editor.valuePlaceholder} className="min-h-9 min-w-0 flex-[2]"
        value={editor.display(value)} onChange={event => writeHeaderValue(editor, headerName, event.target.value)} />
      <Button type="button" variant="ghost" size="icon" title={editor.removeTitle}
        className="h-8 w-8 shrink-0 self-center border-red-500/20 transition-colors hover:border-red-500 hover:bg-red-50 dark:hover:bg-red-950/20"
        onClick={() => deleteHeader(editor, headerName)}>
        <Trash2 className="h-4 w-4 text-red-500" />
      </Button>
    </div>
  )
}

export function HeaderListEditor<T>(editor: HeaderEditorProps<T>) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-medium">{editor.label}</h4>
        <div className="flex items-center gap-2">
          {editor.extraTools}
          <Button type="button" variant="outline" size="icon" className="h-6 w-6" title={editor.addTitle} onClick={() => addHeader(editor)}>
            <Plus className="h-4 w-4" />
          </Button>
        </div>
      </div>
      {Object.entries(editor.values || {}).map(([headerName, value]) => (
        <HeaderRow key={headerName} headerName={headerName} value={value} editor={editor} />
      ))}
    </div>
  )
}
