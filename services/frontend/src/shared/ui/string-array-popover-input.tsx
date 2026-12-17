import { Badge } from './badge'
import { Button } from './button'
import { Input } from './input'
import { Popover, PopoverContent, PopoverTrigger } from './popover'
import { cn } from '@/shared/lib/utils'
import { Check, Link2, Pencil, Plus, Trash2, X } from 'lucide-react'
import { useState, type ButtonHTMLAttributes } from 'react'
import { toast } from 'sonner'

interface StringArrayPopoverInputProps extends Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'id' | 'aria-describedby' | 'aria-invalid'> {
  value: string[]
  onChange: (next: string[]) => void
  placeholder: string
  disabled?: boolean
  addPlaceholder?: string
  addButtonLabel?: string
  itemsLabel?: string
  emptyMessage?: string
  duplicateErrorMessage?: string
  clickToEditTitle?: string
  editItemTitle?: string
  removeItemTitle?: string
  saveEditTitle?: string
  cancelEditTitle?: string
  className?: string
}


type ArrayInputState = Pick<StringArrayPopoverInputProps, 'onChange' | 'disabled'> & {
  items: string[]
  duplicateErrorMessage: string
}

function addItemFromDraft(props: ArrayInputState, inputValue: string, clear: () => void) {
  const { disabled, items, onChange, duplicateErrorMessage } = props
  if (disabled) return
  const trimmedValue = inputValue.trim()
  if (items.includes(trimmedValue)) {
    toast.error(duplicateErrorMessage)
    return
  }

  onChange([...items, trimmedValue])
  clear()
}

function updateItemFromDraft(props: ArrayInputState, index: number, draft: string, close: () => void) {
  const { disabled, items, onChange, duplicateErrorMessage } = props
  if (disabled) return
  const trimmedValue = draft.trim()
  if (items.some((item, i) => i !== index && item === trimmedValue)) {
    toast.error(duplicateErrorMessage)
    return
  }

  const next = [...items]
  next[index] = trimmedValue
  onChange(next)
  close()
}

function useArrayItemEdit(props: ArrayInputState) {
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [editingValue, setEditingValue] = useState('')
  const cancelEdit = () => {
    setEditingIndex(null)
    setEditingValue('')
  }
  const saveEdit = (index: number) => updateItemFromDraft(props, index, editingValue, cancelEdit)
  const startEdit = (index: number, value: string) => {
    if (props.disabled) return
    setEditingIndex(index)
    setEditingValue(value)
  }
  const removeItem = (index: number) => {
    if (props.disabled) return
    props.onChange(props.items.filter((_, itemIndex) => itemIndex !== index))
    cancelEdit()
  }
  return { editingIndex, editingValue, setEditingValue, cancelEdit, saveEdit, startEdit, removeItem }
}

type ArrayTriggerProps = Pick<StringArrayPopoverInputProps, 'placeholder' | 'disabled' | 'className' | 'id' | 'aria-describedby' | 'aria-invalid'> & {
  items: string[]
}

function summarizeItems(items: string[]): string {
  if (items.length <= 3) return items.join(', ')
  return `${items.slice(0, 3).join(', ')}... (+${items.length - 3} more)`
}

function StringArrayTrigger(props: ArrayTriggerProps) {
  const { placeholder, disabled, className, id, items, 'aria-describedby': ariaDescribedBy, 'aria-invalid': ariaInvalid } = props
  const displayValue = summarizeItems(items)
  return (
    <PopoverTrigger asChild>
      <Button
        id={id}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        dir="ltr"
        variant="outline"
        role="combobox"
        className={cn('h-auto w-full min-w-0 justify-between overflow-hidden p-2 text-left', className)}
        title={displayValue || placeholder}
        disabled={disabled}
      >
        <span className={cn('min-w-0 flex-1 truncate text-start', displayValue ? 'text-foreground' : 'text-muted-foreground')} title={displayValue || placeholder}>
          {displayValue || placeholder}
        </span>
        <div className="ml-2 flex shrink-0 items-center gap-1">
          {items.length > 0 && (
            <Badge variant="secondary" className="px-1.5 py-0.5 text-xs">
              {items.length}
            </Badge>
          )}
          <Link2 className="text-muted-foreground h-5 w-5" />
        </div>
      </Button>
    </PopoverTrigger>
  )
}

type AddItemProps = {
  inputValue: string
  setInputValue: (value: string) => void
  isPopoverOpen: boolean
  setIsPopoverOpen: (open: boolean) => void
  addItem: () => void
  addPlaceholder: string
  addButtonLabel: string
  disabled?: boolean
}

function ArrayItemAdd(props: AddItemProps) {
  const { inputValue, setInputValue, isPopoverOpen, setIsPopoverOpen, addItem, addPlaceholder, addButtonLabel, disabled } = props
  return (
    <div className="m-1.5 flex flex-col gap-2 sm:flex-row sm:items-center">
      <Input
        placeholder={addPlaceholder}
        value={inputValue}
        onChange={event => setInputValue(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && inputValue.trim()) {
            event.preventDefault()
            addItem()
          } else if (event.key === 'Escape') {
            setInputValue('')
            setIsPopoverOpen(false)
          }
        }}
        className="min-w-0 flex-1 text-sm"
        autoFocus={isPopoverOpen}
        disabled={disabled}
      />
      <Button
        type="button"
        size="sm"
        variant="default"
        onClick={addItem}
        disabled={!inputValue.trim() || disabled}
        className="h-8 w-full shrink-0 justify-center px-3 py-1 sm:w-auto"
        title={addButtonLabel}
      >
        <Plus className="h-4 w-4" />
        <span className="ml-1 sm:hidden">{addButtonLabel}</span>
      </Button>
    </div>
  )
}

