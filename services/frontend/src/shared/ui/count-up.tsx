import { useEffect, useState } from 'react'
import { numberWithCommas } from '@/shared/lib/formatByte'

interface CountUpProps {
  end: number
  duration?: number
}

function animateCount(startValue: number, end: number, duration: number, setCount: (value: number) => void) {
  let startTimestamp: number | null = null
  let animationFrameId: number | null = null

  const step = (timestamp: number) => {
    if (!startTimestamp) startTimestamp = timestamp
    const progress = Math.min((timestamp - startTimestamp) / duration, 1)
    const eased = progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2
    setCount(Math.floor(eased * (end - startValue) + startValue))
    if (progress < 1) animationFrameId = window.requestAnimationFrame(step)
    else setCount(end)
  }

  animationFrameId = window.requestAnimationFrame(step)
  return () => {
    if (animationFrameId !== null) window.cancelAnimationFrame(animationFrameId)
  }
}

export const CountUp = ({ end, duration = 800 }: CountUpProps) => {
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (!end && end !== 0) {
      setCount(0)
      return
    }

    return animateCount(count, end, duration, setCount)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [end, duration])

  return <>{numberWithCommas(count)}</>
}
