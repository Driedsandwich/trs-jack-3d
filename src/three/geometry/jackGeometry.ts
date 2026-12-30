/**
 * ジャックの 3D 形状生成。
 *
 * 単位: 1 unit = 1 mm。ジャック前面基準面が X = 0、奥が +X。
 * 半径方向の基準は Y (角度 0deg = +Y)。
 *
 * 外形はデータシートの寸法図から作る。内部接点ばねはメーカー外形 CAD には
 * 含まれないため、回路図と一般的な板ばね構造から独自に起こしたものである
 * (根拠区分 = ASSUMPTION / DERIVED)。仕様 §4.3。
 */

import * as THREE from 'three'
import type { Dimensions, ResolvedJack, ResolvedJackContact } from '../../model/resolve'

export const RADIAL_SEGMENTS = 48

// ---------------------------------------------------------------------------
// ハウジング
// ---------------------------------------------------------------------------

export interface JackHousingGeometries {
  /** 前部: 挿入穴が貫通している絶縁ハウジング */
  frontShell: THREE.ExtrudeGeometry
  /** 後部: 中実の絶縁ハウジング */
  rearShell: THREE.BoxGeometry
  rearShellX: number
  /** 金属ブッシング (入口部) */
  bushing: THREE.CylinderGeometry
  bushingX: number
  /** ボア内壁 (プラグを案内する絶縁バレル) */
  bore: THREE.CylinderGeometry
  boreX: number
  boreDepth: number
  /** 基板 (アングル型なので下面に出る) */
  pcb: THREE.BoxGeometry
}

export function buildJackHousing(jack: ResolvedJack): JackHousingGeometries {
  const { widthMm: W, heightMm: H, depthMm: D, axisHeightFromPcbMm: axisH } = jack.housing
  const boreR = jack.entryBoreDiameterMm / 2
  // ボアは停止面まで。停止面 = 完全挿入深度。
  const boreDepth = jack.fullInsertionDepthMm

  // 矩形断面 + 円穴 を X 方向に押し出す
  const shape = new THREE.Shape()
  // 回転後に +X が −Z を向く。挿入穴の中心を原点のまま保つ。
  const left = jack.housing.axisOffsetFromEdgeMm
  const right = W - left
  const yBottom = -axisH
  const yTop = H - axisH
  shape.moveTo(-right, yBottom)
  shape.lineTo(left, yBottom)
  shape.lineTo(left, yTop)
  shape.lineTo(-right, yTop)
  shape.closePath()
  const hole = new THREE.Path()
  hole.absarc(0, 0, boreR, 0, Math.PI * 2, false)
  shape.holes.push(hole)

  // 絶縁ハウジング本体はローレットナットの後ろから始まる
  const nose = jack.noseLengthMm
  const frontLen = Math.max(0.5, boreDepth - nose)
  const frontShell = new THREE.ExtrudeGeometry(shape, {
    depth: frontLen,
    bevelEnabled: false,
    curveSegments: RADIAL_SEGMENTS,
  })
  // ExtrudeGeometry は +Z に押し出す。+Z → +X へ倒し、ナットの後ろへ移動する。
  frontShell.rotateY(Math.PI / 2)
  frontShell.translate(nose, 0, 0)
  frontShell.computeVertexNormals()

  const rearDepth = Math.max(0.5, D - boreDepth)
  const rearShell = new THREE.BoxGeometry(rearDepth, H, W)
  rearShell.translate(0, H / 2 - axisH, W / 2 - left)
  const rearShellX = boreDepth + rearDepth / 2

  // ローレットナット (CuZn ニッケルめっき)。Sleeve 側の金属部でもある。
  const bushing = new THREE.CylinderGeometry(
    jack.nutDiameterMm / 2,
    jack.nutDiameterMm / 2,
    nose,
    24,
    1,
    true,
  )
  bushing.rotateZ(-Math.PI / 2)

  const bore = new THREE.CylinderGeometry(boreR, boreR, boreDepth, RADIAL_SEGMENTS, 1, true)
  bore.rotateZ(-Math.PI / 2)

  const pcb = new THREE.BoxGeometry(D + 5, 1.2, W + 4)

  return {
    frontShell,
    rearShell,
    rearShellX,
    bushing,
    bushingX: nose / 2,
    bore,
    boreX: boreDepth / 2,
    boreDepth,
    pcb,
  }
}

