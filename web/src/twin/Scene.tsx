// 3D 场景（懒加载）：Canvas、灯光、环境、镜头、后期。frameloop="demand"：只在数据变化、镜头移动或动画进行时重绘。
import { Suspense, useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { CameraControls, ContactShadows, Environment, Grid, Lightformer } from '@react-three/drei'
import { Bloom, DepthOfField, EffectComposer, HueSaturation, SMAA, ToneMapping, Vignette } from '@react-three/postprocessing'
import { ToneMappingMode } from 'postprocessing'
import { CAMERA_PRESETS, RIG } from '../config/rig'
import { flowActive, useUi } from '../store/ui'
import { Rig, useAnchors, type RigState } from './Rig'

export interface SceneProps extends RigState {
  tempC: number | null
  rh: number | null
  mobile: boolean
  reducedMotion: boolean
}

const S = 0.001 // 毫米 → 米
/** 景深对焦点 = 镜头注视点（每帧由 Controls 写入） */
const focus = new THREE.Vector3(0, 0.41, 0)

function Controls({ reducedMotion }: { reducedMotion: boolean }) {
  const ref = useRef<CameraControls>(null)
  const preset = useUi((s) => s.preset)
  const nonce = useUi((s) => s.presetNonce)
  const selected = useUi((s) => s.selected)
  const anchors = useAnchors()
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const p = CAMERA_PRESETS[preset]
    c.setLookAt(p.pos[0] * S, p.pos[1] * S, p.pos[2] * S, p.target[0] * S, p.target[1] * S, p.target[2] * S, !reducedMotion && nonce > 0)
    invalidate()
  }, [preset, nonce, reducedMotion, invalidate])
  useEffect(() => {
    const c = ref.current
    if (!c || !selected || selected === 'shelf') return
    const a = anchors[selected]
    if (!a) return
    const tgt = new THREE.Vector3(a[0] * S, (a[1] - 60) * S, a[2] * S)
    const pos = new THREE.Vector3()
    c.getPosition(pos)
    const dir = pos.clone().sub(tgt).normalize()
    const to = tgt.clone().add(dir.multiplyScalar(0.55))
    c.setLookAt(to.x, Math.max(0.15, to.y), to.z, tgt.x, tgt.y, tgt.z, !reducedMotion)
    invalidate()
  }, [selected, anchors, reducedMotion, invalidate])
  useFrame(() => { ref.current?.getTarget(focus) })
  return <CameraControls ref={ref} makeDefault minDistance={0.22} maxDistance={4.5} maxPolarAngle={Math.PI * 0.49} smoothTime={0.45} dollySpeed={0.6} />
}

/** 首次打开：一道扫描面从下往上把装置"扫描成实体"（只播一次，减少动态效果时跳过） */
let revealed = false
function Reveal({ enabled }: { enabled: boolean }) {
  const gl = useThree((s) => s.gl)
  const plane = useMemo(() => new THREE.Plane(new THREE.Vector3(0, -1, 0), 0), [])
  const ring = useRef<THREE.Mesh>(null)
  const start = useRef(0)
  useEffect(() => {
    if (!enabled || revealed) return
    gl.localClippingEnabled = true
    gl.clippingPlanes = [plane]
    start.current = performance.now()
    return () => { gl.clippingPlanes = [] }
  }, [enabled, gl, plane])
  useFrame(({ invalidate }) => {
    if (!enabled || revealed) { if (ring.current) ring.current.visible = false; return }
    const t = (performance.now() - start.current) / 1300
    const y = THREE.MathUtils.smootherstep(Math.min(1, t), 0, 1) * 0.95
    plane.constant = y
    if (ring.current) { ring.current.position.y = y; ring.current.visible = t < 1 }
    if (t >= 1) { revealed = true; gl.clippingPlanes = []; }
    invalidate()
  })
  return (
    <mesh ref={ring} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
      <ringGeometry args={[0.32, 0.325, 64]} />
      <meshBasicMaterial color="#9bff6a" transparent opacity={0.9} toneMapped={false} />
    </mesh>
  )
}

/** 首帧前用 KHR_parallel_shader_compile 异步编译所有着色器，编译完再开始渲染，避免首帧卡住主线程 */
function Warmup() {
  const { gl, scene, camera, setFrameloop, invalidate } = useThree()
  useEffect(() => {
    let alive = true
    const start = () => { if (alive) { setFrameloop('demand'); invalidate() } }
    gl.compileAsync(scene, camera).then(start, start)
    return () => { alive = false }
  }, [gl, scene, camera, setFrameloop, invalidate])
  return null
}

/** 水流动画期间持续请求重绘 */
function FlowTicker() {
  useFrame(({ invalidate }) => { if (flowActive(useUi.getState().flow)) invalidate() })
  const flow = useUi((s) => s.flow)
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => { invalidate() }, [flow, invalidate])
  return null
}

