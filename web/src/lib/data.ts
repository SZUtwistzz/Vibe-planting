import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { Api, EventRow, EventsQuery, Photo, PublicState, Series, Telemetry, Timeline } from '../api/types'
import { POLL, SITE } from '../config/site'
import { useUi } from '../store/ui'

export let api: Api
export const setApi = (a: Api) => (api = a)

// ---------- 页面可见性：切到后台时降低轮询 ----------
const subVis = (cb: () => void) => {
  document.addEventListener('visibilitychange', cb)
  return () => document.removeEventListener('visibilitychange', cb)
}
export const useVisible = () => useSyncExternalStore(subVis, () => !document.hidden)
const every = (ms: number) => () => (document.hidden ? Math.max(ms, POLL.hidden) : ms)

export function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(id)
  }, [ms])
  return now
}

// ---------- 查询 ----------
export const useLiveState = () =>
  useQuery({ queryKey: ['state'], queryFn: () => api.state(), refetchInterval: every(POLL.state), refetchIntervalInBackground: true, retry: 1 })

export const useT0 = () => {
  const s = useLiveState().data
  return s?.t0_ms ?? Date.parse(SITE.t0)
}

/** T0 到现在的全量历史（降采样到约 4000 点），给时间轴回放和孪生体用 */
export function useHistory() {
  const t0 = useT0()
  return useQuery({
    queryKey: ['history', t0],
    queryFn: () => api.telemetry(t0 - 3600_000, Date.now() + 60_000, 4000),
    refetchInterval: every(60_000),
    placeholderData: keepPreviousData,
  })
}

export const RANGES = { '1h': 3600_000, '24h': 86400_000, '7d': 7 * 86400_000, all: 0 } as const
export type RangeId = keyof typeof RANGES

export function useRangeSeries(range: RangeId, anchor: number | null) {
  const t0 = useT0()
  return useQuery({
    queryKey: ['series', range, anchor ? Math.floor(anchor / 60_000) : 'live', t0],
    queryFn: () => {
      const until = (anchor ?? Date.now()) + (anchor ? RANGES[range] / 2 : 60_000)
      const since = range === 'all' ? t0 - 3600_000 : until - RANGES[range] - (anchor ? RANGES[range] / 2 : 0)
      return api.telemetry(since, Math.min(until, Date.now() + 60_000), 1400)
    },
    refetchInterval: anchor ? false : every(POLL.telemetry),
    placeholderData: keepPreviousData,
  })
}

export const useTimeline = () =>
  useQuery({ queryKey: ['timeline'], queryFn: () => api.timeline(), refetchInterval: every(POLL.timeline), placeholderData: keepPreviousData })

export const usePhotos = () =>
  useQuery({ queryKey: ['photos'], queryFn: () => api.photos(), refetchInterval: every(POLL.photos), placeholderData: keepPreviousData })

export const usePlans = () => useQuery({ queryKey: ['plans'], queryFn: () => api.plans(), refetchInterval: every(60_000) })

export const useSession = () =>
  useQuery({ queryKey: ['session'], queryFn: () => api.session(), refetchInterval: every(5000), retry: 0 })

// ---------- 某一时刻的系统快照（实时 or 回放） ----------
export interface Snapshot {
  t: number
  live: boolean
  tel: Partial<Telemetry>
  prev: Partial<Telemetry> | null
  online: boolean
  lastSeen: number | null
  photo: Photo | null
  loaded: boolean
}

export function bisect(arr: number[], t: number) {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid] <= t) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}

function telAt(s: Series, i: number): Partial<Telemetry> {
  const o: Record<string, unknown> = { ts_ms: s.t[i] }
  for (const [k, v] of Object.entries(s.fields)) if (v[i] != null) o[k] = v[i]
  if (typeof o.light_on === 'number') o.light_on = (o.light_on as number) >= 0.5
  return o as Partial<Telemetry>
}

export function useSnapshot(): Snapshot {
  const playhead = useUi((s) => s.playhead)
  const live = useLiveState().data
  const hist = useHistory().data
  const tl = useTimeline().data
  const photos = usePhotos().data
  return useMemo(() => snapshotAt(playhead, live, hist, tl, photos), [playhead, live, hist, tl, photos])
}

export function snapshotAt(playhead: number | null, live?: PublicState, hist?: Series, tl?: Timeline, photos?: Photo[]): Snapshot {
  if (playhead == null) {
    return {
      t: live?.server_ms ?? Date.now(), live: true, tel: live?.telemetry ?? {}, prev: live?.prev_telemetry ?? null,
      online: !!live?.device.online, lastSeen: live?.device.last_seen_ms ?? null, photo: live?.photo ?? null, loaded: !!live,
    }
  }
  const i = hist ? bisect(hist.t, playhead) : -1
  const tel = hist && i >= 0 ? telAt(hist, i) : {}
  const prev = hist && i > 0 ? telAt(hist, i - 1) : null
  const off = tl?.offline.some((o) => playhead >= o.from_ms && playhead < (o.to_ms ?? Infinity)) ?? false
  const before = hist && i >= 0 ? playhead - hist.t[i] : Infinity
  const online = !off && before < Math.max(10 * 60_000, (hist?.bucket_ms ?? 0) * 2)
  let photo: Photo | null = null
  if (photos?.length) {
    const j = bisect(photos.map((p) => p.ts_ms), playhead)
    photo = j >= 0 ? photos[j] : null
  }
  return { t: playhead, live: false, tel, prev, online, lastSeen: hist && i >= 0 ? hist.t[i] : null, photo, loaded: !!hist }
}

// ---------- 日志流：初次拉最新一页，之后按 after_id 增量拉 ----------
export function useEventStream(filters: Omit<EventsQuery, 'after_id' | 'before_id'>, paused: boolean, until: number | null) {
  const [rows, setRows] = useState<EventRow[]>([])
  const [status, setStatus] = useState<'loading' | 'ok' | 'error'>('loading')
  const [hasMore, setHasMore] = useState(true)
  const latest = useRef(0)
  const key = JSON.stringify([filters, until])
  const visible = useVisible()

  useEffect(() => {
    let alive = true
    setStatus('loading')
    api.events({ ...filters, until: until ?? undefined, limit: 400 }).then(
      (r) => {
        if (!alive) return
        setRows(r.events.slice().reverse())
        setHasMore(r.events.length >= 400)
        latest.current = r.events[0]?.id ?? r.latest_id
        setStatus('ok')
      },
      () => alive && setStatus('error'),
    )
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  useEffect(() => {
    if (paused || until != null) return
    const id = setInterval(async () => {
      try {
        const r = await api.events({ ...filters, after_id: latest.current, limit: 500 })
        if (r.events.length) {
          latest.current = r.events[r.events.length - 1].id
          setRows((prev) => {
            const next = prev.concat(r.events)
            return next.length > 6000 ? next.slice(next.length - 5000) : next
          })
        }
        setStatus('ok')
      } catch {
        setStatus('error')
      }
    }, visible ? POLL.events : POLL.hidden)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, paused, visible, until])

  const loadOlder = async () => {
    const first = rows[0]
    if (!first) return
    const r = await api.events({ ...filters, before_id: first.id, limit: 400 })
    setHasMore(r.events.length >= 400)
    setRows((prev) => r.events.slice().reverse().concat(prev))
  }

  return { rows, status, hasMore, loadOlder }
}
