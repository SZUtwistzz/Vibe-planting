import * as THREE from 'three'

/** 程序生成的噪点贴图（椰糠粗糙感、金属拉丝），不下载任何图片 */
function noiseTexture(size: number, seed: number, scale: number, contrast: number) {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(size, size)
  let s = seed
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647)
  for (let i = 0; i < size * size; i++) {
    const v = 128 + (rnd() - 0.5) * 255 * contrast
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v
    img.data[i * 4 + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
  // 叠几层粗颗粒，像椰糠纤维
  for (let k = 0; k < size * scale; k++) {
    ctx.strokeStyle = `rgba(${rnd() > 0.5 ? 255 : 0},${rnd() > 0.5 ? 255 : 0},0,${0.08 + rnd() * 0.12})`
    ctx.lineWidth = 0.6 + rnd() * 1.4
    const x = rnd() * size, y = rnd() * size, a = rnd() * Math.PI
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x + Math.cos(a) * 6, y + Math.sin(a) * 6)
    ctx.stroke()
  }
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.NoColorSpace
  return t
}

let cache: ReturnType<typeof build> | null = null

function build(hq: boolean) {
  const coir = noiseTexture(256, 7, 1.6, 0.9)
  coir.repeat.set(2, 2)
  const brushed = noiseTexture(128, 3, 0.2, 0.25)
  brushed.repeat.set(8, 1)
  return {
    hq,
    coir,
    metal: new THREE.MeshStandardMaterial({ color: '#2b3530', metalness: 0.82, roughness: 0.36, roughnessMap: brushed, envMapIntensity: 1.15 }),
    board: new THREE.MeshStandardMaterial({ color: '#39433e', metalness: 0.62, roughness: 0.46, roughnessMap: brushed }),
    leakTray: new THREE.MeshStandardMaterial({ color: '#1d2522', metalness: 0.08, roughness: 0.52 }),
    pp: new THREE.MeshPhysicalMaterial({ color: '#ecefe9', roughness: 0.44, metalness: 0, clearcoat: 0.22, clearcoatRoughness: 0.55, sheen: 0.18 }),
    cellTray: new THREE.MeshStandardMaterial({ color: '#1f2b24', roughness: 0.58, metalness: 0.02 }),
    pet: hq
      ? new THREE.MeshPhysicalMaterial({ color: '#e6f3ee', roughness: 0.06, metalness: 0, transmission: 1, thickness: 0.004, ior: 1.45, specularIntensity: 1, clearcoat: 1, clearcoatRoughness: 0.05, transparent: true, depthWrite: false })
      : new THREE.MeshPhysicalMaterial({ color: '#cfe6dd', roughness: 0.1, transparent: true, opacity: 0.28, clearcoat: 1, depthWrite: false }),
    water: new THREE.MeshPhysicalMaterial({ color: '#58bfe6', roughness: 0.05, transparent: true, opacity: 0.16, depthWrite: false }),
    silicone: hq
      ? new THREE.MeshPhysicalMaterial({ color: '#eef4f0', roughness: 0.3, transmission: 0.72, thickness: 0.003, ior: 1.41, sheen: 0.55, sheenRoughness: 0.5, sheenColor: new THREE.Color('#ffffff'), transparent: true })
      : new THREE.MeshPhysicalMaterial({ color: '#e3ece6', roughness: 0.35, transparent: true, opacity: 0.6, sheen: 0.5 }),
    pe: new THREE.MeshStandardMaterial({ color: '#161a18', roughness: 0.45, metalness: 0.05 }),
    abs: new THREE.MeshStandardMaterial({ color: '#bcc2be', roughness: 0.58, metalness: 0.02 }),
    absDark: new THREE.MeshStandardMaterial({ color: '#2b312f', roughness: 0.48, metalness: 0.1 }),
    pcbBlue: new THREE.MeshStandardMaterial({ color: '#2154ae', roughness: 0.44, metalness: 0.2 }),
    pcbBlack: new THREE.MeshStandardMaterial({ color: '#161c19', roughness: 0.4, metalness: 0.25 }),
    pcbGreen: new THREE.MeshStandardMaterial({ color: '#1f5e3d', roughness: 0.45, metalness: 0.2 }),
    wood: new THREE.MeshStandardMaterial({ color: '#8f6d48', roughness: 0.78 }),
    bamboo: new THREE.MeshStandardMaterial({ color: '#ccb37d', roughness: 0.68 }),
    lens: new THREE.MeshPhysicalMaterial({ color: '#050607', roughness: 0.05, metalness: 0.6, clearcoat: 1 }),
    cup: new THREE.MeshPhysicalMaterial({ color: '#f4f4ef', roughness: 0.55, transmission: hq ? 0.25 : 0, thickness: 0.001 }),
    aluminium: new THREE.MeshStandardMaterial({ color: '#a0aaa4', metalness: 0.88, roughness: 0.30 }),

    // ---------- 精细植物材质（覆盖 0 未发芽 → 4 成苗） ----------
    seedRadish: new THREE.MeshPhysicalMaterial({ color: '#7d432e', roughness: 0.42, metalness: 0.02, clearcoat: 0.2, clearcoatRoughness: 0.5 }),
    seedPea: new THREE.MeshPhysicalMaterial({ color: '#c8cc84', roughness: 0.36, metalness: 0, clearcoat: 0.25, clearcoatRoughness: 0.45 }),
    seedHull: new THREE.MeshStandardMaterial({ color: '#5c3724', roughness: 0.72 }),
    shootHook: new THREE.MeshPhysicalMaterial({ color: '#ece0d6', roughness: 0.48, sheen: 0.25, sheenColor: new THREE.Color('#fff4e8') }),
    stemPea: new THREE.MeshPhysicalMaterial({ color: '#84c75c', roughness: 0.48, sheen: 0.25, sheenColor: new THREE.Color('#c8f2a8') }),
    leafPea: new THREE.MeshPhysicalMaterial({ color: '#4d9b3b', roughness: 0.42, sheen: 0.38, sheenColor: new THREE.Color('#b6eb9b'), side: THREE.DoubleSide }),
    tendrilPea: new THREE.MeshStandardMaterial({ color: '#9ed670', roughness: 0.46 }),
    stemRadish: new THREE.MeshPhysicalMaterial({ color: '#ebcecb', roughness: 0.46, sheen: 0.3, sheenColor: new THREE.Color('#f7dedc') }),
    leafRadish: new THREE.MeshPhysicalMaterial({ color: '#5fb344', roughness: 0.40, sheen: 0.35, sheenColor: new THREE.Color('#c8f5a6'), side: THREE.DoubleSide }),
    leafYoung: new THREE.MeshPhysicalMaterial({ color: '#9cd656', roughness: 0.44, sheen: 0.3, sheenColor: new THREE.Color('#e1ffb5'), side: THREE.DoubleSide }),

    floor: new THREE.MeshStandardMaterial({ color: '#0a120e', roughness: 0.92, metalness: 0 }),
    wall: new THREE.MeshStandardMaterial({ color: '#0c1612', roughness: 0.95 }),
  }
}

