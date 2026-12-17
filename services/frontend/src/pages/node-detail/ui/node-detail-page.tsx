import { NodeRegistryPanel } from '@/widgets/node-detail'
import { useParams } from 'react-router'

export default function NodeDetailPage() {
  const { nodeUuid } = useParams()
  return <NodeRegistryPanel key={nodeUuid} detailNodeUuid={nodeUuid ?? ''} />
}
