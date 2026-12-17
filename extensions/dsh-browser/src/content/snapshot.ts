/**
 * Text-only page snapshot: the model's entire view of the page.
 *
 * The browser tools use text snapshots, so the snapshot renders the page as
 * structured text under a hard character budget: URL/title, main content, a
 * numbered interactive inventory, and form fields (sensitive values masked).
 * `delta` mode returns only what changed since the last snapshot, and stable
 * element ids keep the model's addressing valid across snapshots.
 *
 * @module
 */

import {
  accessibleName,
  collectHiddenForms,
  collectInteractive,
  formControlLabel,
  isInViewport,
  isVisible,
  mainText,
  pageText,
  truncate,
  type InteractiveSource,
} from './extract.ts'
import { ElementIds } from './ids.ts'
import { isSensitiveField, maskValue } from './privacy.ts'
import { formatElementRef } from '../shared/element-ref.ts'

/** Role label per element kind (model-facing vocabulary). */
function roleOf(el: Element, source: InteractiveSource): string {
  if (source === 'overlay') return 'option'
  if (source === 'heuristic') return 'clickable'
  const role = el.getAttribute('role')
  if (role !== null && role !== '') return role
  if (el instanceof HTMLAnchorElement) return 'link'
  if (el instanceof HTMLButtonElement) return 'button'
  if (el instanceof HTMLInputElement) {
    switch (el.type) {
      case 'checkbox': return 'checkbox'
      case 'radio': return 'radio'
      case 'button':
      case 'submit':
      case 'reset': return 'button'
      default: return 'textbox'
    }
  }
  if (el instanceof HTMLSelectElement) return 'combobox'
  if (el instanceof HTMLTextAreaElement) return 'textbox'
  if (el instanceof HTMLElement && el.isContentEditable) return 'contenteditable'
  return el.tagName.toLowerCase()
}

/** One numbered interactive element. */
interface InventoryItem {
  index: number
  role: string
  name: string
  disabled?: boolean
  checked?: boolean
  selected?: boolean
  href?: string
  inViewport: boolean
  /** How the element was discovered; omitted/`selector` is the CSS whitelist. */
  source?: InteractiveSource
  /** Nesting depth among heuristic pointer ancestors (rendered for self-correction). */
  depth?: number
}

/** One numbered form field with its (masked) value. */
interface FormFieldView {
  index: number
  label: string
  kind: string
  value: string
  masked: boolean
  checked?: boolean
  required?: boolean
  /** True when the control is visually hidden but still in the form inventory. */
  hidden?: boolean
}

/** One accessibility node in the model-facing tree. */
export interface SnapshotNode {
  index: number
  ref: string
  role: string
  name: string
  depth: number
  interactive: boolean
  disabled?: boolean
  checked?: boolean
  hidden?: boolean
  href?: string
  value?: string
  masked?: boolean
}

/** One page snapshot. */
export interface SnapshotView {
  version: number
  url: string
  title: string
  ready: 'complete' | 'loading'
  main: string
  items: InventoryItem[]
  forms: FormFieldView[]
  nodes: SnapshotNode[]
  frameId: number
  compact: boolean
  /** ids that changed since the last snapshot (delta mode). */
  changed: number[]
  /** ids that disappeared since the last snapshot (delta mode). */
  removed: number[]
  /** true when the inventory was renumbered (model should re-read ids). */
  reindexed: boolean
  /** Budget accounting: characters cut from main text and items/forms dropped by count caps. */
  truncated: { mainChars: number; itemsDropped: number; formsDropped: number }
  /** 总预算（渲染封顶用）。 */
  budgetChars: number
}

/** Snapshot budgets: negotiated with the plugin via hello caps. */
export interface SnapshotBudget {
  maxItems: number
  maxForms: number
  /** Cap on visually hidden form controls listed alongside visible forms. */
  maxHiddenForms: number
  maxChars: number
}

