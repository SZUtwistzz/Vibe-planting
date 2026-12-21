import { useEffect, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError, type AdminCommand, type Command } from '../api/types'
import { api, useLiveState, useSession } from '../lib/data'
import { fmtTime } from '../lib/format'
import { useUi } from '../store/ui'
import { PanelHeader } from '../components/ui'

function describe(c: AdminCommand) {
  if (c.action === 'water') return `水泵抽水 ${c.seconds} 秒（两盘同时浇，受固件单次 / 每日上限约束）`
  if (c.action === 'light') return `灯带${c.on ? '开' : '关'} ${c.minutes} 分钟，之后回到 bot 的计划`
  return '立即拍一张照片'
}

function Modal({ children, onClose, tone = 'amber' }: { children: React.ReactNode; onClose: () => void; tone?: 'amber' | 'leaf' }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <m.div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/70 p-4 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <m.div role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}
        className={`panel w-full max-w-sm p-5 ${tone === 'amber' ? '!border-amber/50' : ''}`}
        initial={{ y: 14, scale: 0.98 }} animate={{ y: 0, scale: 1 }} exit={{ y: 8, opacity: 0 }} transition={{ type: 'spring', stiffness: 420, damping: 32 }}>
        {children}
      </m.div>
    </m.div>
  )
}

function UnlockDialog({ onClose, mock }: { onClose: () => void; mock: boolean }) {
  const [pw, setPw] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const qc = useQueryClient()
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setErr(null)
    try {
      await api.login(pw)
      await qc.invalidateQueries({ queryKey: ['session'] })
      onClose()
    } catch (x) {
      const a = x as ApiError
      setErr(a.status === 429 ? `尝试次数太多，已锁定 ${Math.ceil(Number(a.body.retry_after_s ?? 900) / 60)} 分钟` : a.status === 503 ? '服务器还没设置二级密码' : a.status === 401 ? '密码不对' : '登录失败，稍后再试')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="label !text-amber">MANUAL OVERRIDE · 人工接管</div>
        <h3 className="text-[16px] font-medium">解锁控制面板</h3>
        <p className="text-[12px] leading-relaxed text-dim">T0 之后只有 bot 决策，人工操作是例外。解锁后每一次操作都会记为一次<span className="text-human">“人类干预”</span>，Demo 时如实统计。30 分钟无操作自动锁回。</p>
        <input type="password" autoFocus autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="二级密码" aria-label="二级密码"
          className="h-11 rounded-md border border-line-2 bg-ink-2 px-3 text-[14px] text-fg placeholder:text-mute focus:border-amber/60 focus:outline-none" />
        {mock && <p className="text-[11px] text-mute">模拟数据模式：密码是 demo</p>}
        {err && <p role="alert" className="text-[12px] text-alert">{err}</p>}
        <div className="mt-1 flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button type="submit" className="btn btn-amber" disabled={!pw || busy}>{busy ? '验证中…' : '解锁'}</button>
        </div>
      </form>
    </Modal>
  )
}

const STEPS = ['排队中', '已送达', '已执行'] as const

