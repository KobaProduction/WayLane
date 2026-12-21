import { useRef, useState } from 'react'
import { streamOptions, type StreamProtocol } from '../../model/endpoint-catalog'

// A form can switch protocols while creating an endpoint. Only identity and address
// cross the protocol boundary. Unsubmitted credentials stay in their original draft.
export function useStreamProtocol<Draft>(initial: StreamProtocol | null, draft: Draft,
  switchDraft: (protocol: StreamProtocol, previous?: Draft) => void) {
  const [value, setValue] = useState(initial)
  const drafts = useRef(new Map<StreamProtocol, Draft>())
  if (!value) return undefined
  return {
    value, options: streamOptions,
    onValueChange(next: StreamProtocol) {
      if (value === next) return
      drafts.current.set(value, draft)
      switchDraft(next, drafts.current.get(next))
      setValue(next)
    },
  }
}
