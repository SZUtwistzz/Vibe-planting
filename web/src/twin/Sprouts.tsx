// 精细植物形态建模：5 个物理生长档位（0 未发芽种子 → 1 破土露白 → 2 展叶幼苗 → 3 旺盛生长 → 4 达标成苗）
// 区分萝卜苗（红褐小籽 / 弯曲粉白胚轴 / 双裂心形子叶 / 真叶芽）与豌豆苗（浸泡淡黄绿圆豆 / 粗绿弯茎 / 卵形复叶 / 螺旋卷须）。
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useThree } from '@react-three/fiber'
import type { GrowthStage } from '../store/ui'
import type { Mats } from './materials'

/** 弯曲的有机嫩茎（单位高度 y ∈ [0, 1]，自然微弧，而非笔直硬棍） */
function createCurvedStemGeo() {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0.035, 0.34, 0.015),
    new THREE.Vector3(-0.025, 0.72, -0.01),
    new THREE.Vector3(0.01, 1.0, 0.02),
  ])
  return new THREE.TubeGeometry(curve, 10, 1, 7, false)
}

/** 破土期弯曲胚轴钩（J 形拱起，用于阶段 1 破土露白） */
function createHookGeo() {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0.04, 0.58, 0),
    new THREE.Vector3(0.18, 0.96, 0.02),
    new THREE.Vector3(0.32, 0.80, 0.04),
  ])
  return new THREE.TubeGeometry(curve, 12, 1, 7, false)
}

/** 萝卜苗心形双裂子叶（带叶缘凹口与微翘杯状弧度） */
function createRadishLeafGeo() {
  const s = new THREE.Shape()
  s.moveTo(0, 0)
  s.bezierCurveTo(0.28, 0.08, 0.72, 0.42, 0.62, 0.84)
  s.bezierCurveTo(0.54, 1.08, 0.22, 1.06, 0.0, 0.84)
  s.bezierCurveTo(-0.22, 1.06, -0.54, 1.08, -0.62, 0.84)
  s.bezierCurveTo(-0.72, 0.42, -0.28, 0.08, 0, 0)
  const g = new THREE.ShapeGeometry(s, 8)
  // 旋转到水平面，并给叶面增加自然的微翘与中脉 V 折
  g.rotateX(-Math.PI / 2)
  const pos = g.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const z = -pos.getZ(i) // 沿 +z 伸展，先还原叶长坐标
    const cup = Math.abs(x) * 0.16 + Math.sin(Math.min(1, Math.max(0, z)) * Math.PI) * 0.10
    pos.setY(i, cup)
  }
  g.computeVertexNormals()
  return g
}

/** 豌豆苗卵形微杯复叶 */
function createPeaLeafGeo() {
  const s = new THREE.Shape()
  s.moveTo(0, 0)
  s.bezierCurveTo(0.34, 0.18, 0.46, 0.62, 0.24, 0.96)
  s.bezierCurveTo(0.12, 1.08, -0.12, 1.08, -0.24, 0.96)
  s.bezierCurveTo(-0.46, 0.62, -0.34, 0.18, 0, 0)
  const g = new THREE.ShapeGeometry(s, 8)
  g.rotateX(-Math.PI / 2)
  const pos = g.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const z = -pos.getZ(i)
    const fold = Math.abs(x) * 0.22 + Math.sin(Math.min(1, Math.max(0, z)) * Math.PI) * 0.08
    pos.setY(i, fold)
  }
  g.computeVertexNormals()
  return g
}

/** 豌豆顶梢螺旋卷须（阶段 3 / 4） */
function createTendrilGeo() {
  const pts: THREE.Vector3[] = []
  const steps = 22
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const angle = t * Math.PI * 4.2
    const r = 0.08 + t * 0.28
    pts.push(new THREE.Vector3(Math.cos(angle) * r, t * 1.15, Math.sin(angle) * r))
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 22, 0.032, 5, false)
}

interface PlantSite {
  x: number
  z: number
  rotY: number
  leanX: number
  leanZ: number
  hFactor: number
  germinateOrder: number // 0..1 决定发芽早晚（模拟 75–92% 真实发芽率）
}

