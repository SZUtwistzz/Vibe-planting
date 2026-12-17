// relay 公开只读接口 + 管理接口的返回类型。字段名与 relay/relay.py 和固件 vibe_main 一致，不要自己发明。

export type Source = 'server' | 'bot' | 'esp' | 'human'
export type Level = 'debug' | 'info' | 'warn' | 'error'

export interface Telemetry {
  ts_ms: number
  fw?: string
  uptime_s?: number
  rssi?: number
  heap?: number
  cam_ok?: boolean
  soil1_raw?: number
  soil2_raw?: number
  temp_c?: number
  rh_pct?: number
  lux?: number
  light_on?: boolean
  light_mode?: 'plan' | 'override' | 'off'
  pump_today_ms?: number
  plan_version?: number
  plan_exec?: boolean
  time_ok?: boolean
  buf_rows?: number
  buffered?: boolean
  [k: string]: unknown
}

export interface PlanBody {
  schema?: number
  light?: [string, string][]
  /** 每条浇水：seconds（ADR-0007，推荐）或 ml（按未标定流量换算） */
  water?: { at: string; seconds?: number; ml?: number }[]
  reason?: string
  [k: string]: unknown
}

export interface Command {
  id: number
  ts_ms: number
  action: 'water' | 'light' | 'photo' | string
  params: Record<string, unknown>
  reason?: string
  source: Source
  status: 'pending' | 'delivered' | 'done' | 'failed'
  delivered_ts?: string | null
  ack_ts?: string | null
  result?: { ok?: boolean; detail?: string; ran_ms?: number; requested_ms?: number; est_ml?: number; photo?: string; [k: string]: unknown } | null
}

export interface Caps {
  run_ms: number
  day_ms: number
  flow_ml_s: number
  flow_calibrated: boolean
  source: 'device' | 'default'
  max_ml_per_run: number
  max_ml_per_day: number
}

export interface PublicState {
  server_ms: number
  version: string
  relay_started_ms: number
  t0_ms: number | null
  device: { online: boolean; last_seen_ms: number | null; age_s: number | null; stale_after_s: number; fw?: string | null }
  telemetry: Telemetry | null
  prev_telemetry: Telemetry | null
  photo: Photo | null
  plan: { version: number; ts_ms: number | null; plan: PlanBody | null }
  today: { count: number; ran_ms: number; est_ml: number; day_start_ms: number }
  caps: Caps
  commands: Command[]
  gap: { active: boolean; since_ms: number | null }
  human_interventions: number
  admin: { configured: boolean; idle_timeout_s: number }
  unavailable: string[]
}

export interface Series {
  t: number[]
  fields: Record<string, (number | null)[]>
  bucket_ms: number
  raw_rows?: number
}

export interface Photo { ts_ms: number; name: string; bytes: number }

export interface EventRow {
  id: number
  ts_ms: number
  source: Source
  level: Level
  type: string
  summary: string
  detail: Record<string, unknown> | null
}

export interface EventsQuery {
  source?: Source[]
  level?: Level[]
  type?: string
  q?: string
  since?: number
  until?: number
  after_id?: number
  before_id?: number
  limit?: number
}

export interface Marker {
  id: number
  ts_ms: number
  type: string
  label: string
  ran_ms?: number
  est_ml?: number
  by?: string
  on?: boolean
}

export interface Timeline {
  t0_ms: number | null
  now_ms: number
  markers: Marker[]
  offline: { from_ms: number; to_ms: number | null }[]
}

export interface PlanRow { version: number; ts_ms: number | null; plan: PlanBody }

export interface Session { active: boolean; configured: boolean; expires_in_s: number; idle_timeout_s: number }

export type AdminCommand =
  | { action: 'water'; seconds: number; reason?: string }
  | { action: 'light'; on: boolean; minutes: number; reason?: string }
  | { action: 'photo'; reason?: string }

export class ApiError extends Error {
  status: number
  body: Record<string, unknown>
  constructor(status: number, body: Record<string, unknown>) {
    super(String(body?.message ?? body?.error ?? `HTTP ${status}`))
    this.status = status
    this.body = body
  }
}

export interface Api {
  mock: boolean
  state(): Promise<PublicState>
  telemetry(since: number, until: number, points: number): Promise<Series>
  photos(): Promise<Photo[]>
  photoUrl(name: string): string
  plans(): Promise<PlanRow[]>
  command(id: number): Promise<Command>
  events(q: EventsQuery): Promise<{ events: EventRow[]; latest_id: number }>
  timeline(): Promise<Timeline>
  session(): Promise<Session>
  login(password: string): Promise<{ ok: boolean; expires_in_s: number }>
  logout(): Promise<void>
  adminCommand(cmd: AdminCommand): Promise<{ ok: boolean; id: number; expires_in_s: number }>
}
