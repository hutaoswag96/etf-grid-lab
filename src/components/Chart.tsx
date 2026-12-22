import { useEffect, useRef } from 'react'
import * as echarts from 'echarts'

export function Chart({
  option,
  height = 280,
  themeKey = 'light',
  onInit,
}: {
  option: echarts.EChartsOption
  height?: number | string
  themeKey?: string
  onInit?: (c: echarts.ECharts) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const chartRef = useRef<echarts.ECharts | null>(null)
  const optionRef = useRef(option)
  optionRef.current = option

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const chart = echarts.init(el, undefined, { renderer: 'canvas' })
    chartRef.current = chart
    ;(el as any).__chart = chart
    chart.setOption(optionRef.current, true)
    onInit?.(chart)
    const ro = new ResizeObserver(() => chart.resize())
    ro.observe(el)
    return () => {
      ro.disconnect()
      chart.dispose()
      delete (el as any).__chart
      chartRef.current = null
    }
    // 仅在主题切换时重建实例，保证坐标轴/文字颜色跟随
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeKey])

  useEffect(() => {
    chartRef.current?.setOption(option, true)
  }, [option, themeKey])

  return <div ref={ref} className="w-full min-w-0" style={{ width: '100%', height }} />
}