function Room({ hq }: { hq: boolean }) {
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.001, 0]} receiveShadow>
        <planeGeometry args={[6, 6]} />
        <meshStandardMaterial color="#08110d" roughness={0.95} />
      </mesh>
      <Grid position={[0, 0, 0]} args={[6, 6]} cellSize={0.05} cellThickness={0.6} cellColor="#16392a" sectionSize={0.25} sectionThickness={1} sectionColor="#1f5a3c" fadeDistance={3.2} fadeStrength={1.6} infiniteGrid />
      {/* 北墙和西墙：只给一点空间感 */}
      <mesh position={[0, 0.7, -RIG.shelf.depth * S / 2 - 0.03]} receiveShadow={hq}>
        <planeGeometry args={[2.4, 1.4]} />
        <meshStandardMaterial color="#0c1713" roughness={0.97} />
      </mesh>
      <mesh position={[-RIG.shelf.width * S / 2 - 0.05, 0.7, 0.25]} rotation={[0, Math.PI / 2, 0]} receiveShadow={hq}>
        <planeGeometry args={[1.2, 1.4]} />
        <meshStandardMaterial color="#0b1511" roughness={0.97} />
      </mesh>
    </group>
  )
}

function Lighting({ daylight, hq }: { daylight: number; hq: boolean }) {
  return (
    <>
      <hemisphereLight args={['#cfe9dc', '#0a1410', 0.4 + daylight * 0.35]} />
      {/* 三点布光：主光（带阴影）、补光、轮廓光 */}
      <directionalLight position={[1.2, 1.8, 1.4]} intensity={1.2 + daylight * 1.4} color="#fff6ea" castShadow={hq}
        shadow-mapSize={[1024, 1024]} shadow-camera-left={-0.6} shadow-camera-right={0.6} shadow-camera-top={1} shadow-camera-bottom={-0.2} shadow-bias={-0.0004} shadow-normalBias={0.02} />
      <directionalLight position={[-1.4, 0.8, 0.9]} intensity={0.35} color="#bfe6ff" />
      <directionalLight position={[0.2, 1.2, -1.6]} intensity={0.9} color="#9bff6a" />
      <Environment resolution={128} frames={1} environmentIntensity={0.7 + daylight * 0.45}>
        <Lightformer form="rect" intensity={2.2} position={[0, 2.5, 1.5]} scale={[3, 1.2, 1]} color="#ffffff" />
        <Lightformer form="rect" intensity={0.8} position={[-2.5, 1, 0]} rotation-y={Math.PI / 2} scale={[2, 1, 1]} color="#bfe6ff" />
        <Lightformer form="rect" intensity={0.6} position={[2.5, 1, -1]} rotation-y={-Math.PI / 2} scale={[2, 1, 1]} color="#c9ffb0" />
        <Lightformer form="ring" intensity={1.2} position={[0, 3, -2]} scale={1.5} color="#ffffff" />
      </Environment>
    </>
  )
}

export default function Scene(p: SceneProps) {
  const hq = !p.mobile
  // 天光：灯关时 lux 基本来自窗外，灯开时扣掉灯的贡献（约 40 lx）
  const sunLux = Math.max(0, p.lux - (p.lightOn ? 42 : 0))
  const daylight = Math.min(1, Math.log10(1 + sunLux) / 3)
  const fogDensity = p.rh == null ? 0 : Math.max(0, (p.rh - 55) / 45) * 0.18
  const warm = p.tempC == null ? 0 : Math.max(-1, Math.min(1, (p.tempC - 20) / 10))
  const fogColor = useMemo(() => new THREE.Color('#07100c').lerp(new THREE.Color(warm > 0 ? '#2a1a0d' : '#0d1d26'), Math.abs(warm) * 0.35), [warm])
  return (
    <Canvas
      frameloop="never"
      shadows={hq ? 'soft' : false}
      dpr={p.mobile ? [1, 1.25] : [1, 2]}
      gl={{ antialias: false, powerPreference: 'high-performance', stencil: false, alpha: false }}
      camera={{ fov: 30, near: 0.02, far: 30, position: [1.18, 1.15, 1.65] }}
      onPointerMissed={() => useUi.getState().select(null)}
      onCreated={({ gl, scene }) => {
        gl.toneMapping = THREE.NoToneMapping
        scene.background = new THREE.Color('#07100c')
        // 生产环境不同步检查着色器编译结果（getProgramParameter 会阻塞主线程等 GPU）
        gl.debug.checkShaderErrors = import.meta.env.DEV
      }}
    >
      <fogExp2 attach="fog" args={[fogColor, fogDensity]} />
      <Suspense fallback={null}>
        <Lighting daylight={daylight} hq={hq} />
        <Room hq={hq} />
        <group scale={S}>
          <Rig {...p} />
        </group>
        <ContactShadows position={[0, 0.0005, 0]} scale={1.2} blur={2.4} far={0.5} opacity={0.65} resolution={hq ? 512 : 256} frames={1} color="#000000" />
        <Controls reducedMotion={p.reducedMotion} />
        <Reveal enabled={!p.reducedMotion} />
        <FlowTicker />
        <Warmup />
        <EffectComposer multisampling={0} enableNormalPass={false}>
          <Bloom mipmapBlur intensity={0.65} luminanceThreshold={0.9} luminanceSmoothing={0.2} radius={0.7} />
          <>{hq && <DepthOfField target={focus} worldFocusRange={0.9} bokehScale={1.1} />}</>
          <HueSaturation saturation={p.online ? 0 : -0.85} />
          <ToneMapping mode={ToneMappingMode.AGX} />
          <Vignette offset={0.32} darkness={0.55} />
          <SMAA />
        </EffectComposer>
      </Suspense>
    </Canvas>
  )
}
