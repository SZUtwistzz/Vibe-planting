// 模拟数据模式：没有真实设备时，用一套 10 天的逼真数据驱动整个页面（本地开发和 Demo 备用）。
// 打开方式：本地 npm run dev 默认开启；线上加 ?mock=1。页面顶部会一直显示"模拟数据"标记，绝不和真实数据混用。
// 模型：昼夜温差、浇水后土壤湿度跳升再缓慢回落（左盘滴灌快、右盘底部浸灌慢）、开灯时 lux 上升、
//       每晚 0–6 点断市电（充电宝供电）、第 3 / 7 天凌晨掉线一段并在恢复后补传、第 4 天 0 点切换供电时重启一次。
import {
  ApiError, type AdminCommand, type Api, type Command, type EventRow, type EventsQuery, type Level, type Marker,
  type Photo, type PlanBody, type PlanRow, type PublicState, type Series, type Source, type Telemetry, type Timeline,
} from './types'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const STEP = MIN
const CST = 8 * HOUR
export const MOCK_PASSWORD = 'demo'

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const cstHour = (t: number) => (((t + CST) % DAY) + DAY) % DAY / HOUR
const cstDayStart = (t: number) => Math.floor((t + CST) / DAY) * DAY - CST
const hhmm = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + m }
const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 0 })

const FIELDS = ['temp_c', 'rh_pct', 'lux', 'soil1_raw', 'soil2_raw', 'rssi', 'light_on', 'pump_today_ms', 'uptime_s', 'heap', 'plan_version'] as const
type Field = (typeof FIELDS)[number]

const PLAN_DEFS: { atDay: number; atMin: number; plan: PlanBody }[] = [
  { atDay: 0, atMin: 5, plan: { schema: 1, light: [['07:00', '19:00']], water: [{ at: '07:30', seconds: 8 }, { at: '17:30', seconds: 8 }], reason: '出苗前，椰糠已浇透；少量多次，光照 12 h' } },
  { atDay: 2, atMin: 9 * 60 + 12, plan: { schema: 1, light: [['06:00', '22:00']], water: [{ at: '07:30', seconds: 10 }, { at: '12:30', seconds: 6 }, { at: '17:30', seconds: 10 }], reason: '照片里豌豆开始破土，光照延长到 16 h；午后左盘干得快，加一次 6 秒' } },
  { atDay: 5, atMin: 8 * 60 + 40, plan: { schema: 1, light: [['06:00', '22:00']], water: [{ at: '07:30', seconds: 15 }, { at: '11:30', seconds: 8 }, { at: '15:00', seconds: 8 }, { at: '18:00', seconds: 12 }], reason: '苗高约 3 cm，蒸腾变大；早上一次多抽，白天分三次补，全天 43 秒，在固件每日 60 秒以内' } },
]

class Sim {
  rng = mulberry32(20261217)
  t0: number
  last = 0
  ts: number[] = []
  f: Record<Field, number[]> = Object.fromEntries(FIELDS.map((k) => [k, []])) as unknown as Record<Field, number[]>
  buffered: boolean[] = []
  events: EventRow[] = []
  photos: Photo[] = []
  commands: Command[] = []
  plans: PlanRow[] = []
  offline: { from_ms: number; to_ms: number | null }[] = []
  photoMeta = new Map<string, { lux: number; light: boolean; day: number }>()
  // 状态
  soilL = 10400; soilR = 10800; rightInfuse = 0; rhBump = 0
  pumpDay = 0; pumpMs = 0; bootAt = 0; planIdx = -1
  dayTempOffset = 0; dayCloud = 1; curDay = -1
  lightOn = false; humans = 0
  waterFired = new Set<string>()
  outage: { from: number; to: number }[] = []
  rebootAt = 0
  started: number

