// 常驻 OV2640 实时/回放相机面板：与 3D 数字孪生并排放在中间主舞台，随时间轴同步联动。
import { useEffect, useMemo, useState } from 'react'
import { api, bisect, useNow, usePhotos, useSnapshot } from '../lib/data'
import { fmtAgo, fmtDateTime } from '../lib/format'
import { useUi } from '../store/ui'
import { Dot, StateBox } from '../components/ui'

export function CameraPanel() {
  const photos = usePhotos().data ?? []
  const snap = useSnapshot()
  const now = useNow(5000)
  const openPhoto = useUi((s) => s.openPhoto)
  const stageFocus = useUi((s) => s.stageFocus)
  const setStageFocus = useUi((s) => s.setStageFocus)
  const playhead = useUi((s) => s.playhead)

  // 用户手动翻看历史帧时临时固定；一旦拖动时间轴或点「最新」即解除固定
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null)
  useEffect(() => { setPinnedIdx(null) }, [playhead])

  const syncedIdx = useMemo(() => {
    if (!photos.length) return -1
    if (!snap.live) return Math.max(0, bisect(photos.map((p) => p.ts_ms), snap.t))
    return photos.length - 1
  }, [photos, snap.live, snap.t])

  const idx = pinnedIdx != null ? Math.min(photos.length - 1, Math.max(0, pinnedIdx)) : syncedIdx
  const photo = idx >= 0 ? photos[idx] : snap.photo

  const [loadedName, setLoadedName] = useState<string | null>(null)
  const [failedName, setFailedName] = useState<string | null>(null)

  const loaded = !!photo && loadedName === photo.name
  const failed = !!photo && failedName === photo.name

  // 预取相邻帧，翻看丝滑无闪烁
  useEffect(() => {
    for (const j of [idx - 1, idx + 1]) {
      if (photos[j]) { const im = new Image(); im.src = api.photoUrl(photos[j].name) }
    }
  }, [idx, photos])

  const isLatest = pinnedIdx == null && snap.live
  const ageS = photo ? Math.max(0, (now - photo.ts_ms) / 1000) : null
  const lux = typeof snap.tel.lux === 'number' ? snap.tel.lux : null
  const lightOn = snap.tel.light_on === true
  const darkFrame = lux != null && lux < 5 && !lightOn

  const toggleExpand = () => setStageFocus(stageFocus === 'camera' ? 'split' : 'camera')

  return (
    <section className="panel flex h-full min-h-0 flex-col overflow-hidden" aria-label="OV2640 实时画面">
      {/* 精简顶栏 */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Dot tone={!photo ? 'off' : isLatest ? 'ok' : 'warn'} pulse={isLatest && snap.online} />
          <span className="label shrink-0 whitespace-nowrap">OV2640</span>
          <span className="truncate whitespace-nowrap text-[12px] font-medium text-fg">
            {isLatest ? '实时画面' : pinnedIdx != null ? '历史帧' : '回放'}
          </span>
          {photo && (
            <span className="num hidden shrink-0 whitespace-nowrap text-[10.5px] text-mute 2xl:inline">
              {isLatest && ageS != null ? `${fmtAgo(ageS)}拍` : fmtDateTime(photo.ts_ms)}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={toggleExpand}
            className={`btn hidden shrink-0 whitespace-nowrap !min-h-6 !px-2 !text-[11px] lg:inline-flex ${stageFocus === 'camera' ? 'btn-on' : ''}`}
            title={stageFocus === 'camera' ? '恢复 3D 与实拍并排' : '放大实拍画面'}
          >
            {stageFocus === 'camera' ? '并排' : '宽屏'}
          </button>
          <button
            type="button"
            onClick={() => openPhoto(photo?.name ?? 'latest')}
            disabled={!photo}
            className="btn shrink-0 whitespace-nowrap !min-h-6 !px-2 !text-[11px]"
            title="全屏查看原图与全部历史"
          >
            原图
          </button>
        </div>
      </div>

      {/* 主画幅 */}
      <div className="group relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-[#070d0a]">
        {!photo ? (
          <StateBox kind="empty" title="还没有相机照片" hint="OV2640 按计划或 bot 指令上传后将显示在这里" />
        ) : (
          <>
            {!loaded && !failed && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <StateBox kind="loading" title="加载实拍画面…" />
              </div>
            )}
            {failed && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <StateBox kind="error" title="画面加载失败" hint="稍后自动重试" />
              </div>
            )}
            <img
              key={photo.name}
              src={api.photoUrl(photo.name)}
              alt={`OV2640 实时画面 ${fmtDateTime(photo.ts_ms)}`}
              onClick={() => openPhoto(photo.name)}
              onLoad={() => { setLoadedName(photo.name); setFailedName(null) }}
              onError={() => setFailedName(photo.name)}
              className={`h-full w-full cursor-zoom-in object-contain transition-opacity duration-200 ${loaded ? 'opacity-100' : 'opacity-0'}`}
            />

            {/* 角落克制标注：不遮挡芽苗本体 */}
            <div className="pointer-events-none absolute inset-x-2.5 bottom-2 flex items-center justify-between text-[10px]">
              <span className="rounded bg-[#09110d]/78 px-1.5 py-0.5 text-dim ring-1 ring-white/10">左盘 · 滴灌</span>
              {darkFrame && (
                <span className="rounded bg-[#09110d]/82 px-2 py-0.5 text-amber ring-1 ring-amber/30">夜间无补光</span>
              )}
              <span className="rounded bg-[#09110d]/78 px-1.5 py-0.5 text-dim ring-1 ring-white/10">右盘 · 底灌</span>
            </div>

            {/* 悬停快速翻帧按钮（移动端保持轻度可见方便直接点按） */}
            {photos.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => setPinnedIdx(Math.max(0, idx - 1))}
                  disabled={idx <= 0}
                  aria-label="上一张照片"
                  className="btn absolute left-2 top-1/2 !min-h-8 !w-8 -translate-y-1/2 !px-0 opacity-75 transition-opacity lg:opacity-0 lg:group-hover:opacity-100 focus-visible:opacity-100 disabled:!opacity-0"
                >
                  ‹
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = idx + 1
                    setPinnedIdx(next >= photos.length - 1 && snap.live ? null : Math.min(photos.length - 1, next))
                  }}
                  disabled={idx >= photos.length - 1}
                  aria-label="下一张照片"
                  className="btn absolute right-2 top-1/2 !min-h-8 !w-8 -translate-y-1/2 !px-0 opacity-75 transition-opacity lg:opacity-0 lg:group-hover:opacity-100 focus-visible:opacity-100 disabled:!opacity-0"
                >
                  ›
                </button>
              </>
            )}
          </>
        )}
      </div>

      {/* 底部元信息与帧步进条 */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line px-3 py-1.5 text-[10.5px]">
        <div className="num flex min-w-0 items-center gap-1.5 whitespace-nowrap text-dim">
          <span className="truncate">{photo ? fmtDateTime(photo.ts_ms).slice(0, 11) : '—'}</span>
          {photo && <span className="shrink-0 text-mute">· {(photo.bytes / 1024).toFixed(0)} KB</span>}
          {photos.length > 0 && <span className="shrink-0 text-mute">· {idx + 1}/{photos.length}</span>}
        </div>
        <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
          {pinnedIdx != null && (
            <button
              type="button"
              onClick={() => setPinnedIdx(null)}
              className="rounded border border-sprout/40 bg-sprout/10 px-1.5 py-0.5 text-[10px] text-sprout hover:bg-sprout/20"
            >
              同步最新
            </button>
          )}
          <span className="hidden text-[10px] text-mute 2xl:inline">左列萝卜 / 右列豌豆</span>
        </div>
      </div>
    </section>
  )
}
