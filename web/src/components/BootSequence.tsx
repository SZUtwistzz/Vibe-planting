import { useEffect, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { useUi } from '../store/ui'

const KEY = 'vibe.booted.v1'
const LINES = ['RELAY LINK ······ OK', 'TELEMETRY ······· SYNC', 'DIGITAL TWIN ···· BUILD', 'GROK BOT ········ AUTONOMOUS']

/** 首次打开时的 1.4 s 启动序列：网格亮起 → 自检行依次滚入。任意键 / 点击跳过；减少动态效果时直接跳过 */
export function BootSequence() {
  const setBooted = useUi((s) => s.setBooted)
  const [show, setShow] = useState(() => {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
    let seen = false
    try { seen = localStorage.getItem(KEY) === '1' } catch { /* 隐私模式 */ }
    return !reduce && !seen && !/[?&]noboot/.test(location.search)
  })
  useEffect(() => {
    if (!show) { setBooted(); return }
    const done = () => {
      setShow(false)
      setBooted()
      try { localStorage.setItem(KEY, '1') } catch { /* ignore */ }
    }
    const t = setTimeout(done, 1400)
    window.addEventListener('keydown', done, { once: true })
    window.addEventListener('pointerdown', done, { once: true })
    return () => { clearTimeout(t); window.removeEventListener('keydown', done); window.removeEventListener('pointerdown', done) }
  }, [show, setBooted])
  return (
    <AnimatePresence>
      {show && (
        <m.div className="hud-grid fixed inset-0 z-[60] flex items-center justify-center bg-ink" exit={{ opacity: 0 }} transition={{ duration: 0.35 }}>
          <m.div className="absolute inset-0 hud-grid" initial={{ opacity: 0 }} animate={{ opacity: [0, 1, 0.6] }} transition={{ duration: 0.8 }} />
          <m.div className="absolute left-0 right-0 h-px bg-sprout/70 shadow-[0_0_20px_#9bff6a]" initial={{ top: '0%' }} animate={{ top: '100%' }} transition={{ duration: 1.1, ease: 'easeInOut' }} />
          <div className="relative flex flex-col items-center gap-5">
            <m.svg width="56" height="56" viewBox="0 0 32 32" initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.4 }}>
              <m.path d="M16 27V14M16 16c-5 0-8-3-8-8 5 0 8 3 8 8zm0 2c4 0 7-2.5 7-7-4 0-7 2.5-7 7z" stroke="#9bff6a" strokeWidth="1.5" fill="none" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.9 }} />
            </m.svg>
            <div className="text-center">
              <div className="text-[15px] font-semibold tracking-[0.2em] text-fg">VIBE PLANTING</div>
              <div className="label mt-1">MISSION CONTROL · 任务控制台</div>
            </div>
            <div className="num flex flex-col gap-1 text-[11px] text-dim">
              {LINES.map((l, i) => (
                <m.div key={l} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.25 + i * 0.18, duration: 0.25 }}>
                  <span className="text-sprout">▸</span> {l}
                </m.div>
              ))}
            </div>
            <div className="label !text-[9px]">按任意键跳过</div>
          </div>
        </m.div>
      )}
    </AnimatePresence>
  )
}
