// 装置本体：全部按 config/rig.ts 的毫米参数生成，不加载任何模型文件。
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import * as THREE from 'three'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import { Html, Outlines } from '@react-three/drei'
import { RIG, tubePaths, type V3 } from '../config/rig'
import { PARTS } from '../lib/parts'
import { flowActive, useUi, type PartId } from '../store/ui'
import { applySoil, flowMaterial, getMaterials, soilMaterial, type Mats } from './materials'

export interface RigState {
  lightOn: boolean
  lux: number
  wetL: number      // 0 干 – 1 湿
  wetR: number
  online: boolean
  hq: boolean
  readout: (id: PartId) => string
}

// ---------- 交互：悬停高亮 + 点击聚焦 ----------
const PartCtx = createContext<{ id: PartId | null; lit: boolean }>({ id: null, lit: false })

function Part({ id, children, anchor }: { id: PartId; children: ReactNode; anchor: V3 }) {
  const hovered = useUi((s) => s.hovered === id)
  const selected = useUi((s) => s.selected === id)
  const hover = useUi((s) => s.hover)
  const select = useUi((s) => s.select)
  const openPhoto = useUi((s) => s.openPhoto)
  const lit = hovered || selected
  return (
    <PartCtx.Provider value={{ id, lit }}>
      <group
        onPointerOver={(e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); hover(id); document.body.style.cursor = 'pointer' }}
        onPointerOut={(e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); if (useUi.getState().hovered === id) hover(null); document.body.style.cursor = '' }}
        onClick={(e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); if (id === 'camera') openPhoto('latest'); select(id) }}
      >
        {children}
        <group position={anchor} userData={{ anchor: id }} />
      </group>
    </PartCtx.Provider>
  )
}

function Lit({ children }: { children?: ReactNode }) {
  const { lit } = useContext(PartCtx)
  return lit ? <Outlines thickness={2.2} color="#9bff6a" screenspace={false} transparent opacity={0.9} /> : (children ?? null)
}

function Box({ size, position, mat, rotation, cast = true, receive = true }: { size: V3; position: V3; mat: THREE.Material; rotation?: V3; cast?: boolean; receive?: boolean }) {
  return (
    <mesh position={position} rotation={rotation} material={mat} castShadow={cast} receiveShadow={receive}>
      <boxGeometry args={size} />
      <Lit />
    </mesh>
  )
}

/** 开口盒（托盘、底盘）：底 + 四壁 */
function OpenBox({ w, d, h, t, mat, position }: { w: number; d: number; h: number; t: number; mat: THREE.Material; position: V3 }) {
  return (
    <group position={position}>
      <Box size={[w, t, d]} position={[0, t / 2, 0]} mat={mat} />
      <Box size={[w, h, t]} position={[0, h / 2, d / 2 - t / 2]} mat={mat} />
      <Box size={[w, h, t]} position={[0, h / 2, -d / 2 + t / 2]} mat={mat} />
      <Box size={[t, h, d - 2 * t]} position={[w / 2 - t / 2, h / 2, 0]} mat={mat} />
      <Box size={[t, h, d - 2 * t]} position={[-w / 2 + t / 2, h / 2, 0]} mat={mat} />
    </group>
  )
}

// ---------- 架子 ----------
function Shelf({ m }: { m: Mats }) {
  const { width: W, depth: D, height: H, post: P, levels, boardThickness: T, lip } = RIG.shelf
  const posts = useRef<THREE.InstancedMesh>(null)
  useLayoutEffect(() => {
    const o = new THREE.Object3D()
    ;[[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz], i) => {
      o.position.set(sx * (W / 2 - P / 2), H / 2, sz * (D / 2 - P / 2))
      o.updateMatrix()
      posts.current!.setMatrixAt(i, o.matrix)
    })
    posts.current!.instanceMatrix.needsUpdate = true
  }, [W, D, H, P])
  return (
    <Part id="shelf" anchor={[W / 2, H, D / 2]}>
      <instancedMesh ref={posts} args={[undefined, undefined, 4]} material={m.metal} castShadow receiveShadow>
        <boxGeometry args={[P, H, P]} />
      </instancedMesh>
      {levels.map((y) => (
        <group key={y}>
          <Box size={[W - 2, T * 0.35, D - 2]} position={[0, y - T * 0.18, 0]} mat={m.board} />
          {[-1, 1].map((s) => <Box key={s} size={[W, lip, 2]} position={[0, y - lip / 2, s * (D / 2 - 1)]} mat={m.metal} />)}
          {[-1, 1].map((s) => <Box key={s} size={[2, lip, D]} position={[s * (W / 2 - 1), y - lip / 2, 0]} mat={m.metal} />)}
        </group>
      ))}
      {/* 背面交叉拉条 */}
      {[[levels[0], levels[1]], [levels[1], levels[2]]].map(([a, b], i) => {
        const len = Math.hypot(W - P, b - a)
        const ang = Math.atan2(b - a, W - P)
        return <Box key={i} size={[len, 4, 2]} position={[0, (a + b) / 2, -D / 2 + 2]} rotation={[0, 0, i % 2 ? ang : -ang]} mat={m.metal} />
      })}
    </Part>
  )
}

