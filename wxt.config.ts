import { readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'wxt'

// Excalidraw loads its fonts from `window.EXCALIDRAW_ASSET_PATH` and then, as a fallback,
// from esm.sh. Ship the fonts inside the extension (at /fonts/…) and point that fallback at
// the extension itself, so the whiteboard makes no network requests. (Setting the global
// alone isn't enough: Chrome still tries every listed source, and each blocked CDN URL
// logs a CSP error.) Xiaolai, the CJK font (~12 MB), is left out: only Chinese, Japanese
// and Korean text needs it, and that text falls back to a system font.
const EXCALIDRAW_FONTS = resolve('node_modules/@excalidraw/excalidraw/dist/prod/fonts')
const SKIPPED_FONTS = new Set(['Xiaolai'])

const excalidrawOffline = {
  name: 'markab:excalidraw-offline',
  transform(code: string, id: string) {
    if (!id.includes('@excalidraw/excalidraw/dist/') || !code.includes('"ASSETS_FALLBACK_URL",')) return
    const next = code.replace(/"ASSETS_FALLBACK_URL",`https:\/\/esm\.sh\/[\s\S]{0,200}?\/dist\/prod\/`/, '"ASSETS_FALLBACK_URL",window.location.origin+"/"')
    if (next === code) throw new Error('markab: Excalidraw font fallback not found; update excalidrawOffline in wxt.config.ts')
    return next
  },
}

function excalidrawFontFiles() {
  return readdirSync(EXCALIDRAW_FONTS, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !SKIPPED_FONTS.has(relative(EXCALIDRAW_FONTS, e.parentPath).split('/')[0]!))
    .map((e) => {
      const absoluteSrc = join(e.parentPath, e.name)
      return { absoluteSrc, relativeDest: join('fonts', relative(EXCALIDRAW_FONTS, absoluteSrc)) }
    })
}

// https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss(), excalidrawOffline],
    // Everything ships inside the extension and loads from disk, so big chunks are fine:
    // there is no network cost to split for. The whiteboard is still its own lazy chunk,
    // so the new tab doesn't pay for it until a drawing is opened.
    build: { chunkSizeWarningLimit: 4000 },
  }),
  hooks: {
    'build:publicAssets': (_wxt, files) => {
      files.push(...excalidrawFontFiles())
    },
  },
  manifest: {
    name: 'Markab',
    description: 'A fast Markdown notebook that lives in your new tab, with optional Obsidian vault sync.',
    // `unlimitedStorage` lifts the 10 MB chrome.storage.local cap, so pasted images
    // and long notes can never make a save fail silently.
    permissions: ['storage', 'unlimitedStorage'],
    action: { default_title: 'Open Markab' },
    content_security_policy: {
      // 'wasm-unsafe-eval': Excalidraw subsets fonts with WebAssembly when exporting.
      // font-src/connect-src: only the extension itself, blob: and data: (pasted images),
      // so nothing can reach a CDN.
      extension_pages:
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; font-src 'self' data: blob:; connect-src 'self' data: blob:",
    },
  },
})