function Tracker({ id, label, onDone }: { id: number; label: string; onDone: () => void }) {
  const [c, setC] = useState<Command | null>(null)
  const [err, setErr] = useState(false)
  useEffect(() => {
    let alive = true
    let n = 0
    const poll = async () => {
      try {
        const r = await api.command(id)
        if (!alive) return
        setC(r)
        if (r.status === 'done' || r.status === 'failed') { onDone(); return }
      } catch {
        if (alive) setErr(true)
      }
      if (alive && ++n < 240) setTimeout(poll, 1500)
    }
    poll()
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])
  const st = c?.status ?? 'pending'
  const idx = st === 'pending' ? 0 : st === 'delivered' ? 1 : 2
  const truncated = !!c?.result && (String(c.result.detail ?? '').includes('cap') || (c.result.ran_ms != null && c.result.requested_ms != null && c.result.ran_ms < c.result.requested_ms))
  const final = st === 'failed' ? '失败' : truncated ? '被固件上限截断' : '已执行'
  return (
    <div className="rounded-md border border-line bg-ink-2/70 p-2.5">
      <div className="mb-2 flex items-center justify-between text-[11px]">
        <span className="text-fg">#{id} {label}</span>
        <span className="num text-mute">{c ? fmtTime(c.ts_ms) : ''}</span>
      </div>
      <div className="flex items-center gap-1">
        {STEPS.map((s, i) => {
          const done = i < idx || (i === idx && i === 2)
          const active = i === idx && i < 2
          const bad = i === 2 && idx === 2 && st === 'failed'
          const warn = i === 2 && idx === 2 && truncated
          return (
            <div key={s} className="flex flex-1 items-center gap-1">
              <span className={`h-1.5 flex-1 rounded-full transition-colors duration-500 ${bad ? 'bg-alert' : warn ? 'bg-amber' : done ? 'bg-sprout' : active ? 'bg-sprout/40 motion-safe:animate-pulse' : 'bg-ink-3'}`} />
              <span className={`whitespace-nowrap text-[10px] ${bad ? 'text-alert' : warn ? 'text-amber' : done || active ? 'text-fg' : 'text-mute'}`}>{i === 2 && idx === 2 ? final : s}</span>
            </div>
          )
        })}
      </div>
      {c?.result?.detail && <div className="num mt-1.5 text-[10px] text-dim">ack：{String(c.result.detail)}{c.result.ran_ms != null ? ` · 运行 ${c.result.ran_ms} ms · ≈${c.result.est_ml} ml` : ''}</div>}
      {err && !c && <div className="mt-1 text-[10px] text-alert">查询状态失败，命令可能仍在队列里</div>}
    </div>
  )
}

