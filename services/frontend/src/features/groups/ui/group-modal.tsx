import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Button } from '@/shared/ui/button'
import { LoaderButton } from '@/shared/ui/loader-button'
import { useTranslation } from 'react-i18next'
import { UseFormReturn } from 'react-hook-form'
import { useCreateGroup, useModifyGroup, useGetInbounds } from '@/shared/api/generated'
import { toast } from 'sonner'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem } from '@/shared/ui/command'
import { Badge } from '@/shared/ui/badge'
import { Skeleton } from '@/shared/ui/skeleton'
import { Pencil, X, Group } from 'lucide-react'
import { cn } from '@/shared/lib/utils'
import { queryClient } from '@/shared/lib/query-client'
import useDynamicErrorHandler from '@/shared/lib/use-dynamic-errors'
import type { GroupFormValues } from '../model/group-form'
import { useEffect } from 'react'

interface GroupModalProps {
  isDialogOpen: boolean
  onOpenChange: (open: boolean) => void
  form: UseFormReturn<GroupFormValues>
  editingGroup: boolean
  editingGroupId?: number
}

function useGroupInbounds({ form, isDialogOpen }: GroupModalProps) {
  const { data: inbounds, isLoading: isLoadingInbounds } = useGetInbounds({
    query: {
      enabled: isDialogOpen,
    },
  })

  useEffect(() => {
    if (!isDialogOpen || isLoadingInbounds || !inbounds) return

    const currentTags = form.getValues('inbound_tags') || []
    const availableInbounds = new Set(inbounds)
    const validTags = currentTags.filter(tag => availableInbounds.has(tag))

    if (validTags.length === currentTags.length) return

    form.setValue('inbound_tags', validTags, {
      shouldDirty: false,
      shouldValidate: true,
    })
  }, [form, inbounds, isDialogOpen, isLoadingInbounds])
  return { inbounds, isLoadingInbounds }
}

function refreshGroupCatalog(id: number | false | undefined) {
  void queryClient.invalidateQueries({ queryKey: ['/api/groups'] })
  if (id) void queryClient.invalidateQueries({ queryKey: [`/api/group/${id}`] })
}

function useGroupSave({ form, editingGroup, editingGroupId, onOpenChange }: GroupModalProps) {
  const { t } = useTranslation()
  const handleError = useDynamicErrorHandler()
  const addGroupMutation = useCreateGroup()
  const modifyGroupMutation = useModifyGroup()
  const onSubmit = async (values: GroupFormValues) => {
    try {
      const updating = editingGroup && editingGroupId
      if (updating) await modifyGroupMutation.mutateAsync({ groupId: updating, data: values })
      else await addGroupMutation.mutateAsync({ data: values })
      toast.success(t(updating ? 'group.editSuccess' : 'group.createSuccess', { name: values.name }))
      refreshGroupCatalog(updating)
      onOpenChange(false)
      form.reset()
    } catch (error) {
      handleError({ error, fields: ['name', 'inbound_tags'], form, contextKey: 'groups' })
    }
  }
  return { onSubmit, saving: addGroupMutation.isPending || modifyGroupMutation.isPending }
}

function InboundPicker({ currentTags, inbounds, isLoadingInbounds, onChange }: {
  currentTags: string[]; inbounds?: string[]; isLoadingInbounds: boolean; onChange: (tags: string[]) => void
}) {
  const { t } = useTranslation()
  const allSelected = inbounds && inbounds.length > 0 && inbounds.every(inbound => currentTags.includes(inbound))
  const handleSelectAll = () => onChange(allSelected ? [] : inbounds || [])
  return (
    <FormItem>
      <FormLabel>{t('inboundTags')}</FormLabel>
      <div className="space-y-2">
        {inbounds && inbounds.length > 0 && (
          <div className="mb-2 flex justify-end">
            <Button type="button" variant="ghost" size="sm" onClick={handleSelectAll} className="h-7 text-xs" disabled={isLoadingInbounds}>
              {allSelected ? t('deselectAll') : t('selectAll')}
            </Button>
          </div>
        )}
        <Command className="mb-3 rounded-md border">
          <CommandInput placeholder={t('searchInbounds')} disabled={isLoadingInbounds} />
          {!isLoadingInbounds && <CommandEmpty>{t('noInboundsFound')}</CommandEmpty>}
          <CommandGroup dir="ltr" className="max-h-40 overflow-auto">
            {isLoadingInbounds ? (
              <div className="space-y-2 px-2 py-3">
                {Array.from({ length: 4 }).map((_, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <Skeleton className="h-4 w-4 rounded-sm" />
                    <Skeleton className="h-4 w-full max-w-[220px]" />
                  </div>
                ))}
              </div>
            ) : (
              inbounds?.map(inbound => (
                <CommandItem
                  key={inbound}
                  onSelect={() => {
                    const newTags = currentTags.includes(inbound) ? currentTags.filter(tag => tag !== inbound) : [...currentTags, inbound]
                    onChange(newTags)
                  }}
                >
                  <div className={cn('mr-2 h-4 w-4 rounded-sm border', currentTags.includes(inbound) ? 'border-primary bg-primary' : 'border-muted')} />
                  {inbound}
                </CommandItem>
              ))
            )}
          </CommandGroup>
        </Command>
        <div className="flex flex-wrap gap-2">
          {currentTags.map(tag => (
            <Badge key={tag} variant="secondary" className="flex items-center gap-1">
              {tag}
              <X
                className="h-3 w-3 cursor-pointer"
                onClick={() => {
                  onChange(currentTags.filter(t => t !== tag))
                }}
              />
            </Badge>
          ))}
        </div>
      </div>
      <FormMessage />
    </FormItem>
  )
}

export default function GroupModal(props: GroupModalProps) {
  const { isDialogOpen, onOpenChange, form, editingGroup } = props
  const { t } = useTranslation()
  const { inbounds, isLoadingInbounds } = useGroupInbounds(props)
  const { onSubmit, saving } = useGroupSave(props)
  return (
    <Dialog open={isDialogOpen} onOpenChange={onOpenChange}>
      <DialogContent onOpenAutoFocus={e => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {editingGroup ? <Pencil className="h-5 w-5" /> : <Group className="h-5 w-5" />}
            <span>{editingGroup ? t('editGroup', { defaultValue: 'Edit Group' }) : t('createGroup')}</span>
          </DialogTitle>
          <DialogDescription className="sr-only">Modify the group settings below</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <div className="-mr-4 max-h-[75dvh] space-y-4 overflow-y-auto px-2 pr-4 sm:max-h-[70dvh]">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('name')}</FormLabel>
                    <FormControl>
                      <Input isError={!!form.formState.errors.name} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="inbound_tags"
                render={({ field }) => <InboundPicker currentTags={field.value || []} inbounds={inbounds}
                  isLoadingInbounds={isLoadingInbounds} onChange={field.onChange} />}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                {t('cancel')}
              </Button>
              <LoaderButton
                type="submit"
                isLoading={saving}
                loadingText={editingGroup ? t('modifying') : t('creating')}
                className="bg-primary hover:bg-primary/90"
              >
                {editingGroup ? t('edit') : t('create')}
              </LoaderButton>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
