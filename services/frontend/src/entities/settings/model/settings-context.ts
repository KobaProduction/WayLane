import { createContext, useContext } from 'react'
import type { SettingsSchema } from '@/shared/api/generated'

export interface SettingsContextValue {
  settings: SettingsSchema
  isLoading: boolean
  error: unknown
  updateSettings: (data: unknown) => Promise<void>
  isSaving: boolean
}

export const SettingsContext = createContext<SettingsContextValue | undefined>(undefined)

export function useSettingsContext() {
  const context = useContext(SettingsContext)
  if (!context) throw new Error('useSettingsContext must be used within SettingsProvider')
  return context
}
