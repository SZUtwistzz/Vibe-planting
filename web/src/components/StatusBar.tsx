import { USE_MOCK } from '../api'
import { SITE } from '../config/site'
import { cstHours, dayN, fmtAgo, fmtDate, fmtDuration, fmtTime, fmtWeek, inOutage, rssiBars } from '../lib/format'
import { useLiveState, useNow, useSnapshot, useT0 } from '../lib/data'
import { useUi } from '../store/ui'
import { Dot } from './ui'

function Bars({ n }: { n: number }) {
  return (
    <span className="inline-flex items-end gap-[2px]" role="img" aria-label={`信号 ${n}/4`}>
      {[1, 2, 3, 4].map((i) => (
        <span key={i} className={`w-[3px] rounded-[1px] ${i <= n ? 'bg-sprout' : 'bg-line-2'}`} style={{ height: 3 + i * 2.5 }} />
      ))}
    </span>
  )
}

/** 24 小时条：0–6 点断市电时段打斜线，竖线 = 现在 */
function OutageBar({ now }: { now: number }) {
  const h = cstHours(now)
  const { startHour: a, endHour: b } = SITE.outage
  const active = inOutage(now)
  return (
    <div className="flex flex-col gap-1" title="每天 0:00–6:00 宿舍断市电，这段时间系统靠充电宝和手机热点供电">
      <div className="flex items-center justify-between gap-2">
        <span className="label">POWER · 供电</span>
        <span className={`text-[11px] ${active ? 'text-amber' : 'text-dim'}`}>{active ? '断电时段 · 充电宝' : '市电时段'}</span>
      </div>
      <div className="relative h-1.5 w-40 overflow-hidden rounded-sm bg-ink-3 ring-1 ring-line">
        <div
          className={`absolute inset-y-0 ${active ? 'bg-amber/45' : 'bg-amber/18'}`}
          style={{ left: `${(a / 24) * 100}%`, width: `${((b - a) / 24) * 100}%`, backgroundImage: 'repeating-linear-gradient(135deg, transparent 0 3px, rgb(0 0 0 / .35) 3px 5px)' }}
        />
        {[6, 12, 18].map((x) => <div key={x} className="absolute inset-y-0 w-px bg-line" style={{ left: `${(x / 24) * 100}%` }} />)}
        <div className="absolute -inset-y-px w-[2px] bg-sprout" style={{ left: `calc(${(h / 24) * 100}% - 1px)` }} />
      </div>
      <div className="num flex w-40 justify-between text-[9px] text-mute"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
    </div>
  )
}

export function StatusBar({ compact = false }: { compact?: boolean }) {
  const now = useNow(1000)
  const state = useLiveState()
  const snap = useSnapshot()
  const t0 = useT0()
  const playhead = useUi((s) => s.playhead)
  const s = state.data
  const t = playhead ?? now
  const age = snap.live ? (s?.device.last_seen_ms ? (now - s.device.last_seen_ms) / 1000 : null) : null
  const online = snap.live ? !!s?.device.online && (age ?? 1e9) <= (s?.device.stale_after_s ?? 180) : snap.online
  const rssi = snap.tel.rssi as number | undefined
  const day = dayN(t, t0)

  if (compact) {
    return (
      <header className="flex items-center justify-between gap-3 border-b border-line bg-ink-2 px-4 py-2.5">
        <div className="flex items-baseline gap-2">
          <span className="num text-xl font-medium text-fg">{fmtTime(t).slice(0, 5)}</span>
          <span className="num text-[11px] text-sprout">Day {day}</span>
          {USE_MOCK && <span className="text-[10px] text-amber">模拟数据</span>}
        </div>
        <div className="flex items-center gap-2 text-[12px]">
          {state.isError ? <span className="text-alert">relay 连不上</span> : (
            <><Dot tone={online ? 'ok' : 'bad'} pulse={online && snap.live} /><span className={online ? 'text-dim' : 'text-alert'}>{online ? '在线' : '离线'}</span></>
          )}
          <Bars n={rssiBars(rssi)} />
        </div>
      </header>
    )
  }

  return (
    <header className="panel flex h-[56px] shrink-0 items-center gap-5 overflow-hidden px-4">
      <div className="flex items-center gap-2.5 pr-1">
        <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden>
          <path d="M16 27V14M16 16c-5 0-8-3-8-8 5 0 8 3 8 8zm0 2c4 0 7-2.5 7-7-4 0-7 2.5-7 7z" stroke="#76df84" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </svg>
        <div className="leading-tight">
          <div className="text-[13.5px] font-semibold tracking-tight text-fg">Vibe planting</div>
          {USE_MOCK
            ? <div className="text-[10px] text-amber" title="页面数据是本地生成的 10 天模拟数据，不是真实设备">模拟数据 · MOCK</div>
            : <div className="text-[10.5px] text-mute">自主园艺控制台</div>}
        </div>
      </div>

      <div className="h-7 w-px bg-line" />

      <div className="flex items-baseline gap-2.5">
        <span className="num text-[26px] font-medium leading-none tracking-tight text-fg">{fmtTime(t)}</span>
        <div className="flex flex-col leading-tight">
          <span className="num text-[11px] text-dim">{fmtDate(t)} {fmtWeek(t)}</span>
          <span className="text-[9.5px] text-mute">北京时间 UTC+8</span>
        </div>
      </div>

      <div className="flex flex-col leading-tight">
        <span className="label">DAY</span>
        <span className="num text-[18px] font-medium text-sprout">Day {day} <span className="text-[11px] text-mute">/ 10</span></span>
      </div>

      <div className="h-7 w-px bg-line" />

      <div className="flex flex-col gap-0.5">
        <span className="label">DEVICE · 设备</span>
        {state.isError ? (
          <span className="flex items-center gap-2 text-[12.5px] text-alert"><Dot tone="bad" />relay 连不上</span>
        ) : !s ? (
          <span className="text-[12.5px] text-dim">连接中…</span>
        ) : (
          <span className="flex items-center gap-2 text-[12.5px]">
            <Dot tone={online ? 'ok' : 'bad'} pulse={online && snap.live} />
            <span className={online ? 'text-fg' : 'text-alert'}>{online ? '在线' : '离线'}</span>
            <span className="num text-[11px] text-dim">{snap.live ? `上报 ${fmtAgo(age)}` : '回放'}</span>
          </span>
        )}
      </div>

      <div className="flex flex-col gap-0.5">
        <span className="label">WIFI</span>
        <span className="flex items-center gap-1.5"><Bars n={rssiBars(rssi)} /><span className="num text-[11.5px] text-dim">{rssi ? `${Math.round(rssi)} dBm` : '—'}</span></span>
      </div>

      <div className="hidden flex-col gap-0.5 xl:flex">
        <span className="label">RELAY</span>
        <span className="num text-[11.5px] text-dim">{s ? fmtDuration((now - s.relay_started_ms) / 1000) : '—'}</span>
      </div>

      <div className="ml-auto flex items-center gap-5">
        <OutageBar now={t} />
        <div className="h-7 w-px bg-line" />
        <div className="flex flex-col items-end gap-0.5" title="T0 之后人类通过控制台或旧工作台下发的命令次数（加水不算）">
          <span className="label">人工干预</span>
          <span className={`num text-[17px] font-medium leading-none ${s?.human_interventions ? 'text-human' : 'text-sprout'}`}>{s?.human_interventions ?? '—'}</span>
        </div>
      </div>
    </header>
  )
}
