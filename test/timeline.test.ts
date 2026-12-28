// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../src/store/useAppStore'
import { Timeline } from '../src/ui/Timeline'

describe('イベントマーカーの接点位置と配線', () => {
  it.each([
    ['TRS|JACK-TRS', 'ok'],
    ['TRS|JACK-TRRS', null],
    ['TRRS-CTIA|JACK-TRS', null],
    ['TRRS-CTIA|JACK-TRRS', 'ok'],
    ['TRRS-OMTP|JACK-TRS', null],
    ['TRRS-OMTP|JACK-TRRS', 'warn'],
  ] as const)('%s の印と一覧の行を描画する', (variant, severity) => {
    const original = '全接点が正規接続'
    const mismatch = '接点の位置は一致・配線の規格が違う'
    const container = document.createElement('div')
    const root = createRoot(container)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    try {
      useAppStore.getState().setVariant(variant)
      act(() => root.render(createElement(Timeline)))

      const marker = [...container.querySelectorAll<HTMLElement>('.tick')].find(
        (tick) => tick.title.endsWith(original) || tick.title.endsWith(mismatch),
      )
      const title = [...container.querySelectorAll<HTMLElement>('tbody td span')].find(
        (span) => span.textContent === original || span.textContent === mismatch,
      )
      if (severity === null) {
        expect(marker).toBeUndefined()
        expect(title).toBeUndefined()
        return
      }

      const label = severity === 'warn' ? mismatch : original
      const detail = severity === 'warn'
        ? 'マイクと帰線 (GND) の並びが逆です。'
        : 'Tip/Ring/Sleeve の全てが対応する導体に安定接触した'
      const color = severity === 'warn' ? 'rgb(245, 158, 11)' : 'rgb(34, 197, 94)'
      const depth = title?.closest('tr')?.querySelector('button')?.textContent?.trim()
      expect({
        markerTitle: marker?.title,
        markerColor: marker?.style.background,
        rowTitle: title?.textContent,
        rowDetail: title?.nextElementSibling?.textContent,
        rowColor: title?.style.color,
      }).toEqual({
        markerTitle: `${depth}mm — ${label}`,
        markerColor: color,
        rowTitle: label,
        rowDetail: detail,
        rowColor: color,
      })
    } finally {
      act(() => root.unmount())
      useAppStore.setState(useAppStore.getInitialState(), true)
      vi.unstubAllGlobals()
    }
  })
})
