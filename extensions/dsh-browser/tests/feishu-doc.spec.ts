// @vitest-environment jsdom
/**
 * Feishu DOM→Markdown conversion and page-gate helpers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runAction } from '../src/content/actions.ts'
import {
  feishuDomToMarkdown,
  findFeishuDocRoot,
  focusFeishuEditor,
  isFeishuDocPage,
} from '../src/content/feishu-doc.ts'
import type { ElementIds } from '../src/content/ids.ts'

const BUDGET = { maxItems: 20, maxForms: 10, maxHiddenForms: 5, maxChars: 2_000 }

function emptyIds(): ElementIds {
  return {
    indexOf: () => undefined,
    elementByIndex: () => undefined,
    assign: () => ({ added: 0, removed: 0 }),
  } as unknown as ElementIds
}

function stubLocation(href: string): void {
  const url = new URL(href)
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      href: url.href,
      hostname: url.hostname,
      pathname: url.pathname,
      origin: url.origin,
      protocol: url.protocol,
      search: url.search,
      hash: url.hash,
      toString: () => url.href,
    },
  })
}

beforeEach(() => {
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  stubLocation('https://example.com/')
  // jsdom lacks clipboard constructors; paste delivery only needs setData/getData.
  if (typeof DataTransfer === 'undefined') {
    class FakeDataTransfer {
      #data = new Map<string, string>()
      setData(type: string, value: string): void { this.#data.set(type, value) }
      getData(type: string): string { return this.#data.get(type) ?? '' }
    }
    vi.stubGlobal('DataTransfer', FakeDataTransfer)
  }
  if (typeof ClipboardEvent === 'undefined') {
    class FakeClipboardEvent extends Event {
      clipboardData: DataTransfer | null
      constructor(type: string, init: ClipboardEventInit = {}) {
        super(type, init)
        this.clipboardData = (init.clipboardData as DataTransfer | null | undefined) ?? null
      }
    }
    vi.stubGlobal('ClipboardEvent', FakeClipboardEvent)
  }
})

afterEach(() => {
  document.body.innerHTML = ''
  delete (Element.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView
})

describe('isFeishuDocPage', () => {
  it('accepts feishu/lark doc hosts and paths', () => {
    expect(isFeishuDocPage('https://my.feishu.cn/docx/Abc123')).toBe(true)
    expect(isFeishuDocPage('https://foo.larksuite.com/wiki/Tok')).toBe(true)
    expect(isFeishuDocPage('https://example.com/docx/x')).toBe(false)
    expect(isFeishuDocPage('https://my.feishu.cn/drive/home')).toBe(false)
  })
})

describe('feishuDomToMarkdown', () => {
  it('converts headings, lists, code, and links', () => {
    document.body.innerHTML = `
      <div id="docx">
        <h1>Title</h1>
        <p data-block-type="text">Hello <strong>world</strong> and <a href="https://example.com">link</a></p>
        <ul><li>One</li><li>Two</li></ul>
        <pre data-language="ts"><code>const x = 1</code></pre>
        <hr data-block-type="divider" />
      </div>
    `
    const md = feishuDomToMarkdown(findFeishuDocRoot())
    expect(md).toContain('# Title')
    expect(md).toContain('**world**')
    expect(md).toContain('[link](https://example.com)')
    expect(md).toContain('- One')
    expect(md).toContain('```ts')
    expect(md).toContain('const x = 1')
    expect(md).toContain('---')
  })
})

describe('browser_feishu_markdown action', () => {
  it('rejects non-Feishu pages', async () => {
    stubLocation('https://example.com/page')
    document.body.innerHTML = '<div id="docx"><p>x</p></div>'
    await expect(runAction('browser_feishu_markdown', { action: 'read' }, { ids: emptyIds(), budget: BUDGET }))
      .rejects.toMatchObject({ code: 'action-failed' })
  })

  it('reads Markdown from a Feishu-shaped page', async () => {
    stubLocation('https://my.feishu.cn/docx/DocId')
    document.body.innerHTML = `
      <div id="docx">
        <h2>Section</h2>
        <p data-block-type="paragraph">Body text</p>
      </div>
    `
    const result = await runAction('browser_feishu_markdown', { action: 'read' }, { ids: emptyIds(), budget: BUDGET })
    expect(result.text).toContain('## Section')
    expect(result.text).toContain('Body text')
  })

  it('pastes Markdown into the focused editor', async () => {
    stubLocation('https://my.feishu.cn/docx/DocId')
    document.body.innerHTML = `
      <div id="docx">
        <div contenteditable="true" id="editor">seed</div>
      </div>
    `
    const editor = document.getElementById('editor')!
    const pasted = vi.fn()
    editor.addEventListener('paste', (event) => {
      pasted(event.clipboardData?.getData('text/plain'))
      event.preventDefault()
    })
    const result = await runAction(
      'browser_feishu_markdown',
      { action: 'write', markdown: '# Hello\n\nworld' },
      { ids: emptyIds(), budget: BUDGET },
    )
    expect(focusFeishuEditor()).toBe(editor)
    expect(pasted).toHaveBeenCalledWith('# Hello\n\nworld')
    expect(result.text).toContain('Wrote')
    expect(result.text).toContain('Markdown')
  })

  it('requires markdown for write', async () => {
    stubLocation('https://my.feishu.cn/docx/DocId')
    document.body.innerHTML = '<div id="docx"><div contenteditable="true"></div></div>'
    await expect(runAction('browser_feishu_markdown', { action: 'write' }, { ids: emptyIds(), budget: BUDGET }))
      .rejects.toMatchObject({ code: 'bad-args' })
  })
})
