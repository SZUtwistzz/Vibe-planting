import { useEffect, useMemo, useRef, useState } from 'react'
import { useHistory, useNow, useT0, useTimeline } from '../lib/data'
import { cstDayStart, dayN, fmtDateTime, fmtMD } from '../lib/format'
import { useUi } from '../store/ui'
import type { Marker } from '../api/types'

const SPEEDS = [
  { v: 600_000, l: '10 min/s' },
  { v: 3600_000, l: '1 h/s' },
  { v: 6 * 3600_000, l: '6 h/s' },
]

const LANES: { key: string; zh: string; test: (m: Marker) => boolean; color: string }[] = [
  { key: 'water', zh: '浇水', test: (m) => m.type === 'water.run', color: '#58bfe6' },
  { key: 'bot', zh: 'bot 决策', test: (m) => m.type === 'bot.decision' || m.type === 'bot.alert' || m.type === 'plan.put', color: '#76df84' },
  { key: 'human', zh: '人类干预', test: (m) => m.type.startsWith('human.'), color: '#f2a93b' },
  { key: 'sys', zh: '重启 / 异常', test: (m) => m.type === 'esp.reboot_detected' || m.type === 'esp.boot' || m.type === 'esp.pump_cap' || m.type.startsWith('anomaly.') || m.type === 'server.wake_bot', color: '#f26b61' },
]