function generateSites(kind: 'pea' | 'radish', col: number, seed: number, cellW: number, cellD: number, cols: number, rows: number): PlantSite[] {
  let s = seed
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647)
  // 萝卜每格约 9 颗、豌豆每格 4 颗（与 bot/system_prompt.md 实测种法一致）
  const per = kind === 'radish' ? 9 : 4
  const out: PlantSite[] = []
  for (let r = 0; r < rows; r++) {
    const cx = (col - (cols - 1) / 2) * cellW
    const cz = (r - (rows - 1) / 2) * cellD
    for (let i = 0; i < per; i++) {
      // 格内采用网格抖动分布，避免种子/茎互相穿模
      const grid = kind === 'radish' ? 3 : 2
      const gx = (i % grid) - (grid - 1) / 2
      const gz = Math.floor(i / grid) - (grid - 1) / 2
      const jitterX = (rnd() - 0.5) * (cellW / grid) * 0.62
      const jitterZ = (rnd() - 0.5) * (cellD / grid) * 0.62
      out.push({
        x: cx + gx * (cellW * 0.26) + jitterX,
        z: cz + gz * (cellD * 0.26) + jitterZ,
        rotY: rnd() * Math.PI * 2,
        leanX: (rnd() - 0.5) * 0.24,
        leanZ: (rnd() - 0.5) * 0.24,
        hFactor: 0.78 + rnd() * 0.42,
        germinateOrder: rnd(),
      })
    }
  }
  return out
}

const ZERO_MAT = new THREE.Matrix4().makeScale(0, 0, 0)

let sharedGeos: {
  stem: THREE.BufferGeometry
  hook: THREE.BufferGeometry
  radishLeaf: THREE.BufferGeometry
  peaLeaf: THREE.BufferGeometry
  tendril: THREE.BufferGeometry
  seed: THREE.BufferGeometry
} | null = null

function getGeos() {
  if (!sharedGeos) {
    sharedGeos = {
      stem: createCurvedStemGeo(),
      hook: createHookGeo(),
      radishLeaf: createRadishLeafGeo(),
      peaLeaf: createPeaLeafGeo(),
      tendril: createTendrilGeo(),
      seed: new THREE.IcosahedronGeometry(1, 1),
    }
  }
  return sharedGeos
}