// ---------------------------------------------------------------------------
// 接点ばね
// ---------------------------------------------------------------------------

/** 板ばねの断面プロファイル (軸位置 X, 内面半径 R) */
export interface LeafPathPoint {
  x: number
  r: number
}

export interface SpringGeometry {
  contactId: string
  /** 根元を原点に平行移動済みの板ばね形状 */
  geometry: THREE.ExtrudeGeometry
  /** 根元のワールド位置 (角度配置前の XY 平面上) */
  rootX: number
  rootR: number
  /** 根元から接触パッドまでの軸方向距離 (たわみ→回転角の換算に使う) */
  armLengthMm: number
  angularPositionDeg: number
  /** ブレーク接点の固定パッド (存在する場合) */
  breakPad: {
    id: string
    geometry: THREE.BoxGeometry
    x: number
    r: number
    /** 根元からの距離。ここのギャップが開く */
    leverMm: number
  } | null
  /** 端子へ降りるリード */
  lead: { geometry: THREE.BoxGeometry; x: number; r: number }
  path: LeafPathPoint[]
}

export interface SpringBuildOptions {
  /** 板厚 [mm] */
  thicknessMm: number
  /** 板幅 (円周方向) [mm] */
  widthMm: number
  /** 根元の半径 [mm] */
  rootRadiusMm: number
  /** 前側の立ち上がり (リードイン) の高さ [mm] */
  leadInRiseMm: number
  /** 前側リードインの長さ [mm] */
  leadInLengthMm: number
}

/** 内面ポリラインから、板厚を持った閉じた 2D シェイプを作る */
function leafShape(path: LeafPathPoint[], thickness: number): THREE.Shape {
  const s = new THREE.Shape()
  s.moveTo(path[0].x, path[0].r)
  for (let i = 1; i < path.length; i++) s.lineTo(path[i].x, path[i].r)
  for (let i = path.length - 1; i >= 0; i--) s.lineTo(path[i].x, path[i].r + thickness)
  s.closePath()
  return s
}

export function buildContactSpring(
  contact: ResolvedJackContact,
  opts: SpringBuildOptions,
): SpringGeometry {
  const xc = contact.axialCenterMm
  const rFree = contact.freeRadiusMm
  const halfPad = contact.padWidthMm / 2

  // 4極の既定値では端子がパッドの真上にあり、端子を支点にすると腕の長さが 0 になる。
  // 描画専用の近似として、パッドの奥にリードインと同じ長さの腕を描き、
  // 固定リードを端子から支点まで延ばす。接触位置と端子位置は動かさない。
  const root = contact.rootAxialMm
  const edge = xc + halfPad
  const xr = Math.max(root, edge + opts.leadInLengthMm)
  if (xr <= xc) {
    throw new Error(
      `接点 ${contact.id}: 根元 (${xr}) は接触点 (${xc}) より奥になければならない`,
    )
  }

  // 内面のポリライン。奥 (根元) → 手前 (リードイン) の順。
  // 前方に向かって半径を絞り、接触パッドで平坦、さらに前方でプラグを迎えるため外へ開く。
  // ブレーク接点を平らな部分で受ける。斜面の中央に箱を置くと
  // 無挿入でも片端が板に食い込み、もう片端はボアへ突き出てしまう。
  const xb = (edge + xr) / 2
  const padSize = Math.min(0.6, (xr - edge) / 3)
  const seat = opts.rootRadiusMm - 0.4
  const path: LeafPathPoint[] = [
    { x: xr, r: opts.rootRadiusMm },
    { x: xb + padSize / 2, r: seat },
    { x: xb - padSize / 2, r: seat },
    { x: xc + halfPad, r: rFree },
    { x: xc - halfPad, r: rFree },
    { x: xc - halfPad - opts.leadInLengthMm, r: rFree + opts.leadInRiseMm },
  ].sort((a, b) => a.x - b.x)

  const shape = leafShape(path, opts.thicknessMm)
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: opts.widthMm,
    bevelEnabled: false,
    curveSegments: 4,
  })
  // 円周方向に中心合わせ。根元を原点へ。
  geometry.translate(-xr, -opts.rootRadiusMm, -opts.widthMm / 2)
  geometry.computeVertexNormals()

  // 1 mm あたりの変位を頂点に持たせる。根元は固定し、パッドとリードインは
  // 軸位置を保って平行に動かす。ブレーク側は開放時だけ浮き上がる。
  const pos = geometry.getAttribute('position')
  const lift = new THREE.BufferAttribute(new Float32Array(pos.count * 3), 3)
  const bend = new THREE.BufferAttribute(new Float32Array(pos.count * 3), 3)
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) + xr
    if (x <= edge + 1e-5) lift.setY(i, 1)
    else if (x < xr - 1e-5) bend.setY(i, (xr - x) / (xr - xc))
  }
  geometry.morphTargetsRelative = true
  geometry.morphAttributes.position = [lift, bend]

  let breakPad: SpringGeometry['breakPad'] = null
  if (contact.breakContact) {
    breakPad = {
      id: contact.breakContact.id,
      geometry: new THREE.BoxGeometry(padSize, 0.35, opts.widthMm * 0.7),
      x: xb,
      // 板ばね内面のすぐ内側に頭が来るように配置 (無挿入時に接触)
      r: seat - 0.35 / 2,
      leverMm: xr - xb,
    }
  }

  const lead = {
    geometry: new THREE.BoxGeometry(0.8 + (xr - root), 0.5, opts.widthMm * 0.8),
    x: (root + xr) / 2,
    r: opts.rootRadiusMm + opts.thicknessMm / 2,
  }

  return {
    contactId: contact.id,
    geometry,
    rootX: xr,
    rootR: opts.rootRadiusMm,
    armLengthMm: xr - xc,
    angularPositionDeg: contact.angularPositionDeg,
    breakPad,
    lead,
    path,
  }
}

