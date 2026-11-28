import '@excalidraw/excalidraw/index.css'
import { CaptureUpdateAction, Excalidraw, reconcileElements, restoreElements } from '@excalidraw/excalidraw'
import type { OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import type { AppState, BinaryFileData, BinaryFiles, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { useEffect, useMemo, useRef } from 'react'
import {
  elementsForSave,
  embeddedPath,
  parseDrawing,
  wikiLinkTitle,
  SAVED_APP_STATE,
  serializeDrawing,
  type DrawingElement,
  type ParsedDrawing,
} from '@/lib/drawing'
import type { Note } from '@/lib/types'
import { useNotes } from '@/store/notes'
import { loadEmbeddedFile } from './drawingFiles'
import { useDebouncedSave } from './useDebouncedSave'
import { ViewHeader } from './ViewHeader'

/** What makes a drawing worth saving: any element change, or the canvas background/grid. */
const changeKey = (elements: readonly { version: number }[], appState?: Partial<AppState>) =>
  `${elements.length}:${elements.reduce((sum, el) => sum + el.version, 0)}:${appState?.viewBackgroundColor ?? ''}:${appState?.gridModeEnabled ?? ''}`

const byId = (elements: readonly DrawingElement[]) => new Map(elements.map((el) => [el.id, el]))


/**
 * An Excalidraw drawing note. Loaded lazily (Excalidraw is ~1 MB). The note's content is
 * the Obsidian plugin's `.excalidraw.md` body (lib/drawing.ts); Excalidraw only ever sees
 * the scene, and every save rewrites the file around it.
 */
export default function Whiteboard({ note }: { note: Note }) {
  const updateNote = useNotes((s) => s.updateNote)
  const openNoteByTitle = useNotes((s) => s.openNoteByTitle)
  const api = useRef<ExcalidrawImperativeAPI | null>(null)
  const first = useMemo(() => parseDrawing(note.content), []) // eslint-disable-line react-hooks/exhaustive-deps
  // The file as last read or written: its header and sections survive every save.
  const parsed = useRef<ParsedDrawing | null>(first)
  const read = useRef(byId(first?.scene.elements ?? []))
  const known = useRef(note.content) // the content this view last wrote or applied
  const savedKey = useRef<string | null>(null)
  // The scene as of the last onChange. Saves read this, not the API: on unmount Excalidraw
  // clears its scene before our final flush runs.
  const latest = useRef<{ elements: readonly unknown[]; appState: AppState; files: BinaryFiles } | null>(null)
  // Image file ids already being loaded from, or saved to, the vault.
  const loading = useRef(new Set<string>())
  const uploading = useRef(new Set<string>())

  const initialData = useMemo(() => {
    if (!first) return null
    const { scene } = first
    return {
      elements: scene.elements as unknown as OrderedExcalidrawElement[],
      appState: scene.appState as Partial<AppState>,
      files: scene.files as unknown as BinaryFiles,
      scrollToContent: !('scrollX' in scene.appState),
    }
  }, [first])

  const save = useDebouncedSave<null>(() => {
    const prev = parsed.current
    const now = latest.current
    if (!prev || !now) return
    const { appState } = now
    const pickedState = Object.fromEntries(SAVED_APP_STATE.filter((k) => k in appState).map((k) => [k, appState[k]]))
    const scene = {
      ...prev.scene,
      elements: elementsForSave(now.elements as DrawingElement[], read.current, Date.now()),
      appState: { ...prev.scene.appState, ...pickedState },
      files: { ...prev.scene.files, ...now.files },
    }
    const content = serializeDrawing(scene, prev)
    parsed.current = { ...prev, scene }
    read.current = byId(scene.elements)
    known.current = content
    updateNote(note.id, { content })
  })

  /** Images listed in Embedded Files live in the vault: read them in (Excalidraw needs data URLs). */
  const loadVaultImages = (ex: ExcalidrawImperativeAPI) => {
    const have = ex.getFiles()
    const embedded = parsed.current?.embedded
    if (!embedded) return
    for (const el of ex.getSceneElementsIncludingDeleted()) {
      if (el.type !== 'image' || !el.fileId || have[el.fileId] || loading.current.has(el.fileId)) continue
      const entry = embedded.get(el.fileId)
      if (!entry || !embeddedPath(entry)) continue
      const id = el.fileId
      loading.current.add(id)
      void loadEmbeddedFile(id, entry).then(
        (file) => (file ? ex.addFiles([file as BinaryFileData]) : loading.current.delete(id)), // null: vault not connected yet
        () => loading.current.delete(id),
      )
    }
  }

  /**
   * An image pasted or dropped here goes into the vault as an attachment, named and placed like
   * Obsidian's own, and is listed in Embedded Files, as the plugin does. Without a vault it stays
   * in the drawing's JSON (the plugin moves such images into the vault itself when it opens it).
   */
  const saveNewImages = (files: BinaryFiles) => {
    const embedded = parsed.current?.embedded
    if (!embedded || useNotes.getState().vaultStatus !== 'connected') return
    for (const file of Object.values(files)) {
      if (embedded.has(file.id) || uploading.current.has(file.id)) continue
      uploading.current.add(file.id)
      void (async () => {
        const blob = await (await fetch(file.dataURL)).blob()
        const name = await useNotes.getState().saveAttachment(new File([blob], 'image', { type: file.mimeType }), note.id)
        if (!name) return uploading.current.delete(file.id)
        parsed.current?.embedded.set(file.id, `[[${name}]]`)
        save(null)
      })().catch(() => uploading.current.delete(file.id))
    }
  }

  // Another tab or Obsidian changed this drawing: merge it in element by element,
  // the way Excalidraw merges collaborators' edits (the newer version of each element wins).
  useEffect(() => {
    if (note.content === known.current) return
    known.current = note.content
    const remote = parseDrawing(note.content)
    const ex = api.current
    if (!remote || !ex) return
    // An element we last saw at this same version and the other side no longer has was
    // deleted there (Obsidian doesn't always keep a deleted element): don't bring it back.
    const remoteIds = new Set(remote.scene.elements.map((el) => el.id))
    const base = read.current
    const local = ex
      .getSceneElementsIncludingDeleted()
      .filter((el) => remoteIds.has(el.id) || base.get(el.id)?.version !== el.version)
    parsed.current = remote
    read.current = byId(remote.scene.elements)
    const remoteElements = restoreElements(remote.scene.elements as unknown as OrderedExcalidrawElement[], null)
    const merged = reconcileElements(local, remoteElements as never, ex.getAppState())
    ex.addFiles(Object.values(remote.scene.files) as BinaryFileData[])
    // Nothing of ours is newer: don't write the merged result back.
    if (changeKey(merged) === changeKey(remoteElements)) savedKey.current = changeKey(merged, ex.getAppState())
    ex.updateScene({ elements: merged, captureUpdate: CaptureUpdateAction.NEVER })
    loadVaultImages(ex)
  }, [note.content]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!initialData) {
    return (
      <div className="flex h-full flex-col">
        <ViewHeader note={note} />
        <p className="m-auto max-w-sm text-center text-sm text-(--text-muted)">
          This drawing's data couldn't be read, so it isn't opened, to keep it from being overwritten.
        </p>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col">
      <ViewHeader note={note} />
      <div className="min-h-0 flex-1" data-testid="whiteboard">
        <Excalidraw
          initialData={initialData}
          theme="dark" // Markab has only a dark theme for now
          name={note.title}
          UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false } }}
          excalidrawAPI={(ex) => {
            api.current = ex
            performance.mark('markab:whiteboard-ready')
            setTimeout(() => loadVaultImages(ex))
          }}
          onLinkOpen={(element, event) => {
            // [[Note]] links open the note in Markab (creating it if missing, like a wikilink).
            const title = wikiLinkTitle(element.link)
            if (title === null) return
            event.preventDefault()
            openNoteByTitle(title)
          }}
          onChange={(elements, appState, files) => {
            latest.current = { elements, appState, files }
            saveNewImages(files)
            // onChange also fires for pointer moves, selection and scrolling: save only real changes.
            const key = changeKey(elements, appState)
            if (savedKey.current === null) savedKey.current = key // the initial render
            if (key === savedKey.current) return
            savedKey.current = key
            save(null)
          }}
        />
      </div>
    </div>
  )
}
