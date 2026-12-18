import { useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { DecimalInput } from '@/shared/ui/decimal-input'
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/ui/form'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { FEATURE_KEYS, type AdminRoleForm } from '../model/admin-role-form'
import { RoleToggleField } from './role-toggle-field'

export function HwidPolicySection({ form }: { form: AdminRoleForm }) {
  const { t } = useTranslation()
  const mode = useWatch({ control: form.control, name: 'hwid.mode' })
  const isOverride = mode === 'override'

  return (
    <div className="space-y-3">
      <p className="text-muted-foreground text-xs">
        {t('adminRoles.hwidPolicyHint', { defaultValue: 'Choose how HWID policy is applied. Use "Override" to customize limits for this role.' })}
      </p>

      <FormField
        control={form.control}
        name="hwid.mode"
        render={({ field }) => (
          <FormItem>
            <FormLabel className="text-sm font-medium">{t('adminRoles.hwidMode', { defaultValue: 'HWID Mode' })}</FormLabel>
            <FormControl>
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="disabled">{t('adminRoles.hwidModeDisabled', { defaultValue: 'Disabled' })}</SelectItem>
                  <SelectItem value="use_global">{t('adminRoles.hwidModeUseGlobal', { defaultValue: 'Use Global Settings' })}</SelectItem>
                  <SelectItem value="override">{t('adminRoles.hwidModeOverride', { defaultValue: 'Override Settings' })}</SelectItem>
                </SelectContent>
              </Select>
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      {isOverride && (
        <>
          <RoleToggleField
            form={form}
            name="hwid.forced"
            title={t('settings.hwid.forced.title', { defaultValue: 'Require HWID header' })}
            description={t('settings.hwid.forced.description', { defaultValue: 'Reject subscription requests that do not send X-HWID.' })}
          />

          <div className="grid gap-3 sm:grid-cols-3">
            <NumberLimitField form={form} name="hwid.fallback_limit" labelKey="settings.hwid.fallbackLimit.title" />
            <NumberLimitField form={form} name="hwid.min_limit" labelKey="settings.hwid.minLimit.title" />
            <NumberLimitField form={form} name="hwid.max_limit" labelKey="settings.hwid.maxLimit.title" />
          </div>
        </>
      )}
    </div>
  )
}

type HwidLimit = 'hwid.fallback_limit' | 'hwid.min_limit' | 'hwid.max_limit'

function NumberLimitField({ form, name, labelKey }: { form: AdminRoleForm; name: HwidLimit; labelKey: string }) {
  const { t } = useTranslation()
  return (
    <FormField
      control={form.control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormLabel className="text-xs">{t(labelKey)}</FormLabel>
          <FormControl>
            <DecimalInput
              placeholder={t('adminRoles.inherit', { defaultValue: 'Inherit' })}
              value={typeof field.value === 'number' ? field.value : null}
              zeroValue={0}
              onValueChange={value => field.onChange(value ?? null)}
            />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  )
}

export function FeaturesSection({ form }: { form: AdminRoleForm }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-3">
      <RoleToggleField
        form={form}
        name="disabled_when_limited"
        title={t('adminRoles.limitedBehavior.disabledWhenLimited.title', { defaultValue: 'Block limited admins' })}
        description={t('adminRoles.limitedBehavior.disabledWhenLimited.description', { defaultValue: 'Deny all dashboard and API access after an admin reaches their data limit.' })}
      />
      <RoleToggleField
        form={form}
        name="disconnect_users_when_limited"
        title={t('adminRoles.limitedBehavior.disconnectUsersWhenLimited.title', { defaultValue: 'Suspend subscription VPN access at the administrator’s usage limit' })}
        description={t('adminRoles.limitedBehavior.disconnectUsersWhenLimited.description', { defaultValue: "Suspend VPN access for this administrator's subscriptions on nodes while the administrator is usage-limited." })}
      />
      <RoleToggleField
        form={form}
        name="disconnect_users_when_disabled"
        title={t('adminRoles.limitedBehavior.disconnectUsersWhenDisabled.title', { defaultValue: 'Suspend subscription VPN access when the administrator is disabled' })}
        description={t('adminRoles.limitedBehavior.disconnectUsersWhenDisabled.description', { defaultValue: "Suspend VPN access for this administrator's subscriptions on nodes while the administrator is disabled." })}
      />
      {FEATURE_KEYS.map(key => (
        <RoleToggleField
          key={key}
          form={form}
          name={`features.${key}`}
          title={t(`adminRoles.featureFields.${key}.title`, { defaultValue: key })}
          description={t(`adminRoles.featureFields.${key}.description`, { defaultValue: '' })}
        />
      ))}
    </div>
  )
}