export function getMaterials(hq: boolean) {
  if (!cache || cache.hq !== hq) cache = build(hq)
  return cache
}
export type Mats = ReturnType<typeof getMaterials>

const DRY = new THREE.Color('#9a7752')
const WET = new THREE.Color('#3a271a')

/** 椰糠材质：颜色和湿润光泽跟土壤湿度（0 干 – 1 湿）走 */
export function soilMaterial(coir: THREE.Texture) {
  return new THREE.MeshPhysicalMaterial({ color: DRY.clone(), roughness: 0.95, bumpMap: coir, bumpScale: 1.3, roughnessMap: coir, clearcoat: 0, clearcoatRoughness: 0.4 })
}
export function applySoil(m: THREE.MeshPhysicalMaterial, wet: number) {
  const w = Math.min(1, Math.max(0, wet))
  m.color.copy(DRY).lerp(WET, w)
  m.roughness = 0.97 - 0.42 * w
  m.clearcoat = 0.45 * w * w
}

/** 管内水流：沿管长方向流动的水段，从 tail 到 front 之间可见 */
export function flowMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uFront: { value: 0 }, uTail: { value: 0 }, uLen: { value: 1 }, uColor: { value: new THREE.Color('#58bfe6') } },
    vertexShader: /* glsl */ `varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `uniform float uTime; uniform float uFront; uniform float uTail; uniform float uLen; uniform vec3 uColor;
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main(){
        float s = vUv.x * uLen;
        if (s > uFront || s < uTail) discard;
        float edge = smoothstep(0.0, 18.0, uFront - s) * smoothstep(0.0, 18.0, s - uTail);
        float dash = 0.55 + 0.45 * sin((s - uTime * 260.0) * 0.12);
        float rim = pow(1.0 - abs(dot(vN, vV)), 1.5);
        gl_FragColor = vec4(uColor * (0.6 + 0.9 * rim) * dash, (0.55 + 0.4 * rim) * edge);
      }`,
  })
}
