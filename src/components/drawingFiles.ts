import { embeddedPath, parseDrawing, wikiLinkTitle, type ParsedDrawing } from '@/lib/drawing'
import type { Note } from '@/lib/types'
import { useNotes } from '@/store/notes'

/**
 * Helpers shared by the drawing view and drawing embeds. Nothing here imports Excalidraw
 * statically: embeds load it with `import()` only when a note actually embeds a drawing.
 */

export interface DrawingFile {
  id: string
  dataURL: string
  mimeType: string
  created: number
}

const toDataURL = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })

/**
 * Read one image listed in a drawing's Embedded Files from the vault, as Excalidraw wants it
 * (a data URL). Null when the entry isn't a vault file, it's missing, or no vault is connected.
 */
export async function loadEmbeddedFile(id: string, entry: string): Promise<DrawingFile | null> {
  const path = embeddedPath(entry)
  if (!path) return null
  const url = await useNotes.getState().resolveAttachment(path)
  if (!url) return null
  const blob = await (await fetch(url)).blob()
  return { id, dataURL: await toDataURL(blob), mimeType: blob.type || 'image/png', created: Date.now() }
}

/** Every image a drawing shows: those kept in its JSON plus those read from the vault. */
export async function loadDrawingFiles(parsed: ParsedDrawing): Promise<Record<string, DrawingFile>> {
  const files = { ...(parsed.scene.files as Record<string, DrawingFile>) }
  const used = new Set(parsed.scene.elements.map((el) => el.fileId).filter((id): id is string => typeof id === 'string'))
  await Promise.all(
    [...parsed.embedded]
      .filter(([id]) => used.has(id) && !files[id])
      .map(async ([id, entry]) => {
        const file = await loadEmbeddedFile(id, entry).catch(() => null)
        if (file) files[id] = file
      }),
  )
  return files
}

/** The drawing an embed or link target names (`Board`, `Board.excalidraw`, `Sketches/Board.excalidraw.md`). */
export function findDrawing(target: string): Note | null {
  const title = wikiLinkTitle(`[[${target}]]`)?.toLowerCase()
  if (!title) return null
  return (
    useNotes.getState().notes.find((n) => n.kind === 'drawing' && (n.title.trim() || 'Untitled').toLowerCase() === title) ??
    null
  )
}

/** Render a drawing as an SVG, the way the Obsidian plugin shows `![[drawing]]` embeds. */
export async function renderDrawingSvg(note: Note): Promise<SVGSVGElement | null> {
  const parsed = parseDrawing(note.content)
  if (!parsed) return null
  const [{ exportToSvg }, files] = await Promise.all([import('@excalidraw/excalidraw'), loadDrawingFiles(parsed)])
  return exportToSvg({
    elements: parsed.scene.elements.filter((el) => !el.isDeleted) as never,
    appState: { ...parsed.scene.appState, exportBackground: true, exportWithDarkMode: true } as never,
    files: files as never,
    exportPadding: 10,
  })
}
