import { useEffect, useMemo, useRef, useState } from 'react'
import uPlot from 'uplot'
import { RANGES, type RangeId, useRangeSeries, useTimeline } from '../lib/data'
import { fmtHM, fmtMD } from '../lib/format'
import { useUi } from '../store/ui'
import type { Marker, Series } from '../api/types'
import { PanelHeader, StateBox } from '../components/ui'

interface Metric { key: string; en: string; zh: string; unit: string; color: string; digits: number }
const METRICS: Metric[] = [
  { key: 'temp_c', en: 'TEMP', zh: '空气温度', unit: '°C', color: '#e6a874', digits: 1 },
  { key: 'rh_pct', en: 'RH', zh: '空气湿度', unit: '%', color: '#8ab4f8', digits: 1 },
  { key: 'lux', en: 'LUX', zh: '光照', unit: 'lx', color: '#d8e079', digits: 0 },
  { key: 'soil1_raw', en: 'SOIL L', zh: '左盘土壤', unit: '', color: '#76df84', digits: 0 },
  { key: 'soil2_raw', en: 'SOIL R', zh: '右盘土壤', unit: '', color: '#42b368', digits: 0 },
  { key: 'rssi', en: 'RSSI', zh: 'WiFi 信号', unit: 'dBm', color: '#58bfe6', digits: 0 },
]

const SYNC = uPlot.sync('trends')

/** 在图上画事件竖线：浇水（蓝）、开关灯（绿虚线）、人类干预（琥珀）、断档（红底） + 回放指针 */
function eventsPlugin(get: () => { markers: Marker[]; offline: { from_ms: number; to_ms: number | null }[]; playhead: number | null }): uPlot.Plugin {
  return {
    hooks: {
      drawClear: (u) => {
        const { markers, offline } = get()
        const ctx = u.ctx
        const { top, height, left, width } = u.bbox
        ctx.save()
        ctx.beginPath()
        ctx.rect(left, top, width, height)
        ctx.clip()
        for (const o of offline) {
          const x0 = u.valToPos(o.from_ms / 1000, 'x', true)
          const x1 = u.valToPos((o.to_ms ?? Date.now()) / 1000, 'x', true)
          ctx.fillStyle = 'rgba(255,107,95,0.10)'
          ctx.fillRect(x0, top, Math.max(1, x1 - x0), height)
        }
        for (const m of markers) {
          const x = Math.round(u.valToPos(m.ts_ms / 1000, 'x', true)) + 0.5
          if (x < left || x > left + width) continue
          ctx.beginPath()
          ctx.setLineDash(m.type === 'light.state' ? [3, 3] : [])
          ctx.strokeStyle = m.type === 'water.run' ? 'rgba(92,200,242,0.55)' : m.type === 'light.state' ? (m.on ? 'rgba(155,255,106,0.35)' : 'rgba(155,255,106,0.18)') : m.type.startsWith('human') ? 'rgba(255,176,46,0.85)' : 'rgba(255,107,95,0.5)'
          ctx.lineWidth = m.type.startsWith('human') ? 1.5 * devicePixelRatio : devicePixelRatio
          ctx.moveTo(x, top)
          ctx.lineTo(x, top + height)
          ctx.stroke()
        }
        ctx.restore()
      },
      draw: (u) => {
        const { playhead } = get()
        if (playhead == null) return
        const x = u.valToPos(playhead / 1000, 'x', true)
        const ctx = u.ctx
        ctx.save()
        ctx.strokeStyle = 'rgba(92,200,242,0.95)'
        ctx.lineWidth = 1.5 * devicePixelRatio
        ctx.beginPath()
        ctx.moveTo(x, u.bbox.top)
        ctx.lineTo(x, u.bbox.top + u.bbox.height)
        ctx.stroke()
        ctx.restore()
      },
    },
  }
}

