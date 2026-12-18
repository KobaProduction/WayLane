import App from '@/app/App'
import { router } from '@/app/router'
import { installPanelSessionPolicy } from '@/app/routing/session'
import { installChunkLoadRecovery } from '@/shared/lib/chunk-recovery'
import { installBrowserDiagnostics } from '@/shared/lib/browser-diagnostics'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

installChunkLoadRecovery()
installBrowserDiagnostics()
installPanelSessionPolicy(() => { void router.navigate('/login', { replace: true }) })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
