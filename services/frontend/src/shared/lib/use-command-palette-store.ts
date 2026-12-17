import { create } from 'zustand'

interface CommandPaletteState {
  open: boolean
  setOpen: (open: boolean | ((value: boolean) => boolean)) => void
  createTarget: string | null
  requestCreate: (target: string) => void
  consumeCreate: () => void
}

export const useCommandPaletteStore = create<CommandPaletteState>(set => ({
  open: false,
  setOpen: open => set(state => ({ open: typeof open === 'function' ? open(state.open) : open })),
  createTarget: null,
  requestCreate: target => set({ createTarget: target, open: false }),
  consumeCreate: () => set({ createTarget: null }),
}))