  constructor() {
    const now = Date.now()
    this.t0 = cstDayStart(now) - 10 * DAY + 9 * HOUR + 40 * MIN   // 模拟的 T0 = 10 天前 09:40（北京时间）
    this.started = this.t0 - 2 * HOUR
    const d = (n: number, h: number, m: number) => this.t0 - (9 * HOUR + 40 * MIN) + n * DAY + h * HOUR + m * MIN
    this.outage = [{ from: d(3, 0, 41), to: d(3, 1, 26) }, { from: d(7, 3, 9), to: d(7, 3, 33) }]
    this.rebootAt = d(4, 0, 0)
    this.bootAt = this.t0 - 20 * MIN
    this.ev(this.started, 'server', 'info', 'server.start', 'relay v0.3 启动', { version: '0.3', web_dist: true, admin_configured: true })
    this.ev(this.bootAt, 'esp', 'info', 'esp.boot', '开机 vibe_main-0.2，复位原因 POWERON', { fw: 'vibe_main-0.2', reset_reason: 'POWERON', boot_count: 1, sht31: true, bh1750: true, ads1115: true, camera: true, littlefs: true, cap_run_ms: 30000, cap_day_ms: 60000 })
    this.ev(this.bootAt + 4000, 'esp', 'info', 'esp.wifi_connected', 'WiFi 已连接，rssi -51', { rssi: -51, channel: 6, attempts: 1, connect_ms: 2480 })
    this.ev(this.bootAt + 6000, 'esp', 'info', 'esp.time_synced', 'NTP 对时完成', { source: 'ntp' })
    this.ev(this.t0, 'bot', 'info', 'bot.note', 'T0：播种完成、水箱加满、系统上电，bot 接管', { kind: 'note', summary: 'T0：播种完成、水箱加满、系统上电，bot 接管', observation: '左盘 10,400 右盘 10,800（刚浇透），18.6 °C 71 %', decision: '写入第一版计划', reason: '从现在起由我决定浇水和补光' })
    this.advance(now)
  }

  ev(ts: number, source: Source, level: Level, type: string, summary: string, detail: Record<string, unknown> | null = null) {
    this.events.push({ id: 0, ts_ms: Math.round(ts), source, level, type, summary, detail })
  }

  isOffline(t: number) { return this.outage.some((o) => t >= o.from && t < o.to) }

  currentPlan(): PlanBody | null { return this.planIdx >= 0 ? PLAN_DEFS[this.planIdx].plan : null }

  addCommand(ts: number, source: Source, action: string, params: Record<string, unknown>, reason: string, result: Command['result'], lag = 9000) {
    const id = this.commands.length + 1
    const c: Command = { id, ts_ms: ts, action, params, reason, source, status: 'done', delivered_ts: new Date(ts + lag).toISOString(), ack_ts: new Date(ts + lag + 3200).toISOString(), result }
    this.commands.push(c)
    const label = Object.entries(params).map(([k, v]) => `${k}=${v}`).join(' ')
    this.ev(ts, source, source === 'human' ? 'warn' : 'info', `${source}.command`, `${source === 'human' ? '人类干预' : 'bot'} 下发 #${id} ${action} ${label}`.trim(), { id, action, params, reason })
    this.ev(ts + lag, 'esp', 'info', 'esp.command_delivered', `命令 #${id} ${action} 已送达设备`, { id, action, source, queued_s: Math.round(lag / 1000) })
    this.ev(ts + lag + 3200, 'esp', result?.ok === false ? 'warn' : 'info', 'esp.command_ack', `命令 #${id} ${action} 已执行：${result?.detail ?? ''}`, { id, action, source, ack: result })
    return c
  }

  water(t: number, seconds: number, trigger: 'plan' | 'command', by: string, at?: string) {
    const want = Math.round(seconds * 1000)
    const left = Math.max(0, 60000 - this.pumpMs)
    const ran = Math.min(want, 30000, left)
    this.pumpMs += ran
    const est = Math.round((ran / 1000) * 5 * 10) / 10
    if (ran > 0) {
      this.soilL -= (this.soilL - 9600) * Math.min(0.6, 0.18 + 0.03 * (ran / 1000))
      this.rightInfuse += 1500 * Math.min(2, ran / 8000)
      this.rhBump = 2.5
      this.ev(t + 3500, 'esp', 'info', 'water.run', trigger === 'plan' ? `计划浇水 ${at}：水泵运行 ${ran} ms（估算 ${est} ml）` : `水泵运行 ${ran} ms（估算 ${est} ml）`,
        { ran_ms: ran, requested_ms: want, est_ml: est, flow_calibrated: false, trigger, by, at, pump_today_ms: this.pumpMs })
    }
    if (ran < want) {
      this.ev(t + 3600, 'esp', 'warn', 'esp.pump_cap', `${trigger === 'plan' ? `计划浇水 ${at} ` : ''}固件上限触发：请求 ${want} ms，实际 ${ran} ms`, { requested_ms: want, ran_ms: ran, pump_today_ms: this.pumpMs })
    }
    return { want, ran, est }
  }

