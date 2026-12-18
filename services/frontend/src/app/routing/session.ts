import { setApiUnauthorizedHandler } from '@/shared/api/http'
import { removeAuthToken } from '@/shared/lib/authStorage'
import { queryClient } from '@/shared/lib/query-client'

export function clearPanelSession(): void {
  void queryClient.cancelQueries()
  removeAuthToken()
  queryClient.clear()
}

export function installPanelSessionPolicy(navigateToLogin: () => void): void {
  setApiUnauthorizedHandler(() => {
    if (window.location.hash === '#/login') return
    clearPanelSession()
    navigateToLogin()
  })
}