/** Options for one snapshot build. */
export interface SnapshotOptions {
  delta?: boolean
  region?: string
  interactive?: boolean
  compact?: boolean
  maxDepth?: number
  frameId?: number
  budget: SnapshotBudget
}

/** Headline for a link: same-origin relative path, else host + path. */
function hrefHeadline(href: string): string {
  try {
    const url = new URL(href, document.baseURI)
    return url.origin === location.origin ? `${url.pathname}${url.search}` : `${url.host}${url.pathname}`
  } catch {
    return href
  }
}

/**
 * Whether no ancestor hides the subtree by opacity.
 *
 * `opacity` does not inherit, so an element inside a faded-out subtree still
 * reports its own `opacity: 1` and keeps a non-zero rectangle. That is exactly
 * how a dismissable modal looks while it is closing or pre-rendered, so a
 * check that reads only the dialog itself would treat it as open and let its
 * invisible controls evict the ones actually on screen.
 *
 * The walk covers every `Element`, not only HTML: an HTML dialog can sit
 * inside an SVG `foreignObject`, and an SVG ancestor that fades the subtree
 * out hides it just as effectively. `display: none` and `visibility: hidden`
 * need no walk here: the first collapses the rectangle `isVisible` already
 * measures, and the second is inherited, so it is already visible in the
 * dialog's own computed style.
 *
 * @param el - candidate element.
 * @returns true when no ancestor fades the subtree out.
 */
function ancestorsRendered(el: Element): boolean {
  for (let node = el.parentElement; node !== null; node = node.parentElement) {
    if (getComputedStyle(node).opacity === '0') return false
  }
  return true
}

/**
 * Build a memoized "is this dialog open?" test.
 *
 * Openness depends only on the dialog, so the ancestor walk is evaluated once
 * per dialog rather than once per candidate element.
 *
 * @returns a predicate over dialog elements.
 */
function openDialogTest(): (dialog: Element) => boolean {
  const seen = new Map<Element, boolean>()
  return (dialog) => {
    let open = seen.get(dialog)
    if (open === undefined) {
      open = isVisible(dialog) && ancestorsRendered(dialog)
      seen.set(dialog, open)
    }
    return open
  }
}

/**
 * The open modal surface an element belongs to, if any.
 *
 * A modal makes everything behind it inert, so its controls are the real
 * interaction surface. It is also appended late in the DOM, which would
 * otherwise push it past the inventory cap on element-heavy pages and hide
 * the very controls the caller needs. A closed pre-rendered dialog is not
 * visible and must not be promoted.
 *
 * @param el - candidate element.
 * @param isOpen - memoized openness test for a dialog element.
 * @returns the owning open dialog, or null.
 */
function openDialogOf(el: Element, isOpen: (dialog: Element) => boolean): Element | null {
  const dialog = el.closest('[role="dialog"], [aria-modal="true"]')
  return dialog !== null && isOpen(dialog) ? dialog : null
}

function formFieldView(
  el: Element,
  index: number,
  label: string,
  hidden: boolean,
): FormFieldView | undefined {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) {
    return undefined
  }
  // CSS-hidden inventory can hold OTP/token/picker state; never echo those values.
  const masked = hidden || isSensitiveField(el)
  const checkable = el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')
  const value = checkable
    ? ''
    : el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
    ? el.value
    : el instanceof HTMLSelectElement
      ? selectedText(el)
      : ''
  return {
    index,
    label,
    kind: el instanceof HTMLInputElement ? el.type : el.tagName.toLowerCase(),
    value: masked ? maskValue(value) : value.slice(0, 120),
    masked,
    ...checkable ? { checked: el.checked } : {},
    ...el instanceof HTMLInputElement && el.required ? { required: true } : {},
    ...hidden ? { hidden: true } : {},
  }
}

