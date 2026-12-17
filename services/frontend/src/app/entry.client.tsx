import App from '@/app/App'
import { installChunkLoadRecovery } from '@/shared/lib/chunk-recovery'
import { installBrowserDiagnostics } from '@/shared/lib/browser-diagnostics'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

installChunkLoadRecovery()
installBrowserDiagnostics()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
