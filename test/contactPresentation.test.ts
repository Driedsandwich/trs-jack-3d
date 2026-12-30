import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { buildModelWithOverrides, getModel, type VariantId } from '../src/data'
import { classifyFromEvaluation } from '../src/model/topology'
import { useAppStore } from '../src/store/useAppStore'
import { CircuitPanel } from '../src/ui/CircuitPanel'
import { ContactTable } from '../src/ui/ContactTable'
import { Timeline } from '../src/ui/Timeline'

type Profile = {
  plugBasis: { source: string; evidenceGrade: string }
  events: { kind: string; label: string; depthMm: number }[]
  intervals: {
    nominalStartMm: number
    nominalEndMm: number
    circuitEdges: [string, string][]
    terminalToPlugNet: Record<string, string[]>
    breakStates: Record<string, string>
  }[]
}

function exportProfile(variant: VariantId): Profile {
  const out = mkdtempSync(join(tmpdir(), 'jack-profile-'))
  try {
    execFileSync(resolve('node_modules/.bin/vite-node'), [
      'scripts/exportHalfPlugProfile.ts', '--variant', variant, '--out', out,
    ])
    const slug = variant.toLowerCase().replace(/[^a-z0-9]+/g, '_')
    return JSON.parse(readFileSync(join(out, `half_plug_topology_profile.v3.${slug}.json`), 'utf8'))
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

function renderAt(variantId: VariantId, depthMm: number, component: () => ReactNode) {
  const initial = useAppStore.getInitialState()
  const saved = { ...initial }
  try {
    useAppStore.getState().setVariant(variantId)
    useAppStore.getState().setDepth(depthMm)
    Object.assign(initial, { variantId, depthMm: useAppStore.getState().depthMm })
    return renderToStaticMarkup(createElement(component))
  } finally {
    Object.assign(initial, saved)
    useAppStore.setState(saved, true)
  }
}

it('an exported switch path follows the ring switch when it opens and closes again', () => {
  const { intervals } = exportProfile('TRRS-CTIA|JACK-TRRS')
  for (const [depth, pinNets, state] of [
    [9.2, [], 'BREAK_OPEN'],
    [10.25, ['TIP'], 'BREAK_CLOSED'],
  ] as const) {
    const interval = intervals.find(i => i.nominalStartMm <= depth && depth < i.nominalEndMm)!
    const reached = new Set(['TERM:P5'])
    const queue = ['TERM:P5']
    for (const from of queue) {
      for (const [a, b] of interval.circuitEdges) {
        const to = a === from ? b : b === from ? a : undefined
        if (!to || reached.has(to)) continue
        reached.add(to)
        queue.push(to)
      }
    }
    expect([...reached].filter(n => n.startsWith('PLUG:')).map(n => n.slice(5))).toEqual(pinNets)
    expect(interval.terminalToPlugNet.P5).toEqual(pinNets)
    expect(interval.breakStates.BRK_TRRS_RING).toBe(state)
    expect(interval.breakStates.BRK_TRRS_TIP).toBe('BREAK_CLOSED')
  }
})

it('an exported OMTP insertion event reports the mismatch and the matching CTIA event stays normal', () => {
  const wrong = exportProfile('TRRS-OMTP|JACK-TRRS').events
  const good = exportProfile('TRRS-CTIA|JACK-TRRS').events
  expect(wrong.find(e => e.kind === 'WIRING_MISMATCH')?.label).toBe('接点の位置は一致・配線の規格が違う')
  expect(wrong.some(e => e.kind === 'ALL_SIGNALS_CORRECT')).toBe(false)
  expect(good.some(e => e.kind === 'ALL_SIGNALS_CORRECT')).toBe(true)
  expect(good.some(e => e.kind === 'WIRING_MISMATCH')).toBe(false)
})

it('the circuit explains a microphone-only connection and shows the selected return conductor', () => {
  const variant = 'TRRS-CTIA|JACK-TRRS'
  const micOnly = renderAt(variant, 2.4, CircuitPanel)
  expect(micOnly).toContain('Ring2=帰線')
  expect(micOnly).toContain('マイク端子だけが導通')
  expect(renderAt(variant, 6.4, CircuitPanel)).toContain('本来の Ring2')
  expect(renderAt(variant, 1, CircuitPanel)).toContain('どこも導通していない')
  expect(renderAt('TRRS-OMTP|JACK-TRRS', 6.4, CircuitPanel)).toContain('Sleeve=帰線')
})

it('a missing microphone in a four-pole pair is visible in the topology even with stereo working', () => {
  const m = buildModelWithOverrides('TRRS-CTIA|JACK-TRRS', {
    'trrs.jack.contact.sleeve.axialCenter': 2.85,
    'jack.contact.sleeve.padWidth': 0.4,
  })
  const e = m.evaluate(14)
  expect(e.circuit.terminalToPlugNet).toMatchObject({ P1: [], P2: ['RING2'], P3: ['RING'], P4: ['TIP'] })
  const topology = classifyFromEvaluation(m.jack.terminals, m.plug.netFunctions, e)
  expect(topology.topologyClass).toBe('wrong-conductor')
  expect(topology.openSignals).toEqual(['MIC'])
  const mixed = getModel('TRS|JACK-TRRS')
  expect(classifyFromEvaluation(mixed.jack.terminals, mixed.plug.netFunctions, mixed.evaluate(14)).topologyClass)
    .toBe('all-expected-functions-match')
})

it('the contact table shows the insulating face exactly at the Ring1 edge', () => {
  const row = (depth: number) => renderAt('TRRS-CTIA|JACK-TRRS', depth, ContactTable)
    .split('<tr>').find(markup => markup.includes('端子 P2'))!
  expect(row(12.789)).toContain('たわみ 0.350 mm')
  expect(row(12.79)).toContain('たわみ 0.200 mm')
  expect(row(12.79)).toContain('絶縁帯上')
  expect(row(12.791)).toContain('たわみ 0.200 mm')
})

it('a four-pole plug export identifies the drawing basis without claiming a single measured part', () => {
  const four = exportProfile('TRRS-CTIA|JACK-TRS')
  expect(four.plugBasis.source).toContain('SP-3544')
  expect(four.plugBasis.evidenceGrade).toBe('ASSUMPTION')
  const three = exportProfile('TRS|JACK-TRS')
  expect(three.plugBasis.evidenceGrade).toBe('DERIVED')
})

it('a closed four-pole switch stays in the same SVG lane when the other opens', () => {
  const tracks = (depth: number) => [...renderAt('TRRS-CTIA|JACK-TRRS', depth, CircuitPanel)
    .matchAll(/<path d="M \d+ (\d+) L (\d+) \d+ L \d+ (\d+) L /g)].map(m => m.slice(1))
  const both = tracks(10.25)
  const onlyTip = tracks(9.2)
  expect(both.map(([start, , end]) => [start, end])).toEqual([['95', '155'], ['125', '185']])
  expect(both[0][1]).not.toBe(both[1][1])
  expect(onlyTip).toEqual([both[1]])
  expect(tracks(13.6)).toEqual([])
})

it('the timeline cursor is still in range one nudge after withdrawing the plug', () => {
  const at = (depth: number) => renderAt('TRRS-CTIA|JACK-TRRS', depth, Timeline)
  const min = getModel('TRRS-CTIA|JACK-TRRS').clampDepth(-Infinity)
  const minMarkup = at(-200)
  expect(minMarkup).toContain(`aria-valuemin="${min}"`)
  const left = (html: string) => Number(html.match(/class="cursor" style="left:([^%]+)/)![1])
  expect(left(at(min + 0.25))).toBeGreaterThan(0)
  expect(left(at(min + 0.25))).toBeLessThan(2)
  expect(left(at(14))).toBe(100)
})

it('coincident events reserve separate height while retaining their depth on the timeline', () => {
  const variant = 'TRRS-CTIA|JACK-TRS'
  const markers = (html: string) => [...html.matchAll(/class="tick" style="([^"]+)" title="([^"]+)"/g)]
  const ticks = markers(renderAt(variant, 7, Timeline))
  const first = ticks.find(t => t[2].includes('最初の電気接触'))!
  const wrong = ticks.find(t => t[2].includes('最初の誤セグメント接触'))!
  const full = ticks.find(t => t[2].includes('完全挿入'))!
  const value = (tick: RegExpMatchArray, prop: string) => tick[1].split(';').find(s => s.startsWith(prop + ':'))
  expect(value(first, 'left')).toBe(value(wrong, 'left'))
  expect(value(first, 'top')).not.toBe(value(wrong, 'top'))
  expect(value(full, 'left')).toBe('left:100%')
  const selected = renderAt(variant, Number(first[2].split('mm')[0]), Timeline)
  expect(selected.indexOf('class="cursor"')).toBeLessThan(selected.indexOf('class="tick"'))
})
