import { Checkbox } from '@/shared/ui/checkbox'
import { FormItem, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { Skeleton } from '@/shared/ui/skeleton'
import { useGetGroupsSimple } from '@/shared/api/generated'
import { Search } from 'lucide-react'
import { useState } from 'react'
import { Control, FieldPath, FieldValues, useController } from 'react-hook-form'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { areVisibleGroupsSelected, updateVisibleGroupSelection } from '../model/group-selection'

interface GroupsSelectorProps<T extends FieldValues> {
  control: Control<T>
  name: FieldPath<T>
  onGroupsChange?: (groups: number[]) => void
  disabled?: boolean
  canManageGroups: boolean
}

export function GroupsSelector<T extends FieldValues>({ control, name, onGroupsChange, disabled = false, canManageGroups }: GroupsSelectorProps<T>) {
  const { t } = useTranslation()
  const [searchQuery, setSearchQuery] = useState('')

  const { field } = useController({
    control,
    name,
  })

  const { data: groupsData, isLoading: groupsLoading } = useGetGroupsSimple(
    { all: true },
    {
      query: {
        staleTime: 5 * 60 * 1000, // 5 minutes
        gcTime: 10 * 60 * 1000, // 10 minutes
        refetchOnWindowFocus: true,
        refetchOnMount: true,
        refetchOnReconnect: true,
      },
    },
  )

  const selectedGroups = (field.value as number[]) || []
  const filteredGroups = (groupsData?.groups || []).filter(group => group.name.toLowerCase().includes(searchQuery.toLowerCase()))

  const visibleIds = filteredGroups.map(group => group.id)

  const handleSelectAll = (checked: boolean) => {
    const newGroups = updateVisibleGroupSelection(selectedGroups, visibleIds, checked)
    field.onChange(newGroups)
    onGroupsChange?.(newGroups)
  }

  const handleGroupChange = (checked: boolean, groupId: number) => {
    const newGroups = updateVisibleGroupSelection(selectedGroups, [groupId], checked)

    field.onChange(newGroups)
    onGroupsChange?.(newGroups)
  }

  if (groupsLoading) return <GroupsLoading />

  return (
    <FormItem>
      <div className="space-y-4 pt-4">
        <div className="relative">
          <Search className="text-muted-foreground absolute top-2.5 left-2 h-4 w-4" />
          <Input
            placeholder={t('search', { defaultValue: 'Search' }) + ' ' + t('groups', { defaultValue: 'groups' })}
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="pl-8"
            disabled={disabled}
          />
        </div>
        <label className="border-border hover:bg-accent flex cursor-pointer items-center gap-2 rounded-md border p-3">
          <Checkbox checked={areVisibleGroupsSelected(selectedGroups, visibleIds)} onCheckedChange={checked => handleSelectAll(checked === true)} disabled={disabled} />
          <span className="text-sm font-medium">{t('selectAll', { defaultValue: 'Select All' })}</span>
        </label>
        <div className="max-h-[200px] space-y-2 overflow-y-auto rounded-md border p-2">
          {filteredGroups.length === 0 ? (
            <div className="flex w-full flex-col gap-4 rounded-md border border-yellow-500 p-4">
              <span className="text-sm font-bold text-yellow-500">{t('warning')}</span>
              <span className="text-foreground text-sm font-medium">
                {canManageGroups ? (
                  <Trans
                    i18nKey={'templates.groupsExistingWarning'}
                    components={{
                      a: (
                        <Link to="/subscriptions/groups" className="text-primary font-bold hover:underline" />
                      ),
                    }}
                  />
                ) : (
                  t('templates.nonSudoGroupsExistingWarning')
                )}
              </span>
            </div>
          ) : (
            filteredGroups.map(group => (
              <label key={group.id} className="hover:bg-accent flex cursor-pointer items-center gap-2 rounded-md p-2">
                <Checkbox checked={selectedGroups.includes(group.id)} onCheckedChange={checked => handleGroupChange(!!checked, group.id)} disabled={disabled} />
                <span className="text-sm">{group.name}</span>
              </label>
            ))
          )}
        </div>
        {selectedGroups.length > 0 && (
          <div className="text-muted-foreground text-sm">
            {t('subscriptionDialog.selectedGroups', {
              count: selectedGroups.length,
              defaultValue: '{{count}} groups selected',
            })}
          </div>
        )}
      </div>
      <FormMessage />
    </FormItem>
  )
}

function GroupsLoading() {
  return (
    <FormItem>
      <div className="space-y-4 pt-4">
        <div className="relative">
          <Search className="text-muted-foreground absolute top-2.5 left-2 h-4 w-4" />
          <Skeleton className="h-10 w-full pl-8" />
        </div>
        <Skeleton className="h-12 w-full" />
        <div className="max-h-[200px] space-y-2 overflow-y-auto rounded-md border p-2">
          {Array.from({ length: 5 }).map((_, index) => (
            <div key={index} className="flex items-center gap-2 rounded-md p-2">
              <Skeleton className="h-4 w-4" />
              <Skeleton className="h-4 w-24" />
            </div>
          ))}
        </div>
      </div>
    </FormItem>
  )
}
