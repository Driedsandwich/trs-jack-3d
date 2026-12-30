import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Mesh, Ray, Vector3, type BufferGeometry } from 'three'
import { expect, it, vi } from 'vitest'
import { getModel, type VariantId } from '../src/data'
import { useAppStore, type AppState } from '../src/store/useAppStore'
import { DEFAULT_CAMERA, Scene } from '../src/three/Scene'

vi.mock('@react-three/fiber', async (original) => ({
  ...await original<typeof import('@react-three/fiber')>(),
  useFrame: () => null,
  useThree: (select = (state: { size: { width: number; height: number } }) => state) =>
    select({ size: { width: 800, height: 600 } }),
}))

type SceneNode = {
  name?: string
  position?: [number, number, number]
  rotation?: [number, number, number]
  geometry?: BufferGeometry
  morphTargetInfluences?: number[]
  children?: ReactNode
}
function capture(state: Partial<AppState>) {
  const initial = useAppStore.getInitialState()
  const saved = { ...initial }
  const nodes: SceneNode[] = []
  const visit = (node: ReactNode) => {
    if (!isValidElement<SceneNode>(node)) return
    nodes.push(node.props)
    if (typeof node.type === 'function') {
      const Component = node.type as (props: SceneNode) => ReactNode
      visit(Component(node.props))
    }
    Children.forEach(node.props.children, visit)
  }
  function Observe() {
    // Descend through the live scene's Canvas content without creating a WebGL context.
    Children.forEach(Scene().props.children, visit)
    return null
  }
  try {
    Object.assign(initial, state)
    renderToStaticMarkup(createElement(Observe))
    return nodes
  } finally {
    Object.assign(initial, saved)
  }
}

function part(nodes: SceneNode[], name: string) {
  const found = nodes.find(p => p.name === name)
  if (!found) throw new Error(`Missing scene object ${name}`)
  return found
}

function localBounds(node: SceneNode) {
  node.geometry!.computeBoundingBox()
  return node.geometry!.boundingBox!.clone().translate(new Vector3(...(node.position ?? [0, 0, 0])))
}

it('resolved four-pole terminal positions agree with the model and with the displayed break pins', () => {
  const variantId = 'TRRS-OMTP|JACK-TRRS'
  const rendered = capture({ variantId, depthMm: 4, viewMode: 'section' })
  const terminals = getModel(variantId).jack.terminals.filter(t => t.id === 'P5' || t.id === 'P6')
  expect(terminals.map(t => t.axialMm)).toEqual([12.5, 13.5])
  expect(terminals.map(t => t.lateralMm)).toEqual([null, null])
  expect(terminals.map(t => part(rendered, 'terminal-' + t.id).position![0])).toEqual([12.5, 13.5])
  expect(getModel().jack.terminals.find(t => t.id === 'T5')?.axialMm).toBe(12)
})

it('the spring pad and the marker track a worn contact in a partially exploded view', () => {
  const variantId = 'TRRS-CTIA|JACK-TRRS'
  const depthMm = 11.38
  const explodeAmount = 0.4
  const model = getModel(variantId)
  const faults = { ...useAppStore.getInitialState().faults, wear: 0.65 }
  const parts = capture({ variantId, depthMm, explodeAmount, faults })
  const spring = part(parts, 'spring-JC_RING')
  const mesh = Children.only(spring.children) as ReactElement<SceneNode>
  const deformed = new Mesh(mesh.props.geometry)
  if (mesh.props.morphTargetInfluences) deformed.morphTargetInfluences = mesh.props.morphTargetInfluences
  const marker = new Vector3(...part(parts, 'marker-JC_RING').position!)
  const contact = model.jack.contacts.find(c => c.id === 'JC_RING')!
  const radial = Math.hypot(marker.y, marker.z)
  const axis = new Vector3(0, 0, 1)
  const vertices = Array.from({ length: deformed.geometry.getAttribute('position').count }, (_, i) =>
    deformed.getVertexPosition(i, new Vector3())
      .applyAxisAngle(axis, spring.rotation?.[2] ?? 0)
      .add(new Vector3(...spring.position!)))
  for (const side of [-1, 1]) {
    const x = contact.axialCenterMm + side * contact.padWidthMm / 2
    expect(vertices.some(v => Math.hypot(v.x - x, v.y - radial) < 1e-5)).toBe(true)
  }
  expect(marker.x).toBeCloseTo(contact.axialCenterMm, 6)
  const result = model.evaluate(depthMm, faults).contacts.find(c => c.contactId === contact.id)!
  expect(radial).toBeCloseTo(
    contact.freeRadiusMm + faults.wear * model.contactCfg.wearRadiusGainMm +
      result.deflectionMm + explodeAmount * 5, 6,
  )
})

