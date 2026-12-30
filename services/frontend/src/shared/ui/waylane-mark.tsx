type WayLaneMarkProps = {
  size: 24 | 32 | 80
  decorative?: boolean
}

export function WayLaneMark({ size, decorative = false }: WayLaneMarkProps) {
  return (
    <img
      src={`${import.meta.env.BASE_URL}statics/favicon/waylane.svg`}
      alt={decorative ? '' : 'WayLane'}
      width={size}
      height={size}
      className="shrink-0"
    />
  )
}