  step(t: number) {
    const r = this.rng
    const h = cstHour(t)
    const day = Math.floor((t - (this.t0 - (9 * HOUR + 40 * MIN))) / DAY)
    if (day !== this.curDay) {
      this.curDay = day
      this.dayTempOffset = (r() - 0.5) * 3
      this.dayCloud = 0.35 + r() * 0.9
    }
    // 计划切换
    for (let i = this.planIdx + 1; i < PLAN_DEFS.length; i++) {
      const p = PLAN_DEFS[i]
      const at = this.t0 - (9 * HOUR + 40 * MIN) + p.atDay * DAY + p.atMin * MIN + (p.atDay === 0 ? 9 * HOUR + 40 * MIN : 0)
      if (t >= at) {
        this.planIdx = i
        const v = i + 1
        this.plans.push({ version: v, ts_ms: at, plan: p.plan })
        this.ev(at, 'bot', 'info', 'plan.put', `bot 写入计划 v${v}：${p.plan.reason}`, { version: v, plan: p.plan })
        this.ev(at + 31000, 'esp', 'info', 'plan.applied', `设备开始执行计划 v${v}（灯 ${p.plan.light?.length ?? 0} 段，浇水 ${p.plan.water?.length ?? 0} 次/天）`, { version: v, light_windows: p.plan.light?.length, water_entries: p.plan.water?.length })
        this.ev(at - 40000, 'bot', 'info', 'bot.decision', `改计划 v${v}`, { kind: 'decision', summary: `改计划 v${v}`, observation: `左盘 ${fmt(this.soilL)} 右盘 ${fmt(this.soilR)}，${(17 + this.dayTempOffset).toFixed(1)} °C`, decision: `写入计划 v${v}：灯 ${p.plan.light?.map((w) => w.join('–')).join('、')}；浇水 ${p.plan.water?.map((w) => `${w.at} ${w.seconds != null ? `${w.seconds} 秒` : `${w.ml} ml`}`).join('、')}`, reason: p.plan.reason })
      } else break
    }
    // 重启（第 4 天 0 点切到充电宝时掉电）
    if (this.rebootAt && t >= this.rebootAt && this.bootAt < this.rebootAt) {
      this.bootAt = this.rebootAt + 8000
      this.ev(this.bootAt, 'esp', 'warn', 'esp.boot', '开机 vibe_main-0.2，复位原因 BROWNOUT', { fw: 'vibe_main-0.2', reset_reason: 'BROWNOUT', boot_count: 2, plan_version: this.planIdx + 1 })
      this.ev(this.bootAt + 30000, 'esp', 'warn', 'esp.reboot_detected', `设备重启过：uptime ${Math.round((this.rebootAt - this.t0 + 20 * MIN) / 1000)} s → 22 s`, {})
      this.ev(this.bootAt + 3000, 'esp', 'info', 'esp.wifi_connected', 'WiFi 已连接，rssi -58', { rssi: -58, attempts: 1 })
    }
    // 跨天清零水泵累计
    const ds = cstDayStart(t)
    if (ds !== this.pumpDay) { this.pumpDay = ds; this.pumpMs = 0 }
    // 灯
    const plan = this.currentPlan()
    const m = Math.floor(h * 60)
    const want = !!plan?.light?.some(([a, b]) => m >= hhmm(a) && m < hhmm(b))
    if (want !== this.lightOn) {
      this.lightOn = want
      this.ev(t, 'esp', 'info', 'light.change', `${want ? '开灯' : '关灯'}（plan）`, { on: want, trigger: 'plan', plan_version: this.planIdx + 1 })
      this.ev(t + 20000, 'esp', 'info', 'light.state', want ? '灯带开' : '灯带关', { light_on: want })
    }
    // 计划浇水
    for (const w of plan?.water ?? []) {
      const key = `${ds}-${w.at}-${this.planIdx}`
      if (!this.waterFired.has(key) && m >= hhmm(w.at) && m < hhmm(w.at) + 15) {
        this.waterFired.add(key)
        this.water(t, w.seconds ?? (w.ml ?? 0) / 5, 'plan', 'plan', w.at)
      }
    }
    // 环境
    const temp = 16.6 + this.dayTempOffset + 4.2 * Math.sin((2 * Math.PI * (h - 9)) / 24) + (this.lightOn ? 0.4 : 0) + (r() - 0.5) * 0.3
    const sunPhase = (h - 6.95) / (17.75 - 6.95)
    const sun = sunPhase > 0 && sunPhase < 1 ? Math.sin(Math.PI * sunPhase) ** 1.4 * 900 * this.dayCloud * (0.85 + r() * 0.3) : 0
    const lux = Math.max(0, sun + (this.lightOn ? 41 + r() * 4 : 0) + (r() < 0.5 ? 0 : r()))
    this.rhBump *= 0.985
    const rh = Math.min(96, Math.max(38, 79 - 2.7 * (temp - 16) + this.rhBump + (r() - 0.5) * 1.2))
    // 土壤：向干的方向指数回落，白天和高温更快；右盘靠吸水绳，补水慢、干得也慢
    const evap = 0.00072 * (1 + (temp - 16) / 9) * (sun > 30 ? 1.35 : 0.75) * (1 + day * 0.06)
    this.soilL += (21000 - this.soilL) * evap
    const infuse = Math.min(this.rightInfuse, 60)
    this.rightInfuse -= infuse
    this.soilR += (21000 - this.soilR) * evap * 0.55 - infuse * 1.05
    this.soilR = Math.max(9700, this.soilR)
    // bot 立即浇水：左盘太干时
    if (this.soilL > 17200 && m % 30 === 0 && h > 7 && h < 20) {
      const sec = 6
      const want = sec * 1000
      const ran = Math.min(want, 30000, Math.max(0, 60000 - this.pumpMs))
      this.addCommand(t, 'bot', 'water', { seconds: sec }, `左盘原始值 ${fmt(this.soilL)} 超过"该浇了"参考线`, { ok: ran > 0, requested_ms: want, ran_ms: ran, est_ml: (ran / 1000) * 5, flow_calibrated: false, pump_today_ms: this.pumpMs + ran, detail: ran < want ? 'pump ran, truncated by firmware cap' : 'pump ran' })
      this.water(t + 9000, sec, 'command', 'bot')
      this.ev(t - 20000, 'bot', 'info', 'bot.decision', `左盘偏干，立即抽水 ${sec} 秒`, { kind: 'decision', summary: `左盘偏干，立即抽水 ${sec} 秒`, observation: `左盘 ${fmt(this.soilL)}（30 min 前 ${fmt(this.soilL - 400)}），右盘 ${fmt(this.soilR)}，${temp.toFixed(1)} °C`, decision: `water --seconds ${sec}`, reason: '左盘滴灌干得比右盘快；两盘共用水泵，右盘有溢流不会涝，按左盘需要补水' })
    }
    const offline = this.isOffline(t)
    const inOutage = h < 6
    const rssi = Math.round((inOutage ? -58 : -52) + (r() - 0.5) * 6)
    const row: Record<Field, number> = {
      temp_c: Math.round(temp * 100) / 100, rh_pct: Math.round(rh * 10) / 10, lux: Math.round(lux * 10) / 10,
      soil1_raw: Math.round(this.soilL + (r() - 0.5) * 60), soil2_raw: Math.round(this.soilR + (r() - 0.5) * 60),
      rssi, light_on: this.lightOn ? 1 : 0, pump_today_ms: this.pumpMs, uptime_s: Math.round((t - this.bootAt) / 1000),
      heap: 182000 + Math.round(r() * 9000), plan_version: this.planIdx + 1,
    }
    this.ts.push(t)
    for (const k of FIELDS) this.f[k].push(row[k])
    this.buffered.push(offline)
    // 心跳、请求日志（抽样）、bot 唤醒、照片
    if (!offline && m % 10 === 0) {
      this.ev(t, 'esp', 'debug', 'esp.heartbeat', `遥测 · rssi ${rssi} · uptime ${row.uptime_s} s`, { ...row, light_on: this.lightOn, fw: 'vibe_main-0.2' })
      this.ev(t + 140, 'server', 'debug', 'http.request', `POST /api/telemetry → 200 · ${(1 + r() * 2).toFixed(1)} ms · device`, { method: 'POST', path: '/api/telemetry', status: 200, ms: 1.6, role: 'device' })
      this.ev(t + 5200, 'server', 'debug', 'http.request', `GET /api/command/next → 200 · 0.8 ms · device`, { method: 'GET', path: '/api/command/next', status: 200, ms: 0.8, role: 'device' })
    }
    if (m % 30 === 7) {
      this.ev(t, 'server', 'debug', 'http.request', 'GET /api/state → 200 · 2.1 ms · bot', { method: 'GET', path: '/api/state', status: 200, ms: 2.1, role: 'bot' })
      this.ev(t + 900, 'server', 'debug', 'http.request', 'GET /api/log → 200 · 1.2 ms · bot', { method: 'GET', path: '/api/log', status: 200, ms: 1.2, role: 'bot' })
      if (offline) {
        if (!this.events.some((e) => e.type === 'bot.alert' && Math.abs(e.ts_ms - t) < 40 * MIN)) {
          this.ev(t + 3000, 'bot', 'warn', 'bot.alert', `设备离线：遥测已 ${Math.round((t - this.outage.find((o) => t >= o.from)!.from) / MIN)} 分钟没更新`, { kind: 'alert', summary: '设备离线', observation: 'state.warnings 报设备离线', decision: '不下发命令，告诉 young', reason: '设备会按最后一次计划继续执行；命令会排队，恢复后补执行' })
        }
      } else {
        const obs = `左盘 ${fmt(row.soil1_raw)} 右盘 ${fmt(row.soil2_raw)}，${row.temp_c.toFixed(1)} °C ${row.rh_pct.toFixed(0)} %，${row.lux.toFixed(0)} lux，灯${this.lightOn ? '开' : '关'}`
        this.ev(t + 3000, 'bot', 'info', 'bot.check', `例行检查：${this.soilL > 16000 ? '左盘接近该浇了，等下一次计划浇水' : '一切正常，不操作'}`, { kind: 'check', summary: '例行检查', observation: obs, decision: '不操作', reason: this.soilL > 16000 ? '离下次计划浇水不到 1 小时，夜里不大量浇' : '两盘都在"刚浇透"和"该浇了"之间' })
      }
    }
    if (!offline && m % 30 === 0) {
      const name = new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '_000000Z') + '.jpg'
      this.photos.push({ ts_ms: t, name, bytes: 52000 + Math.round(r() * 18000) })
      this.photoMeta.set(name, { lux, light: this.lightOn, day })
    }
    if (m === 9 * 60 + 15 && !offline) {
      this.addCommand(t, 'bot', 'photo', {}, '每天上午看一次苗', { ok: true, detail: 'photo uploaded' })
    }
    if (m === 0 && !offline) {
      this.ev(t, 'server', 'info', 'server.stats', `数据库 ${(4 + day * 1.7).toFixed(1)} MB · 照片 ${this.photos.length} 张 · 磁盘剩余 31.2 GB`, { db_bytes: (4 + day * 1.7) * 1e6, photos: this.photos.length })
    }
  }

  advance(to: number) {
    let t = this.last ? this.last + STEP : this.t0
    for (; t <= to; t += STEP) this.step(t)
    this.last = t - STEP
    this.finishOffline()
    this.events.sort((a, b) => a.ts_ms - b.ts_ms)
    this.events.forEach((e, i) => (e.id = i + 1))
  }

  finishOffline() {
    if (this.offline.length) return
    for (const o of this.outage) {
      if (o.to > this.last) continue
      this.offline.push({ from_ms: o.from, to_ms: o.to })
      this.ev(o.from, 'server', 'warn', 'telemetry.gap_start', `超过 3 分钟没收到遥测（最后一条 ${new Date(o.from).toISOString()}）`, { last_rx_ms: o.from })
      this.ev(o.from + 20000, 'esp', 'warn', 'esp.wifi_disconnected', 'WiFi 断开（原因码 200）', { reason: 200 })
      this.ev(o.to, 'esp', 'info', 'esp.wifi_connected', `WiFi 已连接，rssi -60，断了 ${Math.round((o.to - o.from) / 1000)} s`, { rssi: -60, down_s: Math.round((o.to - o.from) / 1000) })
      this.ev(o.to + 1000, 'server', 'info', 'telemetry.gap_end', `遥测恢复，断档 ${Math.round((o.to - o.from) / MIN)} min`, { from_ms: o.from, to_ms: o.to, duration_s: Math.round((o.to - o.from) / 1000) })
      const rows = Math.round((o.to - o.from) / 30000)
      this.ev(o.to + 9000, 'esp', 'info', 'esp.backfill', `补传掉线期间缓存的遥测 ${rows} 条`, { rows, from_ms: o.from, to_ms: o.to })
    }
    // 第 5 天 14:20 一次人工干预（演示"人类干预"标记）
    const hT = this.t0 - (9 * HOUR + 40 * MIN) + 5 * DAY + 14 * HOUR + 20 * MIN
    if (hT < this.last && !this.humans) {
      this.humans = 1
      this.ev(hT - 60000, 'human', 'warn', 'human.login', '人工接管开始：控制台已解锁', { idle_timeout_s: 1800 })
      this.addCommand(hT, 'human', 'photo', {}, '人类干预（控制台）：检查相机角度', { ok: true, detail: 'photo uploaded' })
      this.ev(hT + 5 * MIN, 'human', 'info', 'human.logout', '人工接管结束（手动退出）')
      this.ev(hT + 6 * MIN, 'bot', 'info', 'bot.note', '记录：14:20 有一次人工拍照（控制台），不影响种植决策', { kind: 'note', summary: '记录人工操作', observation: '命令来源 human', decision: '只记录', reason: '人类干预要如实计数' })
    }
  }
}

