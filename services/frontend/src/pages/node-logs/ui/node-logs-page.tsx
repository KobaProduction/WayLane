import { NodeLogs } from '@/widgets/node-logs'

export default function NodeLogsPage({ connections = false }: { connections?: boolean }) {
  return <NodeLogs connections={connections} />
}
