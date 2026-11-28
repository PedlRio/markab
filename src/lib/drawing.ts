import LZString from 'lz-string'

/**
 * Drawings are stored exactly as the Obsidian Excalidraw plugin stores them
 * (`Name.excalidraw.md`), so the same file opens on both sides. Only the format is
 * reimplemented here (the plugin's code is AGPL); nothing in this module imports
 * Excalidraw itself, so it stays out of the new tab's startup bundle.
 *
 * A file looks like:
 *
 *   ---                                  frontmatter: `excalidraw-plugin: parsed`
 *   excalidraw-plugin: parsed
 *   tags: [excalidraw]
 *   ---
 *   ==⚠ Switch to EXCALIDRAW VIEW … ==   the "header": free Markdown, kept verbatim
 *
 *   # Excalidraw Data
 *   ## Text Elements                     each text element, then ` ^<element id>`
 *   ## Element Links                     `<id>: <link>` for elements with a link
 *   ## Embedded Files                    `<fileId>: [[image.png]]`: images live in the vault, not in the JSON
 *   %%
 *   ## Drawing
 *   ```compressed-json                   the scene JSON, LZString base64, 256-char lines
 *   …                                    (or a ```json block when compression is off)
 *   ```
 *   %%
 *
 * With "%%" right before "# Excalidraw Data" instead, the whole data part is hidden;
 * that choice is kept on save.
 */

export const DRAWING_FRONTMATTER = '---\n\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n\n---\n'

const DEFAULT_HEADER =
  "==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠== You can decompress Drawing data with the command palette: 'Decompress current Excalidraw file'. For more info check in plugin settings under 'Saving'\n\n\n"

const SOURCE = 'https://github.com/PedlRio/markab'

/** The scene JSON, loosely typed: unknown fields (from the plugin's Excalidraw fork) are kept. */
export interface DrawingElement {
  id: string
  type: string
  version: number
  isDeleted?: boolean
  updated?: number
  text?: string
  originalText?: string
  rawText?: string
  link?: string | null
  [key: string]: unknown
}

