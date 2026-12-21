// 数字孪生外壳：懒加载 3D 场景 + 叠加层（镜头预设、5 档植物长势校准、离线提示、部件详情）。
import { Component, lazy, Suspense, useCallback, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { CAMERA_PRESETS, type PresetId } from '../config/rig'
import { soilPct } from '../config/site'
import { useLiveState, useSnapshot, useT0 } from '../lib/data'
import { dayN, fmtDateTime } from '../lib/format'
import { PARTS } from '../lib/parts'
import { GROWTH_STAGES, stageForDay, useUi, type GrowthStage, type PartId } from '../store/ui'
import { StateBox } from '../components/ui'

const Scene = lazy(() => import('./Scene'))

function webglOk() {
  try {
    const c = document.createElement('canvas')
    return !!(c.getContext('webgl2') || c.getContext('webgl'))
  } catch {
    return false
  }
}

class Boundary extends Component<{ children: ReactNode }, { err: boolean }> {
  state = { err: false }
  static getDerivedStateFromError() { return { err: true } }
  render() {
    return this.state.err ? <StateBox kind="error" title="3D 场景加载失败" hint="数据、日志和控制不受影响。可以刷新页面再试。" /> : this.props.children
  }
}

const mq = (q: string) => {
  const sub = (cb: () => void) => { const m = matchMedia(q); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb) }
  return () => useSyncExternalStore(sub, () => matchMedia(q).matches)
}
export const useReducedMotion = mq('(prefers-reduced-motion: reduce)')
export const useMobile = mq('(max-width: 1023px), (pointer: coarse)')

const PRESET_ORDER: PresetId[] = ['overview', 'canopy', 'front', 'water', 'top']

