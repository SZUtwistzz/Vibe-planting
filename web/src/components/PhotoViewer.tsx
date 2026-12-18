import { useEffect, useMemo, useState } from 'react'
import { m } from 'motion/react'
import { api, bisect, usePhotos, useSnapshot } from '../lib/data'
import { fmtDateTime } from '../lib/format'
import { useUi } from '../store/ui'
import { StateBox } from './ui'

export function PhotoViewer() {
  const open = useUi((s) => s.photoOpen)
  const close = useUi((s) => s.openPhoto)
  const setPlayhead = useUi((s) => s.setPlayhead)
  const photos = usePhotos().data ?? []
  const snap = useSnapshot()
  const startIdx = useMemo(() => {
    if (!photos.length) return -1
    if (open && open !== 'latest') { const i = photos.findIndex((p) => p.name === open); if (i >= 0) return i }
    if (!snap.live) return Math.max(0, bisect(photos.map((p) => p.ts_ms), snap.t))
    return photos.length - 1
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, photos.length])
  const [idx, setIdx] = useState(startIdx)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => setIdx(startIdx), [startIdx])
  const p = photos[idx]
  useEffect(() => { setLoaded(false); setFailed(false) }, [p?.name])
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(null)
      if (e.key === 'ArrowLeft') setIdx((i) => Math.max(0, i - 1))
      if (e.key === 'ArrowRight') setIdx((i) => Math.min(photos.length - 1, i + 1))
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [close, photos.length])
  // 预取前后各一张
  useEffect(() => {
    for (const j of [idx - 1, idx + 1]) if (photos[j]) { const im = new Image(); im.src = api.photoUrl(photos[j].name) }
  }, [idx, photos])

  return (
    <m.div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/80 p-3 backdrop-blur-md md:p-8" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => close(null)}>
      <m.div role="dialog" aria-modal="true" aria-label="相机照片" className="panel flex max-h-full w-full max-w-5xl flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}
        initial={{ scale: 0.97, y: 10 }} animate={{ scale: 1, y: 0 }} transition={{ type: 'spring', stiffness: 380, damping: 32 }}>
        <div className="flex items-center justify-between gap-3 px-4 py-2.5">
          <div className="flex items-baseline gap-2"><span className="label">CAMERA · OV2640</span><span className="text-[13px]">相机照片</span></div>
          <div className="flex items-center gap-2">
            {p && <span className="num text-[11px] text-dim">{fmtDateTime(p.ts_ms)} · {(p.bytes / 1024).toFixed(0)} KB · {idx + 1}/{photos.length}</span>}
            <button className="btn !min-h-7" onClick={() => close(null)} aria-label="关闭">✕</button>
          </div>
        </div>
        <div className="relative flex min-h-[40vh] flex-1 items-center justify-center bg-black/40">
          {!photos.length ? <StateBox kind="empty" title="还没有照片" hint="设备每 5 分钟拍一张" /> : p && (
            <>
              {!loaded && !failed && <div className="absolute"><StateBox kind="loading" title="加载照片…" /></div>}
              {failed && <div className="absolute"><StateBox kind="error" title="照片加载失败" /></div>}
              <img key={p.name} src={api.photoUrl(p.name)} alt={`OV2640 照片 ${fmtDateTime(p.ts_ms)}`} onLoad={() => setLoaded(true)} onError={() => setFailed(true)}
                className={`max-h-[68vh] w-auto max-w-full object-contain transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'}`} />
              <button className="btn absolute left-3 top-1/2 !h-11 !w-11 -translate-y-1/2 !px-0" onClick={() => setIdx(Math.max(0, idx - 1))} disabled={idx <= 0} aria-label="上一张">‹</button>
              <button className="btn absolute right-3 top-1/2 !h-11 !w-11 -translate-y-1/2 !px-0" onClick={() => setIdx(Math.min(photos.length - 1, idx + 1))} disabled={idx >= photos.length - 1} aria-label="下一张">›</button>
            </>
          )}
        </div>
        {photos.length > 1 && (
          <div className="flex items-center gap-3 px-4 py-3">
            <input type="range" min={0} max={photos.length - 1} value={Math.max(0, idx)} onChange={(e) => setIdx(Number(e.target.value))} aria-label="翻看历史照片" className="flex-1 accent-[#9bff6a]" />
            <button className="btn !min-h-7" onClick={() => { if (p) { setPlayhead(p.ts_ms); close(null) } }}>时间轴跳到这张</button>
          </div>
        )}
      </m.div>
    </m.div>
  )
}
