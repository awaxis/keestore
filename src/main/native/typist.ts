import { app, systemPreferences, type BrowserWindow } from 'electron'
import type { Typist } from '../autotype'
import * as mac from './typing'
import * as windows from './typingWindows'
import { onWayland, X11Typing } from './typingX11'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function macTypist(leave: () => void): Typist {
  mac.prepareTyping()
  return {
    refusal: () => (systemPreferences.isTrustedAccessibilityClient(false) ? null : 'untrusted'),
    leave,
    front: () => {
      const pid = mac.frontProcess()
      return pid === process.pid ? null : pid
    },
    modifiersHeld: mac.modifiersHeld,
    text: mac.typeCharacter,
    key: mac.typeKey,
    wait
  }
}

/** How KeeStore gets out of the way, and its windows. By default the main window minimizes. */
export interface Leaving {
  leave(): void
  /** The window typed from, and the others: none of them is typed into. */
  windows: BrowserWindow[]
}

function windowsTypist(leaving: Leaving): Typist {
  windows.prepareTyping()
  return {
    leave: leaving.leave,
    front: windows.frontWindow,
    modifiersHeld: windows.modifiersHeld,
    disturbed: true,
    begin: async (target) => (windows.refusesInput(target) ? 'blocked' : null),
    text: windows.typeCharacter,
    key: windows.typeKey,
    wait
  }
}

function x11Typist(window: BrowserWindow, leaving: Leaving): Typist {
  const x = new X11Typing(() => leaving.windows.filter((w) => !w.isDestroyed()).map((w) => w.getNativeWindowHandle().readUInt32LE()))
  return {
    leave: leaving.leave,
    front: () => (window.isFocused() ? null : x.front()),
    modifiersHeld: () => x.modifiersHeld(),
    disturbed: true,
    begin: async (_target, steps) => ((await x.begin(steps, wait)) ? null : 'characters'),
    end: () => x.end(wait),
    close: () => x.close(),
    text: (c) => x.text(c),
    key: (k) => x.key(k),
    wait
  }
}

const wayland: Typist = {
  refusal: () => 'wayland',
  leave: () => undefined,
  front: () => null,
  modifiersHeld: () => false,
  text: () => undefined,
  key: () => undefined,
  wait
}

/**
 * What types on this system, for one run, from `window`. On macOS KeeStore hides, unless `leaving`
 * says otherwise: the search panel does not make KeeStore the active application, so it only has to go.
 */
export function typist(window: BrowserWindow, leaving?: Leaving): Typist {
  if (process.platform === 'darwin') return macTypist(leaving?.leave ?? (() => app.hide()))
  const way = leaving ?? { leave: () => window.minimize(), windows: [window] }
  if (process.platform === 'win32') return windowsTypist(way)
  return onWayland() ? wayland : x11Typist(window, way)
}
