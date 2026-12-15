/**
 * Feishu / Lark cloud-doc helpers for path C (browser control).
 *
 * Detect the doc editor, convert visible block DOM into Markdown, and focus
 * the editable surface so a paste can land. This is intentionally DOM-based —
 * not the Open API — and only covers common block types that survive in the
 * rendered editor.
 *
 * @module
 */

const DOC_HOST_RE = /(^|\.)((feishu|larksuite|larkoffice)\.cn|(feishu|larksuite|larkoffice)\.com)$/i
const DOC_PATH_RE = /\/(docx|wiki|docs|doc)\b/i

const DOC_ROOT_SELECTORS = [
  '#docx',
  '[class*="docx-editor"]',
  '[class*="wiki-content"]',
  '[data-testid="doc-editor"]',
  '.suite-markdown-container',
  '.doc-content',
  '[role="main"]',
] as const

const EDITOR_SELECTORS = [
  '[data-testid="doc-editor"] [contenteditable="true"]',
  '#docx [contenteditable="true"]',
  '[class*="docx-editor"] [contenteditable="true"]',
  '[class*="wiki-content"] [contenteditable="true"]',
  '.lark-editor [contenteditable="true"]',
  '[contenteditable="true"]',
] as const

const MAX_MARKDOWN_CHARS = 48_000

/** Whether the current page looks like a Feishu/Lark cloud document. */
export function isFeishuDocPage(href: string = location.href): boolean {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return false
  }
  if (!DOC_HOST_RE.test(url.hostname)) return false
  return DOC_PATH_RE.test(url.pathname)
}

/** First matching document content root, or null. */
export function findFeishuDocRoot(doc: ParentNode = document): HTMLElement | null {
  for (const selector of DOC_ROOT_SELECTORS) {
    const el = doc.querySelector(selector)
    const text = el instanceof HTMLElement ? (el.innerText ?? el.textContent ?? '').trim() : ''
    if (el instanceof HTMLElement && text !== '') return el
  }
  return null
}

/** Prefer an editable host inside the doc; fall back to the content root. */
export function findFeishuEditor(doc: Document = document): HTMLElement | null {
  const root = findFeishuDocRoot(doc) ?? doc.body
  for (const selector of EDITOR_SELECTORS) {
    const el = root.querySelector(selector)
    if (el instanceof HTMLElement && isEditableHost(el)) return el
  }
  if (root instanceof HTMLElement && isEditableHost(root)) return root
  return root instanceof HTMLElement ? root : null
}

function isEditableHost(el: HTMLElement): boolean {
  const attr = el.getAttribute('contenteditable')
  return attr === 'true' || attr === ''
}

/**
 * Convert the Feishu doc DOM into Markdown.
 * @param root - document content root; defaults to autodetection.
 * @returns markdown text (may be empty).
 */
export function feishuDomToMarkdown(root?: HTMLElement | null): string {
  const source = root ?? findFeishuDocRoot()
  if (source === null) return ''
  const blocks: string[] = []
  walkBlocks(source, blocks, 0)
  const joined = blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()
  if (joined.length <= MAX_MARKDOWN_CHARS) return joined
  return `${joined.slice(0, MAX_MARKDOWN_CHARS)}\n\n…(truncated)`
}

/** Focus the editor and place the caret roughly at the end when possible. */
export function focusFeishuEditor(doc: Document = document): HTMLElement | null {
  const editor = findFeishuEditor(doc)
  if (editor === null) return null
  editor.focus()
  try {
    const selection = doc.getSelection()
    if (selection !== null) {
      const range = doc.createRange()
      range.selectNodeContents(editor)
      range.collapse(false)
      selection.removeAllRanges()
      selection.addRange(range)
    }
  } catch {
    // Some Feishu hosts reject programmatic ranges; focus alone is still useful.
  }
  return editor
}

