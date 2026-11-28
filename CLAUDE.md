# CLAUDE.md

Guidance for Claude Code when working in this repository.

## Commands

```bash
npm run dev        # WXT dev mode: launches Chrome with the extension + live reload
npm run build      # production build → .output/chrome-mv3 (the "Load unpacked" folder)
npm run zip        # Chrome Web Store upload → .output/markab-<version>-chrome.zip
npm run typecheck  # tsc --noEmit
npm test           # Vitest unit tests (tests/unit)
npm run test:e2e   # build + Playwright: loads the real extension in Chromium (tests/e2e)
npm run check      # typecheck + unit + e2e — run before calling a change done
```

Never commit `.output/` or a dev build. The original version of this repo broke because a dev build (pointing at `localhost:5173`) was committed and loaded as the extension.

## Architecture

WXT + React 19, Manifest V3. WXT generates the manifest from `wxt.config.ts` and from the files in `src/entrypoints/`:

- `entrypoints/newtab/`: the app (overrides the new tab page).
- `entrypoints/background.ts`: only opens a new tab when the toolbar icon is clicked.

`src/` layout: `components/` (UI), `editor/` (Tiptap extensions + `buildExtensions`), `lib/` (storage, vault, idb, image, types), `store/` (Zustand).

### Persistence ([src/lib/storage.ts](src/lib/storage.ts))

- One key per note (`note:<id>`), plus `folders`, `prefs`, `vaultMeta`, `schema`. Never go back to a single notes array: several new tabs are open at once, and whole-array writes made tabs overwrite each other's notes.
- Other tabs pick up changes via `storage.subscribe` (`storage.onChanged`). The notes store ignores an incoming note older than its own copy (`updatedAt`), so an echo can't roll back newer local typing.
- `migrate()` converts the v1 layout (`notes` array, `editorPrefs`). It is driven by the presence of the legacy keys, so it is idempotent and safe if two tabs run it at once.
- `unlimitedStorage` is granted; pasted images are still compressed ([lib/image.ts](src/lib/image.ts)).

### Stores

- [store/notes.ts](src/store/notes.ts): notes, folders, active note, privacy flag, vault status. The `FileSystemDirectoryHandle` lives in a closure variable (not state) and in IndexedDB ([lib/idb.ts](src/lib/idb.ts); the DB name `ntm` is kept for compatibility). Vault writes go through a serial queue, are fire-and-forget, and errors land in `syncError`.
- [store/prefs.ts](src/store/prefs.ts): font size, width, `hideOnOpen`. `App` loads prefs first, then hydrates notes with `hideOnOpen`.

### Vault sync (two-way)

- [lib/vault.ts](src/lib/vault.ts): Obsidian naming (`sanitizeName` for notes, `sanitizeFolderName` for folders), frontmatter parse/serialize (kept verbatim), v1 legacy detection, handle storage and permission, and `createVaultFs`, which wraps the File System Access API behind the small `VaultFs` interface (paths like `Dir/Title.md`; dot-entries are skipped).
- [lib/vaultSync.ts](src/lib/vaultSync.ts): pure sync logic over `VaultFs`. `reconcile()` diffs the vault against each note's `NoteSyncState` (stored in `vault:<id>`, separate from the note so syncing never rewrites a note mid-edit). It handles Obsidian edits, new files, renames and moves (matched by identical text), deletions (kept if edited in Markab since), conflicts (vault wins, Markab's version becomes a `(conflict …)` copy), v1 files, and identical twins on reconnect. `writeNote()` writes `Title.md` (numbered `Title 1.md` on clashes, like Obsidian) and refuses to overwrite a file whose mtime changed since Markab last saw it.
- Merging: each `NoteSyncState` keeps `base`, the file text at the last sync. When a note changed on both sides, `merge3(base, local, remote)` (node-diff3, by lines) merges non-overlapping edits and writes the result back. Only overlapping edits fall back to a conflict copy.
- Attachments: `VaultFs.list()` also returns non-Markdown files. `attachmentDir()` follows `.obsidian/app.json` `attachmentFolderPath`, `pastedImageName()` follows Obsidian's naming, and `resolveAttachment()` resolves an embed by exact path, else the same name closest to the root. The store's `saveAttachment` and `resolveAttachment` back the editor's `AttachmentHandlers`: paste or drop writes the file and inserts `![[name]]`, and `EmbedImageWidget` loads it as a blob URL through the `attachmentResolver` facet. `![[…]]` parses as `Embed > WikiLink`, registered before CommonMark's `Image`, which would otherwise take the `![`.
- The store ([store/notes.ts](src/store/notes.ts)) runs every vault task under a Web Lock (`markab-vault`) so tabs never import twice. It reconciles on hydrate, connect, reauthorize, resync, and when the tab regains focus (throttled to 1.5 s). After a scan it skips any note edited during the scan. Folder rename/delete in Markab moves the notes, then removes the old directory if empty.
- Chrome usually returns a stored handle as `'prompt'` after a restart → `vaultStatus: 'needs-permission'` and **Allow access**. `requestPermission` only works inside a click.
- Tests: [tests/unit/vaultSync.test.ts](tests/unit/vaultSync.test.ts) (in-memory vault) and [tests/e2e/vault.spec.ts](tests/e2e/vault.spec.ts) (an OPFS folder injected as the vault handle, the real FSA code path minus the picker).

