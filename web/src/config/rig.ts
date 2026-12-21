// 数字孪生的全部尺寸（毫米）。来源：hardware/ 结构设计 v1、docs/playbook/04-shelf-assembly.md、05-water-path.md。
// 坐标：原点在架子投影中心的地面；x 向东（右），y 向上，z 向南（前，朝阳台外）。北墙在 -z，西墙在 -x。
// 实测尺寸不同时只改这里。

export type V3 = [number, number, number]

export const RIG = {
  shelf: {
    width: 450, depth: 300, height: 815,
    post: 19,                       // 方管边长
    boardThickness: 18,
    levels: [60, 400, 780],         // 下 / 中 / 上 三层板面高度
    lip: 22,                        // 板边翻边高度
  },
  /** 接水托盘（中层，盘下） */
  leakTray: { w: 420, d: 270, h: 22 },
  /** 两个育苗盒：白色底盘 + 6 格苗盘（东西 2 列 × 南北 3 格，长边朝前后，见 12-17 相机照片）。左盘方案一滴灌，右盘方案二底部浸灌。两盘都混种，见 planting */
  tray: {
    base: { w: 140, d: 190, h: 45 },   // 白色底盘
    cells: { cols: 2, rows: 3, w: 126, d: 176, h: 50, lift: 14 },   // 苗盘，抬高 lift（格底高于溢流口）
    gap: 30,                           // 两盘之间（BH1750 立在缝里）
    y: 400 + 22,                       // 放在接水托盘里
    z: 10,
    overflowHeight: 10,                // 底盘溢流口高度
  },
  /** 种法（12-17）：两盘都混种，每盘一列（3 格，前后排开）萝卜、一列豌豆；两支土壤探头都插在豌豆列中间那格。
   *  相机照片里滴灌盘在左、每盘左列是萝卜，所以萝卜列总在"靠滴灌盘那一侧"。孪生里滴灌盘在西，
   *  所以萝卜在每盘西列、豌豆在东列。这个相对关系不受照片是否镜像影响。 */
  planting: { westCol: 'radish', eastCol: 'pea' } as { westCol: 'pea' | 'radish'; eastCol: 'pea' | 'radish' },
  sprout: {
    perCell: 9,
    height: 55,                        // 仅示意，真实长势看相机照片
  },
  /** 饮料瓶水箱（下层左后） */
  tank: { radius: 78, height: 300, neck: 22, x: -135, z: -60 },
  pump: { radius: 18, height: 32 },
  /** 单向阀：泵出水口后约 10 cm，箭头朝三通 */
  checkValve: { offset: 100, length: 34, radius: 7 },
  tube: { outer: 4, inner: 3 },        // 6×8 硅胶管（半径 mm）
  /** 三通在中层后沿 */
  tee: { pos: [-20, 470, -118] as V3 },
  /** 灯带：两条东西向，中层上方前半部，离地约 650 */
  lights: { y: 650, zs: [40, 95], length: 400, width: 10, thickness: 4 },
  /** F22 电子盒：上层靠后居中，下垫 40 mm 木条 */
  ebox: { w: 160, d: 110, h: 90, y: 780 + 40, z: -80 },
  /** OV2640：上层板底、电子盒正下方，下垂约 5 cm，俯角约 65°，镜头朝南下方 */
  camera: { pos: [0, 780 - 18 - 50, -118] as V3, pitchDeg: 62, fovDeg: 120, frustumLen: 250 },
  bh1750: { stickHeight: 110 },
  sht31: { pos: [225 + 14, 400 + 200, -150 + 14] as V3 },
  powerbank: { w: 140, d: 70, h: 26, pos: [150, 780, 90] as V3 },
} as const

/** 管路（毫米坐标点，CatmullRom 平滑）。顺序 = 水流方向 */
export function tubePaths() {
  const { tank, tray, shelf } = RIG
  const tankTop = shelf.levels[0] + tank.height
  const mouth: V3 = [tank.x, tankTop + 30, tank.z]
  const backZ = -shelf.depth / 2 + 32
  const trayTop = tray.y + tray.base.h + tray.cells.lift + tray.cells.h
  const leftX = -(tray.gap / 2 + tray.base.w / 2)
  const rightX = tray.gap / 2 + tray.base.w / 2
  const tee = RIG.tee.pos
  const valveY = shelf.levels[0] + 40 + RIG.checkValve.offset
  return {
    /** 泵 → 单向阀 → 瓶口 → 左后立杆 → 中层后沿 → 三通 */
    main: [
      [tank.x, shelf.levels[0] + 40, tank.z], [tank.x, valveY, tank.z], [tank.x, tankTop - 40, tank.z], mouth,
      [-200, tankTop + 60, -128], [-205, 440, -128], [-160, 470, backZ - 4], tee,
    ] as V3[],
    /** 三通 → 左盘上方 U 形打孔管（6 格正上方） */
    dripLeft: [
      tee, [leftX - 10, 470, backZ], [leftX - 30, trayTop + 25, -70],
      [leftX - 30, trayTop + 25, 70], [leftX + 30, trayTop + 25, 70], [leftX + 30, trayTop + 25, -70],
    ] as V3[],
    /** 打孔管末端 → 可调滴头①（回水节流）→ 回水箱 */
    returnLeft: [
      [leftX + 30, trayTop + 25, -70], [leftX + 40, trayTop + 10, -112], [-215, 420, -132],
      [-215, tankTop + 40, -110], [tank.x + 20, tankTop + 26, tank.z + 6],
    ] as V3[],
    /** 三通 → 可调滴头② → 右盘白色底盘 */
    feedRight: [
      tee, [40, 470, backZ], [rightX - 40, tray.y + tray.base.h + 30, -78], [rightX - 40, tray.y + 20, -78],
    ] as V3[],
    /** 右盘底盘溢流口（1 cm）→ 回水箱 */
    overflowRight: [
      [rightX - 72, tray.y + tray.overflowHeight, -40], [rightX - 86, tray.y - 10, -100], [40, 405, -132],
      [-215, 400, -138], [-218, tankTop + 50, -100], [tank.x - 18, tankTop + 26, tank.z + 4],
    ] as V3[],
  }
}

/** 预设机位：相机位置和注视点（毫米） */
export const CAMERA_PRESETS = {
  overview: { label: '全景', key: '1', pos: [1080, 1020, 1480] as V3, target: [0, 420, 0] as V3 },
  canopy: { label: '特写', key: '2', pos: [240, 740, 520] as V3, target: [0, 515, 18] as V3 },
  front: { label: '正面', key: '3', pos: [0, 560, 1860] as V3, target: [0, 420, 0] as V3 },
  water: { label: '水路', key: '4', pos: [-1220, 720, 780] as V3, target: [-90, 330, -55] as V3 },
  // 俯视从前上方斜看，避开上层板挡住苗盘
  top: { label: '俯视', key: '5', pos: [0, 1520, 920] as V3, target: [0, 430, 0] as V3 },
} as const
export type PresetId = keyof typeof CAMERA_PRESETS
