import type { PublicState } from '../api/types'
import { soilPct, SOIL_CAL } from '../config/site'
import type { PartId } from '../store/ui'
import type { Snapshot } from './data'
import { fmtNum } from './format'

export interface PartInfo {
  zh: string
  en: string
  desc: string
  /** 悬停标签里的一行实时读数 */
  readout: (s: Snapshot, st?: PublicState) => string
  /** 详情面板里的键值 */
  details: (s: Snapshot, st?: PublicState) => [string, string][]
}

const n = (v: unknown, d = 0, u = '') => (typeof v === 'number' ? `${fmtNum(v, d)}${u}` : '—')
const soil = (raw: unknown, side: 'left' | 'right') => {
  const p = soilPct(raw as number, side)
  return `${n(raw)}${p == null ? '' : ` · ${SOIL_CAL[side].calibrated ? '' : '≈'}${p.toFixed(0)}%`}`
}

export const PARTS: Record<PartId, PartInfo> = {
  shelf: { zh: '三层置物架', en: 'SHELF', desc: '450 × 300 × 815 mm，北墙角，西侧靠墙。水走左后立杆，电走右后立杆。', readout: () => '450 × 300 × 815 mm', details: () => [['尺寸', '450 × 300 × 815 mm'], ['层高', '下 60 / 中 400 / 上 780 mm']] },
  trayL: { zh: '左盘 · 混种', en: 'TRAY L', desc: '西列萝卜、东列豌豆（相机画面里左列萝卜、右列豌豆）。方案一：上方 U 形打孔管滴灌，多余的水经回水管流回水箱。', readout: (s) => `土壤 ${soil(s.tel.soil1_raw, 'left')}`, details: (s) => [['土壤原始值', n(s.tel.soil1_raw)], ['换算湿度', soil(s.tel.soil1_raw, 'left').split(' · ')[1] ?? '—'], ['标定', SOIL_CAL.left.calibrated ? '已标定' : '未标定（仅参考）'], ['种法', '萝卜一列 · 豌豆一列'], ['浇法', '上方滴灌 + 回水'], ['植株', '3D 苗为示意，长势以相机照片为准']] },
  trayR: { zh: '右盘 · 混种', en: 'TRAY R', desc: '西列萝卜、东列豌豆（相机画面里左列萝卜、右列豌豆）。方案二：水放进白色底盘，1 cm 溢流口回水箱，苗格靠吸水绳从下往上吸水。', readout: (s) => `土壤 ${soil(s.tel.soil2_raw, 'right')}`, details: (s) => [['土壤原始值', n(s.tel.soil2_raw)], ['换算湿度', soil(s.tel.soil2_raw, 'right').split(' · ')[1] ?? '—'], ['标定', SOIL_CAL.right.calibrated ? '已标定' : '未标定（仅参考）'], ['种法', '萝卜一列 · 豌豆一列'], ['浇法', '底部浸灌 + 1 cm 溢流'], ['植株', '3D 苗为示意，长势以相机照片为准']] },
  tank: { zh: '水箱 · 饮料瓶', en: 'TANK', desc: '下层左后，液面低于盘底防虹吸。人类在 T0 后唯一允许的操作就是给它加水。', readout: () => '液位 · 未接入', details: () => [['液位', '未接入（没有液位传感器）'], ['容量', '约 4–5 L'], ['人类允许', '只允许加水']] },
  pump: { zh: 'USB 水泵', en: 'PUMP', desc: '瓶底潜水泵，经单向阀和 T 三通同时供两盘，两盘不能分开浇。', readout: (s, st) => `今日 ${n(((s.tel.pump_today_ms as number) ?? 0) / 1000, 1)} / ${n((st?.caps.day_ms ?? 60000) / 1000)} s`, details: (s, st) => [['今日累计运行', n(((s.tel.pump_today_ms as number) ?? 0) / 1000, 1, ' s')], ['今日浇水', st && s.live ? `${st.today.count} 次 · ≈${st.today.est_ml} ml` : '—'], ['固件单次上限', st ? `${st.caps.run_ms / 1000} s ≈ ${st.caps.max_ml_per_run} ml` : '—'], ['固件每日上限', st ? `${st.caps.day_ms / 1000} s ≈ ${st.caps.max_ml_per_day} ml` : '—'], ['流量', st ? `${st.caps.flow_ml_s} ml/s（${st.caps.flow_calibrated ? '已实测' : '假设，未实测'}）` : '—'], ['上限来源', st?.caps.source === 'device' ? '设备上报（config.h）' : '兜底值，未经设备确认'], ['最大扬程', '约 120 cm（facts #14）']] },
  valve: { zh: '单向阀', en: 'CHECK VALVE', desc: '泵出水口后约 10 cm，箭头朝三通。停泵后留住立管里的水，下次开泵几乎马上出水。', readout: () => '箭头朝三通', details: () => [['位置', '主管，泵后约 10 cm'], ['作用', '停泵保水、防倒流']] },
  tee: { zh: 'T 三通', en: 'TEE', desc: '中层后沿，把主管分成左右两路。', readout: () => '主管 → 左 / 右', details: () => [['左路', 'U 形打孔管滴灌'], ['右路', '可调滴头② → 白色底盘']] },
  dripL: { zh: '打孔管 · 滴灌', en: 'DRIP PIPE', desc: '黑色 PE 管扎 6 个小孔，走在左盘 6 格正上方；末端经可调滴头①回水。', readout: () => '6 孔 · 回水节流', details: () => [['材料', '黑色 PE 管'], ['回水', '可调滴头① 节流后回水箱']] },
  feedR: { zh: '底部给水 · 溢流', en: 'BOTTOM FEED', desc: '可调滴头②限流放水进白色底盘，水位到 1 cm 从溢流口流回水箱。', readout: () => '溢流口 10 mm', details: () => [['溢流高度', '约 10 mm（低于苗格底）'], ['吸水', '吸水绳（涤纶/尼龙）']] },
  light: { zh: '植物灯带 ×2', en: 'GROW LIGHT', desc: '5 V USB 灯带，经板载继电器开关（只能开/关，不能调光）。离土面约 18 cm。', readout: (s) => `${s.tel.light_on ? '开' : '关'} · ${n(s.tel.lux, 0, ' lx')}`, details: (s) => [['状态', s.tel.light_on == null ? '—' : s.tel.light_on ? '开' : '关'], ['模式', s.tel.light_mode === 'override' ? '临时命令覆盖' : s.tel.plan_exec ? '按计划' : '未执行计划'], ['光照读数', n(s.tel.lux, 1, ' lx')], ['驱动', '板载 5 V 继电器（ADR-0003）']] },
  ebox: { zh: 'F22 电子盒', en: 'ESP32-S3', desc: 'ESP32-S3 + 继电器 + MOS，所有线从盒底 PG7 进出。', readout: (s) => `${s.online ? '在线' : '离线'} · ${n(s.tel.rssi, 0, ' dBm')}`, details: (s) => [['固件', String(s.tel.fw ?? '—')], ['在线', s.online ? '是' : '否'], ['WiFi', n(s.tel.rssi, 0, ' dBm')], ['开机时长', n(((s.tel.uptime_s as number) ?? 0) / 3600, 1, ' h')], ['空闲内存', n(((s.tel.heap as number) ?? 0) / 1024, 0, ' KB')], ['掉线缓存', n(s.tel.buf_rows, 0, ' 条')]] },
  camera: { zh: 'OV2640 相机', en: 'CAMERA', desc: '上层板底俯拍两盘，每 5 分钟拍一张给 bot 看。点击查看照片。', readout: (s) => (s.photo ? '点击查看最新照片' : '还没有照片'), details: (s) => [['视场角', '120°'], ['相机状态', s.tel.cam_ok === false ? '异常' : s.tel.cam_ok ? '正常' : '—'], ['最近照片', s.photo ? new Date(s.photo.ts_ms).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—']] },
  sht31: { zh: 'SHT31 温湿度', en: 'SHT31', desc: '右后立杆外侧、盘面上方约 20 cm，倒扣白杯遮光。', readout: (s) => `${n(s.tel.temp_c, 1, ' °C')} · ${n(s.tel.rh_pct, 0, ' %')}`, details: (s) => [['气温', n(s.tel.temp_c, 2, ' °C')], ['空气湿度', n(s.tel.rh_pct, 1, ' %')]] },
  bh1750: { zh: 'BH1750 光照', en: 'BH1750', desc: '两盘中间竹签顶端，面朝上，高出土面约 10 cm，同时看灯和天光。', readout: (s) => n(s.tel.lux, 1, ' lx'), details: (s) => [['光照', n(s.tel.lux, 1, ' lx')], ['朝向', '朝上']] },
  soilL: { zh: '土壤探头 1', en: 'SOIL 1', desc: '左盘豌豆列中间那格，经 ADS1115 A0 采集。', readout: (s) => soil(s.tel.soil1_raw, 'left'), details: (s) => [['原始值', n(s.tel.soil1_raw)], ['通道', 'ADS1115 A0']] },
  soilR: { zh: '土壤探头 2', en: 'SOIL 2', desc: '右盘豌豆列中间那格，经 ADS1115 A1 采集。', readout: (s) => soil(s.tel.soil2_raw, 'right'), details: (s) => [['原始值', n(s.tel.soil2_raw)], ['通道', 'ADS1115 A1']] },
  powerbank: { zh: '充电宝', en: 'POWER BANK', desc: '0:00–6:00 断市电时供电，边充边放。', readout: () => '电量 · 未接入', details: () => [['电量', '未接入'], ['作用', '断电时段供电']] },
}