### Two editors, chosen in prefs (`prefs.editor`)

- `livePreview` (default, prototype): [LivePreviewEditor.tsx](src/components/LivePreviewEditor.tsx), a CodeMirror 6 editor over the raw Markdown with Obsidian-style Live Preview. Code lives in [src/editor-cm/](src/editor-cm/):
  - `syntax.ts`: Lezer extensions for `==highlight==` and `[[wikilinks]]`.
  - `livePreview.ts`: a ViewPlugin that hides syntax with decorations unless the cursor touches it. It never rewrites text. Inline marks reveal when the selection touches the node; line-level marks (`#`, `>`, fences) reveal when the cursor is on the line. With the editor blurred, everything renders.
  - `widgets.ts`: checkbox (edits `[ ]`↔`[x]` on click), bullet, hr, image, callout title, code language label.
  - `setup.ts`: keymap (⌘B/I/E/K/L, ⇧⌘X), link clicks (`[[x]]` → `openNoteByTitle`, which creates the note if it's missing), image paste, and the Live Preview ⇄ Source mode compartment.
  - `theme.css`: tokens named after Obsidian's public CSS-variable API (`--background-primary`, `--h1-size`, `--callout-*`…). The values are Markab's own; never paste Obsidian's `app.css` (it's proprietary). Class names mirror Obsidian's (`HyperMD-header-N`, `cm-strong`, `task-list-item-checkbox`…) so theme snippets port easily.
- `classic`: the Tiptap editor below. Both read and write the same Markdown, so switching is lossless (covered by an e2e test).

e2e: [tests/e2e/fixtures.ts](tests/e2e/fixtures.ts) has an `engine` option. `extension.spec.ts` runs on `classic` and `live-preview.spec.ts` on `livePreview`.

### Workspace layout (Obsidian-style)

[App.tsx](src/components/App.tsx): `Ribbon` | `Sidebar` (resizable; Files/Search tabs; vault switcher) | `TabBar` + editor (`ViewHeader` with back/forward, breadcrumb, mode toggle, more menu). The settings live in `SettingsModal` (ribbon gear). Shared primitives are in [ui.tsx](src/components/ui.tsx): `ClickableIcon`, `Menu`/`useMenu` (context menus), `Modal`, `SettingItem`, `Toggle`, `Segmented`. Chrome state (sidebar open/width, back/forward history) is in [store/ui.ts](src/store/ui.ts), per browser via localStorage. Icons are Lucide, the same set Obsidian uses. The `.mk-theme` tokens apply to the whole app.

### Folding ([src/editor-cm/folding.ts](src/editor-cm/folding.ts))

A chevron widget sits in the left margin of headings and of list items that have children. It shows on hover, and always when folded. The ranges come from lang-markdown's fold service: a heading folds its section down to the next heading of the same or higher level. Folds are kept per note in localStorage (`markab:folds:<id>`) by line number, and never change the Markdown.

### Classic editor ([src/components/Editor.tsx](src/components/Editor.tsx))

- `buildExtensions()` in [editor/extensions.ts](src/editor/extensions.ts) is the single schema, shared with the Markdown round-trip tests. `TaskInputRules` must stay after StarterKit.
- Content is Markdown: load with `contentType: 'markdown'` and save with `editor.getMarkdown()`. Image width persists as Obsidian's `![alt|320](src)`.
- **The `useEditor` options object is created once (`useState`) and must stay referentially stable.** `useEditor` re-applies options whose identity changes on every render, and re-applying mid-typing drops keystrokes. Put changing values behind refs.
- Saves are debounced 400 ms and flushed on unmount, `pagehide` and `visibilitychange`.
- An external change to the open note (another tab) is applied only while the editor isn't focused.
- `/` is handled in `handleTextInput` (it inserts the slash itself so the range is exact). The palette focuses the editor with `editor.view.focus()` synchronously, because Tiptap's `focus()` is a frame late and loses fast keystrokes.
- A new note autofocuses the title input. Don't add Tiptap `autofocus`: it is delayed and steals focus.
- `⌘⇧H` (privacy) is caught in the capture phase in [PrivacyOverlay.tsx](src/components/PrivacyOverlay.tsx), so it beats Highlight's own `Mod-Shift-h`.

### Drawings (Excalidraw)

