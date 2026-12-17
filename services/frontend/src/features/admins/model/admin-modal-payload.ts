import { roleLimitsToApi } from '@/entities/admin-role'
import { normalizeCustomVariablesForPayload } from '@/entities/subscription'
import { normalizeDataLimit, type AdminFormValuesInput } from './admin-form'

function adminProfileFields(values: AdminFormValuesInput) {
  return {
    sub_domain: values.sub_domain,
    sub_template: values.sub_template,
    support_url: values.support_url,
    profile_title: values.profile_title,
    custom_variables: normalizeCustomVariablesForPayload(values.custom_variables),
    note: values.note,
    notification_enable: values.notification_enable || null,
    role_id: values.role_id,
    permission_overrides: roleLimitsToApi(values.permission_overrides, 'overrides'),
  }
}

export function optionalAdminDataLimit(value: AdminFormValuesInput['data_limit'], editing: boolean, changed: boolean) {
  const hasValue = value !== null && value !== undefined && value !== ''
  return (editing ? changed : hasValue) ? { data_limit: normalizeDataLimit(value) } : {}
}

export function editAdminPayload(values: AdminFormValuesInput, limit: ReturnType<typeof optionalAdminDataLimit>, statusChanged: boolean) {
  return {
    password: values.password || undefined,
    ...(statusChanged ? { status: values.status || 'active' as const } : {}),
    ...limit,
    ...adminProfileFields(values),
  }
}

export function createAdminPayload(values: AdminFormValuesInput, password: string, limit: ReturnType<typeof optionalAdminDataLimit>) {
  return {
    username: values.username,
    password,
    status: values.status || 'active' as const,
    ...limit,
    ...adminProfileFields(values),
  }
}