// ---------- 育苗盒 + 椰糠 + 苗（苗只是示意） ----------
/** 一列（3 格，前后排开）苗；col 0 = 西列，col 1 = 东列 */
function Sprouts({ kind, col, seed, cellW, cellD, cols, rows, y }: { kind: 'pea' | 'radish'; col: number; seed: number; cellW: number; cellD: number; cols: number; rows: number; y: number }) {
  const m = getMaterials(true)
  const stems = useRef<THREE.InstancedMesh>(null)
  const leaves = useRef<THREE.InstancedMesh>(null)
  const per = RIG.sprout.perCell
  const count = rows * per
  useLayoutEffect(() => {
    let s = seed
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647)
    const o = new THREE.Object3D()
    let k = 0
    const c = col
    for (let r = 0; r < rows; r++) for (let i = 0; i < per; i++) {
      const x = (c - (cols - 1) / 2) * cellW + (rnd() - 0.5) * cellW * 0.7
      const z = (r - (rows - 1) / 2) * cellD + (rnd() - 0.5) * cellD * 0.7
      const h = RIG.sprout.height * (kind === 'pea' ? 1 : 0.72) * (0.7 + rnd() * 0.5)
      const lean = (rnd() - 0.5) * 0.25
      o.position.set(x, y + h / 2, z)
      o.rotation.set(lean, rnd() * Math.PI, lean * 0.6)
      o.scale.set(1, h, 1)
      o.updateMatrix()
      stems.current!.setMatrixAt(k, o.matrix)
      for (let j = 0; j < 2; j++) {
        const a = o.rotation.y + j * Math.PI
        const ls = kind === 'pea' ? 7 : 5.5
        o.position.set(x + Math.cos(a) * ls * 0.6, y + h, z + Math.sin(a) * ls * 0.6)
        o.rotation.set(0.35, -a, 0)
        o.scale.set(ls, 1, ls * (kind === 'pea' ? 0.62 : 0.8))
        o.updateMatrix()
        leaves.current!.setMatrixAt(k * 2 + j, o.matrix)
      }
      k++
    }
    stems.current!.instanceMatrix.needsUpdate = true
    leaves.current!.instanceMatrix.needsUpdate = true
  }, [kind, col, seed, cellW, cellD, cols, rows, y, per])
  return (
    <group>
      <instancedMesh ref={stems} args={[undefined, undefined, count]} material={kind === 'pea' ? m.stemPea : m.stemRadish} castShadow>
        <cylinderGeometry args={[0.9, 1.2, 1, 5]} />
      </instancedMesh>
      <instancedMesh ref={leaves} args={[undefined, undefined, count * 2]} material={kind === 'pea' ? m.leafPea : m.leafRadish} castShadow>
        <sphereGeometry args={[1, 8, 4]} />
      </instancedMesh>
    </group>
  )
}

/** 探头在豌豆列中间那格：相对盘中心的 x 偏移 */
function probeOffsetX() {
  const { cells } = RIG.tray
  const col = RIG.planting.eastCol === 'pea' ? 1 : 0
  return (col - (cells.cols - 1) / 2) * (cells.w / cells.cols)
}

