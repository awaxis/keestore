import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

/**
 * The production page allows no inline scripts. In development, React Fast Refresh
 * injects an inline preamble and Vite talks to its dev server over a WebSocket.
 */
function contentSecurityPolicy(): Plugin {
  return {
    name: 'keestore-csp',
    transformIndexHtml(html, ctx) {
      const dev = !!ctx.server
      return html
        .replace('%DEV_SCRIPT%', dev ? " 'unsafe-inline'" : '')
        .replace('%DEV_CONNECT%', dev ? ' ws://localhost:* http://localhost:*' : '')
    }
  }
}

export default defineConfig({
  main: {
    build: { externalizeDeps: true }
  },
  preload: {
    build: {
      externalizeDeps: true,
      rollupOptions: { input: { index: resolve('src/preload/index.ts'), panel: resolve('src/preload/panel.ts'), question: resolve('src/preload/question.ts'), engine: resolve('src/preload/engine.ts') } }
    }
  },
  renderer: {
    resolve: {
      alias: { '@shared': resolve('src/shared'), crypto: resolve('src/renderer/src/shims/empty.ts') }
    },
    plugins: [react(), contentSecurityPolicy()],
    build: {
      rollupOptions: { input: { index: resolve('src/renderer/index.html'), panel: resolve('src/renderer/panel.html'), question: resolve('src/renderer/question.html'), engine: resolve('src/renderer/engine.html') } }
    }
  }
})