it('the fixed switch pad stays outside the bore and the spring lifts off only when the switch opens', () => {
  const variantId = 'TRRS-CTIA|JACK-TRRS'
  const model = getModel(variantId)
  const measure = (depthMm: number) => {
    const nodes = capture({ variantId, depthMm })
    const fixed = part(nodes, 'break-BRK_TRRS_RING')
    const spring = part(nodes, 'spring-JC_RING')
    const leaf = Children.only(spring.children) as ReactElement<SceneNode>
    const mesh = new Mesh(leaf.props.geometry)
    if (leaf.props.morphTargetInfluences) mesh.morphTargetInfluences = leaf.props.morphTargetInfluences
    const box = localBounds(fixed)
    const radius = (x: number) => mesh.getVertexPosition(x, new Vector3())
      .applyAxisAngle(new Vector3(0, 0, 1), spring.rotation?.[2] ?? 0)
      .add(new Vector3(...spring.position!))
    const face = Array.from({ length: mesh.geometry.getAttribute('position').count }, (_, x) => radius(x))
      .filter(v => Math.abs(v.x - box.min.x) < 1e-5 || Math.abs(v.x - box.max.x) < 1e-5)
    return { fixed: box, clearance: Math.min(...face.map(v => v.y - box.max.y)) }
  }
  const closed = measure(10.25)
  const opened = measure(9.2)
  const ringState = (depth: number) =>
    model.evaluate(depth).contacts.find(c => c.contactId === 'JC_RING')!.breakState
  expect(ringState(10.25)).toBe('BREAK_CLOSED')
  expect(ringState(9.2)).toBe('BREAK_OPEN')
  expect(closed.fixed.min.y).toBeGreaterThan(model.jack.entryBoreDiameterMm / 2)
  expect(opened.fixed).toEqual(closed.fixed)
  expect(closed.clearance).toBeCloseTo(0, 5)
  expect(opened.clearance).toBeGreaterThan(1e-5)
})

it('the stop face blocks the bore and the support meets it in the inserted OMTP view', () => {
  const variantId = 'TRRS-OMTP|JACK-TRRS'
  const model = getModel(variantId)
  const scene = capture({ variantId, depthMm: model.fullDepthMm, explodeAmount: 0 })
  const shoulder = part(scene, 'plug-shoulder')
  const shoulderBounds = localBounds(shoulder)
  const support = localBounds(part(scene, 'plug-support'))
  const positions = shoulder.geometry!.getAttribute('position')
  const face = Array.from({ length: positions.count }, (_, i) => new Vector3().fromBufferAttribute(positions, i))
    .filter(v => Math.abs(v.x + shoulder.position![0] - shoulderBounds.max.x) < 1e-5)
  expect(Math.max(...face.map(v => Math.hypot(v.y, v.z)))).toBeCloseTo(5, 5)
  expect(shoulderBounds.max.x + model.fullDepthMm).toBeCloseTo(0, 6)
  expect(support.max.x).toBeCloseTo(shoulderBounds.min.x, 6)
  expect(support.min.x).toBeCloseTo(localBounds(part(scene, 'plug-body')).max.x, 6)
})

