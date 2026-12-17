import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Input } from '@/shared/ui/input'
import { PasswordInput } from '@/shared/ui/password-input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { useGetRolesSimple } from '@/shared/api/generated'
import { DataLimitInput } from '@/entities/admin-role'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { AdminModalProps } from '../model/admin-modal-types'

type RoleOption = { id: number; name: string; is_owner: boolean }

const BUILTIN_ADMIN_ROLES: RoleOption[] = [
  { id: 2, name: 'administrator', is_owner: false },
  { id: 3, name: 'operator', is_owner: false },
]

function mergeAdminRoleOptions(data?: { roles?: RoleOption[] }) {
  const merged = new Map<number, RoleOption>(BUILTIN_ADMIN_ROLES.map(role => [role.id, role]))
  for (const role of data?.roles || []) {
    if (!role.is_owner && role.id !== 1) merged.set(role.id, role)
  }
  return Array.from(merged.values()).sort((a, b) => a.id - b.id)
}

export function useAdminModalRoleOptions() {
  const query = useGetRolesSimple()
  const roleOptions = useMemo(() => mergeAdminRoleOptions(query.data as unknown as { roles?: RoleOption[] }), [query.data])
  return { roleOptions, isLoading: query.isLoading, isError: query.isError }
}

interface AdminRoleInputProps {
  roles: ReturnType<typeof useAdminModalRoleOptions>
  selectedRoleId?: number
  isOwnerAdmin: boolean
  value?: number
  onChange: (value: number) => void
}

function AdminRoleInput({ roles, selectedRoleId, isOwnerAdmin, value, onChange }: AdminRoleInputProps) {
  const { t } = useTranslation()
  const { roleOptions } = roles
  const rolesQuery = roles
  const selectedRoleExists = selectedRoleId == null || roleOptions.some(role => role.id === selectedRoleId)
  return (
    <FormItem>
      <FormLabel>{t('admins.role')}</FormLabel>
      <Select value={value?.toString() || '3'} onValueChange={value => onChange(Number(value))} disabled={isOwnerAdmin}>
        <FormControl>
          <SelectTrigger>
            <SelectValue placeholder={t('admins.role')} />
          </SelectTrigger>
        </FormControl>
        <SelectContent>
          {isOwnerAdmin && (
            <SelectItem value="1" disabled>
              {t('adminRoles.names.owner', { defaultValue: 'Owner' })}
            </SelectItem>
          )}
          {!selectedRoleExists && !isOwnerAdmin && selectedRoleId != null && (
            <SelectItem value={String(selectedRoleId)} disabled>
              {t('adminRoles.currentRoleUnavailable', { defaultValue: 'Current role unavailable' })}
            </SelectItem>
          )}
          {roleOptions.map(role => (
            <SelectItem key={role.id} value={role.id.toString()}>
              {t(`adminRoles.names.${role.name}`, { defaultValue: role.name })}
            </SelectItem>
          ))}
          {rolesQuery.isLoading && (
            <SelectItem value="loading" disabled>
              {t('loading', { defaultValue: 'Loading...' })}
            </SelectItem>
          )}
          {rolesQuery.isError && (
            <SelectItem value="roles-error" disabled>
              {t('adminRoles.loadFallback', { defaultValue: 'Using built-in roles' })}
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      <FormMessage />
    </FormItem>
  )
}

export function AdminModalFields({ form, editingAdmin, roles }: Pick<AdminModalProps, 'form' | 'editingAdmin'> & {
  roles: ReturnType<typeof useAdminModalRoleOptions>
}) {
  const { t } = useTranslation()
  const selectedRoleId = form.watch('role_id')
  return (
    <div className="grid grid-cols-1 items-stretch gap-4 sm:grid-cols-2">
      <FormField
        control={form.control}
        name="username"
        render={({ field }) => {
          const hasError = !!form.formState.errors.username
          return (
            <FormItem>
              <FormLabel>{t('admins.username')}</FormLabel>
              <FormControl>
                <Input placeholder={t('admins.enterUsername')} disabled={editingAdmin} isError={hasError} autoComplete="off" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )
        }}
      />
      <FormField control={form.control} name="role_id" render={({ field }) =>
        <AdminRoleInput roles={roles} selectedRoleId={selectedRoleId} isOwnerAdmin={Boolean(editingAdmin && selectedRoleId === 1)}
          value={field.value} onChange={field.onChange} />
      } />
      <FormField
        control={form.control}
        name="password"
        render={({ field }) => {
          const hasError = !!form.formState.errors.password
          return (
            <FormItem>
              <FormLabel>{t('admins.password')}</FormLabel>
              <FormControl>
                <PasswordInput placeholder={t('admins.enterPassword')} isError={hasError} autoComplete="new-password" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )
        }}
      />
      <FormField
        control={form.control}
        name="passwordConfirm"
        render={({ field }) => {
          const hasError = !!form.formState.errors.passwordConfirm
          return (
            <FormItem>
              <FormLabel>{t('admins.passwordConfirm')}</FormLabel>
              <FormControl>
                <PasswordInput placeholder={t('admins.enterPasswordConfirm')} isError={hasError} autoComplete="new-password" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )
        }}
      />
      <FormField
        control={form.control}
        name="status"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t('status', { defaultValue: 'Status' })}</FormLabel>
            <Select value={field.value || 'active'} onValueChange={field.onChange}>
              <FormControl>
                <SelectTrigger>
                  <SelectValue placeholder={t('status', { defaultValue: 'Status' })} />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                <SelectItem value="active">{t('status.active', { defaultValue: 'Active' })}</SelectItem>
                {editingAdmin && <SelectItem value="disabled">{t('status.disabled', { defaultValue: 'Disabled' })}</SelectItem>}
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name="data_limit"
        render={({ field }) => <DataLimitInput field={field} label={t('admins.dataLimit', { defaultValue: 'Admin data limit' })} />}
      />
    </div>
  )
}