function walkBlocks(node: Node, out: string[], listDepth: number): void {
  if (node.nodeType === Node.TEXT_NODE) return
  if (!(node instanceof HTMLElement)) return

  if (shouldSkip(node)) return

  const blockType = node.getAttribute('data-block-type')?.toLowerCase() ?? ''
  const role = node.getAttribute('role') ?? ''

  if (isHeading(node, blockType)) {
    const level = headingLevel(node, blockType)
    const text = inlineMarkdown(node).trim()
    if (text !== '') out.push(`${'#'.repeat(level)} ${text}`)
    return
  }

  if (isCodeBlock(node, blockType)) {
    const lang = codeLanguage(node)
    const body = codeLines(node)
    out.push(`\`\`\`${lang}\n${body}\n\`\`\``)
    return
  }

  if (isQuote(node, blockType)) {
    const text = inlineMarkdown(node).trim()
    if (text !== '') out.push(text.split('\n').map((line) => `> ${line}`).join('\n'))
    return
  }

  if (isTodo(node, blockType)) {
    const checked = isTodoChecked(node)
    const text = inlineMarkdown(node).trim()
    if (text !== '') out.push(`- [${checked ? 'x' : ' '}] ${text}`)
    return
  }

  if (isListItem(node, blockType, role)) {
    const ordered = isOrderedListItem(node, blockType)
    const marker = ordered ? '1.' : '-'
    const indent = '  '.repeat(listDepth)
    const text = inlineMarkdown(node).trim()
    if (text !== '') out.push(`${indent}${marker} ${text}`)
    for (const child of node.children) walkBlocks(child, out, listDepth + 1)
    return
  }

  if (isTable(node)) {
    const md = tableToMarkdown(node)
    if (md !== '') out.push(md)
    return
  }

  if (isDivider(node, blockType)) {
    out.push('---')
    return
  }

  if (isParagraphLike(node, blockType)) {
    const text = inlineMarkdown(node).trim()
    if (text !== '') out.push(text)
    return
  }

  // Descend into structural wrappers without emitting a paragraph for the wrapper itself.
  for (const child of node.children) walkBlocks(child, out, listDepth)
}

function shouldSkip(el: HTMLElement): boolean {
  const tag = el.tagName.toLowerCase()
  if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'noscript') return true
  if (el.getAttribute('aria-hidden') === 'true') return true
  const cls = el.className?.toString?.() ?? ''
  if (/toolbar|sidebar|comment-panel|mention-panel|doc-header|navigation/i.test(cls)) return true
  return false
}

function isHeading(el: HTMLElement, blockType: string): boolean {
  if (/^H[1-6]$/.test(el.tagName)) return true
  return /heading|title/.test(blockType)
}

function headingLevel(el: HTMLElement, blockType: string): number {
  const fromTag = /^H([1-6])$/.exec(el.tagName)
  if (fromTag !== null) return Number(fromTag[1])
  const fromType = /heading\s*([1-9])|h([1-9])/i.exec(blockType)
  if (fromType !== null) return Math.min(6, Number(fromType[1] ?? fromType[2]))
  return 2
}

function isCodeBlock(el: HTMLElement, blockType: string): boolean {
  if (el.tagName === 'PRE') return true
  return blockType.includes('code') || /code-block|ace-line/i.test(el.className?.toString?.() ?? '')
}

function codeLanguage(el: HTMLElement): string {
  const lang = el.getAttribute('data-language')
    ?? el.getAttribute('data-lang')
    ?? el.querySelector('[data-language]')?.getAttribute('data-language')
  return (lang ?? '').trim()
}

function codeLines(el: HTMLElement): string {
  const lines = el.querySelectorAll('.ace-line, .code-line, [class*="code-line"], [data-type="code-line"]')
  if (lines.length > 0) {
    const texts: string[] = []
    for (const line of lines) {
      const t = (line.textContent ?? '').replace(/\u00a0/g, ' ')
      if (texts.length > 0 && texts[texts.length - 1] === t) continue // Feishu often doubles display+buffer lines
      texts.push(t)
    }
    return texts.join('\n').replace(/\n+$/g, '')
  }
  return (el.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\n+$/g, '')
}

function isQuote(el: HTMLElement, blockType: string): boolean {
  return el.tagName === 'BLOCKQUOTE' || blockType.includes('quote') || /callout/i.test(blockType)
}

function isTodo(el: HTMLElement, blockType: string): boolean {
  return blockType.includes('todo') || blockType.includes('task') || el.querySelector('input[type="checkbox"]') !== null
}