function Tray({ side, wet, m }: { side: 'L' | 'R'; wet: number; m: Mats }) {
  const { base, cells, gap, y, z } = RIG.tray
  const x = (side === 'L' ? -1 : 1) * (gap / 2 + base.w / 2)
  const soil = useMemo(() => soilMaterial(m.coir), [m.coir])
  useEffect(() => { applySoil(soil, wet) }, [soil, wet])
  const cw = cells.w / cells.cols
  const cd = cells.d / cells.rows
  const cellY = base.h - 10 + cells.lift
  const soilTop = cellY + cells.h - 8
  const probeX = probeOffsetX()
  return (
    <group position={[x, y, z]}>
      <Part id={side === 'L' ? 'trayL' : 'trayR'} anchor={[0, soilTop + 70, 0]}>
        <OpenBox w={base.w} d={base.d} h={base.h} t={2.5} mat={m.pp} position={[0, 0, 0]} />
        {side === 'R' && (
          <mesh position={[0, RIG.tray.overflowHeight / 2 + 2.5, 0]} material={m.water}>
            <boxGeometry args={[base.w - 6, RIG.tray.overflowHeight, base.d - 6]} />
          </mesh>
        )}
        <group position={[0, cellY, 0]}>
          <OpenBox w={cells.w} d={cells.d} h={cells.h} t={1.6} mat={m.cellTray} position={[0, 0, 0]} />
          {Array.from({ length: cells.cols - 1 }, (_, i) => <Box key={'c' + i} size={[1.2, cells.h, cells.d - 3]} position={[(i + 1 - cells.cols / 2) * cw, cells.h / 2, 0]} mat={m.cellTray} />)}
          {Array.from({ length: cells.rows - 1 }, (_, i) => <Box key={'r' + i} size={[cells.w - 3, cells.h, 1.2]} position={[0, cells.h / 2, (i + 1 - cells.rows / 2) * cd]} mat={m.cellTray} />)}
          <mesh position={[0, cells.h - 8 - (cells.h - 10) / 2, 0]} material={soil} receiveShadow>
            <boxGeometry args={[cells.w - 4, cells.h - 10, cells.d - 4]} />
            <Lit />
          </mesh>
        </group>
        <Sprouts kind={RIG.planting.westCol} col={0} seed={side === 'L' ? 11 : 37} cellW={cw} cellD={cd} cols={cells.cols} rows={cells.rows} y={soilTop} />
        <Sprouts kind={RIG.planting.eastCol} col={1} seed={side === 'L' ? 23 : 53} cellW={cw} cellD={cd} cols={cells.cols} rows={cells.rows} y={soilTop} />
      </Part>
      {/* 土壤探头：豌豆列中间那格 */}
      <Part id={side === 'L' ? 'soilL' : 'soilR'} anchor={[probeX, soilTop + 60, 0]}>
        <Box size={[1.6, 95, 20]} position={[probeX, soilTop - 10, 0]} mat={m.pcbBlack} />
        <Box size={[1.8, 3, 20]} position={[probeX, soilTop + 8, 0]} mat={m.abs} />
      </Part>
    </group>
  )
}

// ---------- 水箱 + 泵 + 单向阀 ----------
function bottleProfile() {
  const { radius: r, height: h, neck } = RIG.tank
  const pts: THREE.Vector2[] = []
  pts.push(new THREE.Vector2(0, 0))
  for (let i = 0; i <= 6; i++) { const a = (i / 6) * Math.PI / 2; pts.push(new THREE.Vector2(r - 12 + Math.sin(a) * 12, 12 - Math.cos(a) * 12)) }
  pts.push(new THREE.Vector2(r, h * 0.72))
  for (let i = 1; i <= 10; i++) { const f = i / 10; pts.push(new THREE.Vector2(neck + (r - neck) * Math.cos((f * Math.PI) / 2), h * 0.72 + f * h * 0.2)) }
  pts.push(new THREE.Vector2(neck, h))
  return pts
}

