import { create } from 'zustand'
import type { PresetId } from '../config/rig'

export type PartId =
  | 'shelf' | 'trayL' | 'trayR' | 'tank' | 'pump' | 'valve' | 'tee' | 'dripL' | 'feedR'
  | 'light' | 'ebox' | 'camera' | 'sht31' | 'bh1750' | 'soilL' | 'soilR' | 'powerbank'

export type MobileTab = 'twin' | 'data' | 'logs' | 'control'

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
  booted: boolean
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
  setBooted: () => void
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
  booted: false,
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
  setBooted: () => set({ booted: true }),
  // 水流动画 = 泵运行时长 + 水走到两盘的约 2.5 s，最短 4.5 s 让人看得清（单次最长 30 s，ADR-0007）
  triggerFlow: (ranMs, id) => set({ flow: { start: performance.now(), ms: Math.max(4500, ranMs + 2500), id } }),
  focusLog: (logFocusTs) => set({ logFocusTs }),
}))

/** 只要有动画在跑就返回 true（R3F 按需渲染用） */
export const flowActive = (f: UiState['flow']) => !!f && performance.now() - f.start < f.ms + 800