/**
 * たわみ量 [mm] から板ばねの回転角 [rad] を求める。
 * 根元まわりの剛体回転で近似する (板ばね全体が根元から曲がるという近似)。
 * 実際の片持ち梁は曲率分布を持つため、これは表示上の近似である。
 */
export function deflectionToRotation(deflectionMm: number, armLengthMm: number): number {
  return -Math.asin(Math.max(-0.9, Math.min(0.9, deflectionMm / armLengthMm)))
}

// ---------------------------------------------------------------------------
// 端子
// ---------------------------------------------------------------------------

export interface TerminalGeometry {
  terminalId: string
  geometry: THREE.BufferGeometry
  position: THREE.Vector3
}

/**
 * 端子の 3D 位置。図面の基板レイアウト図に記載された実位置を使う
 * (軸位置は前面基準面から、横位置は軸中心から)。
 *
 * 2026-07-31 まで 2.5mm の等間隔で並べていた。実位置がデータ層にあるのに
 * 使っていなかったため、「端子3 が軸の左 (−5.05) にあるから Tip 接点は
 * 270deg」という角度の導出を画面で確かめられなかった。
 *
 * 位置の分からない端子だけは、従来どおり等間隔で置いて外観を保つ。
 */
export function buildTerminals(
  jack: ResolvedJack,
  pitchMm = 2.5,
  trrsDimensions?: Dimensions,
): TerminalGeometry[] {
  const n = jack.terminals.length
  const axisH = jack.housing.axisHeightFromPcbMm
  const boreR = jack.entryBoreDiameterMm / 2
  const startZ = -((n - 1) * pitchMm) / 2
  // 端子も他の部品と同じく、ジャック前面基準面が X = 0。
  return jack.terminals.map((t, i) => {
    let axial = t.axialMm
    let lateral = t.lateralMm
    if (trrsDimensions) {
      // 4 極では同じ端子番号でも 3 極の位置を使わない。横位置は未定義。
      const key = `trrs.jack.terminal.p${t.pin}.axialCenter`
      axial = t.pin !== null && trrsDimensions.has(key) ? trrsDimensions.num(key) : null
      lateral = null
    }
    const x = axial ?? jack.housing.depthMm * 0.35 + (i % 2) * 1.6
    const z = lateral ?? startZ + i * pitchMm
    const width = 0.4
    const nearZ = Math.max(0, Math.abs(z) - width / 2)
    // プラグの通路に入る脚だけ、ボアの円弧より下で止める。
    const top = -Math.sqrt(Math.max(0, boreR ** 2 - nearZ ** 2))
    const bottom = Math.min(-axisH - 1.5, top)
    const g = new THREE.BoxGeometry(0.6, top - bottom, width)
    return {
      terminalId: t.id,
      geometry: g,
      position: new THREE.Vector3(x, (top + bottom) / 2, z),
    }
  })
}
