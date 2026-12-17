import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { EventRow, Level, Source } from '../api/types'
import { useEventStream } from '../lib/data'
import { fmtDateTime, fmtMD, fmtTime } from '../lib/format'
import { useUi } from '../store/ui'
import { LEVEL_STYLE, PanelHeader, SOURCE_STYLE, StateBox } from '../components/ui'

const ROW_H = 22
const ALL_SOURCES: Source[] = ['server', 'bot', 'esp', 'human']
const ALL_LEVELS: Level[] = ['debug', 'info', 'warn', 'error']

async function copyText(text: string) {
  // 明文 HTTP 下浏览器不给 navigator.clipboard，退回 execCommand
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  }
}

function CopyBtn({ text, label = '复制' }: { text: string; label?: string }) {
  const [ok, setOk] = useState(false)
  return (
    <button className="btn !min-h-6 !px-2 !text-[11px]" onClick={async () => { setOk(await copyText(text)); setTimeout(() => setOk(false), 1200) }}>
      {ok ? '已复制' : label}
    </button>
  )
}

const Row = memo(function Row({ e, selected, future, onClick }: { e: EventRow; selected: boolean; future: boolean; onClick: () => void }) {
  const src = SOURCE_STYLE[e.source] ?? SOURCE_STYLE.server
  const human = e.source === 'human'
  return (
    <div role="listitem" onClick={onClick} title={`${fmtMD(e.ts_ms)} ${fmtTime(e.ts_ms)} · ${e.source}.${e.level} · ${e.type}\n${e.summary}`}
      className={`num flex h-[22px] cursor-pointer items-center gap-2 border-l-2 pr-3 pl-2.5 text-[11.5px] leading-[22px] whitespace-nowrap transition-colors
        ${e.level === 'error' ? 'border-alert' : e.level === 'warn' ? 'border-amber' : 'border-transparent'}
        ${selected ? 'bg-sprout/[0.12]' : human ? 'bg-human/[0.08] hover:bg-human/[0.14]' : 'hover:bg-white/[0.035]'} ${future ? 'opacity-30' : ''}`}>
      <span className="w-[62px] shrink-0 text-mute">{fmtTime(e.ts_ms)}</span>
      <span className={`w-7 shrink-0 font-medium ${src.cls}`}>{src.label}</span>
      <span className={`w-[108px] shrink-0 truncate ${e.level === 'debug' ? 'text-mute' : 'text-dim'}`}>{e.type}</span>
      <span className={`min-w-0 flex-1 truncate font-sans ${human ? 'text-human' : e.level === 'error' ? 'text-alert' : e.level === 'warn' ? 'text-amber' : 'text-fg/90'}`}>
        {human && <span className="mr-1.5 rounded-sm bg-human/20 px-1 text-[10px] text-human">人类干预</span>}{e.summary}
      </span>
    </div>
  )
})