function Tank({ m, flowing }: { m: Mats; flowing: boolean }) {
  const { x, z, height, neck } = RIG.tank
  const y0 = RIG.shelf.levels[0]
  const profile = useMemo(bottleProfile, [])
  const inner = useMemo(() => profile.map((p) => new THREE.Vector2(Math.max(0, p.x - 3), p.y + 1)).filter((p) => p.y < height * 0.9), [profile, height])
  return (
    <group position={[x, y0, z]}>
      <Part id="tank" anchor={[0, height + 40, 0]}>
        <mesh material={m.pet} renderOrder={2}>
          <latheGeometry args={[profile, 48]} />
          <Lit />
        </mesh>
        <mesh material={m.water} renderOrder={1}><latheGeometry args={[inner, 32]} /></mesh>
        <mesh position={[0, height + 8, 0]} material={m.absDark}><cylinderGeometry args={[neck + 2, neck + 2, 16, 24]} /></mesh>
      </Part>
      <Part id="pump" anchor={[0, 70, 0]}>
        <mesh position={[0, RIG.pump.height / 2 + 4, 0]} material={m.absDark} castShadow>
          <cylinderGeometry args={[RIG.pump.radius, RIG.pump.radius, RIG.pump.height, 24]} />
          <Lit />
        </mesh>
        <mesh position={[0, RIG.pump.height + 6, 0]}>
          <torusGeometry args={[RIG.pump.radius - 3, 1.4, 8, 32]} />
          <meshStandardMaterial color="#5cc8f2" emissive="#5cc8f2" emissiveIntensity={flowing ? 4 : 0.15} toneMapped={false} />
        </mesh>
      </Part>
      <Part id="valve" anchor={[0, 40 + RIG.checkValve.offset + 40, 0]}>
        <mesh position={[0, 40 + RIG.checkValve.offset, 0]} material={m.abs}>
          <cylinderGeometry args={[RIG.checkValve.radius, RIG.checkValve.radius, RIG.checkValve.length, 16]} />
          <Lit />
        </mesh>
        <mesh position={[RIG.checkValve.radius + 1, 40 + RIG.checkValve.offset, 0]} rotation={[0, 0, 0]}>
          <coneGeometry args={[3, 8, 3]} />
          <meshStandardMaterial color="#9bff6a" emissive="#9bff6a" emissiveIntensity={0.6} />
        </mesh>
      </Part>
    </group>
  )
}

// ---------- 管路 + 水流 ----------
const SPEED = 420   // 水流前沿推进速度（mm/s，按视觉调的，不是实测）

function useCurve(points: V3[]) {
  return useMemo(() => {
    const c = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, 'catmullrom', 0.3)
    return { curve: c, len: c.getLength() }
  }, [points])
}

function Tube({ points, mat, delay, flowMs, radius = RIG.tube.outer }: { points: V3[]; mat: THREE.Material; delay: number; flowMs: number; radius?: number }) {
  const { curve, len } = useCurve(points)
  const seg = Math.max(24, Math.round(len / 8))
  const fmat = useMemo(flowMaterial, [])
  useEffect(() => { fmat.uniforms.uLen.value = len }, [fmat, len])
  useFrame(({ invalidate }) => {
    const f = useUi.getState().flow
    if (!f || !flowActive(f)) {
      if (fmat.uniforms.uFront.value !== 0) { fmat.uniforms.uFront.value = 0; fmat.uniforms.uTail.value = 0; invalidate() }
      return
    }
    const t = (performance.now() - f.start) / 1000
    const d = delay / 1000
    const runS = Math.max(1.2, flowMs / 1000)
    fmat.uniforms.uTime.value = t
    fmat.uniforms.uFront.value = Math.max(0, (t - d) * SPEED)
    fmat.uniforms.uTail.value = Math.max(0, (t - d - runS) * SPEED)
    invalidate()
  })
  return (
    <group>
      <mesh material={mat} castShadow>
        <tubeGeometry args={[curve, seg, radius, 10, false]} />
        <Lit />
      </mesh>
      <mesh material={fmat} renderOrder={3}>
        <tubeGeometry args={[curve, seg, radius * 0.62, 8, false]} />
      </mesh>
    </group>
  )
}

