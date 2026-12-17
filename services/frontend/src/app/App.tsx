import { ThemeProvider } from '@/shared/lib/theme-provider'
import { router } from '@/app/router'
import { ErrorBoundary } from '@/app/routing/error-boundary'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from 'react-router'
import { Toaster } from '@/shared/ui/sonner'
import { SidebarProvider } from '@/shared/ui/sidebar'
import '@/shared/lib/dayjs'
import { queryClient } from '@/shared/lib/query-client'

export default function App() {
  return (
    <ThemeProvider defaultTheme="system" storageKey="theme">
      <QueryClientProvider client={queryClient}>
        <SidebarProvider className="contents">
          <main>
            <Toaster />
            <ErrorBoundary>
              <RouterProvider router={router} />
            </ErrorBoundary>
          </main>
        </SidebarProvider>
      </QueryClientProvider>
    </ThemeProvider>
  )
}
