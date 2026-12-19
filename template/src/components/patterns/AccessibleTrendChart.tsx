import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { cn } from '../../lib/cn'
import { useUiLocale } from '../../lib/ui-locale'

export interface TrendPoint {
  readonly label: string
  readonly value: number
  readonly secondaryLabel?: string
}

export interface AccessibleTrendChartProps {
  readonly title: string
  readonly data: readonly TrendPoint[]
  readonly valueFormatter?: (value: number) => string
  readonly axisValueFormatter?: (value: number) => string
  readonly className?: string
}

function selectTickIndices(length: number, maxTicks: number): number[] {
  if (length <= 0) return []
  if (length <= maxTicks) return Array.from({ length }, (_, idx) => idx)
  const indices = new Set<number>([0, length - 1])
  const steps = Math.max(1, maxTicks - 1)
  for (let i = 1; i < steps; i += 1) {
    indices.add(Math.round((i / steps) * (length - 1)))
  }
  return [...indices].sort((a, b) => a - b)
}

function defaultAxisFormat(v: number): string {
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`
  if (v >= 1_000) return `${(v / 1_000).toFixed(v >= 10_000 ? 0 : 1)}k`
  return String(Math.round(v * 10) / 10)
}

/**
 * Zero-dependency, responsive full-width, keyboard-accessible SVG area/line chart.
 * Pointer Events unify mouse hover, click, touch tap and touch scrubbing on one full-period track.
 */
export function AccessibleTrendChart({
  title,
  data,
  valueFormatter = v => String(v),
  axisValueFormatter = defaultAxisFormat,
  className,
}: AccessibleTrendChartProps) {
  const locale = useUiLocale()
  const gradientId = useId()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [chartWidth, setChartWidth] = useState(760)
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const scrubbingRef = useRef(false)

  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = () => {
      const next = Math.max(240, Math.round(el.getBoundingClientRect().width))
      if (next > 0) setChartWidth(next)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const height = 196
  const padLeft = 42
  const padRight = 16
  const padTop = 20
  const padBottom = 30
  const plotW = Math.max(120, chartWidth - padLeft - padRight)
  const plotH = height - padTop - padBottom

  const maxVal = Math.max(1, ...data.map(d => d.value))
  const points = data.map((point, idx) => {
    const x = data.length <= 1 ? padLeft + plotW / 2 : padLeft + (idx / (data.length - 1)) * plotW
    const y = padTop + plotH - (point.value / maxVal) * plotH
    return { ...point, x, y }
  })

  const boundedIdx =
    points.length === 0
      ? -1
      : activeIndex !== null
        ? Math.min(Math.max(0, activeIndex), points.length - 1)
        : points.length - 1
  const focused = boundedIdx >= 0 ? points[boundedIdx] : undefined

  const linePath = points.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')
  const areaPath =
    points.length > 0
      ? `${linePath} L ${points[points.length - 1]!.x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${points[0]!.x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
      : ''

  const maxTicks = chartWidth < 420 ? 4 : chartWidth < 680 ? 5 : 7
  const tickIndices = selectTickIndices(points.length, maxTicks)

  function handlePointer(clientX: number) {
    const el = containerRef.current
    if (!el || points.length === 0) return
    const rect = el.getBoundingClientRect()
    const relX = clientX - rect.left - padLeft
    const ratio = points.length <= 1 ? 0 : Math.min(1, Math.max(0, relX / Math.max(1, plotW)))
    setActiveIndex(Math.round(ratio * (points.length - 1)))
  }

  function onPointerDown(e: ReactPointerEvent<SVGSVGElement>) {
    scrubbingRef.current = true
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // Synthetic or unsupported capture contexts.
    }
    handlePointer(e.clientX)
  }

  function onPointerMove(e: ReactPointerEvent<SVGSVGElement>) {
    if (e.pointerType === 'mouse' || scrubbingRef.current || e.buttons > 0) {
      handlePointer(e.clientX)
    }
  }

  function onPointerUp(e: ReactPointerEvent<SVGSVGElement>) {
    scrubbingRef.current = false
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // Ignore capture release failures.
    }
  }

  return (
    <div className={cn('space-y-2.5', className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{title}</span>
        {focused ? (
          <div
            aria-live="polite"
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-badge)] bg-muted/60 px-2.5 py-0.5 text-xs font-medium text-foreground tabular-nums ring-1 ring-foreground/8"
          >
            <span className="font-mono text-[11px] text-muted-foreground">{focused.label}</span>
            <strong className="font-semibold text-foreground">{valueFormatter(focused.value)}</strong>
            {focused.secondaryLabel ? (
              <span className="text-[11px] text-muted-foreground">· {focused.secondaryLabel}</span>
            ) : null}
          </div>
        ) : null}
      </div>

      {points.length === 0 ? (
        <div className="flex h-44 items-center justify-center rounded-[var(--radius-card)] bg-muted/35 text-xs text-muted-foreground ring-1 ring-foreground/6">
          {locale === 'zh' ? '该周期暂无趋势数据' : 'No trend data in this period'}
        </div>
      ) : (
        <div className="relative rounded-[var(--radius-card)] bg-muted/20 px-2 pt-2 pb-1.5 ring-1 ring-foreground/6 focus-within:ring-2 focus-within:ring-ring">
          <div ref={containerRef} className="relative w-full select-none">
            <svg
              viewBox={`0 0 ${chartWidth} ${height}`}
              width={chartWidth}
              height={height}
              role="img"
              aria-label={title}
              className="block h-[196px] w-full touch-pan-y overflow-visible cursor-crosshair"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            >
              <title>{title}</title>
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--primary-ink)" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="var(--primary-ink)" stopOpacity="0.01" />
                </linearGradient>
              </defs>

              {/* Horizontal gridlines with readable Y-axis labels (100%, 50%, 0%) */}
              {[1, 0.5, 0].map(frac => {
                const y = padTop + plotH * (1 - frac)
                const val = Math.round(maxVal * frac * 100) / 100
                return (
                  <g key={`grid-${frac}`}>
                    <text
                      x={2}
                      y={y + 3}
                      className="fill-muted-foreground font-mono text-[10px]"
                      textAnchor="start"
                    >
                      {axisValueFormatter(val)}
                    </text>
                    <line
                      x1={padLeft}
                      y1={y}
                      x2={padLeft + plotW}
                      y2={y}
                      stroke="var(--border)"
                      strokeDasharray={frac === 0 ? undefined : '3 4'}
                      strokeOpacity={frac === 0 ? 0.9 : 0.6}
                      strokeWidth="1"
                    />
                  </g>
                )
              })}

              {/* Vertical crosshair snapped to focused data point */}
              {focused ? (
                <line
                  x1={focused.x}
                  y1={padTop}
                  x2={focused.x}
                  y2={padTop + plotH}
                  stroke="var(--primary-ink)"
                  strokeOpacity="0.4"
                  strokeDasharray="3 3"
                  strokeWidth="1"
                />
              ) : null}

              {areaPath ? <path d={areaPath} fill={`url(#${gradientId})`} /> : null}
              {linePath ? (
                <path
                  d={linePath}
                  fill="none"
                  stroke="var(--primary-ink)"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ) : null}

              {points.map((pt, idx) => {
                const isFocused = idx === boundedIdx
                return (
                  <g key={pt.label}>
                    {isFocused ? (
                      <circle cx={pt.x} cy={pt.y} r={8} fill="var(--primary-ink)" fillOpacity="0.14" />
                    ) : null}
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isFocused ? 4.5 : points.length > 16 ? 2 : 2.75}
                      fill={isFocused ? 'var(--primary-ink)' : 'var(--card)'}
                      stroke="var(--primary-ink)"
                      strokeWidth={isFocused ? '2' : '1.75'}
                    />
                  </g>
                )
              })}

              {/* Single clean non-overlapping X-axis date ticks */}
              {tickIndices.map(idx => {
                const pt = points[idx]
                if (!pt) return null
                const isFocused = idx === boundedIdx
                return (
                  <text
                    key={`tick-${pt.label}`}
                    x={pt.x}
                    y={height - 8}
                    textAnchor={idx === 0 ? 'start' : idx === points.length - 1 ? 'end' : 'middle'}
                    className={cn(
                      'font-mono text-[10px]',
                      isFocused ? 'fill-foreground font-semibold' : 'fill-muted-foreground',
                    )}
                  >
                    {pt.label.slice(5)}
                  </text>
                )
              })}
            </svg>

            {/* Full-period keyboard scrubber covering 7d / 14d / 30d cleanly */}
            <input
              type="range"
              min={0}
              max={Math.max(0, points.length - 1)}
              step={1}
              value={Math.max(0, boundedIdx)}
              aria-label={locale === 'zh' ? `${title} 日期选择` : `${title} date selector`}
              aria-valuetext={focused ? `${focused.label}: ${valueFormatter(focused.value)}` : undefined}
              onChange={e => setActiveIndex(Number(e.target.value))}
              className="sr-only"
            />
          </div>
        </div>
      )}
    </div>
  )
}
