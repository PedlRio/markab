import type { Page } from '@playwright/test'
import { type DrawingScene, emptyScene, type ParsedDrawing, parseDrawing, serializeDrawing } from '../../src/lib/drawing'
import { parseNoteFile } from '../../src/lib/vault'
import { cm, expect, openNewTab, reveal, storedNotes, test } from './fixtures'

/**
 * Real vault sync in Chromium. The vault is a folder in the browser's Origin Private File
 * System: a genuine FileSystemDirectoryHandle with write access, stored exactly where
 * "Connect vault" stores the picked folder. Only the folder picker itself is skipped.
 */
test.use({ engine: 'livePreview' })

type Files = Record<string, string>

const setupVault = (page: Page, files: Files) =>
  page.evaluate(async (files) => {
    const opfs = await navigator.storage.getDirectory()
    await opfs.removeEntry('vault', { recursive: true }).catch(() => {})
    const root = await opfs.getDirectoryHandle('vault', { create: true })
    for (const [path, text] of Object.entries(files)) {
      const parts = path.split('/')
      let dir = root
      for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true })
      const w = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable()
      await w.write(
        text.startsWith('base64:') ? Uint8Array.from(atob(text.slice(7)), (c) => c.charCodeAt(0)) : text,
      )
      await w.close()
    }
    // Store the handle where the app keeps the connected vault (IndexedDB "ntm" / "kv").
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('ntm', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('kv')
      req.onsuccess = () => {
        const tx = req.result.transaction('kv', 'readwrite')
        tx.objectStore('kv').put(root, 'vaultHandle')
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      }
      req.onerror = () => reject(req.error)
    })
  }, files)

/** What Obsidian would see on disk (hidden folders included, to prove they're untouched). */
const readVault = (page: Page) =>
  page.evaluate(async () => {
    const out: Record<string, string> = {}
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      for await (const entry of dir.values()) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.kind === 'directory') await walk(entry as FileSystemDirectoryHandle, path)
        else if (!entry.name.endsWith('.crswap')) {
          // The app may be writing while we look: skip a file that vanishes mid-walk (it shows next poll).
          try {
            const file = await (entry as FileSystemFileHandle).getFile()
            out[path] = /\.(png|jpe?g|gif|webp)$/i.test(entry.name) ? `<${file.size} bytes>` : await file.text()
          } catch {
            // gone
          }
        }
      }
    }
    await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('vault'), '')
    return out
  })

/** Simulate editing a file in Obsidian. */
const obsidianWrite = (page: Page, path: string, text: string) =>
  page.evaluate(
    async ({ path, text }) => {
      let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('vault')
      const parts = path.split('/')
      for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true })
      const w = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable()
      await w.write(text)
      await w.close()
    },
    { path, text },
  )

/** Coming back to the tab triggers a vault scan (throttled to one per 1.5 s). */
const returnToTab = async (page: Page) => {
  await page.waitForTimeout(1600)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
}

const VAULT: Files = {
  'Welcome.md': '---\ntags: [start]\n---\n# Hello from Obsidian\n\n- [ ] try Markab',
  'Projects/Markab/Roadmap.md': '## Next\n\nvault sync',
  '.obsidian/app.json': '{}',
  '.trash/Old.md': 'should be ignored',
}

test('opening Markab with a vault imports its notes and folders', async ({ context, extensionId, errors }) => {
  const page = await openNewTab(context, extensionId)
  await setupVault(page, VAULT)
  await page.reload()
  await reveal(page)

  // The explorer opens the active note's folders, as Obsidian does, so both notes show.
  await expect(page.getByTestId('folder-name')).toHaveText(['Projects', 'Markab'])
  await expect(page.getByTestId('note-row')).toHaveText(['Roadmap', 'Welcome'])
  await page.getByTestId('note-row').filter({ hasText: 'Roadmap' }).click()
  await expect(cm(page)).toContainText('vault sync')
  await page.getByTestId('note-row').filter({ hasText: 'Welcome' }).click()
  await expect(cm(page)).toContainText('Hello from Obsidian')

  // Nothing was rewritten, and hidden folders were left alone.
  expect(await readVault(page)).toEqual(VAULT)
  expect(errors).toEqual([])
})

