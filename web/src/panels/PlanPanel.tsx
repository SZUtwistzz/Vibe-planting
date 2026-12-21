import { SITE } from '../config/site'
import { cstHours, fmtDateTime, waterAmount } from '../lib/format'
import { useLiveState, useNow, usePlans, useSnapshot } from '../lib/data'
import type { PlanBody } from '../api/types'
import { PanelHeader, StateBox } from '../components/ui'

const toH = (s: string) => {
  const [h, m] = s.split(':').map(Number)
  return h + m / 60
}

function DayBar({ plan, now }: { plan: PlanBody; now: number }) {
  const h = cstHours(now)
  const pct = (x: number) => `${(x / 24) * 100}%`
  return (
    <div className="px-2.5">
      <div className="relative h-7 rounded-md bg-ink-3/80 ring-1 ring-line">
        {/* 断电时段 */}
        <div className="absolute inset-y-0 rounded-l-md" style={{ left: pct(SITE.outage.startHour), width: pct(SITE.outage.endHour - SITE.outage.startHour), backgroundImage: 'repeating-linear-gradient(135deg, rgb(245 181 68 / .10) 0 3px, transparent 3px 6px)' }} />
        {/* 补光 */}
        {(plan.light ?? []).map(([a, b], i) => (
          <div key={i} className="absolute top-1 h-2.5 rounded-sm bg-sprout/65" style={{ left: pct(toH(a)), width: pct(toH(b) - toH(a)) }} title={`补光 ${a}–${b}`} />
        ))}
        {/* 浇水 */}
        {(plan.water ?? []).map((w, i) => (
          <div key={i} className="absolute bottom-0.5 flex -translate-x-1/2 flex-col items-center" style={{ left: pct(toH(w.at)) }} title={`浇水 ${w.at} · ${waterAmount(w)}`}>
            <svg width="8" height="10" viewBox="0 0 10 12"><path d="M5 0C5 0 0 6 0 8.5A5 5 0 0 0 10 8.5C10 6 5 0 5 0Z" fill="#58bfe6" /></svg>
          </div>
        ))}
        {[6, 12, 18].map((x) => <div key={x} className="absolute inset-y-0 w-px bg-line" style={{ left: pct(x) }} />)}
        <div className="absolute -inset-y-1 w-[2px] bg-fg/80" style={{ left: `calc(${pct(h)} - 1px)` }} title="现在" />
      </div>
      <div className="num mt-0.5 flex justify-between text-[9px] text-mute"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>
    </div>
  )
}

export function PlanPanel() {
  const st = useLiveState().data
  const plans = usePlans().data
  const snap = useSnapshot()
  const now = useNow(30_000)
  // 回放时显示那一刻生效的计划
  // plans 按写入时间倒序：第一条 ts_ms <= 回放时刻的就是当时生效的
  const plan = snap.live ? st?.plan : plans?.find((p) => (p.ts_ms ?? 0) <= snap.t) ?? null
  const body = plan?.plan ?? null
  const devVer = snap.tel.plan_version as number | undefined
  const exec = snap.tel.plan_exec as boolean | undefined
  return (
    <section className="panel" aria-label="bot 当前计划">
      <PanelHeader className="!pt-2.5 !pb-1.5" en="PLAN" zh="bot 当前计划"
        right={plan && plan.version ? <span className="num chip !text-sprout">v{plan.version}</span> : null} />
      {!st ? <StateBox kind="loading" title="读取计划…" /> : !body ? (
        <StateBox kind="empty" title="bot 还没写计划" hint="设备在没有计划时保持关灯、不定时浇水" />
      ) : (
        <div className="flex flex-col gap-1.5 pb-2.5">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-2.5 text-[10.5px] text-dim">
            <span>写入 <span className="num text-fg">{plan?.ts_ms ? fmtDateTime(plan.ts_ms).slice(0, 11) : '—'}</span></span>
            {!snap.live ? <span className="text-water">回放：当时生效</span> : <span className={exec && devVer === plan?.version ? 'text-sprout' : 'text-amber'}>
              {exec == null ? '未上报状态' : !exec ? '未执行计划' : devVer === plan?.version ? '设备执行中' : `执行 v${devVer}，待同步`}
            </span>}
          </div>
          <DayBar plan={body} now={snap.live ? now : snap.t} />
          <div className="flex flex-col gap-1 px-2.5 text-[10.5px]">
            <div className="flex items-baseline justify-between gap-2">
              <span className="label shrink-0 whitespace-nowrap !text-[9px]">LIGHT 补光</span>
              <span className="num text-right text-fg">{(body.light ?? []).length ? body.light!.map(([a, b]) => `${a}–${b}`).join('，') : '不开灯'}</span>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="label shrink-0 whitespace-nowrap !text-[9px]">WATER 浇水</span>
              <span className="num flex flex-wrap justify-end gap-x-2 gap-y-0.5 text-fg">
                {(body.water ?? []).length
                  ? body.water!.map((w) => <span key={w.at} className="whitespace-nowrap">{w.at} <span className="text-water">{waterAmount(w)}</span></span>)
                  : <span className="text-mute">不定时浇水</span>}
              </span>
            </div>
          </div>
          {body.reason && <p className="mx-2.5 line-clamp-2 border-l-2 border-sprout/40 pl-2 text-[11px] leading-snug text-dim" title={body.reason}>{body.reason}</p>}
        </div>
      )}
    </section>
  )
}
