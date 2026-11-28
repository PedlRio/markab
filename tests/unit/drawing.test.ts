import LZString from 'lz-string'
import { describe, expect, it } from 'vitest'
import {
  DRAWING_FRONTMATTER,
  drawingSearchText,
  drawingTitle,
  embeddedPath,
  elementsForSave,
  emptyScene,
  isDrawingFrontmatter,
  newDrawingBody,
  parseDrawing,
  serializeDrawing,
  type DrawingElement,
  wikiLinkTitle,
} from '@/lib/drawing'
import { parseNoteFile } from '@/lib/vault'

const rect = (id: string, extra: Partial<DrawingElement> = {}): DrawingElement => ({ id, type: 'rectangle', version: 1, ...extra })
const text = (id: string, t: string, extra: Partial<DrawingElement> = {}): DrawingElement => ({
  id,
  type: 'text',
  version: 1,
  text: t,
  originalText: t,
  ...extra,
})

/** A file as the Obsidian plugin writes it (compressed, data part visible, with an embedded image). */
function pluginFile(): string {
  const scene = {
    type: 'excalidraw',
    version: 2,
    source: 'https://github.com/zsviczian/obsidian-excalidraw-plugin/releases/tag/2.29.4',
    elements: [
      text('Ab3dEf7h', '[[Project]] notes', { rawText: '[[Project]] notes', originalText: 'Project notes', text: 'Project notes' }),
      rect('Rc9kLm2n', { link: '[[Other note]]' }),
      { id: 'Im4gE000', type: 'image', version: 3, fileId: 'f1e2d3' },
    ],
    appState: { gridSize: null, viewBackgroundColor: '#ffffff', theme: 'light' },
    files: {},
  }
  const packed = LZString.compressToBase64(JSON.stringify(scene, null, '\t'))
  const lines = packed.match(/.{1,256}/g)!.join('\n\n')
  return [
    '---',
    '',
    'excalidraw-plugin: parsed',
    'tags: [excalidraw]',
    '',
    '---',
    '==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠== Some notes on the back.',
    '',
    '',
    '# Excalidraw Data',
    '',
    '## Text Elements',
    '[[Project]] notes ^Ab3dEf7h',
    '',
    '## Element Links',
    'Rc9kLm2n: [[Other note]]',
    '',
    '## Embedded Files',
    'f1e2d3: [[Pasted image 20261127101010.png]]',
    '',
    '%%',
    '## Drawing',
    '```compressed-json',
    lines,
    '```',
    '%%',
  ].join('\n')
}

