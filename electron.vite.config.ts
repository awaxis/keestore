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
    build: { externalizeDeps: true }
  },
  renderer: {
    resolve: {
      alias: { '@shared': resolve('src/shared'), crypto: resolve('src/renderer/src/shims/empty.ts') }
    },
    plugins: [react(), contentSecurityPolicy()]
  }
})