function Terminal({ rows, status, hasMore, loadOlder, paused, focusTs, onSelect, selectedId }: {
  rows: EventRow[]; status: string; hasMore: boolean; loadOlder: () => Promise<void>; paused: boolean; focusTs: number | null
  onSelect: (e: EventRow) => void; selectedId: number | null
}) {
  const box = useRef<HTMLDivElement>(null)
  const [scroll, setScroll] = useState(0)
  const [h, setH] = useState(300)
  const stick = useRef(true)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => setH(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // 自动滚到底（暂停或用户往上翻时不滚）
  useEffect(() => {
    const el = box.current
    if (el && stick.current && !paused && focusTs == null) el.scrollTop = el.scrollHeight
  }, [rows.length, paused, focusTs])
  // 时间轴跳转：滚到那一刻
  const loadingOlder = useRef(false)
  useEffect(() => {
    if (focusTs == null || !box.current) return
    const idx = rows.findIndex((r) => r.ts_ms > focusTs)
    const i = idx === -1 ? rows.length - 1 : Math.max(0, idx - 1)
    if (idx === 0 && hasMore && !loadingOlder.current) {
      loadingOlder.current = true
      loadOlder().finally(() => (loadingOlder.current = false))
      return
    }
    box.current.scrollTop = Math.max(0, i * ROW_H - h / 2)
  }, [focusTs, rows, h, hasMore, loadOlder])

  const start = Math.max(0, Math.floor(scroll / ROW_H) - 10)
  const end = Math.min(rows.length, Math.ceil((scroll + h) / ROW_H) + 10)
  if (status === 'loading' && !rows.length) return <StateBox kind="loading" title="读取日志…" />
  if (status === 'error' && !rows.length) return <StateBox kind="error" title="读取日志失败" hint="relay 可能暂时连不上，会自动重试" />
  if (!rows.length) return <StateBox kind="empty" title="没有符合条件的日志" hint="换个筛选条件试试" />
  return (
    <div ref={box} role="log" aria-label="日志" className="relative min-h-0 flex-1 overflow-y-auto"
      onScroll={(e) => {
        const el = e.currentTarget
        setScroll(el.scrollTop)
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        if (el.scrollTop < 40 && hasMore && !loadingOlder.current) {
          loadingOlder.current = true
          const before = el.scrollHeight
          loadOlder().finally(() => { loadingOlder.current = false; requestAnimationFrame(() => { el.scrollTop += el.scrollHeight - before }) })
        }
      }}>
      <div style={{ height: rows.length * ROW_H, position: 'relative' }}>
        <div role="list" style={{ transform: `translateY(${start * ROW_H}px)` }}>
          {rows.slice(start, end).map((e) => (
            <Row key={e.id} e={e} selected={e.id === selectedId} future={focusTs != null && e.ts_ms > focusTs} onClick={() => onSelect(e)} />
          ))}
        </div>
      </div>
    </div>
  )
}

function Inspector({ e, onClose, onJump }: { e: EventRow; onClose: () => void; onJump: () => void }) {
  const json = useMemo(() => JSON.stringify(e, null, 2), [e])
  return (
    <div className="border-t border-line bg-ink-2/80">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5">
        <span className="num truncate text-[11px] text-dim">#{e.id} · {fmtDateTime(e.ts_ms)} 北京时间 · {new Date(e.ts_ms).toISOString()}</span>
        <div className="flex shrink-0 gap-1.5">
          <button className="btn !min-h-6 !px-2 !text-[11px]" onClick={onJump}>跳到此刻</button>
          <CopyBtn text={json} label="复制 JSON" />
          <button className="btn !min-h-6 !px-2 !text-[11px]" onClick={onClose} aria-label="关闭详情">✕</button>
        </div>
      </div>
      <pre className="num max-h-48 overflow-auto px-3 pb-2 text-[11px] leading-relaxed text-dim">{json}</pre>
    </div>
  )
}

const KIND: Record<string, { zh: string; cls: string }> = {
  'bot.decision': { zh: '决策', cls: 'border-sprout/50 text-sprout' },
  'bot.check': { zh: '检查', cls: 'border-line-2 text-dim' },
  'bot.alert': { zh: '告警', cls: 'border-amber/60 text-amber' },
  'bot.note': { zh: '记录', cls: 'border-line-2 text-dim' },
  'plan.put': { zh: '计划', cls: 'border-water/50 text-water' },
}

function DecisionCards({ rows, status, onJump }: { rows: EventRow[]; status: string; onJump: (t: number) => void }) {
  const [onlyDecisions, setOnly] = useState(true)
  const list = useMemo(() => {
    const r = rows.filter((e) => e.type in KIND && (!onlyDecisions || e.type !== 'bot.check'))
    return r.slice(-200).reverse()
  }, [rows, onlyDecisions])
  if (status === 'loading' && !rows.length) return <StateBox kind="loading" title="读取 bot 决策…" />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <label className="flex items-center gap-2 px-3 py-1.5 text-[11px] text-dim">
        <input type="checkbox" checked={onlyDecisions} onChange={(e) => setOnly(e.target.checked)} className="accent-[#9bff6a]" />
        隐藏例行检查（什么都没做的唤醒）
      </label>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 pb-3">
        {!list.length && <StateBox kind="empty" title="还没有 bot 决策记录" />}
        {list.map((e) => {
          const d = (e.detail ?? {}) as Record<string, string>
          const k = KIND[e.type]
          return (
            <article key={e.id} className="rounded-lg border border-line bg-ink-2/60 p-3">
              <header className="mb-2 flex items-center gap-2">
                <span className={`rounded border px-1.5 text-[10px] ${k.cls}`}>{k.zh}</span>
                <button className="num text-[11px] text-mute hover:text-fg" onClick={() => onJump(e.ts_ms)} title="跳到此刻">{fmtDateTime(e.ts_ms)}</button>
              </header>
              <h4 className="mb-2 text-[13px] font-medium leading-snug text-fg">{e.summary}</h4>
              {e.type === 'plan.put' ? (
                <p className="text-[12px] text-dim">{String((d as unknown as { plan?: { reason?: string } }).plan?.reason ?? '')}</p>
              ) : (
                <ol className="space-y-1.5 text-[12px] leading-relaxed">
                  {[['观察', d.observation], ['决策', d.decision], ['理由', d.reason]].filter(([, v]) => v).map(([t, v], i, arr) => (
                    <li key={t} className="grid grid-cols-[34px_1fr] gap-2">
                      <span className="label !text-[10px] pt-0.5">{t}{i < arr.length - 1 ? ' →' : ''}</span>
                      <span className={t === '决策' ? 'text-sprout' : 'text-dim'}>{v}</span>
                    </li>
                  ))}
                </ol>
              )}
            </article>
          )
        })}
      </div>
    </div>
  )
}