export function BotanicalSprouts({
  kind, col, seed, cellW, cellD, cols, rows, y, stage, m,
}: {
  kind: 'pea' | 'radish'
  col: number
  seed: number
  cellW: number
  cellD: number
  cols: number
  rows: number
  y: number
  stage: GrowthStage
  m: Mats
}) {
  const invalidate = useThree((s) => s.invalidate)
  const geos = useMemo(getGeos, [])
  const sites = useMemo(() => generateSites(kind, col, seed, cellW, cellD, cols, rows), [kind, col, seed, cellW, cellD, cols, rows])

  const n = sites.length
  const maxLeaves = n * (kind === 'pea' ? 6 : 4)
  const seedRef = useRef<THREE.InstancedMesh>(null)
  const hookRef = useRef<THREE.InstancedMesh>(null)
  const stemRef = useRef<THREE.InstancedMesh>(null)
  const leafRef = useRef<THREE.InstancedMesh>(null)
  const extraRef = useRef<THREE.InstancedMesh>(null) // 豌豆卷须 或 萝卜真叶芽

  useLayoutEffect(() => {
    const o = new THREE.Object3D()
    const seedMesh = seedRef.current!
    const hookMesh = hookRef.current!
    const stemMesh = stemRef.current!
    const leafMesh = leafRef.current!
    const extraMesh = extraRef.current!

    // 各档位发芽率：0=0%, 1=68%, 2=86%, 3=92%, 4=94%
    const germRate = [0, 0.68, 0.86, 0.92, 0.94][stage]
    let leafIdx = 0
    let extraIdx = 0

    for (let i = 0; i < n; i++) {
      const p = sites[i]
      const sprouted = stage > 0 && p.germinateOrder < germRate

      // 1. 种子层：阶段 0 全部清晰露出；阶段 1 膨胀裂开；阶段 2–4 仅保留少数未发芽或底壳
      if (stage === 0 || !sprouted || (stage === 1 && kind === 'pea')) {
        const sr = kind === 'pea' ? 4.4 : 2.1
        const sink = stage === 0 ? (kind === 'pea' ? 1.5 : 0.7) : 1.0
        o.position.set(p.x, y + sr * 0.55 - sink, p.z)
        o.rotation.set(p.leanX * 2.5, p.rotY, p.leanZ * 2.5)
        o.scale.set(sr * 1.08, sr * 0.88, sr * 0.96)
        o.updateMatrix()
        seedMesh.setMatrixAt(i, o.matrix)
      } else {
        seedMesh.setMatrixAt(i, ZERO_MAT)
      }

      // 2. 破土弯曲胚轴钩（阶段 1 专属：肉眼立即可辨“刚冒芽”）
      if (stage === 1 && sprouted) {
        const hh = (kind === 'pea' ? 15 : 11) * p.hFactor
        const r = kind === 'pea' ? 1.55 : 0.95
        o.position.set(p.x, y - 0.5, p.z)
        o.rotation.set(p.leanX * 0.6, p.rotY, p.leanZ * 0.6)
        o.scale.set(r, hh, r)
        o.updateMatrix()
        hookMesh.setMatrixAt(i, o.matrix)

        // 钩尖一簇刚刚展开的嫩子叶
        const tipX = p.x + Math.cos(-p.rotY) * (0.30 * r)
        const tipZ = p.z + Math.sin(-p.rotY) * (0.30 * r)
        for (let j = 0; j < 2; j++) {
          const a = p.rotY + j * Math.PI
          const ls = (kind === 'pea' ? 4.2 : 3.4) * p.hFactor
          o.position.set(tipX, y + hh * 0.84, tipZ)
          o.rotation.set(0.55, a, 0.25)
          o.scale.set(ls, ls, ls)
          o.updateMatrix()
          if (leafIdx < maxLeaves) leafMesh.setMatrixAt(leafIdx++, o.matrix)
        }
      } else {
        hookMesh.setMatrixAt(i, ZERO_MAT)
      }

      // 3. 成长期弯曲有机嫩茎 + 分层叶片 + 卷须/真叶（阶段 2 / 3 / 4）
      if (stage >= 2 && sprouted) {
        const baseH = kind === 'pea'
          ? ([0, 0, 34, 58, 84][stage])
          : ([0, 0, 26, 44, 62][stage])
        const h = baseH * p.hFactor
        const r = kind === 'pea'
          ? ([0, 0, 1.35, 1.55, 1.75][stage])
          : ([0, 0, 0.95, 1.12, 1.25][stage])

        o.position.set(p.x, y - 1, p.z)
        o.rotation.set(p.leanX, p.rotY, p.leanZ)
        o.scale.set(r, h, r)
        o.updateMatrix()
        stemMesh.setMatrixAt(i, o.matrix)

        // 近似茎顶世界偏移（与 lean 倾角同步）
        const tipAt = (frac: number) => ({
          tx: p.x + Math.sin(p.leanZ) * h * frac * -0.85,
          ty: y - 1 + Math.cos(Math.max(Math.abs(p.leanX), Math.abs(p.leanZ))) * h * frac,
          tz: p.z + Math.sin(p.leanX) * h * frac * 0.85,
        })

        if (kind === 'radish') {
          // 萝卜苗顶部一对宽展心形双裂子叶
          const top = tipAt(0.98)
          const ls = ([0, 0, 8.2, 11.4, 13.5][stage]) * (0.85 + p.hFactor * 0.2)
          for (let j = 0; j < 2; j++) {
            const a = p.rotY + j * Math.PI
            o.position.set(top.tx, top.ty, top.tz)
            o.rotation.set(0.18 + j * 0.05, a, 0)
            o.scale.set(ls, ls * 0.9, ls)
            o.updateMatrix()
            if (leafIdx < maxLeaves) leafMesh.setMatrixAt(leafIdx++, o.matrix)
          }
          // 阶段 3 / 4：中心节点生出真叶芽
          if (stage >= 3) {
            const budScale = (stage === 4 ? 7.8 : 4.8) * p.hFactor
            o.position.set(top.tx, top.ty + 1.2, top.tz)
            o.rotation.set(-0.32, p.rotY + Math.PI * 0.5, 0)
            o.scale.set(budScale, budScale, budScale)
            o.updateMatrix()
            if (extraIdx < n) extraMesh.setMatrixAt(extraIdx++, o.matrix)
          }
        } else {
          // 豌豆苗：随阶段增加 1 / 2 / 3 层互生卵形复叶
          const tiers = stage === 2 ? [0.94] : stage === 3 ? [0.64, 0.95] : [0.46, 0.74, 0.96]
          tiers.forEach((frac, ti) => {
            const pt = tipAt(frac)
            const ls = ([0, 0, 9.2, 11.2, 12.8][stage]) * (0.8 + ti * 0.14) * (0.88 + p.hFactor * 0.15)
            for (let j = 0; j < 2; j++) {
              const a = p.rotY + ti * 1.45 + j * Math.PI + (j ? 0.25 : -0.25)
              o.position.set(pt.tx, pt.ty, pt.tz)
              o.rotation.set(0.24 - ti * 0.06, a, 0.08)
              o.scale.set(ls, ls, ls)
              o.updateMatrix()
              if (leafIdx < maxLeaves) leafMesh.setMatrixAt(leafIdx++, o.matrix)
            }
          })
          // 阶段 3 / 4：顶端生出螺旋卷须
          if (stage >= 3) {
            const top = tipAt(0.97)
            const ts = (stage === 4 ? 14 : 9.5) * p.hFactor
            o.position.set(top.tx, top.ty, top.tz)
            o.rotation.set(p.leanX * 0.5, p.rotY + 0.9, p.leanZ * 0.5)
            o.scale.set(ts, ts, ts)
            o.updateMatrix()
            if (extraIdx < n) extraMesh.setMatrixAt(extraIdx++, o.matrix)
          }
        }
      } else {
        stemMesh.setMatrixAt(i, ZERO_MAT)
      }
    }

    for (let k = leafIdx; k < maxLeaves; k++) leafMesh.setMatrixAt(k, ZERO_MAT)
    for (let k = extraIdx; k < n; k++) extraMesh.setMatrixAt(k, ZERO_MAT)

    seedMesh.instanceMatrix.needsUpdate = true
    hookMesh.instanceMatrix.needsUpdate = true
    stemMesh.instanceMatrix.needsUpdate = true
    leafMesh.instanceMatrix.needsUpdate = true
    extraMesh.instanceMatrix.needsUpdate = true
  }, [kind, sites, y, stage, n, maxLeaves])

  useEffect(() => { invalidate() }, [stage, invalidate])

  const seedMat = kind === 'pea' ? m.seedPea : m.seedRadish
  const hookMat = kind === 'pea' ? m.stemPea : m.shootHook
  const stemMat = kind === 'pea' ? m.stemPea : m.stemRadish
  const leafMat = stage === 1 ? m.leafYoung : kind === 'pea' ? m.leafPea : m.leafRadish
  const extraGeo = kind === 'pea' ? geos.tendril : geos.radishLeaf
  const extraMat = kind === 'pea' ? m.tendrilPea : m.leafYoung

  return (
    <group>
      <instancedMesh ref={seedRef} args={[geos.seed, seedMat, n]} castShadow receiveShadow />
      <instancedMesh ref={hookRef} args={[geos.hook, hookMat, n]} castShadow />
      <instancedMesh ref={stemRef} args={[geos.stem, stemMat, n]} castShadow />
      <instancedMesh ref={leafRef} args={[kind === 'pea' ? geos.peaLeaf : geos.radishLeaf, leafMat, maxLeaves]} castShadow receiveShadow />
      <instancedMesh ref={extraRef} args={[extraGeo, extraMat, n]} castShadow />
    </group>
  )
}