export function ControlPanel() {
  const session = useSession()
  const st = useLiveState().data
  const qc = useQueryClient()
  const [unlock, setUnlock] = useState(false)
  const [confirm, setConfirm] = useState<AdminCommand | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [tracks, setTracks] = useState<{ id: number; label: string }[]>([])
  const [sec, setSec] = useState(10)
  const [minutes, setMinutes] = useState(30)
  const [left, setLeft] = useState(0)
  const playhead = useUi((s) => s.playhead)
  const active = !!session.data?.active
  const maxS = (st?.caps.run_ms ?? 30000) / 1000
  const flow = st?.caps.flow_ml_s ?? 5
  const leftS = Math.max(0, ((st?.caps.day_ms ?? 60000) - Number(st?.telemetry?.pump_today_ms ?? 0)) / 1000)

  useEffect(() => { if (session.data) setLeft(session.data.expires_in_s) }, [session.data])
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setLeft((x) => Math.max(0, x - 1)), 1000)
    return () => clearInterval(id)
  }, [active])
  useEffect(() => { if (sec > maxS) setSec(maxS) }, [maxS, sec])

  const send = async () => {
    if (!confirm) return
    setBusy(true)
    setErr(null)
    try {
      const r = await api.adminCommand(confirm)
      setTracks((t) => [{ id: r.id, label: describe(confirm).split('（')[0] }, ...t].slice(0, 4))
      setLeft(r.expires_in_s)
      setConfirm(null)
      qc.invalidateQueries({ queryKey: ['state'] })
    } catch (x) {
      const a = x as ApiError
      setErr(a.status === 401 ? '会话已过期，请重新解锁' : String(a.body?.message ?? a.message))
      if (a.status === 401) qc.invalidateQueries({ queryKey: ['session'] })
    } finally {
      setBusy(false)
    }
  }
  const lock = async () => {
    await api.logout().catch(() => undefined)
    qc.invalidateQueries({ queryKey: ['session'] })
  }

  return (
    <section className={`panel overflow-hidden transition-colors ${active ? '!border-amber/60' : ''}`} aria-label="管理控制">
      <PanelHeader en="CONTROL" zh="管理控制"
        right={active ? <span className="num chip !border-amber/60 !text-amber">接管中 {String(Math.floor(left / 60)).padStart(2, '0')}:{String(left % 60).padStart(2, '0')}</span>
          : <span className="chip"><span className="h-1.5 w-1.5 rounded-full bg-sprout" />已锁定</span>} />
      <AnimatePresence mode="wait" initial={false}>
        {!active ? (
          <m.div key="locked" className="px-3.5 pb-3.5" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="flex items-center gap-3 rounded-lg border border-line bg-ink-2/60 p-3">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#76df84" strokeWidth="1.5" aria-hidden><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg>
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-sprout">观察模式 · AI 自主运行中</div>
                <div className="text-[11px] text-dim">浇水和补光只由 Grok bot 决定。人工操作需要二级密码，并记为人类干预。</div>
              </div>
            </div>
            <button className="btn mt-2.5 w-full" onClick={() => setUnlock(true)} disabled={session.data && !session.data.configured}>
              {session.data && !session.data.configured ? '服务器未设置二级密码' : '人工接管…'}
            </button>
          </m.div>
        ) : (
          <m.div key="open" className="flex flex-col gap-2.5 px-3.5 pb-3.5" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            {playhead != null && <div className="rounded border border-water/40 px-2 py-1 text-[11px] text-water">正在回放历史；命令仍然会立即下发到真实设备</div>}
            <div className="rounded-lg border border-line bg-ink-2/60 p-3">
              <div className="mb-2 flex items-baseline justify-between"><span className="label">PUMP · 浇水</span><span className="num text-[11px] text-dim">单次 ≤{maxS} 秒 · 今日还剩 {leftS.toFixed(0)} 秒{st?.caps.source === 'default' ? '（未经设备确认）' : ''}</span></div>
              <div className="flex items-center gap-3">
                <input type="range" min={1} max={maxS} step={1} value={sec} onChange={(e) => setSec(Number(e.target.value))} aria-label="抽水秒数" className="h-11 flex-1 accent-[#f5b544]" />
                <span className="num w-14 text-right text-[16px] text-water">{sec} 秒</span>
              </div>
              <button className="btn btn-amber mt-1 w-full" onClick={() => setConfirm({ action: 'water', seconds: sec })}>抽水 {sec} 秒</button>
              <div className="mt-1 text-[10px] text-mute">≈{Math.round(sec * flow)} ml（流量 {flow} ml/s 是假设，未标定）· 实测每 10 秒底盘涨约 2–3 mm</div>
            </div>
            <div className="rounded-lg border border-line bg-ink-2/60 p-3">
              <div className="mb-2 flex items-baseline justify-between"><span className="label">LIGHT · 灯带</span>
                <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} aria-label="持续分钟" className="num rounded border border-line bg-ink-2 px-1.5 py-1 text-[11px] text-fg">
                  {[15, 30, 60, 120, 240].map((x) => <option key={x} value={x}>{x} 分钟</option>)}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button className="btn btn-amber" onClick={() => setConfirm({ action: 'light', on: true, minutes })}>开灯</button>
                <button className="btn btn-amber" onClick={() => setConfirm({ action: 'light', on: false, minutes })}>关灯</button>
              </div>
            </div>
            <button className="btn btn-amber" onClick={() => setConfirm({ action: 'photo' })}>立即拍照</button>
            {tracks.map((t) => <Tracker key={t.id} id={t.id} label={t.label} onDone={() => qc.invalidateQueries({ queryKey: ['state'] })} />)}
            <button className="btn" onClick={lock}>结束接管并锁定</button>
          </m.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {unlock && <UnlockDialog onClose={() => setUnlock(false)} mock={api.mock} />}
        {confirm && (
          <Modal onClose={() => !busy && setConfirm(null)}>
            <div className="flex flex-col gap-3">
              <div className="label !text-amber">CONFIRM · 二次确认</div>
              <h3 className="text-[15px] font-medium leading-snug">{describe(confirm)}</h3>
              <p className="text-[12px] text-dim">这条命令会进入 relay 的命令队列，设备在 10 秒内取走执行，并记为一次<span className="text-human">人类干预</span>。</p>
              {err && <p role="alert" className="text-[12px] text-alert">{err}</p>}
              <div className="flex justify-end gap-2">
                <button className="btn" onClick={() => setConfirm(null)} disabled={busy}>取消</button>
                <button className="btn btn-amber" onClick={send} disabled={busy} autoFocus>{busy ? '下发中…' : '确认下发'}</button>
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>
    </section>
  )
}