export function Timeline({ compact = false }: { compact?: boolean }) {
  const t0 = useT0()
  const now = useNow(5000)
  const tl = useTimeline().data
  const hist = useHistory().data
  const { playhead, playing, speed, setPlayhead, setPlaying, setSpeed, triggerFlow } = useUi()
  const bar = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<number | null>(null)
  const start = cstDayStart(t0)
  const end = Math.max(now, start + 86400_000)
  const span = end - start
  const x = (t: number) => ((t - start) / span) * 100

  // 开灯时段：由历史遥测里的 light_on 推出（降采样后是"这个桶里开灯的比例"）
  const lightSpans = useMemo(() => {
    const out: [number, number][] = []
    if (!hist) return out
    const v = hist.fields.light_on ?? []
    let s: number | null = null
    for (let i = 0; i < hist.t.length; i++) {
      const on = (v[i] ?? 0) >= 0.5
      if (on && s == null) s = hist.t[i]
      if (!on && s != null) { out.push([s, hist.t[i]]); s = null }
    }
    if (s != null) out.push([s, hist.t[hist.t.length - 1]])
    return out
  }, [hist])

  // 回放：每帧推进指针，跨过浇水事件时让孪生体放一次水流
  const markersRef = useRef<Marker[]>([])
  markersRef.current = tl?.markers ?? []
  useEffect(() => {
    if (!playing) return
    let raf = 0
    let last = performance.now()
    const tick = (ts: number) => {
      const dt = (ts - last) / 1000
      last = ts
      const cur = useUi.getState().playhead ?? start
      const next = cur + dt * useUi.getState().speed
      const crossed = markersRef.current.find((m) => m.type === 'water.run' && m.ts_ms > cur && m.ts_ms <= next)
      if (crossed) triggerFlow(crossed.ran_ms ?? 3000, crossed.id)
      if (next >= Date.now()) { setPlayhead(null); return }
      setPlayhead(next)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, start, setPlayhead, triggerFlow])

  const tFromEvent = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect()
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width))
    return start + f * span
  }
  const onPointerDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    setPlaying(false)
    const t = tFromEvent(e.clientX)
    setPlayhead(t >= Date.now() - 60_000 ? null : t)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const t = tFromEvent(e.clientX)
    setHover(t)
    if (e.buttons === 1) setPlayhead(t >= Date.now() - 60_000 ? null : t)
  }
  const onKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 3600_000 : 600_000
    if (e.key === 'ArrowLeft') setPlayhead((playhead ?? Date.now()) - step)
    if (e.key === 'ArrowRight') { const t = (playhead ?? Date.now()) + step; setPlayhead(t >= Date.now() ? null : t) }
    if (e.key === 'End') setPlayhead(null)
  }

  const days = Math.ceil(span / 86400_000)
  const markers = tl?.markers ?? []
  const ph = playhead ?? now
  const laneH = compact ? 5 : 7

  return (
    <div className={`panel flex items-stretch gap-3 ${compact ? 'flex-col px-3 py-2' : 'h-full px-4 py-2.5'}`} aria-label="时间轴回放">
      <div className={`flex shrink-0 items-center gap-2 ${compact ? 'justify-between' : 'flex-col items-start justify-center'}`}>
        <div className="flex items-center gap-1.5">
          <button className={`btn !min-h-7 !px-2.5 ${playhead == null ? 'btn-on' : ''}`} onClick={() => setPlayhead(null)} title="回到实时（End）">
            <span className={`h-1.5 w-1.5 rounded-full ${playhead == null ? 'bg-sprout motion-safe:animate-pulse' : 'bg-mute'}`} />LIVE
          </button>
          <button className="btn !min-h-7 !w-9 !px-0" onClick={() => { if (playhead == null) setPlayhead(start); setPlaying(!playing) }} title="播放 / 暂停（空格）" aria-label={playing ? '暂停回放' : '播放回放'}>
            {playing ? '❚❚' : '▶'}
          </button>
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="回放速度" className="num h-7 rounded-md border border-line bg-ink-2 px-1 text-[11px] text-dim">
            {SPEEDS.map((s) => <option key={s.v} value={s.v}>{s.l}</option>)}
          </select>
        </div>
        <div className="num text-[11px]">
          <span className={playhead == null ? 'text-sprout' : 'text-water'}>{playhead == null ? '实时' : '回放'}</span>
          <span className="ml-2 text-dim">{fmtDateTime(ph)}</span>
        </div>
      </div>

      <div className="relative min-w-0 flex-1">
        <div ref={bar} role="slider" tabIndex={0} aria-label="时间轴" aria-valuemin={start} aria-valuemax={end} aria-valuenow={ph} aria-valuetext={fmtDateTime(ph)}
          onKeyDown={onKey} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerLeave={() => setHover(null)}
          className="relative h-full min-h-[58px] cursor-ew-resize touch-none select-none">
          {/* 日刻度 */}
          {Array.from({ length: days + 1 }, (_, i) => {
            const t = start + i * 86400_000
            if (t > end) return null
            const pct = x(t)
            const showLabel = (!compact || i % 2 === 0) && pct <= 93
            return (
              <div key={i} className="absolute inset-y-0" style={{ left: `${pct}%` }}>
                <div className="h-full w-px bg-line" />
                {showLabel && (
                  <span className="num absolute top-0 left-1 text-[9px] whitespace-nowrap text-mute">
                    D{dayN(t, t0)}{pct < 86 && <span className="opacity-60"> {fmtMD(t)}</span>}
                  </span>
                )}
              </div>
            )
          })}
          {/* 断档时段 */}
          {(tl?.offline ?? []).map((o, i) => (
            <div key={i} className="absolute top-3 bottom-0 bg-alert/20" style={{ left: `${x(o.from_ms)}%`, width: `${Math.max(0.15, x(o.to_ms ?? now) - x(o.from_ms))}%` }} title={`掉线 ${fmtDateTime(o.from_ms)} – ${o.to_ms ? fmtDateTime(o.to_ms) : '现在'}`} />
          ))}
          {/* 开灯带 */}
          <div className="absolute inset-x-0" style={{ top: 14, height: laneH }}>
            {lightSpans.map(([a, b], i) => <div key={i} className="absolute inset-y-0 rounded-[1px] bg-sprout/35" style={{ left: `${x(a)}%`, width: `${Math.max(0.1, x(b) - x(a))}%` }} />)}
          </div>
          {/* 事件泳道 */}
          {LANES.map((lane, li) => (
            <div key={lane.key} className="absolute inset-x-0" style={{ top: 14 + (li + 1) * (laneH + 3), height: laneH }}>
              {markers.filter(lane.test).map((m) => (
                <div key={m.id} className="absolute inset-y-0 w-[2px] -translate-x-1/2 rounded-full" style={{ left: `${x(m.ts_ms)}%`, background: lane.color, boxShadow: lane.key === 'human' ? `0 0 6px ${lane.color}` : undefined }} title={`${fmtDateTime(m.ts_ms)} ${m.label}`} />
              ))}
            </div>
          ))}
          {/* 悬停读数 */}
          {hover != null && (
            <div className="pointer-events-none absolute inset-y-0 w-px bg-fg/25" style={{ left: `${x(hover)}%` }}>
              <span className="num absolute -top-5 -translate-x-1/2 rounded bg-ink-3 px-1.5 py-0.5 text-[10px] whitespace-nowrap text-fg ring-1 ring-line">{fmtDateTime(hover)}</span>
            </div>
          )}
          {/* 指针 */}
          <div className="pointer-events-none absolute inset-y-0 w-[2px] -translate-x-1/2" style={{ left: `${x(ph)}%`, background: playhead == null ? '#76df84' : '#58bfe6' }}>
            <div className="absolute -top-0.5 left-1/2 h-2 w-2 -translate-x-1/2 rotate-45" style={{ background: playhead == null ? '#76df84' : '#58bfe6' }} />
          </div>
        </div>
      </div>

      {!compact && (
        <div className="hidden shrink-0 flex-col justify-center gap-1 text-[10px] text-dim 2xl:flex">
          <span className="flex items-center gap-1.5"><span className="h-1.5 w-3 rounded-sm bg-sprout/40" />开灯</span>
          {LANES.map((l) => <span key={l.key} className="flex items-center gap-1.5"><span className="h-2 w-[2px]" style={{ background: l.color }} />{l.zh}</span>)}
          <span className="flex items-center gap-1.5"><span className="h-1.5 w-3 rounded-sm bg-alert/30" />掉线</span>
        </div>
      )}
    </div>
  )
}