let sim: Sim | null = null
const S = () => (sim ??= new Sim())

function tel(i: number): Telemetry {
  const s = S()
  const o: Telemetry = { ts_ms: s.ts[i], fw: 'vibe_main-0.2', cam_ok: true, plan_exec: true, time_ok: true, light_mode: 'plan', buf_rows: 0 }
  for (const k of FIELDS) (o as Record<string, unknown>)[k] = s.f[k][i]
  o.light_on = s.f.light_on[i] > 0.5
  return o
}

function photoSvg(name: string) {
  const meta = S().photoMeta.get(name) ?? { lux: 100, light: false, day: 0 }
  const b = Math.min(1, 0.16 + Math.log10(1 + meta.lux) / 3.0)
  const bg = `rgb(${Math.round(36 * b + 10)},${Math.round(42 * b + 12)},${Math.round(37 * b + 10)})`
  const stage = meta.day <= 1 ? 0 : meta.day === 2 ? 1 : meta.day <= 4 ? 2 : meta.day <= 7 ? 3 : 4
  const trayColor = `rgba(232,236,229,${0.32 + 0.58 * b})`
  const soilColor = `rgba(74,48,32,${0.65 + 0.3 * b})`
  const cells = [0, 1].map((t) => {
    const tx = t === 0 ? 78 : 426
    const grid = []
    for (let c = 0; c < 2; c++) for (let r = 0; r < 3; r++) {
      const cx = tx + 18 + c * 134
      const cy = 112 + r * 124
      grid.push(`<rect x="${cx}" y="${cy}" width="122" height="112" rx="4" fill="${soilColor}"/>`)
      const isPea = c === 1
      const cnt = isPea ? 4 : 9
      for (let k = 0; k < cnt; k++) {
        const gx = isPea ? (k % 2) * 52 + 34 : (k % 3) * 34 + 26
        const gy = isPea ? Math.floor(k / 2) * 48 + 32 : Math.floor(k / 3) * 32 + 24
        const px = cx + gx + (((k * 17 + r * 11) % 9) - 4)
        const py = cy + gy + (((k * 13 + c * 7) % 9) - 4)
        if (stage === 0) {
          grid.push(`<circle cx="${px}" cy="${py}" r="${isPea ? 7 : 3}" fill="${isPea ? `rgba(198,202,130,${0.4 + 0.55 * b})` : `rgba(128,68,46,${0.45 + 0.5 * b})`}"/>`)
        } else {
          const rad = (isPea ? 6 : 4) + stage * (isPea ? 4.2 : 3.1)
          const stemLen = stage * (isPea ? 7.5 : 5.5)
          grid.push(`<path d="M${px} ${py + 4} Q${px - 2} ${py - stemLen * 0.5} ${px} ${py - stemLen}" stroke="${isPea ? `rgba(130,196,92,${0.45 + 0.5 * b})` : `rgba(232,196,192,${0.45 + 0.5 * b})`}" stroke-width="${isPea ? 3.2 : 2.1}" fill="none" stroke-linecap="round"/>`)
          grid.push(`<ellipse cx="${px - rad * 0.45}" cy="${py - stemLen}" rx="${rad * 0.65}" ry="${rad * 0.48}" fill="rgba(${isPea ? '78,158,60' : '96,178,72'},${0.45 + 0.52 * b})"/>`)
          grid.push(`<ellipse cx="${px + rad * 0.45}" cy="${py - stemLen}" rx="${rad * 0.65}" ry="${rad * 0.48}" fill="rgba(${isPea ? '92,174,70' : '112,192,82'},${0.45 + 0.52 * b})"/>`)
        }
      }
    }
    return `<rect x="${tx}" y="94" width="296" height="402" rx="10" fill="${trayColor}"/>${grid.join('')}`
  }).join('')
  const drip = `<path d="M226 68 C142 68 142 468 226 468 C310 468 310 68 226 68" stroke="rgba(225,240,235,${0.25 + 0.35 * b})" stroke-width="6" fill="none"/>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"><rect width="800" height="600" fill="${bg}"/>
<rect x="44" y="64" width="712" height="464" rx="12" fill="rgba(20,26,23,${0.65 + 0.25 * b})" stroke="rgba(255,255,255,0.08)" stroke-width="2"/>
${cells}${drip}
${meta.light ? '<rect width="800" height="600" fill="rgba(255,214,235,0.05)"/>' : ''}
<text x="24" y="38" font-family="monospace" font-size="16" fill="rgba(230,240,233,0.72)">OV2640 · D${meta.day} · 阶段 ${stage} · ${name.slice(0, 15)}</text>
<text x="776" y="38" text-anchor="end" font-family="sans-serif" font-size="14" fill="rgba(230,240,233,0.45)">MOCK 模拟视图</text></svg>`
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}