/**
 * Build a snapshot of the current page.
 *
 * Reconciles the stable id registry, collects the inventory (dialog-first,
 * then viewport-first, capped), extracts main content (budgeted), and — in
 * delta mode — diffs against the previous snapshot.
 *
 * When `region` is set, main text and the interactive/form inventories are
 * scoped to that element for rendering, but the stable id registry is always
 * reconciled against the full document so out-of-region indexes stay valid.
 * Callers must resolve the selector first; this function throws when the
 * region is missing or the selector is invalid CSS.
 *
 * @param ids - the stable id registry (one per content-script lifetime).
 * @param options - delta flag, region selector, and negotiated budgets.
 * @param last - previous snapshot view, or null for the first snapshot.
 * @returns the snapshot view.
 */
export function buildSnapshot(ids: ElementIds, options: SnapshotOptions, last: SnapshotView | null): SnapshotView {
  const regionRoot = resolveRegionRoot(options.region)
  // Always reconcile ids against the full document so a region snapshot does not
  // drop out-of-region indexes (actions may still target them by prior numbers).
  const fullCollected = collectInteractive(document)
  const fullHiddenForms = collectHiddenForms(document)
  const treeNames = new Map<Element, string>()
  const fullTree = collectTreeElements(document, options, treeNames)
  const assignResult = ids.assign([
    ...fullCollected.map((entry) => entry.element),
    ...fullHiddenForms,
    ...fullTree,
  ])
  const collected = regionRoot instanceof Document
    ? fullCollected
    : collectInteractive(regionRoot)
  const sourceByElement = new Map(collected.map((entry) => [entry.element, entry.source]))
  const depthByElement = new Map(
    collected
      .filter((entry) => entry.depth !== undefined)
      .map((entry) => [entry.element, entry.depth!]),
  )
  const elements = collected.map((entry) => entry.element)
  const hiddenFormElements = regionRoot instanceof Document
    ? fullHiddenForms
    : collectHiddenForms(regionRoot)
  // 仅当有编号被回收时才提示「编号可能已变」：新增元素拿新号、旧号保持不变，
  // 模型仍可按旧号操作已有元素。只有 removed > 0（旧号腾出、后续可能复用）才
  // 构成真正的「重新编号」。
  const reindexed = assignResult.removed > 0

  // Prefer open dialogs, then the viewport, then the rest of the document. A
  // modal is inert behind its backdrop, so its controls must not compete with
  // the page for the inventory budget — otherwise a late-mounted dialog is
  // truncated away on element-heavy pages and the caller cannot dismiss it.
  const isOpenDialog = openDialogTest()
  const ordered = elements
    .map((el) => ({
      element: el,
      inViewport: isInViewport(el),
      inDialog: openDialogOf(el, isOpenDialog) !== null,
      // Deeper heuristic triggers beat shallow wrappers when budgets are tight.
      depth: depthByElement.get(el) ?? 0,
      source: sourceByElement.get(el) ?? 'selector',
    }))
    .sort((a, b) => Number(b.inDialog) - Number(a.inDialog)
      // Open picker/dropdown cells outrank page chrome.
      || Number(b.source === 'overlay') - Number(a.source === 'overlay')
      || Number(b.inViewport) - Number(a.inViewport)
      // Prefer selector hits over heuristics when both are equally visible.
      || Number(a.source === 'heuristic') - Number(b.source === 'heuristic')
      || b.depth - a.depth)

  // Cache accessible names so the inventory and the tree do not repeat the
  // same ARIA walk. Hidden form labels stay on their own map: formControlLabel
  // can differ from accessibleName.
  const hiddenNames = new Map<Element, string>()
  const nameOf = (element: Element, hidden = false): string => {
    const cache = hidden ? hiddenNames : treeNames
    let name = cache.get(element)
    if (name === undefined) {
      name = hidden ? formControlLabel(element) : accessibleName(element)
      cache.set(element, name)
    }
    return name
  }

  const items: InventoryItem[] = []
  for (const { element: el, inViewport } of ordered.slice(0, options.budget.maxItems)) {
    const index = ids.indexOf(el)
    if (index === undefined) continue
    const source = sourceByElement.get(el) ?? 'selector'
    const depth = depthByElement.get(el)
    const item: InventoryItem = {
      index,
      role: roleOf(el, source),
      name: nameOf(el),
      inViewport,
      ...source === 'heuristic' || source === 'overlay' ? { source } : {},
      ...depth !== undefined ? { depth } : {},
    }
    if (el instanceof HTMLButtonElement && el.disabled) item.disabled = true
    if (el instanceof HTMLInputElement) {
      if (el.disabled) item.disabled = true
      if (el.type === 'checkbox' || el.type === 'radio') item.checked = el.checked
    }
    const ariaChecked = el.getAttribute('aria-checked')
    if (ariaChecked === 'true' || ariaChecked === 'false') item.checked = ariaChecked === 'true'
    if (el instanceof HTMLOptionElement && el.selected) item.selected = true
    if (el instanceof HTMLAnchorElement && el.href !== '') item.href = hrefHeadline(el.href)
    items.push(item)
  }

  // Form controls are already part of the visible interactive inventory, so
  // reuse that scan instead of querying, styling, and measuring them again.
  const formElements = elements.filter((el) => el instanceof HTMLInputElement
    || el instanceof HTMLSelectElement
    || el instanceof HTMLTextAreaElement)
  const maxHidden = options.budget.maxHiddenForms
  const forms: FormFieldView[] = []
  for (const el of formElements.slice(0, options.budget.maxForms)) {
    const index = ids.indexOf(el)
    if (index === undefined) continue
    const view = formFieldView(el, index, nameOf(el), false)
    if (view !== undefined) forms.push(view)
  }
  for (const el of hiddenFormElements.slice(0, maxHidden)) {
    const index = ids.indexOf(el)
    if (index === undefined) continue
    const view = formFieldView(el, index, nameOf(el, true), true)
    if (view !== undefined) forms.push(view)
  }

  const mainSource = regionRoot instanceof Document ? mainText(document) : pageText(regionRoot)
  const mainBudget = Math.floor(options.budget.maxChars * 0.5)
  const main = truncate(mainSource, mainBudget)

  const lastItems = last === null ? new Map<number, InventoryItem>() : new Map(last.items.map((item) => [item.index, item]))
  const lastForms = last === null ? new Map<number, FormFieldView>() : new Map(last.forms.map((form) => [form.index, form]))

  const changed = new Set<number>()
  const removedIds: number[] = []
  if (options.delta === true && last !== null) {
    if (last.main !== main.text || last.url !== location.href || last.title !== document.title) {
      changed.add(-1) // -1 = 正文/标题/URL 变化（渲染时说明）
    }
    for (const item of items) {
      const before = lastItems.get(item.index)
      if (before === undefined || !sameItem(before, item)) changed.add(item.index)
    }
    const currentItemIds = new Set(items.map((item) => item.index))
    for (const index of lastItems.keys()) {
      if (!currentItemIds.has(index)) removedIds.push(index)
    }
    for (const form of forms) {
      const before = lastForms.get(form.index)
      if (before === undefined || !sameForm(before, form)) changed.add(form.index)
    }
  }

  const formsDropped = Math.max(0, formElements.length - options.budget.maxForms)
    + Math.max(0, hiddenFormElements.length - maxHidden)

  return {
    version: (last?.version ?? 0) + 1,
    url: location.href,
    title: document.title,
    ready: document.readyState === 'complete' ? 'complete' : 'loading',
    main: main.text,
    items,
    forms,
    changed: options.delta === true ? [...changed] : [],
    removed: options.delta === true ? removedIds : [],
    reindexed,
    truncated: {
      mainChars: main.truncated,
      itemsDropped: Math.max(0, elements.length - options.budget.maxItems),
      formsDropped,
    },
    nodes: buildSnapshotNodes(
      ids,
      regionRoot,
      options,
      new Set(elements),
      sourceByElement,
      forms,
      treeNames,
    ),
    frameId: options.frameId ?? 0,
    compact: options.compact === true,
    budgetChars: options.budget.maxChars,
  }
}