test('edits in Markab are saved as Obsidian files, keeping frontmatter', async ({ context, extensionId }) => {
  const page = await openNewTab(context, extensionId)
  await setupVault(page, VAULT)
  await page.reload()
  await reveal(page)
  await page.getByTestId('note-row').filter({ hasText: 'Welcome' }).click()

  await cm(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('\nadded in Markab')
  await expect.poll(async () => (await readVault(page))['Welcome.md']).toContain('added in Markab')
  expect((await readVault(page))['Welcome.md']).toMatch(/^---\ntags: \[start\]\n---\n# Hello from Obsidian/)

  // Renaming the note renames the file.
  await page.getByLabel('Note title').fill('Start here')
  await expect.poll(async () => Object.keys(await readVault(page)).filter((p) => !p.startsWith('.'))).toEqual(
    expect.arrayContaining(['Start here.md', 'Projects/Markab/Roadmap.md']),
  )
  expect((await readVault(page))['Welcome.md']).toBeUndefined()

  // A brand-new note becomes "Title.md".
  await page.getByRole('button', { name: 'New note' }).first().click()
  await page.getByLabel('Note title').fill('Shopping')
  await page.getByLabel('Note title').press('Enter')
  await page.keyboard.type('milk')
  await expect.poll(async () => (await readVault(page))['Shopping.md']).toBe('milk')
})

test('changes made in Obsidian show up when you come back to the tab', async ({ context, extensionId }) => {
  const page = await openNewTab(context, extensionId)
  await setupVault(page, VAULT)
  await page.reload()
  await reveal(page)
  await page.getByTestId('note-row').filter({ hasText: 'Welcome' }).click()
  await expect(cm(page)).toContainText('Hello from Obsidian')

  await obsidianWrite(page, 'Welcome.md', '---\ntags: [start]\n---\n# Edited in Obsidian')
  await obsidianWrite(page, 'Inbox/New idea.md', 'fresh from Obsidian')
  await returnToTab(page)

  await expect(cm(page)).toContainText('Edited in Obsidian')
  await expect(page.getByTestId('folder-name')).toContainText(['Inbox'])
})

test('two open tabs never import the same file twice', async ({ context, extensionId }) => {
  const first = await openNewTab(context, extensionId)
  await setupVault(first, VAULT)
  const pages = await Promise.all([openNewTab(context, extensionId), openNewTab(context, extensionId)])
  for (const p of pages) await reveal(p)
  await first.reload()
  await reveal(first)
  await first.waitForTimeout(1000)
  const notes = await first.evaluate(async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const all = await (globalThis as any).chrome.storage.local.get(null)
    return Object.keys(all).filter((k) => k.startsWith('note:')).length
  })
  expect(notes).toBe(2)
})

/** A real 1×1 PNG. */
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const pasteImage = (page: Page) =>
  page.locator('.cm-content').evaluate((el, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const data = new DataTransfer()
    data.items.add(new File([bytes], 'image.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, PNG_B64)

test('![[image]] embeds from the vault are displayed', async ({ context, extensionId }) => {
  const page = await openNewTab(context, extensionId)
  await setupVault(page, {
    'Media/cat.png': `base64:${PNG_B64}`,
    'Pets.md': 'My cat:\n\n![[cat.png|120]]\n\nand a missing one ![[nope.png]]',
  })
  await page.reload()
  await reveal(page)
  const img = cm(page).locator('.image-embed img')
  await expect(img).toHaveAttribute('src', /^blob:/)
  await expect(img).toHaveAttribute('width', '120')
  await expect(img).toHaveJSProperty('naturalWidth', 1) // the real file was decoded
  await expect(cm(page).locator('.image-embed.is-unresolved')).toContainText('nope.png')
})

test('pasting an image saves it in the vault and embeds it, like Obsidian', async ({ context, extensionId }) => {
  const page = await openNewTab(context, extensionId)
  await setupVault(page, { 'Doc.md': 'before' })
  await page.reload()
  await reveal(page)
  await cm(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type(' ')
  await pasteImage(page)

  await expect
    .poll(async () => Object.keys(await readVault(page)).find((p) => /^Pasted image \d{14}\.png$/.test(p)))
    .toBeTruthy()
  await expect.poll(async () => (await readVault(page))['Doc.md']).toMatch(/^before !\[\[Pasted image \d{14}\.png\]\]$/)
  await page.getByLabel('Note title').click() // move the cursor away → rendered
  await expect(cm(page).locator('.image-embed img')).toHaveAttribute('src', /^blob:/)
})

test("pasted images go where Obsidian's attachment setting says", async ({ context, extensionId }) => {
  const page = await openNewTab(context, extensionId)
  await setupVault(page, {
    'Notes/Doc.md': 'x',
    '.obsidian/app.json': JSON.stringify({ attachmentFolderPath: './assets' }),
  })
  await page.reload()
  await reveal(page)
  await page.getByTestId('note-row').filter({ hasText: 'Doc' }).click()
  await cm(page).click()
  await pasteImage(page)
  await expect
    .poll(async () => Object.keys(await readVault(page)).some((p) => /^Notes\/assets\/Pasted image \d{14}\.png$/.test(p)))
    .toBe(true)
})

test('without a vault, a pasted image is kept inside the note', async ({ context, extensionId }) => {
  const page = await openNewTab(context, extensionId)
  await reveal(page)
  await page.getByRole('button', { name: 'Create your first note' }).click()
  await page.getByLabel('Note title').press('Enter')
  await pasteImage(page)
  await page.getByLabel('Note title').click()
  await expect(cm(page).locator('img.mk-image')).toHaveAttribute('src', /^data:image\/png/)
})

const textElement = (id: string, text: string, y: number) => ({
  id,
  type: 'text',
  version: 1,
  versionNonce: 1,
  x: 0,
  y,
  width: 200,
  height: 25,
  text,
  originalText: text,
  fontSize: 20,
  fontFamily: 5,
  textAlign: 'left',
  verticalAlign: 'top',
})

test('drawings sync as .excalidraw.md in the plugin folder, merging edits from both sides', async ({ context, extensionId, errors }) => {
  const page = await openNewTab(context, extensionId)
  await setupVault(page, {
    ...VAULT,
    '.obsidian/plugins/obsidian-excalidraw-plugin/data.json': JSON.stringify({ folder: 'Sketches/Boards' }),
  })
  await page.reload()
  await reveal(page)
  await expect.poll(async () => (await storedNotes(page)).length).toBe(2) // the vault's notes are in

  // A new drawing goes to the plugin's folder, as "<name>.excalidraw.md".
  await page.getByRole('button', { name: 'New drawing' }).first().click()
  const canvas = page.locator('[data-testid="whiteboard"] canvas.interactive')
  await expect(canvas).toBeVisible()
  const write = async (text: string, dy: number) => {
    const box = (await canvas.boundingBox())!
    await page.locator('label:has([data-testid="toolbar-text"])').click()
    await page.mouse.click(box.x + box.width / 2, box.y + 150 + dy)
    await page.keyboard.type(text)
    await page.keyboard.press('Escape')
  }
  await write('from Markab', 0)
  const pathOf = async () =>
    Object.keys(await readVault(page)).find((p) => p.endsWith('.excalidraw.md')) ?? ''
  await expect.poll(pathOf).toMatch(/^Sketches\/Boards\/Drawing \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.\d{2}\.excalidraw\.md$/)
  const path = await pathOf()
  await expect.poll(async () => (await readVault(page))[path]).toContain('from Markab ^')
  expect((await readVault(page))[path]!.startsWith('---\n\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n\n---\n')).toBe(true)

  // Obsidian adds a text while the drawing is open in Markab.
  const edit = (text: string, change: (scene: DrawingScene) => void) => {
    const { frontmatter, body } = parseNoteFile(text)
    const parsed = parseDrawing(body)!
    change(parsed.scene)
    return frontmatter + serializeDrawing(parsed.scene, parsed)
  }
  await obsidianWrite(
    page,
    path,
    edit((await readVault(page))[path]!, (scene) => scene.elements.push(textElement('obsidian1', 'from Obsidian', 400))),
  )
  await returnToTab(page)
  await expect.poll(async () => (await storedNotes(page)).some((n) => n.content.includes('from Obsidian ^'))).toBe(true)

  // Markab keeps drawing: the file ends up with both sides' texts.
  await page.waitForTimeout(300)
  await write('second from Markab', 80)
  await expect
    .poll(async () => {
      const file = (await readVault(page))[path] ?? ''
      return ['from Markab ^', 'from Obsidian ^', 'second from Markab ^'].filter((t) => file.includes(t)).length
    })
    .toBe(3)

  // Obsidian deletes its text (no tombstone left): Markab doesn't bring it back.
  await page.waitForTimeout(1600)
  await obsidianWrite(
    page,
    path,
    edit((await readVault(page))[path]!, (scene) => {
      scene.elements = scene.elements.filter((e) => e.id !== 'obsidian1')
    }),
  )
  await returnToTab(page)
  await expect.poll(async () => (await storedNotes(page)).some((n) => n.content.includes('from Obsidian ^'))).toBe(false)
  await write('third', 160)
  await expect.poll(async () => (await readVault(page))[path] ?? '').toContain('third ^')
  const final = (await readVault(page))[path]!
  expect(final).not.toContain('from Obsidian ^')
  expect(final).toContain('second from Markab ^')

  // The rest of the vault is untouched, and nothing else was created.
  const files = await readVault(page)
  expect(Object.keys(files).sort()).toEqual([...Object.keys(VAULT), '.obsidian/plugins/obsidian-excalidraw-plugin/data.json', path].sort())
  expect(errors).toEqual([])
})

const RED_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'

/** A drawing file as the Obsidian plugin writes it, with an image from the vault and a linked rectangle. */
function boardFile(): string {
  const scene: DrawingScene = {
    ...emptyScene(),
    elements: [
      { id: 'img1', type: 'image', version: 1, versionNonce: 1, x: 0, y: 0, width: 200, height: 200, fileId: 'fRed', status: 'saved', scale: [1, 1], strokeColor: 'transparent', backgroundColor: 'transparent' },
      { id: 'box1', type: 'rectangle', version: 1, versionNonce: 1, x: 300, y: 0, width: 120, height: 80, link: '[[Welcome]]', backgroundColor: '#228be6', fillStyle: 'solid' },
    ],
    appState: { viewBackgroundColor: '#ffffff', scrollX: 100, scrollY: 100, zoom: { value: 1 } },
  }
  const frame: ParsedDrawing = { scene, header: '', commented: false, sections: [], compressed: true, embedded: new Map([['fRed', '[[Assets/red.png]]']]) }
  return '---\n\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n\n---\n' + serializeDrawing(scene, frame)
}

test('drawings show images from the vault, save pasted images there, and open [[links]]', async ({ context, extensionId, errors }) => {
  const page = await openNewTab(context, extensionId)
  await setupVault(page, { ...VAULT, 'Assets/red.png': `base64:${RED_PNG_B64}`, 'Board.excalidraw.md': boardFile() })
  await page.reload()
  await reveal(page)
  await page.getByTestId('note-row').filter({ hasText: 'Board' }).click()
  const canvas = page.locator('[data-testid="whiteboard"] canvas.interactive')
  await expect(canvas).toBeVisible()

  // The image came from the vault: the static canvas is red-tinted where it sits (scene 0..200 at
  // scroll 100), where a missing image would be Excalidraw's grey placeholder.
  const pixel = (x: number, y: number) =>
    page.locator('[data-testid="whiteboard"] canvas.static').evaluate(
      (c: HTMLCanvasElement, [x, y]) => {
        const dpr = window.devicePixelRatio
        return [...c.getContext('2d')!.getImageData(x! * dpr, y! * dpr, 1, 1).data]
      },
      [x, y],
    )
  await expect.poll(async () => {
    const [r, g, b] = await pixel(200, 200)
    return r! > 200 && r! - g! > 80 && r! - b! > 80
  }).toBe(true)

  // Paste an image: saved as an attachment like Obsidian's, listed in Embedded Files, not in the JSON.
  await canvas.click({ position: { x: 600, y: 400 } })
  await page.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const data = new DataTransfer()
    data.items.add(new File([bytes], 'image.png', { type: 'image/png' }))
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, RED_PNG_B64)
  await expect
    .poll(async () => Object.keys(await readVault(page)).filter((p) => /^Pasted image \d{14}\.png$/.test(p)))
    .toHaveLength(1)
  await expect.poll(async () => (await readVault(page))['Board.excalidraw.md'] ?? '').toMatch(/## Embedded Files\nfRed: \[\[Assets\/red\.png\]\]\n\n[\w-]+: \[\[Pasted image \d{14}\.png\]\]\n/)
  const { body } = parseNoteFile((await readVault(page))['Board.excalidraw.md']!)
  expect(parseDrawing(body)!.scene.files).toEqual({})

  // A [[link]] on an element opens that note (view mode: a click follows links).
  await page.keyboard.press('Alt+r')
  await canvas.click({ position: { x: 100 + 300 + 60, y: 100 + 40 } })
  await expect(cm(page)).toContainText('Hello from Obsidian')
  expect(errors).toEqual([])
})
