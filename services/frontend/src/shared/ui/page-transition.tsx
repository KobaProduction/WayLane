import { ReactNode, useEffect, useState, useRef, memo } from 'react'
import { useLocation, useNavigationType } from 'react-router'
import { cn } from '@/shared/lib/utils'

interface PageTransitionProps {
  children: ReactNode
  duration?: number
  delay?: number
  isContentTransition?: boolean
  className?: string
}

let mobileCache: boolean | null = null
let motionCache: boolean | null = null

const getMobile = () => {
  if (typeof window === 'undefined') return false
  if (mobileCache === null) {
    mobileCache = window.innerWidth < 768
    window.addEventListener(
      'resize',
      () => {
        mobileCache = window.innerWidth < 768
      },
      { passive: true },
    )
  }
  return mobileCache
}

const getMotion = () => {
  if (typeof window === 'undefined') return false
  if (motionCache === null) {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    motionCache = mq.matches
    mq.addEventListener('change', e => {
      motionCache = e.matches
    })
  }
  return motionCache
}

const isTab = (a: string, b: string) => (a.startsWith('/settings') && b.startsWith('/settings')) || (a.startsWith('/nodes') && b.startsWith('/nodes'))

type RouteSnapshot = Pick<ReturnType<typeof useLocation>, 'pathname' | 'hash' | 'search' | 'key'>
type TransitionMode = { navType: ReturnType<typeof useNavigationType>; isContentTransition: boolean }
type TransitionControls = {
  previous: { current: RouteSnapshot }
  first: { current: boolean }
  timeout: { current: number | null }
  setDisplayChildren: (children: ReactNode) => void
  setOpacity: (opacity: number) => void
}

function routeSnapshot(location: RouteSnapshot): RouteSnapshot {
  const { pathname, hash, search, key } = location
  return { pathname, hash, search, key }
}

function onlyQueryChanged(location: RouteSnapshot, previous: RouteSnapshot): boolean {
  // A new route key from a query switch (e.g. editor sub-tabs) must not animate it.
  return location.pathname === previous.pathname && location.hash === previous.hash && location.search !== previous.search
}

function transitionDuration(mobile: boolean, contentTransition: boolean): number {
  return contentTransition && mobile ? 200 : mobile ? 150 : 120
}

function showImmediately(location: RouteSnapshot, children: ReactNode, controls: TransitionControls) {
  controls.setDisplayChildren(children)
  controls.setOpacity(1)
  controls.previous.current = routeSnapshot(location)
}

function startPageFade(location: RouteSnapshot, children: ReactNode, controls: TransitionControls, duration: number) {
  controls.setOpacity(0)
  requestAnimationFrame(() => {
    controls.setDisplayChildren(children)
    requestAnimationFrame(() => {
      controls.setOpacity(1)
      controls.timeout.current = window.setTimeout(() => {
        controls.previous.current = routeSnapshot(location)
      }, duration)
    })
  })
}

function updateTransition(location: RouteSnapshot, children: ReactNode, mode: TransitionMode, controls: TransitionControls) {
  const previous = controls.previous.current
  if (controls.timeout.current) clearTimeout(controls.timeout.current)
  if (mode.navType === 'POP' || onlyQueryChanged(location, previous)) return showImmediately(location, children, controls)
  return updatePageFade(location, children, mode.isContentTransition, controls)
}

function updatePageFade(location: RouteSnapshot, children: ReactNode, isContentTransition: boolean, controls: TransitionControls) {
  const previous = controls.previous.current
  const mobile = getMobile()
  const noMotion = getMotion()

  if ((isTab(location.pathname, previous.pathname) && !isContentTransition) || noMotion) {
    return showImmediately(location, children, controls)
  }

  if (location.pathname + location.hash !== previous.pathname + previous.hash) {
    return startPageFade(location, children, controls, transitionDuration(mobile, isContentTransition))
  }

  controls.setDisplayChildren(children)
  controls.previous.current = routeSnapshot(location)
}

function usePageFade(location: RouteSnapshot, mode: TransitionMode, children: ReactNode, controls: TransitionControls) {
  const { navType, isContentTransition } = mode
  useEffect(() => {
    if (controls.first.current) {
      controls.first.current = false
      controls.previous.current = routeSnapshot(location)
      return
    }

    updateTransition(location, children, { navType, isContentTransition }, controls)
  }, [location, navType, children, isContentTransition])
}

export default memo(function PageTransition({ children, isContentTransition = false, className }: PageTransitionProps) {
  const location = useLocation()
  const navType = useNavigationType()
  const [displayChildren, setDisplayChildren] = useState(children)
  const [opacity, setOpacity] = useState(1)
  const previous = useRef(routeSnapshot(location))
  const first = useRef(true)
  const timeout = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timeout.current) clearTimeout(timeout.current)
    },
    [],
  )

  usePageFade(location, { navType, isContentTransition }, children, { previous, first, timeout, setDisplayChildren, setOpacity })

  useEffect(() => {
    if (opacity === 1) setDisplayChildren(children)
  }, [children, opacity])

  const noMotion = getMotion()
  const ms = isContentTransition && getMobile() ? 200 : getMobile() ? 150 : 120

  return (
    <div
      className={cn('w-full', className)}
      style={{
        opacity,
        transform: 'translate3d(0, 0, 0)',
        ...(!noMotion && { transition: `opacity ${ms}ms cubic-bezier(0.4, 0, 0.2, 1)` }),
      }}
    >
      {displayChildren}
    </div>
  )
})
