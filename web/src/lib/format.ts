import { SITE } from '../config/site'

const tz = SITE.timeZone
const timeFmt = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
const hmFmt = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false })
const dateFmt = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
const mdFmt = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, month: '2-digit', day: '2-digit' })
const weekFmt = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, weekday: 'short' })
const partsFmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: 'numeric', hour12: false })

export const fmtTime = (ms: number) => timeFmt.format(ms)
export const fmtHM = (ms: number) => hmFmt.format(ms)
export const fmtDate = (ms: number) => dateFmt.format(ms).replace(/\//g, '-')
export const fmtMD = (ms: number) => mdFmt.format(ms).replace(/\//g, '-')
export const fmtWeek = (ms: number) => weekFmt.format(ms)
export const fmtDateTime = (ms: number) => `${fmtMD(ms)} ${fmtTime(ms)}`

/** 北京时间的小时（含小数） */
export function cstHours(ms: number) {
  const p = partsFmt.formatToParts(ms)
  const h = Number(p.find((x) => x.type === 'hour')?.value ?? 0) % 24
  const m = Number(p.find((x) => x.type === 'minute')?.value ?? 0)
  return h + m / 60 + (Math.floor(ms / 1000) % 60) / 3600
}

const DAY = 86400000
/** 北京时间当天 0 点的时间戳 */
export const cstDayStart = (ms: number) => Math.floor((ms + 8 * 3600000) / DAY) * DAY - 8 * 3600000

/** Day N：T0 当天 = Day 0（Day 10 = 2026-12-27） */
export const dayN = (ms: number, t0: number) => Math.floor((cstDayStart(ms) - cstDayStart(t0)) / DAY)

export function fmtAgo(s: number | null | undefined) {
  if (s == null) return '—'
  if (s < 5) return '刚刚'
  if (s < 90) return `${Math.round(s)} 秒前`
  if (s < 5400) return `${Math.round(s / 60)} 分钟前`
  if (s < 172800) return `${(s / 3600).toFixed(1)} 小时前`
  return `${Math.round(s / 86400)} 天前`
}

export function fmtDuration(s: number) {
  s = Math.max(0, Math.round(s))
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60)
  if (d) return `${d}d ${h}h ${m}m`
  if (h) return `${h}h ${m}m`
  if (m) return `${m}m ${s % 60}s`
  return `${s}s`
}

export const fmtNum = (v: number | null | undefined, digits = 0) =>
  v == null || !Number.isFinite(v) ? '—' : v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })

export function inOutage(ms: number) {
  const h = cstHours(ms)
  return h >= SITE.outage.startHour && h < SITE.outage.endHour
}

export function rssiBars(rssi: number | null | undefined) {
  if (rssi == null || rssi === 0) return 0
  if (rssi >= -55) return 4
  if (rssi >= -65) return 3
  if (rssi >= -75) return 2
  return 1
}

/** 计划里一条浇水的量：秒数优先 */
export const waterAmount = (w: { seconds?: number; ml?: number }) => (w.seconds != null ? `${w.seconds} 秒` : w.ml != null ? `${w.ml} ml` : '—')
