import type { ReactNode } from 'react'
import { SOIL_CAL, soilPct } from '../config/site'
import { fmtNum } from '../lib/format'
import { useLiveState, useSnapshot } from '../lib/data'
import { AnimatedNumber, Delta } from '../components/AnimatedNumber'
import { PanelHeader, StateBox } from '../components/ui'

function Card({ en, zh, children, foot, tone = 'normal', className = '' }: { en: string; zh: string; children: ReactNode; foot?: ReactNode; tone?: 'normal' | 'dim' | 'on'; className?: string }) {
  return (
    <div className={`scan relative flex min-h-[86px] flex-col justify-between rounded-lg border px-3 py-2.5 transition-colors ${tone === 'on' ? 'border-sprout/35 bg-sprout/[0.05]' : 'border-line bg-ink-2/60'} ${className}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="label">{en}</span>
        <span className="text-[11px] text-dim">{zh}</span>
      </div>
      <div className={tone === 'dim' ? 'opacity-70' : ''}>{children}</div>
      {foot && <div className="mt-0.5 flex items-center justify-between gap-2 whitespace-nowrap text-[10px] text-mute [&>span:first-child]:truncate">{foot}</div>}
    </div>
  )
}

function Big({ v, d = 0, unit, glow = false }: { v: number | null | undefined; d?: number; unit?: string; glow?: boolean }) {
  return (
    <div className="flex items-baseline gap-1">
      <AnimatedNumber value={v} digits={d} className={`text-[26px] font-medium text-fg ${glow ? 'glow' : ''}`} />
      {unit && <span className="num text-[11px] text-dim">{unit}</span>}
    </div>
  )
}

function SoilCard({ side, raw, prevRaw }: { side: 'left' | 'right'; raw?: number; prevRaw?: number }) {
  const pct = soilPct(raw, side)
  const cal = SOIL_CAL[side].calibrated
  const name = side === 'left' ? '左盘 · 豌豆列' : '右盘 · 豌豆列'
  return (
    <Card className="col-span-2 !min-h-0" en={side === 'left' ? 'SOIL L' : 'SOIL R'} zh={name}
      foot={<><span>{side === 'left' ? '上方滴灌' : '底部浸灌'} · 原始值越大越干</span><Delta cur={raw} prev={prevRaw} invert /></>}>
      <div className="flex items-end justify-between gap-2">
        <Big v={raw} />
        <div className="flex flex-col items-end">
          <span className={`num text-[15px] ${cal ? 'text-water' : 'text-dim'}`}>{pct == null ? '—' : `${cal ? '' : '≈'}${pct.toFixed(0)}%`}</span>
          <span className={`text-[9px] ${cal ? 'text-mute' : 'text-amber/80'}`}>{cal ? '已标定' : '未标定 · 仅参考'}</span>
        </div>
      </div>
      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-ink-3">
        <div className="h-full rounded-full bg-gradient-to-r from-[#8a6a45] to-water transition-[width] duration-700" style={{ width: `${pct ?? 0}%` }} />
      </div>
    </Card>
  )
}

export function Readings() {
  const snap = useSnapshot()
  const st = useLiveState()
  const s = st.data
  const t = snap.tel
  const p = snap.prev ?? {}
  if (st.isError && !s) return <div className="panel min-h-[580px]"><StateBox kind="error" title="连不上 relay" hint="稍后会自动重试；如果一直这样，检查服务器上的 vibe-relay 服务" /></div>
  if (!snap.loaded) return <div className="panel min-h-[580px]"><StateBox kind="loading" title="正在读取遥测…" /></div>
  const lightOn = t.light_on === true
  const pumpToday = (t.pump_today_ms as number | undefined) ?? 0
  const caps = s?.caps
  const today = s?.today
  return (
    <section className="panel" aria-label="实时读数">
      <PanelHeader en="TELEMETRY" zh={snap.live ? '实时读数' : '回放时刻读数'}
        right={!snap.live ? <span className="chip !border-water/40 !text-water">REPLAY</span> : t.fw ? <span className="num text-[10px] text-mute">{String(t.fw)}</span> : null} />
      <div className="grid grid-cols-2 gap-2 px-3 pb-3">
        <Card en="TEMP" zh="空气温度" foot={<><span>SHT31</span><Delta cur={t.temp_c} prev={p.temp_c} digits={1} /></>}>
          <Big v={t.temp_c} d={1} unit="°C" />
        </Card>
        <Card en="RH" zh="空气湿度" foot={<><span>SHT31</span><Delta cur={t.rh_pct} prev={p.rh_pct} digits={1} /></>}>
          <Big v={t.rh_pct} d={1} unit="%" />
        </Card>
        <Card en="LUX" zh="光照" tone={lightOn ? 'on' : 'normal'} foot={<><span>BH1750 · 天光 + 灯</span><Delta cur={t.lux} prev={p.lux} digits={0} /></>}>
          <Big v={t.lux} d={t.lux != null && t.lux < 100 ? 1 : 0} unit="lx" glow={lightOn} />
        </Card>
        <Card en="LIGHT" zh="灯带" tone={lightOn ? 'on' : 'normal'} foot={<span>{!snap.live ? '回放时刻的开关状态' : t.light_mode === 'override' ? '临时命令覆盖中' : t.plan_exec ? `按计划 v${t.plan_version ?? '—'}` : '设备未执行计划'}</span>}>
          <div className="flex items-center gap-2">
            <span className={`h-3 w-3 rounded-full ${lightOn ? 'bg-sprout shadow-[0_0_12px_#9bff6a]' : 'bg-ink-3 ring-1 ring-line-2'}`} />
            <span className={`text-[22px] font-medium ${lightOn ? 'text-sprout glow' : 'text-dim'}`}>{t.light_on == null ? '—' : lightOn ? '开' : '关'}</span>
          </div>
        </Card>
        <SoilCard side="left" raw={t.soil1_raw as number | undefined} prevRaw={p.soil1_raw as number | undefined} />
        <SoilCard side="right" raw={t.soil2_raw as number | undefined} prevRaw={p.soil2_raw as number | undefined} />
        <Card en="PUMP" zh="水泵今日" foot={<span>单次上限 {caps ? `${caps.run_ms / 1000} s` : '—'}</span>}>
          <div className="flex items-baseline gap-1">
            <AnimatedNumber value={pumpToday / 1000} digits={1} className="text-[22px] font-medium" />
            <span className="num text-[11px] text-dim">/ {caps ? caps.day_ms / 1000 : 60} s</span>
          </div>
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-ink-3">
            <div className="h-full rounded-full bg-water transition-[width] duration-700" style={{ width: `${Math.min(100, (pumpToday / (caps?.day_ms ?? 60000)) * 100)}%` }} />
          </div>
        </Card>
        <Card en="WATER" zh="今日浇水" foot={<span>{caps?.flow_calibrated ? '流量已标定' : `按假设 ${caps?.flow_ml_s ?? 5} ml/s 估算`}</span>}>
          <div className="flex items-baseline gap-3">
            <span className="flex items-baseline gap-1"><AnimatedNumber value={snap.live ? today?.count : null} className="text-[22px] font-medium" /><span className="text-[11px] text-dim">次</span></span>
            <span className="flex items-baseline gap-1"><span className="num text-[11px] text-dim">≈</span><AnimatedNumber value={snap.live ? today?.est_ml : null} digits={0} className="text-[22px] font-medium text-water" /><span className="num text-[11px] text-dim">ml</span></span>
          </div>
        </Card>
        <div className="col-span-2 flex items-center justify-between gap-3 rounded-lg border border-dashed border-line px-3 py-2 text-[11px]" title="没有对应传感器，不显示任何估算值">
          <span className="flex items-baseline gap-2"><span className="label">TANK</span><span className="text-dim">水箱液位</span><span className="text-mute">未接入</span></span>
          <span className="flex items-baseline gap-2"><span className="label">POWER</span><span className="text-dim">充电宝</span><span className="text-mute">未接入</span></span>
        </div>
      </div>
      {snap.live && s?.gap.active && (
        <div className="mx-3 mb-3 rounded-md border border-alert/40 bg-alert/10 px-3 py-2 text-[12px] text-alert">
          遥测断档中，最后一条 {fmtNum(s.device.age_s ? s.device.age_s / 60 : null, 0)} 分钟前。设备会按最后一次计划继续执行，恢复后补传。
        </div>
      )}
    </section>
  )
}
