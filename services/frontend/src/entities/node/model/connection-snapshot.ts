import { z } from 'zod'

const connection = z.object({
  subscription: z.string().min(1),
  ip: z.string().optional(),
  inbound: z.string().optional(),
  sessions: z.number().int().positive().optional(),
  last_seen: z.number().optional(),
  network: z.enum(['tcp', 'udp']).optional(),
  at: z.number().optional(),
  event: z.enum(['online', 'offline', 'changed', 'accepted', 'rejected']).optional(),
})

const snapshot = z.object({
  status: z.literal('ready'),
  at: z.number(),
  fresh: z.boolean(),
  online: z.array(connection).nullable(),
  history: z.array(connection),
  owners: z.record(z.string().nullable()),
})

export const connectionEvent = z.discriminatedUnion('status', [
  snapshot,
  z.object({ status: z.enum(['waiting', 'inactive', 'unsupported', 'denied']) }),
])

export type Connection = z.infer<typeof connection>
export type ConnectionSnapshot = z.infer<typeof snapshot>
export type ConnectionState = z.infer<typeof connectionEvent> | { status: 'lost' }