function Presets() {
  const preset = useUi((s) => s.preset)
  const setPreset = useUi((s) => s.setPreset)
  const stageFocus = useUi((s) => s.stageFocus)
  const setStageFocus = useUi((s) => s.setStageFocus)
  return (
    <div className="pointer-events-auto flex shrink-0 items-center gap-1">
      <div className="flex gap-0.5 rounded-md border border-line bg-ink-2/95 p-0.5" role="toolbar" aria-label="镜头预设">
        {PRESET_ORDER.map((id) => {
          const p = CAMERA_PRESETS[id]
          return (
            <button key={id} onClick={() => setPreset(id)}
              className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] whitespace-nowrap transition-colors ${preset === id ? 'bg-sprout/16 text-sprout font-medium' : 'text-dim hover:text-fg hover:bg-white/[0.04]'}`}
              title={`${p.label}（按 ${p.key}）`}>
              <span>{p.label}</span>
            </button>
          )
        })}
      </div>
      <button
        type="button"
        onClick={() => setStageFocus(stageFocus === 'twin' ? 'split' : 'twin')}
        className={`btn hidden shrink-0 whitespace-nowrap !min-h-6 !px-2 !text-[11px] lg:inline-flex ${stageFocus === 'twin' ? 'btn-on' : ''}`}
        title={stageFocus === 'twin' ? '恢复 3D 与实拍并排' : '宽屏查看 3D 孪生'}
      >
        {stageFocus === 'twin' ? '并排' : '宽屏'}
      </button>
    </div>
  )
}

function GrowthStageBar({ autoStage, activeStage }: { autoStage: GrowthStage; activeStage: GrowthStage }) {
  const override = useUi((s) => s.growthStage)
  const setGrowthStage = useUi((s) => s.setGrowthStage)
  const meta = GROWTH_STAGES[activeStage]
  return (
    <div className="pointer-events-auto flex max-w-full items-center gap-1 overflow-x-auto rounded-md border border-line bg-ink-2/95 px-1.5 py-1 text-[10px] 2xl:px-2 2xl:text-[10.5px]">
      <span className="label hidden shrink-0 whitespace-nowrap !text-[9px] xl:inline" title={meta.desc}>长势</span>
      <div className="flex shrink-0 items-center gap-0.5" role="radiogroup" aria-label="3D 植物生长档位">
        <button
          type="button"
          role="radio"
          aria-checked={override === null}
          onClick={() => setGrowthStage(null)}
          title={`随时间轴天数自动联动（当前为 ${GROWTH_STAGES[autoStage].label}）`}
          className={`shrink-0 whitespace-nowrap rounded px-1 py-0.5 transition-colors 2xl:px-1.5 ${override === null ? 'bg-sprout/16 text-sprout font-medium' : 'text-mute hover:text-fg'}`}
        >
          自动
        </button>
        {GROWTH_STAGES.map((g) => {
          const on = activeStage === g.stage
          return (
            <button
              key={g.stage}
              type="button"
              role="radio"
              aria-checked={override === g.stage}
              onClick={() => setGrowthStage(g.stage)}
              title={`${g.label}（${g.dayHint}）：${g.desc}`}
              className={`shrink-0 whitespace-nowrap rounded px-1 py-0.5 transition-colors 2xl:px-1.5 ${
                override === g.stage
                  ? 'bg-sprout text-[#08120c] font-medium'
                  : on
                    ? 'border border-sprout/40 bg-sprout/10 text-sprout'
                    : 'text-dim hover:text-fg hover:bg-white/[0.04]'
              }`}
            >
              <span className="num mr-0.5 opacity-75">{g.stage}</span>
              <span>{g.short}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function DetailPanel({ id }: { id: PartId }) {
  const snap = useSnapshot()
  const st = useLiveState().data
  const select = useUi((s) => s.select)
  const openPhoto = useUi((s) => s.openPhoto)
  const info = PARTS[id]
  const rows = info.details(snap, st)
  return (
    <m.aside
      key={id}
      className="panel pointer-events-auto w-[min(280px,calc(100vw-24px))] p-3"
      initial={{ opacity: 0, x: 10 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 10 }}
      transition={{ duration: 0.18 }}
      aria-label={`${info.zh} 详情`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="label">{info.en}</div>
          <div className="text-[14px] font-medium text-fg">{info.zh}</div>
        </div>
        <button className="btn !min-h-6 !px-2 !py-0.5" onClick={() => select(null)} aria-label="关闭详情">✕</button>
      </div>
      <p className="mt-1.5 text-[11.5px] leading-relaxed text-dim">{info.desc}</p>
      <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-line pt-2.5 text-[11.5px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-mute">{k}</dt>
            <dd className="num text-right text-fg">{v}</dd>
          </div>
        ))}
      </dl>
      {id === 'camera' && (
        <button className="btn btn-on mt-2.5 w-full" onClick={() => openPhoto('latest')}>查看原图 · 历史</button>
      )}
      {!snap.live && <div className="label mt-2.5 !text-amber">回放中 · {fmtDateTime(snap.t)}</div>}
    </m.aside>
  )
}

export function TwinView() {
  const snap = useSnapshot()
  const t0 = useT0()
  const selected = useUi((s) => s.selected)
  const growthOverride = useUi((s) => s.growthStage)
  const st = useLiveState().data
  const mobile = useMobile()
  const reducedMotion = useReducedMotion()
  const ok = useMemo(webglOk, [])
  const tel = snap.tel
  const readout = useCallback((id: PartId) => PARTS[id].readout(snap, st), [snap, st])
  const wet = (raw: unknown, side: 'left' | 'right') => {
    const p = soilPct(raw as number, side)
    return p == null ? 0.35 : Math.max(0, Math.min(1, p / 100))
  }
  const online = snap.loaded ? snap.online : true
  const autoStage = stageForDay(dayN(snap.t, t0))
  const activeStage = growthOverride ?? autoStage
  const stageMeta = GROWTH_STAGES[activeStage]

  return (
    <div className="panel relative flex h-full w-full flex-col overflow-hidden">
      {/* 顶栏与右侧相机面板齐平 */}
      <div className="z-10 flex shrink-0 items-center justify-between gap-2 border-b border-line bg-ink-2/95 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="label hidden shrink-0 whitespace-nowrap xl:inline">3D TWIN</span>
          <span className="label shrink-0 whitespace-nowrap xl:hidden">3D</span>
          <span className="hidden truncate text-[12px] font-medium text-fg 2xl:inline">数字孪生</span>
          <span className="hidden shrink-0 whitespace-nowrap rounded border border-sprout/30 bg-sprout/10 px-1.5 py-0.5 text-[10px] text-sprout xl:inline" title={stageMeta.desc}>
            {stageMeta.stage}·{stageMeta.short}
          </span>
          {!snap.live && <span className="num shrink-0 whitespace-nowrap text-[10px] text-amber">回放</span>}
        </div>
        <Presets />
      </div>

      {/* 3D 画布区 */}
      <div className="relative min-h-0 flex-1 bg-[#09110d]">
        {ok ? (
          <Boundary>
            <Suspense fallback={<div className="absolute inset-0"><StateBox kind="loading" title="正在搭建数字孪生…" /></div>}>
              <Scene
                lightOn={!!tel.light_on}
                lux={typeof tel.lux === 'number' ? tel.lux : 0}
                wetL={wet(tel.soil1_raw, 'left')}
                wetR={wet(tel.soil2_raw, 'right')}
                stage={activeStage}
                online={online}
                hq={!mobile}
                readout={readout}
                tempC={typeof tel.temp_c === 'number' ? tel.temp_c : null}
                rh={typeof tel.rh_pct === 'number' ? tel.rh_pct : null}
                mobile={mobile}
                reducedMotion={reducedMotion}
              />
            </Suspense>
          </Boundary>
        ) : (
          <StateBox kind="error" title="这台设备不支持 WebGL" hint="3D 孪生无法显示，其他面板照常可用。" />
        )}

        {/* 底部长势档位校准 + 部件详情 */}
        <div className="pointer-events-none absolute inset-x-2.5 bottom-2.5 flex items-end justify-between gap-2">
          <GrowthStageBar autoStage={autoStage} activeStage={activeStage} />
          <div className="ml-auto">
            <AnimatePresence mode="wait">{selected && <DetailPanel id={selected} />}</AnimatePresence>
          </div>
        </div>

        <AnimatePresence>
          {snap.loaded && !online && (
            <m.div
              className="pointer-events-none absolute left-1/2 top-4 -translate-x-1/2 rounded-md border border-alert/40 bg-ink-2/95 px-3 py-1.5 text-center"
              initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
            >
              <div className="label !text-alert">DEVICE OFFLINE · 设备离线</div>
              <div className="num text-[11px] text-dim">最后在线 {snap.lastSeen ? fmtDateTime(snap.lastSeen) : '—'}</div>
            </m.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}
