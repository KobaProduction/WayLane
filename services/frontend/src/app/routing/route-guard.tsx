import { useAdmin } from '@/entities/administrator'
import { Navigate, useLocation } from 'react-router'
import { LoadingSpinner } from '@/shared/ui/loading-spinner'
import { canAccessRoute, firstAllowedRoute } from './route-access'

export default function RouteGuard({ children }: { children: React.ReactNode }) {
  const { admin, isLoading } = useAdmin()
  const { pathname } = useLocation()
  if (isLoading) return <LoadingSpinner />
  if (!canAccessRoute(admin, pathname)) return <Navigate to={firstAllowedRoute(admin)} replace />
  return <>{children}</>
}
