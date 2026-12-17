import { memo } from 'react'
import { useLocation } from 'react-router'
import LoadingBar from 'react-top-loading-bar'
import { useLoadingBarColor } from './loading-bar-color'
import { useRouteProgress } from './route-progress'

interface TopLoadingBarProps {
  height?: number
  color?: string
  shadow?: boolean
  className?: string
}

function TopLoadingBar({ height = 3, color, shadow = false, className = '' }: TopLoadingBarProps) {
  const { pathname, search } = useLocation()
  const { progress, finish } = useRouteProgress(pathname, search)
  const primaryColor = useLoadingBarColor(color)
  return (
    <div dir="ltr">
      <LoadingBar
        progress={progress}
        color={primaryColor}
        height={height}
        shadow={shadow}
        className={`${className} pointer-events-none [direction:ltr] !top-[env(safe-area-inset-top)]`}
        onLoaderFinished={finish}
        waitingTime={0}
        transitionTime={200}
      />
    </div>
  )
}

export { TopLoadingBar }
export default memo(TopLoadingBar)
