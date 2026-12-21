// 3D 场景（懒加载）：Canvas、自然棚拍灯光、环境、镜头、克制后期。frameloop="demand"：只在数据变化、镜头移动或动画进行时重绘。
import { Suspense, useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { CameraControls, ContactShadows, Environment, Grid, Lightformer } from '@react-three/drei'
import { Bloom, EffectComposer, HueSaturation, SMAA, ToneMapping, Vignette } from '@react-three/postprocessing'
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
    const to = tgt.clone().add(dir.multiplyScalar(0.52))
    c.setLookAt(to.x, Math.max(0.15, to.y), to.z, tgt.x, tgt.y, tgt.z, !reducedMotion)
    invalidate()
  }, [selected, anchors, reducedMotion, invalidate])
  return <CameraControls ref={ref} makeDefault minDistance={0.22} maxDistance={4.2} maxPolarAngle={Math.PI * 0.49} smoothTime={0.42} dollySpeed={0.6} />
}

/** 首帧前异步编译着色器，编译完再切回按需渲染 */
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
        <meshStandardMaterial color="#0b130f" roughness={0.94} />
      </mesh>
      <Grid position={[0, 0, 0]} args={[6, 6]} cellSize={0.05} cellThickness={0.5} cellColor="#172c22" sectionSize={0.25} sectionThickness={0.85} sectionColor="#214332" fadeDistance={2.8} fadeStrength={1.8} infiniteGrid />
      <mesh position={[0, 0.7, -RIG.shelf.depth * S / 2 - 0.04]} receiveShadow={hq}>
        <planeGeometry args={[2.6, 1.5]} />
        <meshStandardMaterial color="#0d1712" roughness={0.96} />
      </mesh>
      <mesh position={[-RIG.shelf.width * S / 2 - 0.06, 0.7, 0.25]} rotation={[0, Math.PI / 2, 0]} receiveShadow={hq}>
        <planeGeometry args={[1.4, 1.5]} />
        <meshStandardMaterial color="#0c1511" roughness={0.96} />
      </mesh>
    </group>
  )
}

function Lighting({ daylight, hq }: { daylight: number; hq: boolean }) {
  return (
    <>
      <hemisphereLight args={['#dcece3', '#0e1712', 0.48 + daylight * 0.25]} />
      {/* 柔和自然棚拍三点布光：去除刺眼荧光绿背光与中心过曝，还原植物与椰糠细节 */}
      <directionalLight position={[1.15, 1.85, 1.35]} intensity={1.05 + daylight * 0.85} color="#fff7ec" castShadow={hq}
        shadow-mapSize={[1024, 1024]} shadow-camera-left={-0.55} shadow-camera-right={0.55} shadow-camera-top={1} shadow-camera-bottom={-0.15} shadow-bias={-0.0004} shadow-normalBias={0.02} />
      <directionalLight position={[-1.3, 0.9, 0.95]} intensity={0.42} color="#d4eaf7" />
      <directionalLight position={[0.25, 1.25, -1.5]} intensity={0.65} color="#cde5d4" />
      <Environment resolution={128} frames={1} environmentIntensity={0.62 + daylight * 0.3}>
        <Lightformer form="rect" intensity={2.0} position={[0, 2.5, 1.5]} scale={[3, 1.2, 1]} color="#ffffff" />
        <Lightformer form="rect" intensity={0.85} position={[-2.5, 1, 0]} rotation-y={Math.PI / 2} scale={[2, 1, 1]} color="#cfe8f8" />
        <Lightformer form="rect" intensity={0.65} position={[2.5, 1, -1]} rotation-y={-Math.PI / 2} scale={[2, 1, 1]} color="#dff0e3" />
        <Lightformer form="ring" intensity={1.1} position={[0, 3, -2]} scale={1.5} color="#fff6eb" />
      </Environment>
    </>
  )
}

export default function Scene(p: SceneProps) {
  const hq = !p.mobile
  const sunLux = Math.max(0, p.lux - (p.lightOn ? 42 : 0))
  const daylight = Math.min(1, Math.log10(1 + sunLux) / 3)
  const fogDensity = p.rh == null ? 0 : Math.max(0, (p.rh - 58) / 42) * 0.14
  const warm = p.tempC == null ? 0 : Math.max(-1, Math.min(1, (p.tempC - 20) / 10))
  const fogColor = useMemo(() => new THREE.Color('#09110d').lerp(new THREE.Color(warm > 0 ? '#241a12' : '#0e1b22'), Math.abs(warm) * 0.3), [warm])
  return (
    <Canvas
      frameloop="never"
      shadows={hq ? 'soft' : false}
      dpr={p.mobile ? [1, 1.25] : [1, 2]}
      gl={{ antialias: false, powerPreference: 'high-performance', stencil: false, alpha: false }}
      camera={{ fov: 30, near: 0.02, far: 30, position: [1.08, 1.02, 1.48] }}
      onPointerMissed={() => useUi.getState().select(null)}
      onCreated={({ gl, scene }) => {
        gl.toneMapping = THREE.NoToneMapping
        scene.background = new THREE.Color('#09110d')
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
        <ContactShadows position={[0, 0.0005, 0]} scale={1.2} blur={2.4} far={0.5} opacity={0.62} resolution={hq ? 512 : 256} frames={1} color="#000000" />
        <Controls reducedMotion={p.reducedMotion} />
        <FlowTicker />
        <Warmup />
        <EffectComposer multisampling={0} enableNormalPass={false}>
          <Bloom mipmapBlur intensity={0.14} luminanceThreshold={1.35} luminanceSmoothing={0.25} radius={0.45} />
          <HueSaturation saturation={p.online ? 0 : -0.82} />
          <ToneMapping mode={ToneMappingMode.AGX} />
          <Vignette offset={0.40} darkness={0.32} />
          <SMAA />
        </EffectComposer>
      </Suspense>
    </Canvas>
  )
}
