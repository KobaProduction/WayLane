import type { FieldPathByValue } from 'react-hook-form'
import { FormControl, FormField, FormItem, FormLabel } from '@/shared/ui/form'
import { Switch } from '@/shared/ui/switch'
import type { AdminRoleForm, AdminRoleFormValuesInput } from '../model/admin-role-form'

interface RoleToggleFieldProps {
  form: AdminRoleForm
  name: FieldPathByValue<AdminRoleFormValuesInput, boolean>
  title: string
  description: string
}

export function RoleToggleField({ form, name, title, description }: RoleToggleFieldProps) {
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem className="flex cursor-pointer flex-row items-center justify-between space-y-0 rounded-lg border p-4" onClick={() => field.onChange(!field.value)}>
          <div className="space-y-0.5">
            <FormLabel className="text-base">{title}</FormLabel>
            <p className="text-muted-foreground text-xs">{description}</p>
          </div>
          <FormControl>
            <div onClick={event => event.stopPropagation()}>
              <Switch checked={!!field.value} onCheckedChange={field.onChange} />
            </div>
          </FormControl>
        </FormItem>
      )}
    />
  )
}