/** 打孔管滴下的水珠（滴灌进行时） */
function Drops({ points }: { points: V3[] }) {
  const ref = useRef<THREE.InstancedMesh>(null)
  const holes = useMemo(() => {
    const c = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)))
    return Array.from({ length: 6 }, (_, i) => c.getPointAt(0.3 + (i / 5) * 0.6))
  }, [points])
  const o = useMemo(() => new THREE.Object3D(), [])
  useFrame(() => {
    const f = useUi.getState().flow
    const mesh = ref.current
    if (!mesh) return
    const on = !!f && flowActive(f)
    mesh.visible = on
    if (!on) return
    const t = (performance.now() - f!.start) / 1000
    holes.forEach((h, i) => {
      const ph = ((t * 1.8 + i * 0.37) % 1)
      const active = t > 1.6 && t < f!.ms / 1000 + 0.5
      o.position.set(h.x, h.y - 6 - ph * 32, h.z)
      const s = active ? 2.4 * (1 - ph * 0.3) : 0.001
      o.scale.set(s * 0.8, s * 1.3, s * 0.8)
      o.updateMatrix()
      mesh.setMatrixAt(i, o.matrix)
    })
    mesh.instanceMatrix.needsUpdate = true
  })
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, 6]} visible={false}>
      <sphereGeometry args={[1, 8, 6]} />
      <meshStandardMaterial color="#9fe3ff" emissive="#5cc8f2" emissiveIntensity={1.5} transparent opacity={0.85} toneMapped={false} />
    </instancedMesh>
  )
}

function Plumbing({ m }: { m: Mats }) {
  const p = useMemo(tubePaths, [])
  const flow = useUi((s) => s.flow)
  const ms = flow?.ms ?? 4500
  const mainLen = useCurve(p.main).len
  const d1 = (mainLen / SPEED) * 1000
  const leftLen = useCurve(p.dripLeft).len
  const rightLen = useCurve(p.feedRight).len
  const pumpMs = Math.max(1500, ms - 2500)
  return (
    <group>
      <Part id="pump" anchor={[RIG.tank.x, 500, RIG.tank.z]}>
        <Tube points={p.main} mat={m.silicone} delay={0} flowMs={pumpMs} />
      </Part>
      <Part id="tee" anchor={[RIG.tee.pos[0], RIG.tee.pos[1] + 50, RIG.tee.pos[2]]}>
        <mesh position={RIG.tee.pos} material={m.abs} castShadow>
          <boxGeometry args={[16, 10, 10]} />
          <Lit />
        </mesh>
      </Part>
      <Part id="dripL" anchor={[-130, 560, 0]}>
        <Tube points={p.dripLeft} mat={m.pe} delay={d1} flowMs={pumpMs} radius={RIG.tube.outer * 0.9} />
        <Tube points={p.returnLeft} mat={m.silicone} delay={d1 + (leftLen / SPEED) * 1000 + 600} flowMs={pumpMs * 0.6} />
        <Drops points={p.dripLeft.slice(2)} />
      </Part>
      <Part id="feedR" anchor={[120, 520, -60]}>
        <Tube points={p.feedRight} mat={m.silicone} delay={d1} flowMs={pumpMs} />
        <Tube points={p.overflowRight} mat={m.silicone} delay={d1 + (rightLen / SPEED) * 1000 + 1800} flowMs={pumpMs * 0.5} />
      </Part>
    </group>
  )
}

// ---------- 灯带 ----------
function Lights({ on, lux, hq }: { on: boolean; lux: number; hq: boolean }) {
  const { y, zs, length, width, thickness } = RIG.lights
  // 灯带只能开关；发光强弱跟 BH1750 读数联动（读数越高越亮，纯视觉）
  const k = on ? Math.min(1.4, 0.6 + Math.log10(1 + Math.max(0, lux)) / 3) : 0
  const target = useMemo(() => new THREE.Object3D(), [])
  return (
    <Part id="light" anchor={[0, y + 60, zs[1]]}>
      {zs.map((z) => (
        <group key={z} position={[0, y, z]}>
          <mesh material={getMaterials(hq).aluminium} castShadow>
            <boxGeometry args={[length, thickness, width + 4]} />
            <Lit />
          </mesh>
          <mesh position={[0, -thickness / 2 - 0.6, 0]}>
            <boxGeometry args={[length - 6, 1, width - 2]} />
            <meshStandardMaterial color={on ? '#fff0f8' : '#2a2d2c'} emissive="#ffc4ea" emissiveIntensity={on ? 3.2 * k : 0} toneMapped={false} />
          </mesh>
        </group>
      ))}
      {on && (
        <>
          <primitive object={target} position={[0, RIG.tray.y, (zs[0] + zs[1]) / 2]} />
          <spotLight position={[0, y - 10, (zs[0] + zs[1]) / 2]} angle={1.0} penumbra={0.85} intensity={k * 2.2} distance={1.0} decay={1.4} color="#ffe2f2" castShadow={hq} shadow-mapSize={[512, 512]}
            target={target} />
        </>
      )}
    </Part>
  )
}