const STRUCTURAL_ROLES = new Set([
  'heading', 'main', 'navigation', 'banner', 'contentinfo', 'complementary', 'form',
  'list', 'listitem', 'img', 'paragraph', 'dialog', 'alert', 'status',
])

function structuralRole(el: Element): string | undefined {
  const explicit = el.getAttribute('role')
  if (explicit !== null && explicit !== '') return explicit
  const tag = el.tagName.toLowerCase()
  if (/^h[1-6]$/.test(tag)) return 'heading'
  if (tag === 'main') return 'main'
  if (tag === 'nav') return 'navigation'
  if (tag === 'header') return 'banner'
  if (tag === 'footer') return 'contentinfo'
  if (tag === 'aside') return 'complementary'
  if (tag === 'form') return 'form'
  if (tag === 'ul' || tag === 'ol') return 'list'
  if (tag === 'li') return 'listitem'
  if (tag === 'img') return 'img'
  if (tag === 'p') return 'paragraph'
  return undefined
}

function cachedAccessibleName(el: Element, names: Map<Element, string>): string {
  const cached = names.get(el)
  if (cached !== undefined) return cached
  const name = accessibleName(el)
  names.set(el, name)
  return name
}

function shouldEmitStructural(el: Element, compact: boolean, names: Map<Element, string>): boolean {
  const role = structuralRole(el)
  if (role === undefined) return false
  if (compact && (role === 'paragraph' || role === 'img' || role === 'list' || role === 'listitem')) return false
  if (role === 'paragraph' || role === 'listitem' || role === 'heading' || role === 'img') {
    const name = cachedAccessibleName(el, names)
    return name.trim() !== '' && name !== el.tagName.toLowerCase()
  }
  return STRUCTURAL_ROLES.has(role)
}