describe('drawing files', () => {
  it('names and marks new drawings like the Obsidian plugin', () => {
    expect(drawingTitle(new Date(2026, 10, 27, 9, 5, 3))).toBe('Drawing 2026-11-27 09.05.03')
    expect(isDrawingFrontmatter(DRAWING_FRONTMATTER)).toBe(true)
    expect(isDrawingFrontmatter('---\ntags: [x]\n---\n')).toBe(false)
    const file = DRAWING_FRONTMATTER + newDrawingBody()
    const { frontmatter, body } = parseNoteFile(file)
    expect(frontmatter).toBe(DRAWING_FRONTMATTER)
    expect(body).toContain('# Excalidraw Data\n\n## Text Elements\n')
    expect(body).toMatch(/%%\n## Drawing\n```compressed-json\n[\s\S]+\n```\n%%$/)
    expect(parseDrawing(body)!.scene.elements).toEqual([])
  })

  it("reads the plugin's compressed format: scene, header and sections", () => {
    const { body } = parseNoteFile(pluginFile())
    const parsed = parseDrawing(body)!
    expect(parsed.compressed).toBe(true)
    expect(parsed.commented).toBe(false)
    expect(parsed.header).toContain('Some notes on the back.')
    expect(parsed.scene.elements.map((e) => e.id)).toEqual(['Ab3dEf7h', 'Rc9kLm2n', 'Im4gE000'])
    expect(parsed.sections.map((s) => s.heading)).toEqual(['## Text Elements', '## Element Links', '## Embedded Files'])
  })

  it('round-trips a plugin file byte for byte when nothing changed', () => {
    const file = pluginFile()
    const { frontmatter, body } = parseNoteFile(file)
    const parsed = parseDrawing(body)!
    expect(frontmatter! + serializeDrawing(parsed.scene, parsed)).toBe(file)
  })

  it('reads uncompressed ```json drawings and keeps them uncompressed', () => {
    const scene = { ...emptyScene(), elements: [text('t1', 'hello')] }
    const body = `# Excalidraw Data\n\n## Text Elements\nhello ^t1\n\n%%\n## Drawing\n\`\`\`json\n${JSON.stringify(scene, null, '\t')}\n\`\`\`\n%%`
    const parsed = parseDrawing(body)!
    expect(parsed.compressed).toBe(false)
    expect(serializeDrawing(parsed.scene, parsed)).toBe(body)
  })

  it('keeps a hidden data part hidden', () => {
    const scene = emptyScene()
    const body = `notes\n%%\n# Excalidraw Data\n\n## Text Elements\n## Drawing\n\`\`\`json\n${JSON.stringify(scene, null, '\t')}\n\`\`\`\n%%`
    const parsed = parseDrawing(body)!
    expect(parsed.commented).toBe(true)
    expect(parsed.header).toBe('notes\n')
    const out = serializeDrawing(parsed.scene, parsed)
    expect(out.startsWith('notes\n%%\n# Excalidraw Data')).toBe(true)
    expect(out).not.toContain('%%\n## Drawing')
  })

  it('regenerates Text Elements and Element Links from the scene, without deleted elements', () => {
    const parsed = parseDrawing(parseNoteFile(pluginFile()).body)!
    const scene = {
      ...parsed.scene,
      elements: [
        text('Ab3dEf7h', 'gone', { isDeleted: true }),
        text('New1', 'Fresh idea'),
        rect('Rc9kLm2n', { link: 'https://example.com' }),
        { id: 'Im4gE000', type: 'image', version: 3, fileId: 'f1e2d3' },
      ],
    }
    const out = serializeDrawing(scene, parsed)
    expect(out).toContain('## Text Elements\nFresh idea ^New1\n\n## Element Links\nRc9kLm2n: https://example.com\n\n## Embedded Files\nf1e2d3: [[Pasted image 20261127101010.png]]\n\n%%\n## Drawing')
    expect(drawingSearchText(out)).toBe('Fresh idea')
  })

  it('keeps Embedded Files entries only while an element uses them, and keeps vault images out of the JSON', () => {
    const parsed = parseDrawing(parseNoteFile(pluginFile()).body)!
    expect(parsed.embedded).toEqual(new Map([['f1e2d3', '[[Pasted image 20261127101010.png]]']]))
    expect(embeddedPath('[[Pasted image 20261127101010.png]]')).toBe('Pasted image 20261127101010.png')
    expect(embeddedPath('[[Assets/cat.png|300]] {"#000":"#fff"}')).toBe('Assets/cat.png')
    expect(embeddedPath('https://example.com/a.png')).toBeNull()

    const dataURL = 'data:image/png;base64,AAAA'
    const scene = {
      ...parsed.scene,
      elements: [
        { id: 'Im4gE000', type: 'image', version: 3, fileId: 'f1e2d3' },
        { id: 'Im2', type: 'image', version: 1, fileId: 'new1' },
      ],
      files: { f1e2d3: { id: 'f1e2d3', dataURL }, new1: { id: 'new1', dataURL } },
    }
    // f1e2d3 is in the vault: listed, not embedded. new1 isn't saved to the vault yet: kept in the JSON.
    let out = serializeDrawing(scene, parsed)
    expect(out).toContain('## Embedded Files\nf1e2d3: [[Pasted image 20261127101010.png]]\n\n%%')
    expect(Object.keys(parseDrawing(out)!.scene.files)).toEqual(['new1'])

    // Once saved to the vault it's listed too, and the JSON carries no image data at all.
    parsed.embedded.set('new1', '[[Pasted image 20261127111111.png]]')
    out = serializeDrawing(scene, parsed)
    expect(out).toContain('new1: [[Pasted image 20261127111111.png]]')
    expect(parseDrawing(out)!.scene.files).toEqual({})

    // An image removed from the drawing drops its entry.
    out = serializeDrawing({ ...scene, elements: [scene.elements[1]!] }, parsed)
    expect(out).not.toContain('f1e2d3:')
  })

  it('returns null for a body without a readable scene', () => {
    expect(parseDrawing('# just a note')).toBeNull()
    expect(parseDrawing('## Drawing\n```compressed-json\nnot base64!!\n```\n')).toBeNull()
  })
})

describe('elements for save', () => {
  it('carries over fields Excalidraw dropped, and resets rawText when the text changed', () => {
    const read = new Map<string, DrawingElement>([
      ['a', text('a', 'Project notes', { rawText: '[[Project]] notes', fontFamily: 5, frameRole: 'x' })],
      ['b', text('b', 'Old', { rawText: 'Old' })],
    ])
    const next = [text('a', 'Project notes', { version: 2, fontFamily: 1 }), text('b', 'New', { version: 2 })]
    const [a, b] = elementsForSave(next, read, 0)
    expect(a).toMatchObject({ rawText: '[[Project]] notes', frameRole: 'x', fontFamily: 1, version: 2 })
    expect(b!.rawText).toBe('New')
  })

  it('keeps deletions for a day, then drops them', () => {
    const now = 10 * 24 * 60 * 60 * 1000
    const next = [rect('fresh', { isDeleted: true, updated: now - 1000 }), rect('old', { isDeleted: true, updated: 0 }), rect('live')]
    expect(elementsForSave(next, new Map(), now).map((e) => e.id)).toEqual(['fresh', 'live'])
  })
})

describe('element links', () => {
  it('turns [[wikilinks]] into note titles, and leaves other links alone', () => {
    expect(wikiLinkTitle('[[Welcome]]')).toBe('Welcome')
    expect(wikiLinkTitle('[[Projects/Roadmap.md#Next|the plan]]')).toBe('Roadmap')
    expect(wikiLinkTitle('[[Board.excalidraw]]')).toBe('Board')
    expect(wikiLinkTitle('https://example.com')).toBeNull()
    expect(wikiLinkTitle(null)).toBeNull()
  })
})