- A note with `kind: 'drawing'` is an Excalidraw whiteboard. Its `frontmatter` + `content` are exactly the Obsidian Excalidraw plugin's `.excalidraw.md` file. [lib/drawing.ts](src/lib/drawing.ts) reads and writes that format (reimplemented: the plugin is AGPL, so never copy its code). It keeps the header, the hidden-or-not data part, the compression choice and unknown sections verbatim, and regenerates `## Text Elements`, `## Element Links` and `## Embedded Files` from the scene. An unchanged file round-trips byte for byte (unit-tested). It must not import Excalidraw: the store uses it, and it would drag Excalidraw into the startup bundle.
- [Whiteboard.tsx](src/components/Whiteboard.tsx) is `React.lazy`-loaded from `App`, and embeds `import()` Excalidraw. So the ~1 MB Excalidraw chunk (`prod-*`, plus its lazy mermaid/katex/locale chunks) never loads with the new tab; the startup-bundle e2e test guards this. Never import `@excalidraw/excalidraw` statically outside `Whiteboard.tsx`.
  - It saves only when an element version, the background or the grid changes, not on every `onChange` (which fires on pointer moves).
  - Saves read the last `onChange` snapshot, not the imperative API: on unmount Excalidraw clears its scene before the final flush.
  - A change from another tab is merged with Excalidraw's own `reconcileElements` (per element, higher version wins). Deleted elements are kept for a day so deletions propagate.
  - Fields Excalidraw drops on load (the plugin's fork adds `rawText` and others) are carried over by `elementsForSave`.
  - A drawing whose scene can't be parsed is not opened, so it can't be overwritten.
- Images, as the plugin does it:
  - `## Embedded Files` maps a file id to `[[vault path]]`, parsed into `ParsedDrawing.embedded`. An entry is kept while some element uses that id.
  - Files listed there are left out of the JSON's `files`.
  - `Whiteboard` loads them from the vault (`resolveAttachment` → data URL → `addFiles`).
  - A pasted or dropped image is saved with the store's `saveAttachment` (Obsidian's name and attachment folder), then listed. Without a vault it stays as a data URL in the JSON, and the plugin moves such images into the vault itself.
- Embeds:
  - In Live Preview, `![[Board]]`, `![[Board.excalidraw|400]]` and so on render as an SVG (`DrawingEmbedWidget` in [editor-cm/widgets.ts](src/editor-cm/widgets.ts), behind the `drawingEmbeds` facet). The host is [drawingFiles.ts](src/components/drawingFiles.ts): `findDrawing`, and `renderDrawingSvg`, which uses `exportToSvg` with vault images. Clicking the embed opens the drawing.
  - The widget re-renders when the drawing's `updatedAt` changes, but only when decorations rebuild (an edit or selection change in the note).
  - The classic (Tiptap) editor doesn't render drawing embeds.
- `openNoteByTitle` takes Obsidian link targets: `Folder/Note`, `Note.md` and `Board.excalidraw` all match by title, and a missing `*.excalidraw` target creates a drawing.
- Links: an element whose link is `[[Note]]` opens that note (`onLinkOpen` → `openNoteByTitle`, via `wikiLinkTitle`). Other links keep Excalidraw's default.
- Search looks at a drawing's text elements (`drawingSearchText`), not its compressed data.
- Vault: a drawing is `Title.excalidraw.md` (`targetPath`; a drawing Obsidian saved as plain `Title.md` keeps that name). A file is a drawing when named `*.excalidraw.md` or when its frontmatter has `excalidraw-plugin` (`isDrawingFile`); its title drops `.excalidraw` (`titleFromPath`).
  - Edited on both sides, a drawing is merged by `mergeDrawingFiles` instead of `merge3`, so it never becomes a conflict copy. It works per element: the higher version wins, and `NoteSyncState.base` tells an element deleted in Obsidian (Obsidian leaves no tombstone) from one added in Markab.
  - The open `Whiteboard` applies the same base rule before `reconcileElements`, so it doesn't resurrect an element Obsidian deleted.
  - `readConfig()` also reads the plugin's `data.json`. `createDrawing()` without a folder puts the drawing in the plugin's `folder` (default "Excalidraw", created if missing), but only when the vault has the plugin.
- Offline fonts: `wxt.config.ts` copies Excalidraw's fonts into `/fonts/` (except Xiaolai, the 12 MB CJK font), and the `excalidrawOffline` Vite transform points Excalidraw's esm.sh fallback at the extension's own origin. Setting `window.EXCALIDRAW_ASSET_PATH` is not enough: Chrome still tries the CDN source, and each blocked URL logs a CSP error. The build fails loudly if an Excalidraw update moves that string.
- The CSP adds `'wasm-unsafe-eval'` (Excalidraw subsets fonts with WebAssembly on export) and limits `font-src`/`connect-src` to the extension, `data:` and `blob:`.
- e2e: [tests/e2e/whiteboard.spec.ts](tests/e2e/whiteboard.spec.ts). Click tools via `label:has([data-testid="toolbar-…"])`; keyboard shortcuts need the canvas focused first.

### Styling

Tailwind 4 (`@import 'tailwindcss'` in [styles.css](src/styles.css)) plus hand-written ProseMirror rules scoped under `.mk-editor`. CSS variables on the editor root: `--mk-font-size`, `--mk-content-width`.

### Icons

`public/icon/*.png` are generated from `scripts/icon.svg` with `node scripts/make-icons.mjs`.