function collectTreeElements(root: Document | Element, options: SnapshotOptions, names: Map<Element, string>): Element[] {
  const found: Element[] = []
  const start = root instanceof Document ? root.body : root
  if (start === null) return found
  const walk = (el: Element, depth: number): void => {
    if (!isVisible(el) && el !== start) return
    const emit = options.interactive === true ? false : shouldEmitStructural(el, options.compact === true, names)
    if (emit && (options.maxDepth === undefined || depth <= options.maxDepth)) found.push(el)
    if (options.maxDepth !== undefined && depth >= options.maxDepth) return
    for (const child of el.children) walk(child, emit ? depth + 1 : depth)
  }
  walk(start, 0)
  return found
}

function buildSnapshotNodes(
  ids: ElementIds,
  regionRoot: Document | Element,
  options: SnapshotOptions,
  interactive: Set<Element>,
  sourceByElement: Map<Element, InteractiveSource>,
  forms: FormFieldView[],
  names: Map<Element, string>,
): SnapshotNode[] {
  const frameId = options.frameId ?? 0
  const compact = options.compact === true
  const nodes: SnapshotNode[] = []
  const start = regionRoot instanceof Document ? regionRoot.body : regionRoot
  if (start === null) return nodes
  const formByIndex = new Map(forms.map((form) => [form.index, form]))

  const walk = (el: Element, depth: number): void => {
    if (!isVisible(el) && el !== start) return
    const isInteractive = interactive.has(el)
    const emit = options.interactive === true
      ? isInteractive
      : isInteractive || shouldEmitStructural(el, compact, names)
    if (emit && (options.maxDepth === undefined || depth <= options.maxDepth)) {
      const index = ids.indexOf(el)
      if (index !== undefined) {
        const source = sourceByElement.get(el)
        const form = formByIndex.get(index)
        const node: SnapshotNode = {
          index,
          ref: formatElementRef(index, frameId),
          role: isInteractive ? roleOf(el, source ?? 'selector') : (structuralRole(el) ?? el.tagName.toLowerCase()),
          name: cachedAccessibleName(el, names),
          depth,
          interactive: isInteractive,
        }
        if (el instanceof HTMLButtonElement && el.disabled) node.disabled = true
        if (el instanceof HTMLInputElement && el.disabled) node.disabled = true
        if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) node.checked = el.checked
        if (!compact && el instanceof HTMLAnchorElement && el.href !== '') node.href = hrefHeadline(el.href)
        if (form !== undefined) {
          node.value = form.masked ? '••••' : form.value
          node.masked = form.masked
          if (form.checked !== undefined) node.checked = form.checked
          if (form.hidden === true) node.hidden = true
        }
        nodes.push(node)
      }
    }
    if (options.maxDepth !== undefined && depth >= options.maxDepth) return
    for (const child of el.children) walk(child, emit ? depth + 1 : depth)
  }
  walk(start, 0)

  for (const form of forms) {
    if (form.hidden !== true) continue
    if (nodes.some((node) => node.index === form.index)) continue
    nodes.push({
      index: form.index,
      ref: formatElementRef(form.index, frameId),
      role: form.kind === 'checkbox' || form.kind === 'radio' ? form.kind : 'textbox',
      name: form.label,
      depth: 0,
      interactive: true,
      hidden: true,
      value: form.masked ? '••••' : form.value,
      masked: form.masked,
      ...form.checked === undefined ? {} : { checked: form.checked },
    })
  }

  const cap = Math.max(options.budget.maxItems * 3, options.budget.maxItems)
  if (nodes.length <= cap) return nodes
  const interactiveIds = new Set(
    nodes.filter((node) => {
      const el = ids.elementByIndex(node.index)
      return el !== undefined && interactive.has(el)
    }).map((node) => node.index),
  )
  const kept: SnapshotNode[] = []
  for (const node of nodes) {
    if (interactiveIds.has(node.index) || kept.length < cap) kept.push(node)
  }
  return kept
}

