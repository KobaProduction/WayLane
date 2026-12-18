import { BlazeCoreAccountingSettings } from '@/features/manage-node-accounting'
import { TrafficAccountingSettings } from '@/features/manage-traffic-accounting'

export default function TrafficAccounting() {
  return <TrafficAccountingSettings><BlazeCoreAccountingSettings /></TrafficAccountingSettings>
}