// ---------- 电子盒、相机、传感器、充电宝 ----------
function Electronics({ m, online }: { m: Mats; online: boolean }) {
  const e = RIG.ebox
  const cam = RIG.camera
  const pitch = THREE.MathUtils.degToRad(cam.pitchDeg)
  const frustum = useMemo(() => {
    const half = THREE.MathUtils.degToRad(cam.fovDeg / 2)
    const L = cam.frustumLen
    const w = Math.tan(half) * L * 0.55, h = w * 0.75
    const c = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => new THREE.Vector3(x, y, L))
    const o = new THREE.Vector3()
    const pts: THREE.Vector3[] = []
    c.forEach((p, i) => { pts.push(o, p, p, c[(i + 1) % 4]) })
    return new THREE.BufferGeometry().setFromPoints(pts)
  }, [cam.fovDeg, cam.frustumLen])
  const camLit = useUi((s) => s.hovered === 'camera' || s.selected === 'camera')
  return (
    <group>
      <Part id="ebox" anchor={[0, e.y + e.h + 40, e.z]}>
        {[-45, 45].map((x) => <Box key={x} size={[20, 40, e.d]} position={[x, RIG.shelf.levels[2] + 20, e.z]} mat={m.wood} />)}
        <Box size={[e.w, e.h, e.d]} position={[0, e.y + e.h / 2, e.z]} mat={m.abs} />
        <Box size={[e.w + 4, 6, e.d + 4]} position={[0, e.y + e.h - 3, e.z]} mat={m.abs} />
        {[-40, 0, 40].map((x) => (
          <mesh key={x} position={[x, e.y - 6, e.z]} material={m.absDark}><cylinderGeometry args={[6, 7, 12, 12]} /></mesh>
        ))}
        <mesh position={[e.w / 2 - 14, e.y + e.h - 14, e.z + e.d / 2 + 0.6]}>
          <circleGeometry args={[3.2, 16]} />
          <meshStandardMaterial color={online ? '#9bff6a' : '#ff6b5f'} emissive={online ? '#9bff6a' : '#ff6b5f'} emissiveIntensity={3} toneMapped={false} />
        </mesh>
      </Part>
      <Part id="camera" anchor={[cam.pos[0], cam.pos[1] + 30, cam.pos[2]]}>
        <group position={cam.pos} rotation={[pitch, 0, 0]}>
          <Box size={[32, 32, 3]} position={[0, 0, -2]} mat={m.pcbBlack} />
          <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 0, 6]} material={m.lens}>
            <cylinderGeometry args={[6.5, 7.5, 12, 20]} />
            <Lit />
          </mesh>
          {/* 视锥只在悬停/选中相机时显示，平时不抢画面 */}
          <lineSegments geometry={frustum} visible={camLit}>
            <lineBasicMaterial color="#9bff6a" transparent opacity={0.7} toneMapped={false} />
          </lineSegments>
        </group>
        {/* 从上层板底垂下的支架 */}
        <Box size={[4, 50, 4]} position={[cam.pos[0], cam.pos[1] + 30, cam.pos[2] - 6]} mat={m.metal} />
      </Part>
      <Part id="sht31" anchor={[RIG.sht31.pos[0], RIG.sht31.pos[1] + 50, RIG.sht31.pos[2]]}>
        <mesh position={RIG.sht31.pos} rotation={[Math.PI, 0, 0]} material={m.cup} castShadow>
          <cylinderGeometry args={[22, 16, 40, 24, 1, true]} />
          <Lit />
        </mesh>
        <Box size={[14, 2, 10]} position={[RIG.sht31.pos[0], RIG.sht31.pos[1] - 6, RIG.sht31.pos[2]]} mat={m.pcbBlue} />
      </Part>
      <Part id="bh1750" anchor={[0, RIG.tray.y + 230, RIG.tray.z]}>
        <mesh position={[0, RIG.tray.y + 40 + RIG.bh1750.stickHeight / 2 + 30, RIG.tray.z]} material={m.bamboo} castShadow>
          <cylinderGeometry args={[2.5, 3, RIG.bh1750.stickHeight + 60, 8]} />
          <Lit />
        </mesh>
        <Box size={[18, 2, 14]} position={[0, RIG.tray.y + 100 + RIG.bh1750.stickHeight, RIG.tray.z]} mat={m.pcbBlue} />
      </Part>
      <Part id="powerbank" anchor={[RIG.powerbank.pos[0], RIG.powerbank.pos[1] + 60, RIG.powerbank.pos[2]]}>
        <Box size={[RIG.powerbank.w, RIG.powerbank.h, RIG.powerbank.d]} position={[RIG.powerbank.pos[0], RIG.powerbank.pos[1] + RIG.powerbank.h / 2, RIG.powerbank.pos[2]]} mat={m.absDark} />
      </Part>
    </group>
  )
}

