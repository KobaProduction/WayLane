import { useLayoutEffect, useRef, useState } from 'react'

function useUndoState<T>(value: T, baseline: unknown) {
  const previous = useRef(value)
  const generation = useRef(baseline)
  const moving = useRef(false)
  const [past, setPast] = useState<T[]>([])
  const [future, setFuture] = useState<T[]>([])
  return { previous, generation, moving, past, setPast, future, setFuture }
}

type UndoState<T> = ReturnType<typeof useUndoState<T>>

function captureUndoState<T>({ previous, generation, moving, setPast, setFuture }: UndoState<T>, value: T, baseline: unknown) {
  const last = previous.current
  previous.current = value
  if (generation.current !== baseline) {
    generation.current = baseline
    moving.current = false
    setPast([])
    setFuture([])
  } else if (moving.current) moving.current = false
  else if (last !== value && baseline != null) {
    setPast(stack => [...stack.slice(-19), last])
    setFuture([])
  }
}

function moveUndoState<T>(
  { past, future, moving, setPast, setFuture }: UndoState<T>,
  value: T, restore: (state: T) => void, blocked: boolean, back: boolean,
): void {
  const stack = back ? past : future
  const target = stack[stack.length - 1]
  if (!target || blocked) return
  moving.current = true
  if (back) {
    setFuture([...future, value])
    setPast(past.slice(0, -1))
  } else {
    setPast([...past, value])
    setFuture(future.slice(0, -1))
  }
  restore(target)
}

/** In-memory immutable snapshots. Never persist credentials to browser storage. */
export function useEditorUndo<T>(value: T, baseline: unknown, restore: (state: T) => void, blocked: boolean) {
  const state = useUndoState(value, baseline)
  useLayoutEffect(() => captureUndoState(state, value, baseline), [value, baseline])
  return {
    undo: !blocked && state.past.length ? () => moveUndoState(state, value, restore, blocked, true) : undefined,
    redo: !blocked && state.future.length ? () => moveUndoState(state, value, restore, blocked, false) : undefined,
  }
}