export interface DrawingScene {
  type: 'excalidraw'
  version: number
  source: string
  elements: DrawingElement[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
}

interface Section {
  /** The `## …` heading line without the newline, or '' for text before the first heading. */
  heading: string
  body: string
}

export interface ParsedDrawing {
  scene: DrawingScene
  /** Everything before `# Excalidraw Data`, verbatim. */
  header: string
  /** The file hides the whole data part (`%%` before `# Excalidraw Data`). */
  commented: boolean
  /** The data part's `## …` sections, in file order (Text Elements, Element Links and Embedded Files are regenerated). */
  sections: Section[]
  /**
   * `## Embedded Files`: file id → what the plugin wrote (`[[Pasted image ….png]]`, a URL,
   * `$$latex$$`…). Images listed here are read from the vault, so the JSON doesn't carry them.
   */
  embedded: Map<string, string>
  compressed: boolean
}

export const isDrawingFrontmatter = (frontmatter: string | undefined) =>
  !!frontmatter && /^excalidraw-plugin:\s*\S/m.test(frontmatter)

/** Obsidian's default name for a new drawing: `Drawing 2026-11-27 15.30.00`. */
export function drawingTitle(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `Drawing ${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}.${p(date.getMinutes())}.${p(date.getSeconds())}`
}

export function emptyScene(): DrawingScene {
  return {
    type: 'excalidraw',
    version: 2,
    source: SOURCE,
    elements: [],
    appState: { gridSize: null, viewBackgroundColor: '#ffffff' },
    files: {},
  }
}

/** A new drawing's note body (the frontmatter goes in `Note.frontmatter`). */
export const newDrawingBody = () => serializeDrawing(emptyScene())

const DATA_RE = /(^|\n)(%%\n)?# Excalidraw Data[ \t]*(?:\n|$)/
const DRAWING_RE = /\n##? Drawing\n[^`]*```(compressed-json|json)\n([\s\S]*?)```/g

export function compressScene(json: string): string {
  const packed = LZString.compressToBase64(json)
  const lines: string[] = []
  for (let i = 0; i < packed.length; i += 256) lines.push(packed.slice(i, i + 256))
  return lines.join('\n\n')
}

export const decompressScene = (data: string) => LZString.decompressFromBase64(data.replace(/[\r\n]/g, ''))

/** Parse a drawing note's body. Returns null when it holds no readable scene. */
export function parseDrawing(body: string): ParsedDrawing | null {
  // The last ## Drawing block wins: a text element could itself contain "## Drawing".
  let block: RegExpExecArray | null = null
  for (const m of body.matchAll(DRAWING_RE)) block = m
  if (!block) return null
  const compressed = block[1] === 'compressed-json'
  const raw = compressed ? decompressScene(block[2]!) : block[2]!
  if (!raw) return null
  let scene: DrawingScene
  try {
    const json = JSON.parse(raw.slice(0, raw.lastIndexOf('}') + 1)) as Partial<DrawingScene>
    if (!Array.isArray(json.elements)) return null
    scene = { ...emptyScene(), ...json, elements: json.elements, appState: json.appState ?? {}, files: json.files ?? {} } as DrawingScene
  } catch {
    return null
  }

  const dataMatch = DATA_RE.exec(body)
  const dataStart = dataMatch ? dataMatch.index + dataMatch[1]!.length : block.index
  const header = body.slice(0, dataStart)
  const commented = !!dataMatch?.[2]
  let data = dataMatch ? body.slice(dataStart + dataMatch[0].length - dataMatch[1]!.length, block.index) : ''
  data = data.replace(/\n?%%\s*$/, '\n')

  const sections: Section[] = []
  for (const part of data.split(/\n(?=## )/)) {
    if (!part.trim()) continue
    const nl = part.indexOf('\n')
    const first = nl === -1 ? part : part.slice(0, nl)
    if (first.startsWith('## ')) sections.push({ heading: first, body: nl === -1 ? '' : part.slice(nl + 1) })
    else sections.push({ heading: '', body: part })
  }
  const embedded = new Map<string, string>()
  const files = sections.find((sec) => sec.heading === '## Embedded Files')
  for (const m of (files?.body ?? '').matchAll(/^([^\s:]+): (.+)$/gm)) embedded.set(m[1]!, m[2]!)
  return { scene, header, commented, sections, compressed, embedded }
}

/** The vault file an Embedded Files entry points at (`[[Assets/cat.png|300]]` → `Assets/cat.png`), if any. */
export function embeddedPath(value: string): string | null {
  const m = /^\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/.exec(value.trim())
  return m ? m[1]!.trim() : null
}

const textOf = (el: DrawingElement) => el.rawText ?? el.originalText ?? el.text ?? ''

/**
 * Write a scene back as a drawing body. With `prev` (the file it was read from), the
 * header, the hidden-or-not choice, the compression choice and any section Markab
 * doesn't generate (Embedded Files, …) are kept as they were.
 */
export function serializeDrawing(scene: DrawingScene, prev?: ParsedDrawing | null): string {
  const live = scene.elements.filter((el) => !el.isDeleted)
  const commented = prev?.commented ?? false
  let out = (prev ? prev.header : DEFAULT_HEADER) + (commented ? '%%\n' : '') + '# Excalidraw Data\n\n## Text Elements\n'
  for (const el of live) if (el.type === 'text') out += `${textOf(el)} ^${el.id}\n\n`

  const links = live.filter((el) => typeof el.link === 'string' && el.link)
  if (links.length) {
    out += '## Element Links\n'
    for (const el of links) out += `${el.id}: ${el.link}\n\n`
  }
  // Embedded Files: the entries some element (deletions included) still uses, in file order.
  const embedded = prev?.embedded ?? new Map<string, string>()
  const used = new Set(scene.elements.map((el) => el.fileId).filter((id): id is string => typeof id === 'string'))
  const entries = [...embedded].filter(([id]) => used.has(id))
  if (entries.length) {
    out += '## Embedded Files\n'
    for (const [id, value] of entries) out += `${id}: ${value}\n\n`
  }
  for (const s of prev?.sections ?? []) {
    if (!s.heading || ['## Text Elements', '## Element Links', '## Embedded Files'].includes(s.heading)) continue
    out += `${s.heading}\n${s.body.replace(/\n*$/, '\n\n')}`
  }

  // Files listed in Embedded Files come from the vault: don't duplicate their data here.
  const files = Object.fromEntries(Object.entries(scene.files).filter(([id]) => !embedded.has(id)))
  const json = JSON.stringify({ ...scene, files, source: scene.source || SOURCE }, null, '\t')
  const compressed = prev?.compressed ?? true
  out += commented ? '' : '%%\n'
  out += compressed ? `## Drawing\n\`\`\`compressed-json\n${compressScene(json)}\n\`\`\`\n%%` : `## Drawing\n\`\`\`json\n${json}\n\`\`\`\n%%`
  return out
}

/** A vault file is a drawing when it's named `*.excalidraw.md` or carries the plugin's frontmatter. */
export const isDrawingFile = (path: string, frontmatter: string | undefined) =>
  /\.excalidraw\.md$/i.test(path) || isDrawingFrontmatter(frontmatter)

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/
const splitFile = (text: string) => {
  const m = FRONTMATTER_RE.exec(text)
  return m ? { frontmatter: m[0], body: text.slice(m[0].length) } : { frontmatter: '', body: text }
}

const indexOf = (el: DrawingElement) => (typeof el.index === 'string' ? el.index : null)

/**
 * Merge a drawing edited both in Markab and in Obsidian, element by element (the way
 * Excalidraw merges collaborators): an element changed on one side takes that side's
 * version, one changed on both takes the higher version, and one deleted on one side and
 * untouched on the other stays deleted. `base` is the file as of the last sync, which tells
 * an element deleted in Obsidian (without a tombstone) apart from one added in Markab.
 * Obsidian's file is the frame: its frontmatter, header and sections are kept.
 * Returns null when either side isn't a readable drawing.
 */
export function mergeDrawingFiles(base: string | undefined, local: string, remote: string): string | null {
  const r = splitFile(remote)
  const remoteParsed = parseDrawing(r.body)
  const localParsed = parseDrawing(splitFile(local).body)
  if (!remoteParsed || !localParsed) return null
  const baseEls = new Map((base ? (parseDrawing(splitFile(base).body)?.scene.elements ?? []) : []).map((e) => [e.id, e]))
  const localEls = new Map(localParsed.scene.elements.map((e) => [e.id, e]))
  const remoteEls = new Map(remoteParsed.scene.elements.map((e) => [e.id, e]))

  const merged: DrawingElement[] = []
  let changed = false
  for (const id of new Set([...remoteEls.keys(), ...localEls.keys()])) {
    const l = localEls.get(id)
    const rem = remoteEls.get(id)
    const b = baseEls.get(id)
    let pick: DrawingElement | undefined
    if (l && rem) pick = l.version > rem.version ? l : rem
    else if (l) pick = b && b.version === l.version ? undefined : l // deleted in Obsidian, unchanged here
    else pick = b && rem && b.version === rem.version ? undefined : rem // pruned here, unchanged there
    if (pick !== rem) changed = true
    if (pick) merged.push(pick)
  }
  if (!changed) return remote

  // Keep Excalidraw's stacking order (fractional `index`) when every element has one.
  if (merged.every((e) => indexOf(e) !== null)) merged.sort((a, b) => (indexOf(a)! < indexOf(b)! ? -1 : indexOf(a)! > indexOf(b)! ? 1 : 0))
  const scene = { ...remoteParsed.scene, elements: merged, files: { ...localParsed.scene.files, ...remoteParsed.scene.files } }
  const embedded = new Map([...localParsed.embedded, ...remoteParsed.embedded])
  return r.frontmatter + serializeDrawing(scene, { ...remoteParsed, embedded })
}

/** `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, `[[Board.excalidraw]]` → the note's title; null for other links. */
export function wikiLinkTitle(link: string | null | undefined): string | null {
  const m = /^\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]$/.exec(link?.trim() ?? '')
  if (!m) return null
  return m[1]!.trim().split('/').pop()!.replace(/\.md$/i, '').replace(/\.excalidraw$/i, '')
}

/** The drawing's words, for search: its text elements, without the ` ^id` anchors. */
export function drawingSearchText(body: string): string {
  const start = body.indexOf('## Text Elements\n')
  if (start === -1) return ''
  const rest = body.slice(start + '## Text Elements\n'.length)
  const end = rest.search(/\n(?:## |%%)/)
  return (end === -1 ? rest : rest.slice(0, end)).replace(/ \^[\w-]+$/gm, '').trim()
}

/** Deleted elements are kept so other tabs and devices learn of the deletion; drop them after a day. */
const DELETED_TTL = 24 * 60 * 60 * 1000

/**
 * Prepare the editor's elements for saving. Fields Excalidraw doesn't know (the plugin's
 * fork adds some, such as `rawText`) are dropped when a file is loaded, so they are
 * carried over from the elements as read, unless the element's text changed here.
 */
export function elementsForSave(next: readonly DrawingElement[], read: ReadonlyMap<string, DrawingElement>, now: number) {
  return next
    .filter((el) => !el.isDeleted || now - (el.updated ?? now) < DELETED_TTL)
    .map((el) => {
      const orig = read.get(el.id)
      if (!orig) return el
      const merged: DrawingElement = { ...el }
      for (const [k, v] of Object.entries(orig)) if (!(k in merged)) merged[k] = v
      if ('rawText' in orig && orig.originalText !== el.originalText) merged.rawText = el.originalText ?? el.text
      return merged
    })
}

/** The appState fields that belong in the file (the rest is per-session UI state). */
export const SAVED_APP_STATE = [
  'viewBackgroundColor',
  'gridSize',
  'gridStep',
  'gridModeEnabled',
  'currentItemStrokeColor',
  'currentItemBackgroundColor',
  'currentItemFillStyle',
  'currentItemStrokeWidth',
  'currentItemStrokeStyle',
  'currentItemRoughness',
  'currentItemOpacity',
  'currentItemFontFamily',
  'currentItemFontSize',
  'currentItemTextAlign',
  'currentItemStartArrowhead',
  'currentItemEndArrowhead',
  'currentItemRoundness',
  'scrollX',
  'scrollY',
  'zoom',
  'objectsSnapModeEnabled',
] as const
