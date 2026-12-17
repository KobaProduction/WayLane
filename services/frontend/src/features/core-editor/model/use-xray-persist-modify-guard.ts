import { filterValidationListBlockingErrors, formatValidationListItemsToastLines } from '../ui/shared/validation-summary'
import { useXrayPersistValidationItems } from './use-xray-persist-validation-items'
import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

function reportBlockedPersist(
  blocking: ReturnType<typeof filterValidationListBlockingErrors>, t: ReturnType<typeof useTranslation>['t'],
): void {
  const description = formatValidationListItemsToastLines(blocking, 8)
  toast.error(t('coreEditor.validationBlockedAction', {
    defaultValue: 'Fix validation errors before changing the profile.',
  }), { description: description || undefined, duration: 12_000 })
}

/** Check in-modal writes only. Users must be able to open an invalid row to fix it. */
export function useXrayPersistModifyGuard() {
  const items = useXrayPersistValidationItems()
  const blocking = useMemo(() => filterValidationListBlockingErrors(items), [items])
  const { t } = useTranslation()
  const notifyPersistBlockingErrors = useCallback(() => reportBlockedPersist(blocking, t), [blocking, t])
  const assertNoPersistBlockingErrors = useCallback((): boolean => {
    if (blocking.length === 0) return true
    notifyPersistBlockingErrors()
    return false
  }, [blocking, notifyPersistBlockingErrors])
  return { blocking, notifyPersistBlockingErrors, assertNoPersistBlockingErrors }
}
