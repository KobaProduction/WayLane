import { useEffect } from 'react'

const MIN_SWIPE = 50
const RIGHT_EDGE = 50

export function sidebarSwipeState(start: number | null, end: number | null, width: number, open: boolean) {
  if (!start || !end || start <= width - RIGHT_EDGE) return open
  const distance = start - end
  if (distance > MIN_SWIPE) return true
  if (distance < -MIN_SWIPE) return false
  return open
}

type Gesture = {
  start: (event: TouchEvent) => void
  move: (event: TouchEvent) => void
  end: () => void
}

function sidebarGesture(open: boolean, update: (open: boolean) => void): Gesture {
  let start: number | null = null, end: number | null = null
  return {
    start(event) {
      end = null
      start = event.touches[0]?.clientX ?? null
    },
    move(event) { end = event.touches[0]?.clientX ?? null },
    end() {
      const next = sidebarSwipeState(start, end, window.innerWidth, open)
      start = null
      end = null
      if (next !== open) update(next)
    },
  }
}

function listenForGesture(gesture: Gesture) {
  document.addEventListener('touchstart', gesture.start, { passive: true })
  document.addEventListener('touchmove', gesture.move, { passive: true })
  document.addEventListener('touchend', gesture.end)
  return () => {
    document.removeEventListener('touchstart', gesture.start)
    document.removeEventListener('touchmove', gesture.move)
    document.removeEventListener('touchend', gesture.end)
  }
}

export function useSidebarSwipe(openMobile: boolean, setOpenMobile: (open: boolean) => void) {
  useEffect(() => listenForGesture(sidebarGesture(openMobile, setOpenMobile)), [openMobile, setOpenMobile])
}
