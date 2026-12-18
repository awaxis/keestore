import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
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

/**
 * What follows a snapshot's version in the About window: the number of commits since the last release tag, and the
 * commit, e.g. ".11 (423b8e0)". Empty for a release, and without git or its tags (a shallow checkout).
 */
function buildSuffix(): string {
  const version: string = JSON.parse(readFileSync(resolve('package.json'), 'utf8')).version
  if (!version.includes('-')) return ''
  try {
    const described = execFileSync('git', ['describe', '--tags', '--long', '--match', 'v*'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    const m = /-(\d+)-g([0-9a-f]+)$/.exec(described)
    return m ? `.${m[1]} (${m[2]})` : ''
  } catch {
    return ''
  }
}

export default defineConfig({
  main: {
    define: { __KEESTORE_BUILD__: JSON.stringify(buildSuffix()) },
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
