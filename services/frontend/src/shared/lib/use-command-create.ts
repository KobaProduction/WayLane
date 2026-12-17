import { useEffect } from 'react'
import { useCommandPaletteStore } from './use-command-palette-store'

export function useCommandCreate(target: string, handler: () => void) {
  const createTarget = useCommandPaletteStore(s => s.createTarget)
  const consumeCreate = useCommandPaletteStore(s => s.consumeCreate)

  useEffect(() => {
    if (createTarget !== target) return
    handler()
    consumeCreate()
  }, [consumeCreate, createTarget, handler, target])
}