function Chart({ m, data, markersRef, height, onPick }: { m: Metric; data: Series; markersRef: React.RefObject<ReturnType<typeof getEv>>; height: number; onPick: (t: number) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const plot = useRef<uPlot | null>(null)
  const [readout, setReadout] = useState<{ t: number; v: number | null } | null>(null)
  const vals = data.fields[m.key] ?? []
  const last = useMemo(() => { for (let i = vals.length - 1; i >= 0; i--) if (vals[i] != null) return vals[i]; return null }, [vals])

  useEffect(() => {
    const el = box.current
    if (!el) return
    const opts: uPlot.Options = {
      width: el.clientWidth, height,
      padding: [6, 14, 0, 0],
      cursor: { sync: { key: SYNC.key, setSeries: false }, drag: { x: true, y: false, setScale: true }, points: { size: 6, fill: m.color } },
      legend: { show: false },
      scales: { x: { time: true } },
      axes: [
        { stroke: '#6d8476', grid: { stroke: 'rgba(186,226,198,0.06)', width: 1 }, ticks: { show: false }, font: '10px JetBrains Mono', size: 20,
          values: (_u, splits) => splits.map((s) => { const ms = s * 1000; const span = (_u.scales.x.max! - _u.scales.x.min!) * 1000; return span > 2 * 86400_000 ? fmtMD(ms) : fmtHM(ms) }) },
        { stroke: '#6d8476', grid: { stroke: 'rgba(186,226,198,0.06)', width: 1 }, ticks: { show: false }, font: '10px JetBrains Mono', size: 42,
          values: (_u, splits) => splits.map((v) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(1)}k` : v.toFixed(m.digits && Math.abs(v) < 100 ? 1 : 0))) },
      ],
      series: [{}, { stroke: m.color, width: 1.5, fill: m.color + '14', spanGaps: false, points: { show: false } }],
      plugins: [eventsPlugin(() => markersRef.current!)],
      hooks: {
        setCursor: [(u) => {
          const i = u.cursor.idx
          setReadout(i == null ? null : { t: (u.data[0][i] as number) * 1000, v: (u.data[1][i] as number | null) ?? null })
        }],
      },
    }
    const u = new uPlot(opts, [data.t.map((t) => t / 1000), vals as number[]], el)
    plot.current = u
    SYNC.sub(u)
    u.over.addEventListener('dblclick', () => u.setData(u.data, true))
    u.over.addEventListener('click', () => { const i = u.cursor.idx; if (i != null && u.select.width === 0) onPick((u.data[0][i] as number) * 1000) })
    const ro = new ResizeObserver(() => u.setSize({ width: el.clientWidth, height }))
    ro.observe(el)
    return () => { ro.disconnect(); SYNC.unsub(u); u.destroy(); plot.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [height])

  useEffect(() => { plot.current?.setData([data.t.map((t) => t / 1000), vals as number[]], true) }, [data, vals])
  useEffect(() => { plot.current?.redraw(false) })

  const shown = readout ?? { t: data.t[data.t.length - 1], v: last }
  return (
    <div className="min-w-0 rounded-lg border border-line bg-ink-2/50 px-2 pt-1.5">
      <div className="flex items-baseline justify-between gap-2 px-1">
        <span className="flex min-w-0 items-baseline gap-1.5"><span className="label shrink-0 whitespace-nowrap" style={{ color: m.color }}>{m.en}</span><span className="truncate text-[10.5px] text-dim">{m.zh}</span></span>
        <span className="num shrink-0 whitespace-nowrap text-[11px]"><span className="text-fg">{shown.v == null ? '—' : shown.v.toLocaleString('en-US', { maximumFractionDigits: m.digits })}</span><span className="text-mute"> {m.unit}{readout ? ` · ${fmtMD(shown.t)} ${fmtHM(shown.t)}` : ''}</span></span>
      </div>
      <div ref={box} className="w-full" />
    </div>
  )
}

const getEv = (markers: Marker[], offline: { from_ms: number; to_ms: number | null }[], playhead: number | null) => ({ markers, offline, playhead })

export function Trends({ chartHeight = 92, cols = 3 }: { chartHeight?: number; cols?: number }) {
  const [range, setRange] = useState<RangeId>('24h')
  const playhead = useUi((s) => s.playhead)
  const setPlayhead = useUi((s) => s.setPlayhead)
  const series = useRangeSeries(range, playhead && range !== 'all' ? playhead : null)
  const tl = useTimeline().data
  const markersRef = useRef(getEv([], [], null))
  markersRef.current = getEv(
    (tl?.markers ?? []).filter((m) => m.type === 'water.run' || m.type === 'light.state' || m.type.startsWith('human')),
    tl?.offline ?? [], playhead,
  )
  const data = series.data
  return (
    <section className="panel flex min-h-0 flex-col" aria-label="趋势图">
      <PanelHeader en="TRENDS" zh="趋势"
        right={
          <div className="flex items-center gap-2">
            <span className="hidden text-[10px] text-mute xl:inline">拖选缩放 · 双击复位 · 点击跳转</span>
            <div className="flex rounded-md border border-line p-0.5" role="tablist">
              {(Object.keys(RANGES) as RangeId[]).map((r) => (
                <button key={r} role="tab" aria-selected={range === r} onClick={() => setRange(r)}
                  className={`num rounded px-2 py-0.5 text-[11px] transition-colors ${range === r ? 'bg-sprout/15 text-sprout' : 'text-dim hover:text-fg'}`}>
                  {r === 'all' ? '全部' : r}
                </button>
              ))}
            </div>
          </div>
        } />
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3" style={{ minHeight: Math.ceil(METRICS.length / cols) * (chartHeight + 52) }}>
        {!data ? <StateBox kind={series.isError ? 'error' : 'loading'} title={series.isError ? '读取趋势失败' : '读取趋势…'} /> : data.t.length < 2 ? (
          <StateBox kind="empty" title="这个时间段没有遥测" hint="设备离线或刚开始运行" />
        ) : (
          <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
            {METRICS.map((m) => <Chart key={m.key} m={m} data={data} markersRef={markersRef} height={chartHeight} onPick={(t) => setPlayhead(t)} />)}
          </div>
        )}
      </div>
    </section>
  )
}