// ---------- 悬停 / 选中标签 ----------
function HoverLabel({ readout }: { readout: (id: PartId) => string }) {
  const hovered = useUi((s) => s.hovered)
  const selected = useUi((s) => s.selected)
  const id = hovered ?? selected
  const anchors = useAnchors()
  if (!id) return null
  const pos = anchors[id]
  if (!pos) return null
  const p = PARTS[id]
  return (
    <Html position={pos} center zIndexRange={[20, 10]} style={{ pointerEvents: 'none' }}>
      <div className="panel whitespace-nowrap px-2.5 py-1.5" style={{ transform: 'translateY(-50%)' }}>
        <div className="flex items-baseline gap-2"><span className="label !text-sprout">{p.en}</span><span className="text-[12px] text-fg">{p.zh}</span></div>
        <div className="num text-[11px] text-dim">{readout(id)}</div>
      </div>
    </Html>
  )
}

function useAnchors(): Partial<Record<PartId, V3>> {
  return useMemo(() => {
    const t = RIG.tray
    const xL = -(t.gap / 2 + t.base.w / 2), xR = -xL
    const top = t.y + t.base.h + t.cells.lift + t.cells.h + 70
    return {
      shelf: [RIG.shelf.width / 2, RIG.shelf.height + 20, RIG.shelf.depth / 2],
      trayL: [xL, top, t.z], trayR: [xR, top, t.z],
      soilL: [xL + probeOffsetX(), top - 10, t.z], soilR: [xR + probeOffsetX(), top - 10, t.z],
      tank: [RIG.tank.x, RIG.shelf.levels[0] + RIG.tank.height + 50, RIG.tank.z],
      pump: [RIG.tank.x, RIG.shelf.levels[0] + 80, RIG.tank.z],
      valve: [RIG.tank.x + 30, RIG.shelf.levels[0] + 40 + RIG.checkValve.offset, RIG.tank.z],
      tee: [RIG.tee.pos[0], RIG.tee.pos[1] + 40, RIG.tee.pos[2]],
      dripL: [xL, t.y + 200, -20], feedR: [xR - 40, t.y + 120, -78],
      light: [0, RIG.lights.y + 40, RIG.lights.zs[1]],
      ebox: [0, RIG.ebox.y + RIG.ebox.h + 40, RIG.ebox.z],
      camera: [RIG.camera.pos[0], RIG.camera.pos[1] - 30, RIG.camera.pos[2] + 30],
      sht31: [RIG.sht31.pos[0], RIG.sht31.pos[1] + 40, RIG.sht31.pos[2]],
      bh1750: [0, t.y + 140 + RIG.bh1750.stickHeight, t.z],
      powerbank: [RIG.powerbank.pos[0], RIG.powerbank.pos[1] + 50, RIG.powerbank.pos[2]],
    }
  }, [])
}
export { useAnchors }

export function Rig(s: RigState) {
  const m = getMaterials(s.hq)
  const flow = useUi((x) => x.flow)
  const flowing = !!flow && flowActive(flow)
  return (
    <group>
      <Shelf m={m} />
      <OpenBox w={RIG.leakTray.w} d={RIG.leakTray.d} h={RIG.leakTray.h} t={2} mat={m.leakTray} position={[0, RIG.shelf.levels[1], 0]} />
      <Tray side="L" wet={s.wetL} m={m} />
      <Tray side="R" wet={s.wetR} m={m} />
      <Tank m={m} flowing={flowing} />
      <Plumbing m={m} />
      <Lights on={s.lightOn} lux={s.lux} hq={s.hq} />
      <Electronics m={m} online={s.online} />
      <HoverLabel readout={s.readout} />
    </group>
  )
}
