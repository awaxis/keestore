import { app, systemPreferences, type BrowserWindow } from 'electron'
import type { Typist } from '../autotype'
import * as mac from './typing'
import * as windows from './typingWindows'
import { onWayland, X11Typing } from './typingX11'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function macTypist(): Typist {
  mac.prepareTyping()
  return {
    refusal: () => (systemPreferences.isTrustedAccessibilityClient(false) ? null : 'untrusted'),
    leave: () => app.hide(),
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

function windowsTypist(window: BrowserWindow): Typist {
  windows.prepareTyping()
  return {
    leave: () => window.minimize(),
    front: windows.frontWindow,
    modifiersHeld: windows.modifiersHeld,
    disturbed: true,
    begin: async (target) => (windows.refusesInput(target) ? 'blocked' : null),
    text: windows.typeCharacter,
    key: windows.typeKey,
    wait
  }
}

function x11Typist(window: BrowserWindow): Typist {
  const x = new X11Typing(() => window.getNativeWindowHandle().readUInt32LE())
  return {
    leave: () => window.minimize(),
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

/** What types on this system, for one run. */
export function typist(window: BrowserWindow): Typist {
  if (process.platform === 'darwin') return macTypist()
  if (process.platform === 'win32') return windowsTypist(window)
  return onWayland() ? wayland : x11Typist(window)
}
