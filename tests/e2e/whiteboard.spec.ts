import type { Page } from '@playwright/test'
import type { WxtBrowser } from 'wxt/browser'
import { DRAWING_FRONTMATTER, emptyScene, serializeDrawing } from '../../src/lib/drawing'
import { cm, expect, openNewTab, reveal, storedNotes, test } from './fixtures'

declare const chrome: WxtBrowser

/**
 * Drawing notes: Excalidraw inside the extension, loaded on demand, using the fonts bundled
 * with the extension, saved in the Obsidian plugin's `.excalidraw.md` format.
 */

const canvas = (page: Page) => page.locator('[data-testid="whiteboard"] canvas.interactive')

const waitForBoard = async (page: Page) => {
  await expect(canvas(page)).toBeVisible()
  await page.waitForFunction(() => performance.getEntriesByName('markab:whiteboard-ready').length > 0)
}

/** Use the toolbar like a user would (tool shortcuts need the canvas focused first). */
const tool = (page: Page, name: 'rectangle' | 'ellipse' | 'text') =>
  page.locator(`label:has([data-testid="toolbar-${name}"])`).click()

const center = async (page: Page) => {
  const box = (await canvas(page).boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

const drawRect = async (page: Page) => {
  const c = await center(page)
  await tool(page, 'rectangle')
  await page.mouse.move(c.x - 200, c.y - 100)
  await page.mouse.down()
  await page.mouse.move(c.x - 50, c.y, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Escape')
}

const writeText = async (page: Page, text: string, dy = 0) => {
  const c = await center(page)
  await tool(page, 'text')
  await page.mouse.click(c.x + 80, c.y - 150 + dy)
  await page.keyboard.type(text)
  await page.keyboard.press('Escape')
}

type StoredDrawing = { id: string; kind?: string; frontmatter?: string; content: string }
const drawing = async (page: Page) =>
  (await storedNotes(page)).find((n) => n.content.includes('# Excalidraw Data')) as StoredDrawing | undefined

test('a new drawing loads on demand, draws, saves as .excalidraw.md and reopens', async ({ context, extensionId, errors }) => {
  const external: string[] = []
  context.on('request', (req) => {
    if (!/^(chrome-extension|data|blob):/.test(req.url())) external.push(req.url())
  })

  const page = await openNewTab(context, extensionId)
  await reveal(page)
  const loadedBefore = await page.evaluate(() =>
    performance.getEntriesByType('resource').some((e) => /Whiteboard-|excalidraw/i.test(e.name)),
  )
  expect(loadedBefore).toBe(false)

  await page.getByRole('button', { name: 'New drawing' }).first().click()
  await waitForBoard(page)
  const openMs = await page.evaluate(() => {
    const [start] = performance.getEntriesByName('markab:whiteboard-open')
    const [ready] = performance.getEntriesByName('markab:whiteboard-ready')
    return Math.round(ready!.startTime - start!.startTime)
  })
  console.log(`drawing open (cold): ${openMs} ms`)

  // Named like the Obsidian plugin names drawings.
  await expect(page.getByTestId('note-row')).toHaveText([/^Drawing \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.\d{2}$/])

  await drawRect(page)
  await writeText(page, 'hello board')

  // The handwritten font came from the extension.
  await expect
    .poll(() => page.evaluate(() => [...document.fonts].some((f) => f.family === 'Excalifont' && f.status === 'loaded')))
    .toBe(true)

  // Stored in the plugin's format: frontmatter, text elements, compressed scene.
  await expect.poll(async () => (await drawing(page))?.content ?? '').toContain('hello board ^')
  const note = (await drawing(page))!
  expect(note.kind).toBe('drawing')
  expect(note.frontmatter).toBe('---\n\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n\n---\n')
  expect(note.content).toMatch(/## Text Elements\nhello board \^[\w-]+\n\n%%\n## Drawing\n```compressed-json\n/)

  // Search finds the drawing by its words, not by its compressed data.
  await page.getByRole('button', { name: 'Search' }).first().click()
  await page.getByLabel('Search notes').fill('hello board')
  await expect(page.getByTestId('note-row')).toHaveCount(1)
  await page.getByLabel('Search notes').fill('compressed')
  await expect(page.getByTestId('note-row')).toHaveCount(0)

  // Reopening shows the same drawing, and merely opening it doesn't rewrite it.
  const before = note.content
  await page.reload()
  await reveal(page)
  await waitForBoard(page)
  await page.waitForTimeout(800)
  expect((await drawing(page))!.content).toBe(before)

  // Both elements came back: select all and delete them.
  const c = await center(page)
  await page.mouse.click(c.x, c.y + 200)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Delete')
  await expect.poll(async () => (await drawing(page))!.content).not.toContain('hello board ^')

  expect(external).toEqual([])
  expect(errors).toEqual([])
})

test('switching away right after drawing keeps the last stroke', async ({ context, extensionId }) => {
  const page = await openNewTab(context, extensionId)
  await reveal(page)
  await page.getByRole('button', { name: 'New drawing' }).first().click()
  await waitForBoard(page)
  await writeText(page, 'last words')
  await page.getByRole('button', { name: 'New note' }).first().click() // before the save delay ends
  await expect(page.locator('[data-testid="whiteboard"]')).toHaveCount(0)
  await expect.poll(async () => (await drawing(page))?.content ?? '').toContain('last words ^')
})

test('two tabs editing one drawing end up with both edits', async ({ context, extensionId, errors }) => {
  const a = await openNewTab(context, extensionId)
  await reveal(a)
  await a.getByRole('button', { name: 'New drawing' }).first().click()
  await waitForBoard(a)
  await writeText(a, 'from tab A')
  await expect.poll(async () => (await drawing(a))?.content ?? '').toContain('from tab A ^')

  const b = await openNewTab(context, extensionId)
  await reveal(b)
  await waitForBoard(b) // the last open note opens again
  await writeText(b, 'from tab B', 80)
  await expect.poll(async () => (await drawing(b))?.content ?? '').toContain('from tab B ^')

  // Tab A merged B's text in; its next edit keeps all three.
  await a.bringToFront()
  await writeText(a, 'A again', 160)
  await expect
    .poll(async () => {
      const content = (await drawing(a))?.content ?? ''
      return ['from tab A ^', 'from tab B ^', 'A again ^'].filter((t) => content.includes(t))
    })
    .toHaveLength(3)
  expect(errors).toEqual([])
})

test("a drawing whose data can't be read is shown as such and never overwritten", async ({ context, extensionId }) => {
  const page = await openNewTab(context, extensionId)
  const broken = '# Excalidraw Data\n\n## Text Elements\n%%\n## Drawing\n```compressed-json\n!!!not data\n```\n%%'
  await page.evaluate(
    (content) =>
      chrome.storage.local.set({
        'note:d1': { id: 'd1', title: 'Broken', kind: 'drawing', content, createdAt: 1, updatedAt: 1, tags: [], folderId: null },
      }),
    broken,
  )
  await page.evaluate(() => localStorage.setItem('markab:lastNote', 'd1'))
  await page.reload()
  await reveal(page)
  await expect(page.getByText("This drawing's data couldn't be read")).toBeVisible()
  await page.waitForTimeout(600)
  expect((await storedNotes(page)).find((n) => n.id === 'd1')!.content).toBe(broken)
})

test('the new tab opens as fast as before: Excalidraw is not in its startup bundle', async ({ context, extensionId }) => {
  const page = await openNewTab(context, extensionId)
  await reveal(page)
  const scripts = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter((e) => e.name.endsWith('.js'))
      .map((e) => e.name.split('/').pop()!),
  )
  expect(scripts.some((s) => /^(Whiteboard|prod|chunk-EIO257PC|mermaid|katex)/.test(s))).toBe(false)
  const nav = await page.evaluate(() => {
    const [n] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
    return Math.round(n!.domContentLoadedEventEnd)
  })
  console.log(`new tab DOMContentLoaded: ${nav} ms`)
})

test('![[drawing]] embeds show the drawing in a note, and drawing links open it', async ({ context, extensionId, errors }) => {
  const page = await openNewTab(context, extensionId)
  const board =
    serializeDrawing({
      ...emptyScene(),
      elements: [
        { id: 'r1', type: 'rectangle', version: 1, versionNonce: 1, x: 0, y: 0, width: 400, height: 200, backgroundColor: '#228be6', fillStyle: 'solid' },
      ],
    })
  await page.evaluate(
    ({ board, frontmatter }) =>
      chrome.storage.local.set({
        'note:b1': { id: 'b1', title: 'Board', kind: 'drawing', frontmatter, content: board, createdAt: 1, updatedAt: 1, tags: [], folderId: null },
        'note:d1': {
          id: 'd1',
          title: 'Doc',
          content: 'Intro\n\n![[Board.excalidraw|300]]\n\nSee [[Board.excalidraw]] or [[New board.excalidraw]].',
          createdAt: 2,
          updatedAt: 2,
          tags: [],
          folderId: null,
        },
      }),
    { board, frontmatter: DRAWING_FRONTMATTER },
  )
  await page.evaluate(() => localStorage.setItem('markab:lastNote', 'd1'))
  await page.reload()
  await reveal(page)

  // Rendered as an SVG picture, at the embed's width.
  const svg = cm(page).locator('.mk-drawing-embed svg')
  await expect(svg).toBeVisible()
  await expect(svg).toHaveCSS('width', '300px')
  expect(await svg.locator('path, rect').count()).toBeGreaterThan(0)

  // Clicking it opens the drawing.
  await svg.click()
  await waitForBoard(page)
  await expect(page.getByLabel('Breadcrumb')).toContainText('Board')

  // A [[Board.excalidraw]] link opens the same drawing; a link to a missing one creates a drawing.
  await page.getByRole('button', { name: 'Navigate back' }).click()
  await cm(page).locator('[data-target="Board.excalidraw"]').click()
  await waitForBoard(page)
  await expect(page.getByLabel('Breadcrumb')).toContainText('Board')
  await page.getByRole('button', { name: 'Navigate back' }).click()
  await cm(page).locator('[data-target="New board.excalidraw"]').click()
  await waitForBoard(page)
  await expect(page.getByLabel('Breadcrumb')).toContainText('New board')
  await expect
    .poll(async () => (await storedNotes(page)).map((n) => n.title).sort())
    .toEqual(['Board', 'Doc', 'New board'])
  expect(((await storedNotes(page)).find((n) => n.title === 'New board') as { kind?: string }).kind).toBe('drawing')
  expect(errors).toEqual([])
})