/** Resolve a region selector to its root element, or the document when unset. */
export function resolveRegionRoot(region: string | undefined): Document | Element {
  if (region === undefined || region === '') return document
  let match: Element | null
  try {
    match = document.querySelector(region)
  } catch {
    throw new SnapshotInvalidSelectorError(region)
  }
  if (match === null) {
    throw new SnapshotRegionError(region)
  }
  return match
}

/** Thrown when `region` matches no element (surfaced as `no-match`). */
export class SnapshotRegionError extends Error {
  constructor(readonly selector: string) {
    super(`No element matched selector: ${selector}`)
    this.name = 'SnapshotRegionError'
  }
}

/** Thrown when `region` is not valid CSS (surfaced as `bad-args`). */
export class SnapshotInvalidSelectorError extends Error {
  constructor(readonly selector: string) {
    super(`Invalid CSS selector: ${selector}`)
    this.name = 'SnapshotInvalidSelectorError'
  }
}

function selectedText(select: HTMLSelectElement): string {
  return [...select.selectedOptions].map((option) => option.textContent ?? '').join(', ')
}

function sameItem(a: InventoryItem, b: InventoryItem): boolean {
  return a.role === b.role && a.name === b.name && a.href === b.href
    && a.disabled === b.disabled && a.checked === b.checked && a.inViewport === b.inViewport
    && a.source === b.source && a.depth === b.depth
}

function sameForm(a: FormFieldView, b: FormFieldView): boolean {
  return a.label === b.label && a.kind === b.kind && a.value === b.value && a.masked === b.masked
    && a.checked === b.checked && a.required === b.required && a.hidden === b.hidden
}

/**
 * Render a snapshot as the model-facing text (the whole snapshot is one text
 * block; no images anywhere).
 * @param view - snapshot to render.
 * @param delta - whether this is a delta render (changes only).
 * @param maxChars - optional render cap for compact derivative responses.
 * @returns the text payload.
 */
