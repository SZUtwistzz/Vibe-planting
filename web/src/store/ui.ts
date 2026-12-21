import { create } from 'zustand'
import type { PresetId } from '../config/rig'

export type PartId =
  | 'shelf' | 'trayL' | 'trayR' | 'tank' | 'pump' | 'valve' | 'tee' | 'dripL' | 'feedR'
  | 'light' | 'ebox' | 'camera' | 'sht31' | 'bh1750' | 'soilL' | 'soilR' | 'powerbank'

export type MobileTab = 'twin' | 'data' | 'logs' | 'control'
export type StageFocus = 'split' | 'twin' | 'camera'
export type GrowthStage = 0 | 1 | 2 | 3 | 4

export interface GrowthStageMeta {
  stage: GrowthStage
  short: string
  label: string
  desc: string
  dayHint: string
}

export const GROWTH_STAGES: GrowthStageMeta[] = [
  { stage: 0, short: '未发芽', label: '0 · 播种未发芽', desc: '萝卜与豌豆种子静置湿润椰糠表层，尚未露白', dayHint: 'D0–D1' },
  { stage: 1, short: '破土', label: '1 · 破土露白', desc: '种皮裂开，弯曲胚轴与嫩芽顶出椰糠（约 0.8–1.5 cm）', dayHint: 'D2' },
  { stage: 2, short: '幼苗', label: '2 · 展叶幼苗', desc: '萝卜心形子叶展开、豌豆初生复叶挺立（约 2–3.5 cm）', dayHint: 'D3–D4' },
  { stage: 3, short: '旺长', label: '3 · 旺盛生长', desc: '真叶萌出、豌豆抽出卷须，进入快速拔高期（约 4–6 cm）', dayHint: 'D5–D7' },
  { stage: 4, short: '成苗', label: '4 · 达标成苗', desc: '株高超过 5 cm 目标，双盘冠层饱满茂密', dayHint: 'D8–D10' },
]

export function stageForDay(day: number): GrowthStage {
  if (day <= 1) return 0
  if (day === 2) return 1
  if (day <= 4) return 2
  if (day <= 7) return 3
  return 4
}

interface UiState {
  /** null = 实时；否则是时间轴回放到的时刻（ms） */
  playhead: number | null
  playing: boolean
  speed: number               // 回放倍速：每秒前进多少毫秒的真实时间
  preset: PresetId
  presetNonce: number
  hovered: PartId | null
  selected: PartId | null
  photoOpen: string | null    // 打开的照片名（'latest' 表示最新）
  mobileTab: MobileTab
  /** 中间主舞台布局：并排（3D + 实拍）、仅看 3D、仅看实拍 */
  stageFocus: StageFocus
  /** 3D 植物生长档位覆盖：null = 按时间轴天数自动联动；0–4 = 手动校准/演示 */
  growthStage: GrowthStage | null
  /** 水流动画：开始时刻（performance.now）和持续时间 */
  flow: { start: number; ms: number; id: number } | null
  logFocusTs: number | null
  setPlayhead: (t: number | null) => void
  setPlaying: (p: boolean) => void
  setSpeed: (s: number) => void
  setPreset: (p: PresetId) => void
  hover: (p: PartId | null) => void
  select: (p: PartId | null) => void
  openPhoto: (name: string | null) => void
  setMobileTab: (t: MobileTab) => void
  setStageFocus: (f: StageFocus) => void
  setGrowthStage: (g: GrowthStage | null) => void
  triggerFlow: (ranMs: number, id: number) => void
  focusLog: (ts: number | null) => void
}

export const useUi = create<UiState>((set) => ({
  playhead: null,
  playing: false,
  speed: 3600_000,
  preset: 'overview',
  presetNonce: 0,
  hovered: null,
  selected: null,
  photoOpen: null,
  mobileTab: 'twin',
  stageFocus: 'split',
  growthStage: null,
  flow: null,
  logFocusTs: null,
  setPlayhead: (t) => set(t == null ? { playhead: null, playing: false } : { playhead: t }),
  setPlaying: (playing) => set({ playing }),
  setSpeed: (speed) => set({ speed }),
  setPreset: (preset) => set((s) => ({ preset, presetNonce: s.presetNonce + 1, selected: null })),
  hover: (hovered) => set({ hovered }),
  select: (selected) => set({ selected }),
  openPhoto: (photoOpen) => set({ photoOpen }),
  setMobileTab: (mobileTab) => set({ mobileTab }),
  setStageFocus: (stageFocus) => set({ stageFocus }),
  setGrowthStage: (growthStage) => set({ growthStage }),
  // 水流动画 = 泵运行时长 + 水走到两盘的约 2.5 s，最短 4.5 s 让人看得清（单次最长 30 s，ADR-0007）
  triggerFlow: (ranMs, id) => set({ flow: { start: performance.now(), ms: Math.max(4500, ranMs + 2500), id } }),
  focusLog: (logFocusTs) => set({ logFocusTs }),
}))

/** 只要有动画在跑就返回 true（R3F 按需渲染用） */
export const flowActive = (f: UiState['flow']) => !!f && performance.now() - f.start < f.ms + 800
