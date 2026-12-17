// 数字孪生外壳：懒加载 3D 场景 + 叠加层（镜头预设、离线提示、图例、部件详情）。3D 包只有进到这里才下载。
import { Component, lazy, Suspense, useCallback, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { CAMERA_PRESETS, type PresetId } from '../config/rig'
import { soilPct } from '../config/site'
import { useLiveState, useSnapshot } from '../lib/data'
import { fmtDateTime } from '../lib/format'
import { PARTS } from '../lib/parts'
import { useUi, type PartId } from '../store/ui'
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

const PRESET_ORDER: PresetId[] = ['overview', 'front', 'water', 'top']

function Presets() {
  const preset = useUi((s) => s.preset)
  const setPreset = useUi((s) => s.setPreset)
  return (
    <div className="pointer-events-auto flex gap-1 rounded-lg border border-line bg-ink/70 p-1 backdrop-blur" role="toolbar" aria-label="镜头预设">
      {PRESET_ORDER.map((id) => {
        const p = CAMERA_PRESETS[id]
        return (
          <button key={id} onClick={() => setPreset(id)} className={`btn !px-2.5 !py-1 whitespace-nowrap ${preset === id ? 'btn-on' : ''}`} title={`${p.label}（按 ${p.key}）`}>
            <span className="text-[12px]">{p.label}</span>
            <span className="num ml-1 hidden text-[9px] text-mute sm:inline">{p.key}</span>
          </button>
        )
      })}
    </div>
  )
}

function Legend() {
  return (
    <div className="pointer-events-none hidden flex-col gap-1 rounded-lg border border-line bg-ink/60 px-2.5 py-2 text-[10px] text-dim backdrop-blur md:flex">
      <span className="flex items-center gap-1.5"><i className="h-1 w-4 rounded bg-water" />水流</span>
      <span className="flex items-center gap-1.5"><i className="h-1 w-4 rounded bg-sprout" />灯带 / 选中</span>
      <span className="flex items-center gap-1.5"><i className="h-1 w-4 rounded bg-[#5a3d26]" />土壤（越深越湿）</span>
      <span className="text-mute">苗为示意 · 长势看照片</span>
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
      className="panel pointer-events-auto w-[min(300px,calc(100vw-24px))] p-3.5"
      initial={{ opacity: 0, x: 12 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 12 }}
      transition={{ duration: 0.2 }}
      aria-label={`${info.zh} 详情`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="label">{info.en}</div>
          <div className="text-[15px] font-medium text-fg">{info.zh}</div>
        </div>
        <button className="btn !px-2 !py-1" onClick={() => select(null)} aria-label="关闭详情">✕</button>
      </div>
      <p className="mt-2 text-[12px] leading-relaxed text-dim">{info.desc}</p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 border-t border-line pt-3 text-[12px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-mute">{k}</dt>
            <dd className="num text-right text-fg">{v}</dd>
          </div>
        ))}
      </dl>
      {id === 'camera' && (
        <button className="btn btn-on mt-3 w-full" onClick={() => openPhoto('latest')}>查看照片 · 历史</button>
      )}
      {!snap.live && <div className="label mt-3 !text-amber">回放中 · {fmtDateTime(snap.t)}</div>}
    </m.aside>
  )
}

export function TwinView() {
  const snap = useSnapshot()
  const selected = useUi((s) => s.selected)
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

  return (
    <div className="relative h-full w-full overflow-hidden rounded-[10px] border border-line bg-ink">
      {ok ? (
        <Boundary>
          <Suspense fallback={<div className="absolute inset-0"><StateBox kind="loading" title="正在搭建数字孪生…" /></div>}>
            <Scene
              lightOn={!!tel.light_on}
              lux={typeof tel.lux === 'number' ? tel.lux : 0}
              wetL={wet(tel.soil1_raw, 'left')}
              wetR={wet(tel.soil2_raw, 'right')}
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

      {/* 叠加层 */}
      <div className="pointer-events-none absolute inset-0 flex flex-col justify-between p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-col gap-1">
            <span className="label hidden sm:inline">DIGITAL TWIN · 数字孪生</span>
            {!snap.live && <span className="label !text-amber">REPLAY · {fmtDateTime(snap.t)}</span>}
          </div>
          <Presets />
        </div>
        <div className="flex items-end justify-between gap-2">
          <Legend />
          <div className="ml-auto">
            <AnimatePresence mode="wait">{selected && <DetailPanel id={selected} />}</AnimatePresence>
          </div>
        </div>
      </div>

      <AnimatePresence>
        {snap.loaded && !online && (
          <m.div
            className="pointer-events-none absolute left-1/2 top-14 -translate-x-1/2 rounded-md border border-alert/40 bg-ink/80 px-3 py-1.5 text-center backdrop-blur"
            initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
          >
            <div className="label !text-alert">DEVICE OFFLINE · 设备离线</div>
            <div className="num text-[12px] text-dim">最后在线 {snap.lastSeen ? fmtDateTime(snap.lastSeen) : '—'}</div>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  )
}