function downsample(since: number, until: number, points: number): Series {
  const s = S()
  let lo = 0, hi = s.ts.length
  while (lo < hi) { const mid = (lo + hi) >> 1; if (s.ts[mid] < since) lo = mid + 1; else hi = mid }
  const start = lo
  let end = start
  while (end < s.ts.length && s.ts[end] <= until) end++
  const n = end - start
  const fields: Record<string, (number | null)[]> = Object.fromEntries(FIELDS.map((k) => [k, []]))
  const t: number[] = []
  const bucket = n <= points ? 1 : Math.ceil(n / points)
  for (let i = start; i < end; i += bucket) {
    const j = Math.min(end, i + bucket)
    let tt = 0
    for (let k = i; k < j; k++) tt += s.ts[k]
    t.push(Math.round(tt / (j - i)))
    for (const f of FIELDS) {
      let sum = 0
      for (let k = i; k < j; k++) sum += s.f[f][k]
      fields[f].push(Math.round((sum / (j - i)) * 1000) / 1000)
    }
  }
  return { t, fields, bucket_ms: bucket > 1 ? bucket * STEP : 0 }
}

let liveCmdId = 1000
let session: { until: number } | null = null
const IDLE = 30 * MIN

function refresh() {
  const s = S()
  if (Date.now() - s.last >= STEP) s.advance(Date.now())
  return s
}