/** 渲染结果的整体预算：主文/清单之外的部分（标题、URL、包装行）也计入。 */
function capRendered(text: string, budgetChars: number): string {
  if (text.length <= budgetChars) return text
  return `${text.slice(0, budgetChars)}…(truncated to the snapshot character budget)`
}

function renderNode(node: SnapshotNode, item?: InventoryItem): string {
  const discoveryState = item?.source === 'overlay'
    ? 'overlay'
    : item?.source === 'heuristic'
      ? (item.depth !== undefined && item.depth > 1 ? `heuristic/depth=${item.depth}` : 'heuristic')
      : undefined
  const state = [
    node.disabled === true ? 'disabled' : undefined,
    node.checked === undefined ? undefined : node.checked ? 'checked' : 'unchecked',
    node.hidden === true ? 'hidden' : undefined,
    discoveryState,
  ].filter((value) => value !== undefined)
  const stateText = state.length === 0 ? '' : ` [${state.join(' ')}]`
  const valueText = node.value === undefined || node.value === ''
    ? ''
    : ` value="${node.masked === true ? '••••' : node.value}"`
  const hrefText = node.href !== undefined ? ` → ${node.href}` : ''
  return `${'  '.repeat(node.depth)}- ${node.role} "${node.name}" [ref=${node.ref}]${stateText}${valueText}${hrefText}`
}

function appendTruncationNotes(lines: string[], view: SnapshotView): void {
  const notes: string[] = []
  if (view.truncated.mainChars > 0) notes.push(`Main content truncated by ${view.truncated.mainChars} characters`)
  if (view.truncated.itemsDropped > 0) notes.push(`${view.truncated.itemsDropped} additional elements omitted`)
  if (view.truncated.formsDropped > 0) notes.push(`${view.truncated.formsDropped} additional form fields omitted`)
  if (notes.length > 0) lines.push(`\n(${notes.join('; ')}. Use browser_get_text or selector for more content.)`)
}

export function renderSnapshot(view: SnapshotView, delta: boolean, maxChars: number = view.budgetChars): string {
  const lines: string[] = []
  if (delta) {
    lines.push(`Page change v${view.version} (${view.url})`)
    lines.push(`Status: ${view.ready}${view.reindexed ? ' (some refs expired; use the refs in this snapshot)' : ''}`)
    if (view.changed.includes(-1)) {
      lines.push(`Title: ${view.title || '(untitled)'}`)
      if (view.main.length > 0) {
        lines.push('')
        lines.push(view.main)
      }
    }
    const changed = new Set(view.changed.filter((id) => id !== -1))
    const itemsByIndex = new Map(view.items.map((item) => [item.index, item]))
    const changedNodes = view.nodes.filter((node) => changed.has(node.index))
    if (changedNodes.length > 0) {
      lines.push('')
      for (const node of changedNodes) lines.push(renderNode(node, itemsByIndex.get(node.index)))
    }
    if (view.removed.length > 0) {
      lines.push(`Removed: ${view.removed.map((id) => formatElementRef(id, view.frameId)).join(', ')}`)
    }
    if (view.changed.length === 0 && view.removed.length === 0) lines.push('(No visible changes.)')
    appendTruncationNotes(lines, view)
    return capRendered(lines.join('\n'), maxChars)
  }
  lines.push(`Title: ${view.title || '(untitled)'}`)
  lines.push(`URL: ${view.url}`)
  lines.push(`Status: ${view.ready}${view.reindexed ? ' (some refs expired; use the refs in this snapshot)' : ''}`)
  if (view.compact !== true && view.main.length > 0) {
    lines.push('')
    lines.push(view.main)
  }
  if (view.nodes.length > 0) {
    lines.push('')
    const itemsByIndex = new Map(view.items.map((item) => [item.index, item]))
    for (const node of view.nodes) lines.push(renderNode(node, itemsByIndex.get(node.index)))
  }
  appendTruncationNotes(lines, view)
  return capRendered(lines.join('\n'), maxChars)
}