type RowLabels = { clickToEditTitle: string; editItemTitle: string; removeItemTitle: string; saveEditTitle: string; cancelEditTitle: string }
type ArrayItemRowProps = {
  item: string
  index: number
  disabled?: boolean
  editor: ReturnType<typeof useArrayItemEdit>
  labels: RowLabels
}

function ArrayItemEditInput({ index, disabled, editor }: Pick<ArrayItemRowProps, 'index' | 'disabled' | 'editor'>) {
  const { editingValue, setEditingValue, saveEdit, cancelEdit } = editor
  return (
    <Input
      value={editingValue}
      onChange={event => setEditingValue(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Enter' && editingValue.trim()) {
          event.preventDefault()
          saveEdit(index)
        } else if (event.key === 'Escape') {
          cancelEdit()
        }
      }}
      className="h-7 min-w-0 flex-1 text-sm"
      autoFocus
      onBlur={event => {
        if (!event.relatedTarget || !event.relatedTarget.closest('button')) saveEdit(index)
      }}
      dir="ltr"
      disabled={disabled}
    />
  )
}

function ArrayItemAction({ action, title, disabled, icon: Icon }: { action: () => void; title: string; disabled?: boolean; icon: typeof Check }) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      onClick={event => {
        event.preventDefault()
        event.stopPropagation()
        action()
      }}
      className="h-6 w-6 p-0 transition-all duration-200 hover:scale-105"
      title={title}
      disabled={disabled}
    >
      <Icon className="h-3 w-3" />
    </Button>
  )
}

function ArrayItemRow({ item, index, disabled, editor, labels }: ArrayItemRowProps) {
  const { editingIndex, editingValue, saveEdit, cancelEdit, startEdit, removeItem } = editor
  const editing = editingIndex === index
  return (
    <div className="group hover:bg-accent/50 flex max-w-full min-w-0 items-center gap-2 rounded-md border p-2 transition-colors">
      {editing ? <ArrayItemEditInput {...{ index, disabled, editor }} /> : (
        <span className="hover:text-primary min-w-0 flex-1 cursor-text truncate text-sm leading-tight transition-colors" onClick={() => startEdit(index, item)} title={labels.clickToEditTitle}>
          {item}
        </span>
      )}
      <div className="flex shrink-0 items-center gap-1">
        {editing ? (
          <>
            <ArrayItemAction icon={Check} action={() => saveEdit(index)} title={labels.saveEditTitle} disabled={!editingValue.trim() || disabled} />
            <ArrayItemAction icon={X} action={cancelEdit} title={labels.cancelEditTitle} disabled={disabled} />
          </>
        ) : (
          <>
            <ArrayItemAction icon={Pencil} action={() => startEdit(index, item)} title={labels.editItemTitle} disabled={disabled} />
            <ArrayItemAction icon={Trash2} action={() => removeItem(index)} title={labels.removeItemTitle} disabled={disabled} />
          </>
        )}
      </div>
    </div>
  )
}

export function StringArrayPopoverInput({
  value,
  onChange,
  placeholder,
  disabled,
  addPlaceholder = 'Add value',
  addButtonLabel = 'Add',
  itemsLabel = 'Items',
  emptyMessage = 'No items added.',
  duplicateErrorMessage = 'This value already exists.',
  clickToEditTitle = 'Click to edit',
  editItemTitle = 'Edit',
  removeItemTitle = 'Remove',
  saveEditTitle = 'Save',
  cancelEditTitle = 'Cancel',
  className,
  id,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
}: StringArrayPopoverInputProps) {
  const [inputValue, setInputValue] = useState('')
  const [isPopoverOpen, setIsPopoverOpen] = useState(false)
  const items = value ?? []
  const model = { items, onChange, disabled, duplicateErrorMessage }
  const editor = useArrayItemEdit(model)
  const addItem = () => addItemFromDraft(model, inputValue, () => setInputValue(''))
  const labels = { clickToEditTitle, editItemTitle, removeItemTitle, saveEditTitle, cancelEditTitle }

  return (
    <Popover
      open={isPopoverOpen}
      onOpenChange={open => {
        if (disabled) return
        if (!open && editor.editingIndex === null) setIsPopoverOpen(false)
        else if (open) setIsPopoverOpen(true)
      }}
    >
      <StringArrayTrigger id={id} aria-describedby={ariaDescribedBy} aria-invalid={ariaInvalid} {...{ placeholder, disabled, className, items }} />
      <PopoverContent className="w-[min(90vw,400px)] overflow-hidden p-3" side="bottom" onWheel={e => e.stopPropagation()} onTouchMove={e => e.stopPropagation()}>
        <div className="flex max-h-[min(70dvh,24rem)] min-h-0 flex-col gap-3 overflow-hidden">
          <ArrayItemAdd {...{ inputValue, setInputValue, isPopoverOpen, setIsPopoverOpen, addItem, addPlaceholder, addButtonLabel, disabled }} />
          {items.length > 0 && (
            <div dir="ltr" className="flex min-h-0 flex-col gap-2">
              <div className="text-muted-foreground text-xs font-medium">
                {itemsLabel} ({items.length})
              </div>
              <div className="max-h-[min(50dvh,14rem)] min-h-0 touch-pan-y space-y-1 overflow-y-auto overscroll-contain pr-1">
                {items.map((item, index) => (
                  <ArrayItemRow key={`${item}-${index}`} {...{ item, index, disabled, editor, labels }} />
                ))}
              </div>
            </div>
          )}
          {items.length === 0 && <div className="text-muted-foreground py-6 text-start text-sm">{emptyMessage}</div>}
        </div>
      </PopoverContent>
    </Popover>
  )
}
