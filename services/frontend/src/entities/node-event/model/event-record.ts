export type NodeControlEvent = {
  event_uuid: string
  timestamp: string
  kind: string
  status: string | null
  core_id: string | null
  generation: number | null
  operation?: string
  error_code?: string
}

export const NODE_EVENT_LIMIT = 500
