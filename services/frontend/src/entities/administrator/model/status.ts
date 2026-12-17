export const resolveAdministratorStatus = (status?: string | null, isDisabled?: boolean | null): string => status || (isDisabled ? 'disabled' : 'active')

export const getAdminStatus = (admin: { status?: string | null; is_disabled?: boolean | null }): string => resolveAdministratorStatus(admin.status, admin.is_disabled)

export interface AdministratorCounts {
  total: number
  active: number
  disabled: number
  limited: number
}
