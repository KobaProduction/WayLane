import type { BaseHost } from '@/shared/api/generated'
import { Settings } from 'lucide-react'

export function HostAddressValue({ host }: { host: BaseHost }) {
  const address = Array.isArray(host.address) ? host.address[0] || '' : (host.address ?? '')
  return <>{address}:{host.port === null ? <Settings className="inline h-3 w-3" /> : host.port}</>
}
