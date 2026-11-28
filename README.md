# Markab

A fast Markdown notebook that replaces Chrome's new tab page. Multiple notes and folders, slash commands, autosave, a privacy overlay, and optional one-way sync to an Obsidian vault.

## Install it in Chrome (2 minutes)

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
npm run build
```

1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** and pick the **`.output/chrome-mv3`** folder
4. Open a new tab

To update later: `git pull && npm install && npm run build`, then click the ↻ reload icon on the Markab card in `chrome://extensions`.

> Always load `.output/chrome-mv3` from `npm run build`. A folder produced by `npm run dev` points at a local dev server and stops working once that server is off.

## Publish to the Chrome Web Store

```bash
npm run zip
```

This creates `.output/markab-<version>-chrome.zip`. Upload it at the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole). Bump `version` in `package.json` before each upload. The store asks you to justify the permissions:

- `storage`: notes and settings are saved locally in the browser.
- `unlimitedStorage`: notes can hold pasted images, so the 10 MB default cap is lifted to keep saves from failing.

Markab requests no host permissions and makes no network requests.

## Features

- **Notes and folders**: nested folders, drag a note onto a folder to move it, double-click a folder to rename it.
- **Markdown editor** (Tiptap 3): headings, lists, task lists (`[ ]` / `[x]`), quotes, code, links (`⌘K`), `==highlight==`, image paste/drop with resize, drag handles to reorder blocks.
- **Slash commands**: type `/` at the start of a word, or press `⌘/`.
- **Autosave**: saves 400 ms after you stop typing, and immediately when the tab closes.
- **Multiple tabs**: every open tab stays in sync, and no tab overwrites another's edits.
- **Privacy overlay**: new tabs open hidden (toggle with `⌘⇧H`). You can turn this off under **Aa** → *Hide notes when a new tab opens*.
- **Obsidian vault sync** (two-way): connect a vault folder and each note is a `Title.md` file there, with folders as directories and any frontmatter you add in Obsidian kept as-is. Notes, edits, renames, moves and deletions made in Obsidian are picked up when you open or come back to the tab. If the same note changed on both sides, the edits are merged line by line (like git) when they touch different lines; when both changed the same line, the Obsidian version wins and Markab's version is saved as a `(conflict …)` copy, so nothing is lost. Pasted or dropped images are saved as files in the vault, where Obsidian's *Default location for new attachments* setting says, and embedded as `![[Pasted image ….png]]`; `![[image.png|300]]` embeds from the vault are displayed. Without a vault, pasted images are kept inside the note. Hidden folders (`.obsidian`, `.trash`) are ignored. Chrome asks again for folder access after a restart; click **Allow access** (bottom-left vault menu or Settings).
- **Drawings**: *New drawing* (ribbon pen, empty tab, or a folder's menu) opens an Excalidraw whiteboard. Drawings are saved in the Obsidian Excalidraw plugin's `.excalidraw.md` format, so with a vault connected they open in Obsidian too. New ones go to the plugin's drawing folder. A drawing edited on both sides is merged element by element. Images pasted into a drawing are saved in the vault like Obsidian's pasted images, images from Obsidian drawings are shown, and an element linked to `[[Note]]` opens that note. In a note, `![[Board.excalidraw]]` shows the drawing as a picture (click to open it) and `[[Board.excalidraw]]` links to it. Search finds drawings by their text.
- **Backup**: *Export backup* / *Import backup* (JSON) at the bottom of the sidebar. Use it to move notes between browsers or to a store-installed copy.

## Development

```bash
npm run dev        # opens a Chrome with the extension loaded and live reload
npm run typecheck  # TypeScript
npm test           # unit tests (Vitest)
npm run test:e2e   # builds, loads the extension in a real Chromium and drives it (Playwright)
npm run check      # all of the above
```

The first `test:e2e` run needs a browser: `npx playwright install chromium`.

## Stack

[WXT](https://wxt.dev) (Manifest V3, Vite) · React 19 · Tiptap 3 with `@tiptap/markdown` · Tailwind CSS 4 · Zustand 5 · Vitest · Playwright.