function isTodoChecked(el: HTMLElement): boolean {
  const input = el.querySelector('input[type="checkbox"]')
  if (input instanceof HTMLInputElement) return input.checked
  return /checked|done|completed/i.test(el.className?.toString?.() ?? '')
    || el.getAttribute('aria-checked') === 'true'
}

function isListItem(el: HTMLElement, blockType: string, role: string): boolean {
  if (el.tagName === 'LI') return true
  if (role === 'listitem') return true
  return blockType.includes('bullet') || blockType.includes('ordered') || blockType.includes('list')
}

function isOrderedListItem(el: HTMLElement, blockType: string): boolean {
  if (blockType.includes('ordered') || blockType.includes('number')) return true
  return el.parentElement?.tagName === 'OL'
}

function isTable(el: HTMLElement): boolean {
  return el.tagName === 'TABLE' || el.getAttribute('role') === 'table' || el.getAttribute('data-block-type')?.includes('table') === true
}

function isDivider(el: HTMLElement, blockType: string): boolean {
  return el.tagName === 'HR' || blockType.includes('divider') || blockType.includes('separator')
}

function isParagraphLike(el: HTMLElement, blockType: string): boolean {
  if (el.tagName === 'P') return true
  if (blockType.includes('text') || blockType.includes('paragraph')) return true
  // Leaf-ish text containers that are not structural wrappers.
  if (el.children.length === 0 && (el.textContent ?? '').trim() !== '') return true
  return false
}

function tableToMarkdown(table: HTMLElement): string {
  const rows = [...table.querySelectorAll('tr, [role="row"]')]
  if (rows.length === 0) return ''
  const grid: string[][] = []
  for (const row of rows) {
    const cells = [...row.querySelectorAll('th, td, [role="columnheader"], [role="rowheader"], [role="gridcell"], [role="cell"]')]
    if (cells.length === 0) continue
    grid.push(cells.map((cell) => escapeCell(inlineMarkdown(cell).trim())))
  }
  if (grid.length === 0) return ''
  const width = Math.max(...grid.map((r) => r.length))
  const normalized = grid.map((r) => {
    const copy = [...r]
    while (copy.length < width) copy.push('')
    return copy
  })
  const header = normalized[0] ?? []
  const sep = header.map(() => '---')
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    ...normalized.slice(1).map((r) => `| ${r.join(' | ')} |`),
  ]
  return lines.join('\n')
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n+/g, ' ')
}

function inlineMarkdown(root: Node): string {
  let out = ''
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += (node.textContent ?? '').replace(/\u00a0/g, ' ')
      return
    }
    if (!(node instanceof HTMLElement)) return
    if (shouldSkip(node)) return
    const tag = node.tagName.toLowerCase()
    if (tag === 'br') {
      out += '\n'
      return
    }
    if (tag === 'a') {
      const href = node.getAttribute('href') ?? ''
      const label = (node.textContent ?? '').trim() || href
      out += href !== '' ? `[${label}](${href})` : label
      return
    }
    if (tag === 'code' && node.parentElement?.tagName !== 'PRE') {
      out += `\`${(node.textContent ?? '').replace(/`/g, '\\`')}\``
      return
    }
    if (tag === 'strong' || tag === 'b') {
      const inner = collectInline(node)
      if (inner !== '') out += `**${inner}**`
      return
    }
    if (tag === 'em' || tag === 'i') {
      const inner = collectInline(node)
      if (inner !== '') out += `*${inner}*`
      return
    }
    if (tag === 's' || tag === 'del') {
      const inner = collectInline(node)
      if (inner !== '') out += `~~${inner}~~`
      return
    }
    if (tag === 'img') {
      const alt = node.getAttribute('alt') ?? 'image'
      const src = node.getAttribute('src') ?? ''
      out += src !== '' ? `![${alt}](${src})` : `![${alt}]`
      return
    }
    for (const child of node.childNodes) walk(child)
  }
  walk(root)
  return out.replace(/[ \t]+\n/g, '\n').replace(/[ \t]{2,}/g, ' ')
}

function collectInline(el: HTMLElement): string {
  const parts: string[] = []
  for (const child of el.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) parts.push(child.textContent ?? '')
    else if (child instanceof HTMLElement) parts.push(inlineMarkdown(child))
  }
  return parts.join('').trim()
}
