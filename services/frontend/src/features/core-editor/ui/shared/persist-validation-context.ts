import { createContext, useContext } from 'react'
import type { ValidationListItem } from './validation-summary'

/** The route owns the persisted-draft validation result. Local dialog
 * validation still checks its own candidate independently. */
const emptyIssues: readonly ValidationListItem[] = []
export const PersistValidationContext = createContext<readonly ValidationListItem[]>(emptyIssues)
export function usePersistValidationItems() {
  return useContext(PersistValidationContext)
}
