import { Facet } from '@codemirror/state'
import { EditorView, WidgetType } from '@codemirror/view'

/** Turns an embed name (`cat.png`) into a displayable URL; provided by the editor host. */
export type AttachmentResolver = (name: string) => Promise<string | null>
export const attachmentResolver = Facet.define<AttachmentResolver, AttachmentResolver | null>({
  combine: (values) => values[0] ?? null,
})

export class BulletWidget extends WidgetType {
  override eq() {
    return true
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'mk-list-bullet'
    span.setAttribute('aria-hidden', 'true')
    return span
  }
}

/** `[ ]` / `[x]` rendered as a real checkbox that edits the Markdown when clicked. */
export class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly pos: number,
  ) {
    super()
  }
  override eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.pos === this.pos
  }
  toDOM(view: EditorView) {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'task-list-item-checkbox'
    box.checked = this.checked
    box.setAttribute('aria-label', this.checked ? 'Mark task as not done' : 'Mark task as done')
    box.addEventListener('mousedown', (e) => e.preventDefault())
    box.addEventListener('click', (e) => {
      e.preventDefault()
      // pos points at "[" — the state char sits right after it.
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? ' ' : 'x' } })
    })
    return box
  }
  override ignoreEvent() {
    return false
  }
}

export class HrWidget extends WidgetType {
  override eq() {
    return true
  }
  toDOM() {
    const hr = document.createElement('hr')
    hr.className = 'mk-hr'
    return hr
  }
}

export class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly width: number | null,
  ) {
    super()
  }
  override eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt && other.width === this.width
  }
  toDOM() {
    const img = document.createElement('img')
    img.className = 'mk-image'
    img.src = this.src
    img.alt = this.alt
    if (this.width) img.width = this.width
    img.draggable = false
    return img
  }
}

export class CalloutTitleWidget extends WidgetType {
  constructor(
    readonly type: string,
    readonly title: string,
  ) {
    super()
  }
  override eq(other: CalloutTitleWidget) {
    return other.type === this.type && other.title === this.title
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'callout-title'
    const icon = document.createElement('span')
    icon.className = 'callout-icon'
    icon.textContent = CALLOUT_ICONS[this.type] ?? CALLOUT_ICONS.note!
    const text = document.createElement('span')
    text.className = 'callout-title-inner'
    text.textContent = this.title || this.type.charAt(0).toUpperCase() + this.type.slice(1)
    span.append(icon, text)
    return span
  }
}

export class CodeLanguageWidget extends WidgetType {
  constructor(readonly lang: string) {
    super()
  }
  override eq(other: CodeLanguageWidget) {
    return other.lang === this.lang
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'mk-code-lang'
    span.textContent = this.lang
    return span
  }
}

const CALLOUT_ICONS: Record<string, string> = {
  note: '✎',
  info: 'ℹ',
  tip: '🔥',
  hint: '🔥',
  important: '🔥',
  success: '✓',
  check: '✓',
  done: '✓',
  question: '?',
  help: '?',
  faq: '?',
  warning: '⚠',
  caution: '⚠',
  attention: '⚠',
  failure: '✗',
  fail: '✗',
  missing: '✗',
  danger: '⚡',
  error: '⚡',
  bug: '🐞',
  example: '☰',
  quote: '❝',
  cite: '❝',
  abstract: '☰',
  summary: '☰',
  tldr: '☰',
  todo: '☑',
}

/** Maps any callout type to the colour family Obsidian groups it under. */
export function calloutFamily(type: string): string {
  const t = type.toLowerCase()
  if (['abstract', 'summary', 'tldr'].includes(t)) return 'abstract'
  if (['tip', 'hint', 'important'].includes(t)) return 'tip'
  if (['success', 'check', 'done'].includes(t)) return 'success'
  if (['question', 'help', 'faq'].includes(t)) return 'question'
  if (['warning', 'caution', 'attention'].includes(t)) return 'warning'
  if (['failure', 'fail', 'missing'].includes(t)) return 'failure'
  if (['danger', 'error'].includes(t)) return 'danger'
  if (['quote', 'cite'].includes(t)) return 'quote'
  if (['info', 'todo', 'bug', 'example'].includes(t)) return t
  return 'note'
}

/** `![[image.png|300]]`: an image stored as a file in the vault, loaded through the resolver. */
export class EmbedImageWidget extends WidgetType {
  constructor(
    readonly name: string,
    readonly width: number | null,
  ) {
    super()
  }
  override eq(other: EmbedImageWidget) {
    return other.name === this.name && other.width === this.width
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('span')
    wrap.className = 'internal-embed image-embed'
    wrap.dataset.src = this.name
    const img = document.createElement('img')
    img.className = 'mk-image'
    img.alt = this.name
    img.draggable = false
    if (this.width) img.width = this.width
    wrap.append(img)
    const resolve = view.state.facet(attachmentResolver)
    const missing = () => {
      wrap.classList.add('is-unresolved')
      wrap.textContent = `⚠ ${this.name} not found in the vault`
    }
    if (!resolve) missing()
    else {
      void resolve(this.name).then((url) => {
        if (url) img.src = url
        else missing()
      })
    }
    return wrap
  }
  override get estimatedHeight() {
    return 160
  }
}

/** Drawing embeds (`![[Board]]`, `![[Board.excalidraw|400]]`); provided by the editor host. */
export interface DrawingEmbeds {
  /** A stamp that changes whenever the named drawing does; null when the target names no drawing. */
  version: (target: string) => number | null
  render: (target: string) => Promise<SVGSVGElement | null>
  open: (target: string) => void
}
export const drawingEmbeds = Facet.define<DrawingEmbeds, DrawingEmbeds | null>({
  combine: (values) => values[0] ?? null,
})

/** A drawing shown inside a note as a picture, like the Obsidian plugin's embeds. Click to open it. */
export class DrawingEmbedWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly width: number | null,
    readonly version: number,
  ) {
    super()
  }
  override eq(other: DrawingEmbedWidget) {
    return other.target === this.target && other.width === this.width && other.version === this.version
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('span')
    wrap.className = 'internal-embed mk-drawing-embed is-loading'
    wrap.dataset.src = this.target
    wrap.title = `Open ${this.target}`
    wrap.textContent = 'Loading drawing…'
    const host = view.state.facet(drawingEmbeds)
    wrap.addEventListener('mousedown', (e) => e.preventDefault())
    wrap.addEventListener('click', () => host?.open(this.target))
    void (host?.render(this.target) ?? Promise.resolve(null)).then(
      (svg) => {
        wrap.classList.remove('is-loading')
        if (!svg) {
          wrap.classList.add('is-unresolved')
          wrap.textContent = `⚠ ${this.target} couldn't be drawn`
          return
        }
        svg.classList.add('mk-drawing-svg')
        if (this.width) svg.style.width = `${this.width}px`
        wrap.replaceChildren(svg)
      },
      () => {
        wrap.classList.remove('is-loading')
        wrap.classList.add('is-unresolved')
        wrap.textContent = `⚠ ${this.target} couldn't be drawn`
      },
    )
    return wrap
  }
  override get estimatedHeight() {
    return 240
  }
}