it('both jack housing sections stay aligned to the offset entrance during disassembly', () => {
  const scene = capture({ variantId: 'TRRS-CTIA|JACK-TRS', explodeAmount: 0.6 })
  const front = localBounds(part(scene, 'jack-front-shell'))
  const rear = localBounds(part(scene, 'jack-rear-shell'))
  expect(front.max.z - front.min.z).toBeCloseTo(11.5, 6)
  expect(front.min.z).toBeCloseTo(-6, 6)
  expect(front.max.z).toBeCloseTo(5.5, 6)
  expect(rear.min.z).toBeCloseTo(front.min.z, 6)
  expect(rear.max.z).toBeCloseTo(front.max.z, 6)
  expect(rear.min.x - front.max.x).toBeCloseTo(0.6 * 6, 5)
})

it('the central terminal clears the insertion path while the lateral and board ends stay put', () => {
  const scene = capture({ variantId: 'TRRS-OMTP|JACK-TRS', depthMm: 12.4, viewMode: 'section' })
  const center = localBounds(part(scene, 'terminal-T1'))
  const lateral = localBounds(part(scene, 'terminal-T3'))
  expect(center.max.y).toBeCloseTo(-1.8, 5)
  expect(center.min.y).toBeCloseTo(-4.5, 5)
  expect(lateral.max.y).toBeCloseTo(0, 5)
  expect(lateral.min.y).toBeCloseTo(center.min.y, 5)
  const sleeve = localBounds(part(scene, 'plug-SLEEVE')).translate(new Vector3(12.4, 0, 0))
  expect(center.intersectsBox(sleeve)).toBe(false)
})

it('the Ring2 label moves with its own piece at an intermediate explode amount', () => {
  const variantId: VariantId = 'TRRS-OMTP|JACK-TRS'
  const center = (explodeAmount: number) => {
    const scene = capture({ variantId, showLabels: true, explodeAmount })
    const piece = localBounds(part(scene, 'plug-RING2')).getCenter(new Vector3())
    const text = scene.find(p => p.children === 'RING2')!
    return [piece.x, text.position![0]]
  }
  const [assembled, assembledLabel] = center(0)
  const [spread, spreadLabel] = center(0.63)
  expect(spread).toBeLessThan(assembled)
  expect(assembledLabel).toBeCloseTo(assembled, 6)
  expect(spreadLabel).toBeCloseTo(spread, 6)
})

it('the dimension view leaves room between the closest contact captions without moving their anchors', () => {
  const scene = capture({ variantId: 'TRRS-OMTP|JACK-TRRS', showDimensions: true, depthMm: 8.6 })
  const labels = ['JC_RING2 @4.74', 'JC_RING @7.50'].map(text =>
    scene.find(p => p.children === text)?.position)
  expect(labels[0]?.[0]).toBe(4.74)
  expect(labels[1]?.[0]).toBe(7.5)
  expect(Math.abs(labels[0]![1] - labels[1]![1])).toBeGreaterThan(0.55)
})

it('the plug diameter stays visible above the circuit board at full insertion', () => {
  const model = getModel('TRS|JACK-TRS')
  const scene = capture({ depthMm: model.fullDepthMm, showLabels: false, showDimensions: true })
  const caption = scene.find(node => node.children === `φ${model.plug.bodyDiameterMm.toFixed(2)} mm`)!
  const captionPosition = new Vector3(...caption.position!)
  const cameraPosition = new Vector3(...DEFAULT_CAMERA)
  const sightLine = new Ray(cameraPosition, captionPosition.clone().sub(cameraPosition).normalize())
  const boardHit = sightLine.intersectBox(localBounds(part(scene, 'pcb')), new Vector3())
  expect(boardHit === null || boardHit.distanceTo(cameraPosition) > captionPosition.distanceTo(cameraPosition))
    .toBe(true)
})