const delay = <T,>(v: T, ms = 120) => new Promise<T>((res) => setTimeout(() => res(v), ms))

export const mockApi: Api = {
  mock: true,
  async state(): Promise<PublicState> {
    const s = refresh()
    const i = s.ts.length - 1
    const ds = cstDayStart(Date.now())
    const today = s.events.filter((e) => e.type === 'water.run' && e.ts_ms >= ds)
    const lastPlan = s.plans[s.plans.length - 1]
    return delay({
      server_ms: Date.now(), version: '0.3', relay_started_ms: s.started, t0_ms: s.t0,
      device: { online: true, last_seen_ms: s.ts[i], age_s: Math.round((Date.now() - s.ts[i]) / 1000), stale_after_s: 180, fw: 'vibe_main-0.2' },
      telemetry: tel(i), prev_telemetry: tel(i - 1),
      photo: s.photos[s.photos.length - 1] ?? null,
      plan: lastPlan ? { version: lastPlan.version, ts_ms: lastPlan.ts_ms, plan: lastPlan.plan } : { version: 0, ts_ms: null, plan: null },
      today: { count: today.length, ran_ms: today.reduce((a, e) => a + Number(e.detail?.ran_ms ?? 0), 0), est_ml: Math.round(today.reduce((a, e) => a + Number(e.detail?.est_ml ?? 0), 0) * 10) / 10, day_start_ms: ds },
      caps: { run_ms: 30000, day_ms: 60000, flow_ml_s: 5, flow_calibrated: false, source: 'device', max_ml_per_run: 150, max_ml_per_day: 300 },
      commands: s.commands.slice(-12).reverse(),
      gap: { active: false, since_ms: null },
      human_interventions: s.commands.filter((c) => c.source === 'human').length,
      admin: { configured: true, idle_timeout_s: 1800 },
      unavailable: ['tank_level', 'powerbank_soc'],
    })
  },
  async telemetry(since, until, points) { refresh(); return delay(downsample(since, until, points), 80) },
  async photos() { return delay(refresh().photos.slice()) },
  photoUrl: (name) => photoSvg(name),
  async plans() { return delay(refresh().plans.slice().reverse()) },
  async command(id) {
    const c = S().commands.find((x) => x.id === id)
    if (!c) throw new ApiError(404, { error: 'not found' })
    return delay({ ...c }, 60)
  },
  async events(q: EventsQuery) {
    const s = refresh()
    const text = q.q?.toLowerCase()
    const match = (e: EventRow) =>
      (!q.source?.length || q.source.includes(e.source)) && (!q.level?.length || q.level.includes(e.level)) &&
      (!q.type || e.type.startsWith(q.type)) && (q.since == null || e.ts_ms >= q.since) && (q.until == null || e.ts_ms <= q.until) &&
      (!text || e.summary.toLowerCase().includes(text) || e.type.includes(text) || JSON.stringify(e.detail ?? '').toLowerCase().includes(text))
    const limit = q.limit ?? 200
    let out: EventRow[]
    if (q.after_id != null) out = s.events.filter((e) => e.id > q.after_id! && match(e)).slice(0, limit)
    else {
      out = []
      for (let i = s.events.length - 1; i >= 0 && out.length < limit; i--) {
        const e = s.events[i]
        if ((q.before_id == null || e.id < q.before_id) && match(e)) out.push(e)
      }
    }
    return delay({ events: out, latest_id: s.events.length }, 90)
  },
  async timeline(): Promise<Timeline> {
    const s = refresh()
    const types = new Set(['water.run', 'light.state', 'plan.put', 'human.command', 'human.login', 'bot.decision', 'bot.alert', 'esp.reboot_detected', 'esp.boot', 'esp.pump_cap', 'server.start'])
    const markers: Marker[] = s.events.filter((e) => types.has(e.type)).map((e) => ({
      id: e.id, ts_ms: e.ts_ms, type: e.type, label: e.summary,
      ran_ms: e.detail?.ran_ms as number | undefined, est_ml: e.detail?.est_ml as number | undefined,
      by: (e.detail?.by ?? e.detail?.trigger) as string | undefined, on: e.detail?.light_on as boolean | undefined,
    }))
    return delay({ t0_ms: s.t0, now_ms: Date.now(), markers, offline: s.offline })
  },
  async session() {
    const active = !!session && session.until > Date.now()
    return delay({ active, configured: true, expires_in_s: active ? Math.round((session!.until - Date.now()) / 1000) : 0, idle_timeout_s: 1800 }, 50)
  },
  async login(password) {
    await delay(null, 450)
    if (password !== MOCK_PASSWORD) throw new ApiError(401, { error: 'bad_password' })
    session = { until: Date.now() + IDLE }
    S().ev(Date.now(), 'human', 'warn', 'human.login', '人工接管开始：控制台已解锁（模拟）', {})
    S().advance(Date.now())
    return { ok: true, expires_in_s: IDLE / 1000 }
  },
  async logout() {
    session = null
    S().ev(Date.now(), 'human', 'info', 'human.logout', '人工接管结束（手动退出）')
    S().advance(Date.now())
  },
  async adminCommand(cmd: AdminCommand) {
    if (!session || session.until < Date.now()) throw new ApiError(401, { error: 'locked', message: '控制台未解锁或会话已过期' })
    if (cmd.action === 'water' && cmd.seconds > 30) throw new ApiError(400, { error: 'over_cap', max_seconds: 30, message: '超过固件单次上限 30 秒' })
    session.until = Date.now() + IDLE
    const s = S()
    const id = ++liveCmdId
    const { action, reason, ...params } = cmd as AdminCommand & Record<string, unknown>
    const c: Command = { id, ts_ms: Date.now(), action, params, reason: `人类干预（控制台）${reason ? '：' + reason : ''}`, source: 'human', status: 'pending', result: null }
    s.commands.push(c)
    s.ev(Date.now(), 'human', 'warn', 'human.command', `人类干预 下发 #${id} ${action}`, { id, action, params })
    s.advance(Date.now())
    setTimeout(() => { c.status = 'delivered'; c.delivered_ts = new Date().toISOString(); s.ev(Date.now(), 'esp', 'info', 'esp.command_delivered', `命令 #${id} ${action} 已送达设备`, { id }); s.advance(Date.now()) }, 2500)
    setTimeout(() => {
      c.status = 'done'
      c.ack_ts = new Date().toISOString()
      if (cmd.action === 'water') {
        const r = s.water(Date.now() - 3500, cmd.seconds, 'command', 'human')
        c.result = { ok: r.ran > 0, requested_ms: r.want, ran_ms: r.ran, est_ml: r.est, flow_calibrated: false, detail: r.ran < r.want ? 'pump ran, truncated by firmware cap' : 'pump ran' }
      } else if (cmd.action === 'light') {
        c.result = { ok: true, detail: `light ${cmd.on ? 'on' : 'off'} for ${cmd.minutes} min, then back to plan` }
      } else {
        const name = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '_000000Z') + '.jpg'
        s.photos.push({ ts_ms: Date.now(), name, bytes: 61000 })
        c.result = { ok: true, detail: 'photo uploaded', photo: `/api/photos/${name}` }
      }
      s.ev(Date.now(), 'esp', 'info', 'esp.command_ack', `命令 #${id} ${action} 已执行：${c.result.detail}`, { id, ack: c.result })
      s.advance(Date.now())
    }, 6000)
    return { ok: true, id, expires_in_s: IDLE / 1000 }
  },
}
