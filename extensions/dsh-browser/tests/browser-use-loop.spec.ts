// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { runAction } from '../src/content/actions.ts'
import { ElementIds } from '../src/content/ids.ts'
import { buildSnapshot, renderSnapshot, type SnapshotBudget } from '../src/content/snapshot.ts'
import { formatElementRef, parseElementRef } from '../src/shared/element-ref.ts'
import { normalizeBrowserCall } from '../src/background/browser-call.ts'
import { parsePageKeyRequest } from '../src/background/page-key.ts'
import { parsePagePointerRequest } from '../src/background/page-pointer.ts'
import { dispatchPageWorldPointer } from '../src/content/page-pointer.ts'
import { dispatchPageWorldKey } from '../src/shared/keyboard.ts'

const BUDGET: SnapshotBudget = { maxItems: 20, maxForms: 10, maxHiddenForms: 10, maxChars: 8_000 }

function layout(el: Element): void {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ width: 80, height: 24, top: 0, left: 0, bottom: 24, right: 80, x: 0, y: 0, toJSON() { return {} } }),
  })
  ;(el as HTMLElement).scrollIntoView = () => {}
}

describe('BrowserUse loop', () => {
  it('formats and parses stable refs', () => {
    expect(formatElementRef(12)).toBe('e12')
    expect(formatElementRef(4, 3)).toBe('f3e4')
    expect(parseElementRef('f3e4')).toEqual({ frameId: 3, id: 4 })
    expect(parseElementRef('nope')).toBeUndefined()
  })

  it('renders snapshot refs and clicks by ref', async () => {
    document.body.innerHTML = '<button id="go">Go</button>'
    const button = document.getElementById('go')!
    layout(button)
    let clicked = false
    button.addEventListener('click', () => { clicked = true })
    const ids = new ElementIds()
    const view = buildSnapshot(ids, { budget: BUDGET }, null)
    const ref = formatElementRef(ids.indexOf(button)!)
    expect(renderSnapshot(view, false)).toContain(`[ref=${ref}]`)

    const result = await runAction('browser_click', { ref }, { ids, budget: BUDGET })
    expect(clicked).toBe(true)
    expect(result.text).toContain('Clicked')

    button.remove()
    buildSnapshot(ids, { budget: BUDGET }, view)
    await expect(runAction('browser_click', { ref }, { ids, budget: BUDGET }))
      .rejects.toThrow(/stale or unknown/)
  })

  it('fills, hovers, and selects by ref', async () => {
    document.body.innerHTML = `
      <input id="name" />
      <button id="tip">Tip</button>
      <select id="pick"><option value="a">A</option><option value="b">B</option></select>
    `
    for (const el of document.querySelectorAll('input, button, select')) layout(el)
    const ids = new ElementIds()
    buildSnapshot(ids, { budget: BUDGET }, null)
    const input = document.getElementById('name') as HTMLInputElement
    const select = document.getElementById('pick') as HTMLSelectElement
    const tip = document.getElementById('tip')!
    let hovered = false
    tip.addEventListener('mouseover', () => { hovered = true })

    await runAction('browser_fill', { ref: formatElementRef(ids.indexOf(input)!), text: 'Ada' }, { ids, budget: BUDGET })
    expect(input.value).toBe('Ada')
    await runAction('browser_hover', { ref: formatElementRef(ids.indexOf(tip)!) }, { ids, budget: BUDGET })
    expect(hovered).toBe(true)
    await runAction('browser_select_option', {
      ref: formatElementRef(ids.indexOf(select)!),
      values: ['b'],
    }, { ids, budget: BUDGET })
    expect(select.value).toBe('b')
  })

  it('maps aligned tool names onto the internal dispatch names', () => {
    const press = normalizeBrowserCall({ id: '1', name: 'browser_press_key', args: { key: 'Enter', ref: 'f2e9' } })
    expect(press).toMatchObject({ name: 'browser_press', args: { key: 'Enter', ref: 'f2e9', frame: 2, index: 9 } })
    const tabs = normalizeBrowserCall({ id: '2', name: 'browser_tabs', args: { action: 'select', tabId: 17 } })
    expect(tabs).toMatchObject({ name: 'browser_follow_tab', args: { tabId: 17 } })
    const shot = normalizeBrowserCall({ id: '3', name: 'browser_take_screenshot', args: {} })
    expect(shot).toMatchObject({ name: 'browser_screenshot' })
  })

  it('fires React-compatible Enter (keyCode 13) on type submit and press_key', async () => {
    document.body.innerHTML = '<input id="todo" />'
    const input = document.getElementById('todo') as HTMLInputElement
    layout(input)
    const ids = new ElementIds()
    buildSnapshot(ids, { budget: BUDGET }, null)
    const ref = formatElementRef(ids.indexOf(input)!)
    const seen: Array<{ type: string; key: string; keyCode: number; code: string }> = []
    input.addEventListener('keydown', (event) => {
      seen.push({
        type: 'keydown',
        key: event.key,
        keyCode: event.keyCode,
        code: event.code,
      })
    })

    await runAction('browser_type', { ref, text: 'buy milk', submit: true }, { ids, budget: BUDGET })
    expect(input.value).toBe('buy milk')
    expect(seen.some((entry) => entry.type === 'keydown' && entry.key === 'Enter' && entry.keyCode === 13 && entry.code === 'Enter')).toBe(true)

    seen.length = 0
    await runAction('browser_press_key', { ref, key: 'Enter' }, { ids, budget: BUDGET })
    expect(seen).toEqual([expect.objectContaining({ key: 'Enter', keyCode: 13, code: 'Enter' })])
  })

  it('dispatches page-world Enter with keyCode 13 on the marked target', () => {
    document.body.innerHTML = '<input id="todo" data-dsh-key="abc123" />'
    const input = document.getElementById('todo') as HTMLInputElement
    let keyCode = -1
    input.addEventListener('keydown', (event) => { keyCode = event.keyCode })
    expect(dispatchPageWorldKey('abc123', 'Enter', 'Enter', 13, false, false, false, false, true, true)).toBe(true)
    expect(keyCode).toBe(13)
    expect(parsePageKeyRequest({
      type: 'DSH_PAGE_KEY',
      token: 'abc123',
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      modifiers: [],
      keydown: true,
      keyup: true,
    })).toMatchObject({ token: 'abc123', keyCode: 13 })
    expect(parsePageKeyRequest({ type: 'DSH_PAGE_KEY', token: '', key: 'Enter', code: 'Enter', keyCode: 13 })).toBeUndefined()
  })

  it('dispatches a page-world right click as a context menu', () => {
    document.body.innerHTML = '<div id="cell" data-dsh-pointer="abc123">cell</div>'
    const cell = document.getElementById('cell')!
    const seen: string[] = []
    cell.addEventListener('contextmenu', (event) => { seen.push(`contextmenu:${event.button}`) })
    cell.addEventListener('click', () => { seen.push('click') })
    expect(dispatchPageWorldPointer('abc123', 2, 1, false, false, false, false, Number.NaN, Number.NaN)).toBe(true)
    expect(seen).toEqual(['contextmenu:2'])
    expect(parsePagePointerRequest({
      type: 'DSH_PAGE_POINTER',
      token: 'abc123',
      button: 2,
      clicks: 1,
      modifiers: [],
    })).toMatchObject({ token: 'abc123', button: 2, clicks: 1 })
    expect(parsePagePointerRequest({ type: 'DSH_PAGE_POINTER', token: '', button: 2, clicks: 1 })).toBeUndefined()
  })
})
