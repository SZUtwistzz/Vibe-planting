import { useEffect, useRef } from 'react'
import { AnimatePresence, domAnimation, LazyMotion } from 'motion/react'
import { BootSequence } from './components/BootSequence'
import { PhotoViewer } from './components/PhotoViewer'
import { StatusBar } from './components/StatusBar'
import { Timeline } from './components/Timeline'
import { CAMERA_PRESETS, type PresetId } from './config/rig'
import { useSession, useT0, useTimeline } from './lib/data'
import { cstDayStart } from './lib/format'
import { ControlPanel } from './panels/ControlPanel'
import { LogCenter } from './panels/LogCenter'
import { PlanPanel } from './panels/PlanPanel'
import { Readings } from './panels/Readings'
import { Trends } from './panels/Trends'
import { useUi, type MobileTab } from './store/ui'
import { TwinView, useMobile } from './twin/TwinView'

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLElement && t.isContentEditable)

/** 全局快捷键：1–4 镜头预设，空格 播放/暂停回放，Esc 关闭照片/详情 */
function useHotkeys(t0: number) {
  useEffect(() => {
    const presets = Object.entries(CAMERA_PRESETS) as [PresetId, (typeof CAMERA_PRESETS)[PresetId]][]
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      const ui = useUi.getState()
      const p = presets.find(([, v]) => v.key === e.key)
      if (p) { ui.setPreset(p[0]); return }
      if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault()
        if (ui.playhead == null) ui.setPlayhead(cstDayStart(t0))
        ui.setPlaying(!ui.playing)
        return
      }
      if (e.key === 'Escape') {
        if (ui.photoOpen) ui.openPhoto(null)
        else if (ui.selected) ui.select(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [t0])
}

/** 实时模式下出现新的浇水事件 → 孪生体放一次水流 */
function useLiveFlow() {
  const markers = useTimeline().data?.markers
  const seen = useRef<number | null>(null)
  useEffect(() => {
    if (!markers) return
    const runs = markers.filter((m) => m.type === 'water.run')
    const last = runs[runs.length - 1]
    if (seen.current == null) { seen.current = last?.id ?? 0; return }
    if (last && last.id > seen.current) {
      seen.current = last.id
      const ui = useUi.getState()
      if (ui.playhead == null && Date.now() - last.ts_ms < 120_000) ui.triggerFlow(last.ran_ms ?? 3000, last.id)
    }
  }, [markers])
}

const TABS: { id: MobileTab; zh: string; en: string }[] = [
  { id: 'twin', zh: '孪生', en: 'TWIN' },
  { id: 'data', zh: '数据', en: 'DATA' },
  { id: 'logs', zh: '日志', en: 'LOGS' },
  { id: 'control', zh: '控制', en: 'CTRL' },
]

function MobileLayout() {
  const tab = useUi((s) => s.mobileTab)
  const setTab = useUi((s) => s.setMobileTab)
  return (
    <div className="flex h-dvh flex-col">
      <StatusBar compact />
      <main className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {tab === 'twin' && (
          <div className="flex h-full flex-col gap-2.5">
            <div className="min-h-[340px] flex-1"><TwinView /></div>
            <Timeline compact />
          </div>
        )}
        {tab === 'data' && (
          <div className="flex flex-col gap-2.5">
            <Readings />
            <Trends cols={1} chartHeight={110} />
            <PlanPanel />
          </div>
        )}
        {tab === 'logs' && <div className="h-full min-h-[480px]"><LogCenter /></div>}
        {tab === 'control' && <ControlPanel />}
      </main>
      <nav className="grid grid-cols-4 border-t border-line bg-ink/95 pb-[env(safe-area-inset-bottom)] backdrop-blur" aria-label="页面">
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} aria-current={tab === t.id ? 'page' : undefined}
            className={`flex min-h-[52px] flex-col items-center justify-center gap-0.5 ${tab === t.id ? 'text-sprout' : 'text-dim'}`}>
            <span className="text-[13px] font-medium">{t.zh}</span>
            <span className="label !text-[8px]">{t.en}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}

function DesktopLayout() {
  return (
    <main className="hud-grid grid h-dvh grid-rows-[auto_1fr_auto] gap-2.5 p-2.5">
      <StatusBar />
      <div className="grid min-h-0 grid-cols-[minmax(300px,340px)_minmax(0,1fr)_minmax(360px,400px)] gap-2.5">
        <aside className="flex min-h-0 flex-col gap-2.5 overflow-y-auto pr-0.5">
          <Readings />
          <PlanPanel />
        </aside>
        <section className="flex min-h-0 min-w-0 flex-col gap-2.5">
          <div className="min-h-0 flex-[1_1_60%]"><TwinView /></div>
          <div className="min-h-0 shrink-0"><Trends chartHeight={64} /></div>
        </section>
        <aside className="flex min-h-0 flex-col gap-2.5">
          <div className="min-h-0 flex-1"><LogCenter /></div>
          <ControlPanel />
        </aside>
      </div>
      <div className="h-[84px]"><Timeline /></div>
    </main>
  )
}

export function App() {
  const mobile = useMobile()
  const t0 = useT0()
  const takeover = !!useSession().data?.active
  const photoOpen = useUi((s) => s.photoOpen)
  useHotkeys(t0)
  useLiveFlow()
  return (
    <LazyMotion features={domAnimation} strict>
      <div className="relative">
        {mobile ? <MobileLayout /> : <DesktopLayout />}
        {takeover && <div className="takeover-frame pointer-events-none fixed inset-0 z-40" aria-hidden />}
        <AnimatePresence>{photoOpen && <PhotoViewer key="photo" />}</AnimatePresence>
        <BootSequence />
      </div>
    </LazyMotion>
  )
}
