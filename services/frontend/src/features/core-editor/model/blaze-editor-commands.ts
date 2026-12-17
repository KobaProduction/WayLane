import { create } from 'zustand'

type BlazeCommands = {
  select: (id: string) => void
  discard: () => void
  blocked: boolean
  canDiscard: boolean
  canReadNodes: boolean
}

export const useBlazeCommands = create<{ current: BlazeCommands | null }>(() => ({ current: null }))
