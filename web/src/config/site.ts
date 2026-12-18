// 站点配置：时间、断电时段、土壤标定、轮询频率。改这里不用动组件。

export const SITE = {
  /** T0：播种 + 加满水 + 上电。relay 的 RELAY_T0 优先，这里是兜底 */
  t0: '2026-12-17T00:00:00+08:00',
  timeZone: 'Asia/Shanghai',
  /** 宿舍每天断市电的时段（北京时间，时），这段时间靠充电宝和手机热点 */
  outage: { startHour: 0, endHour: 6 },
}

/**
 * 土壤湿度换算：电容探头经 ADS1115（GAIN_ONE，16 bit）的原始值，越大越干。
 * calibrated=false 时百分比只作参考，界面上会标"未标定"。
 * 标定方法见 docs/verified-facts/facts.md 待测清单：探头在空气中 = dry，泡在水里 = wet。
 */
export const SOIL_CAL = {
  // 12-17 T0 前粗测：探头悬空 = dry，椰糠浇透 = wet。只测了一次，仍按估算处理
  left: { dry: 21200, wet: 7600, calibrated: false },
  right: { dry: 21400, wet: 8500, calibrated: false },
}

export function soilPct(raw: number | null | undefined, side: 'left' | 'right'): number | null {
  if (raw == null || !Number.isFinite(raw)) return null
  const c = SOIL_CAL[side]
  const p = ((c.dry - raw) / (c.dry - c.wet)) * 100
  return Math.max(0, Math.min(100, p))
}

/** 轮询间隔（ms）。页面在后台时统一放慢到 hidden */
export const POLL = {
  state: 2000,
  telemetry: 10000,
  events: 3000,
  timeline: 15000,
  photos: 60000,
  hidden: 30000,
}