export function LogCenter() {
  const [view, setView] = useState<'term' | 'cards'>('term')
  const [sources, setSources] = useState<Source[]>(ALL_SOURCES)
  const [levels, setLevels] = useState<Level[]>(['info', 'warn', 'error'])
  const [q, setQ] = useState('')
  const [qDebounced, setQD] = useState('')
  const [paused, setPaused] = useState(false)
  const [sel, setSel] = useState<EventRow | null>(null)
  const playhead = useUi((s) => s.playhead)
  const setPlayhead = useUi((s) => s.setPlayhead)
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => { const id = setTimeout(() => setQD(q.trim()), 300); return () => clearTimeout(id) }, [q])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault()
        setView('term')
        search.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const filters = useMemo(() => ({
    source: sources.length === ALL_SOURCES.length ? undefined : sources,
    level: levels.length === ALL_LEVELS.length ? undefined : levels,
    q: qDebounced || undefined,
  }), [sources, levels, qDebounced])
  const term = useEventStream(filters, paused, null)
  const bot = useEventStream(useMemo(() => ({ source: ['bot' as Source] }), []), false, null)
  const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? (arr.length > 1 ? arr.filter((x) => x !== v) : arr) : [...arr, v])
  const jump = (t: number) => setPlayhead(t)

  return (
    <section className="panel flex h-full min-h-0 flex-col" aria-label="日志中心">
      <PanelHeader en="LOGS" zh="日志中心"
        right={
          <div className="flex rounded-md border border-line p-0.5" role="tablist">
            {([['term', '终端'], ['cards', 'bot 决策']] as const).map(([k, l]) => (
              <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)}
                className={`rounded px-2 py-0.5 text-[11px] ${view === k ? 'bg-sprout/15 text-sprout' : 'text-dim hover:text-fg'}`}>{l}</button>
            ))}
          </div>
        } />
      {view === 'term' ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2">
            {ALL_SOURCES.map((s) => (
              <button key={s} onClick={() => setSources(toggle(sources, s))} aria-pressed={sources.includes(s)}
                className={`num rounded border px-1.5 py-0.5 text-[10px] transition-opacity ${sources.includes(s) ? 'border-current opacity-100' : 'border-line opacity-40'} ${SOURCE_STYLE[s].cls}`}>
                {SOURCE_STYLE[s].label}
              </button>
            ))}
            <span className="mx-0.5 h-3 w-px bg-line" />
            {ALL_LEVELS.map((l) => (
              <button key={l} onClick={() => setLevels(toggle(levels, l))} aria-pressed={levels.includes(l)}
                className={`num rounded border px-1.5 py-0.5 text-[10px] ${levels.includes(l) ? 'border-current' : 'border-line opacity-40'} ${LEVEL_STYLE[l]}`}>
                {l.toUpperCase()}
              </button>
            ))}
            <div className="relative ml-auto min-w-32 flex-1">
              <input ref={search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索  /" aria-label="搜索日志"
                className="num h-6 w-full rounded border border-line bg-ink-2 px-2 text-[11px] text-fg placeholder:text-mute focus:border-sprout/50 focus:outline-none" />
            </div>
            <button onClick={() => setPaused(!paused)} className={`btn !min-h-6 !px-2 !text-[11px] ${paused ? 'btn-amber' : ''}`} aria-pressed={paused}>
              {paused ? '▶ 继续' : '❚❚ 暂停'}
            </button>
          </div>
          <div className="num flex h-5 items-center gap-2 border-y border-line bg-ink-2/60 px-3 text-[10px] text-mute">
            <span className="w-[62px] pl-0.5">TIME</span><span className="w-7">SRC</span><span className="w-[108px]">TYPE</span><span>SUMMARY</span>
            <span className="ml-auto">{term.rows.length} 条{playhead ? ' · 回放定位中' : ''}</span>
          </div>
          <Terminal {...term} paused={paused} focusTs={playhead} selectedId={sel?.id ?? null}
            onSelect={(e) => { setSel(e); jump(e.ts_ms) }} />
          {sel && <Inspector e={sel} onClose={() => setSel(null)} onJump={() => jump(sel.ts_ms)} />}
        </>
      ) : (
        <DecisionCards rows={bot.rows} status={bot.status} onJump={jump} />
      )}
    </section>
  )
}
