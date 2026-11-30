# KeeStore product specifications

Reference version: **1.3.0** (tag `v1.3.0`).

This document and its parts describe what KeeStore does in enough detail to rebuild it without the source code. The [README](../README.md) presents the product; the specifications define it. They are updated once per release, from the change requests and bug reports finished since the last one.

- **Must** marks a requirement. Plain present tense describes behavior that is equally part of the specification.
- Text in quotation marks or in **bold** in the interface sections is the exact English interface text. Other languages: see 9.4.
- Section numbers are the same in every part.

## Parts

| Part | Sections |
|---|---|
| This document | Product and principles (1), Technology and architecture (2), Security requirements (3), Limits (21), Out of scope (22) |
| [Data and files](specifications/data.md) | Settings and stored state (5), Database format and operations (6), Saving, watching and merging (8) |
| [Interface](specifications/interface.md) | Application lifecycle (4), Databases, tabs and locking (7), Main window layout (9), Sidebar (10), Entry list (11), Inspector and editing (12), Item operations and context menus (13), Search (14), Password generator (15), Dialogs (16), Menus and keyboard (17), Visual design (19), Appendix A: standard icons, Appendix C: messages |
| [Browser integration](specifications/browser.md) | Browser integration (18) |
| [Build, tests and internal API](specifications/build.md) | Build, packaging and tests (20), Appendix B: window API and IPC channels |

## 1. Product and principles

KeeStore is a desktop password manager for macOS, Windows and Linux. It opens and saves KeePass `.kdbx` files and has no file format, account or server of its own.

Principles, in order of priority:

1. **Never lose data.** Writes are atomic, changes made elsewhere are merged before saving, edits keep the previous version, and unsaved work is never dropped silently.
2. **Secrets stay local.** The app makes no network request. Secrets never reach the settings file.
3. **Compatible.** A database used in KeeStore still works in KeePass, KeePassXC, MacPass, KeeWeb and mobile apps.
4. **Simple three-pane interface**: groups, entries, inspector. One click on a group shows its entries *and* its details. Details are read-only until the user chooses **Edit**.
5. **Native conventions** on each operating system: menus, shortcuts, theme, native context menus and file dialogs.

Licensing constraints: KeeStore is MIT. The MacPass layout is an inspiration and the KeePassXC-Browser protocol is implemented for compatibility, but the project must contain no MacPass or KeePassXC code or assets. Standard icons come from Font Awesome Free (icons CC BY 4.0, code MIT) and are credited in the README.

The interface is in English and French (9.4).

## 2. Technology and architecture

| Role | Component | Version in 1.3.0 |
|---|---|---|
| Shell | Electron | 45.5.0 |
| Build | electron-vite / Vite / electron-builder | 6.0.0 / 8.4.0 / 26.18.0 |
| Language | TypeScript, strict mode, target ES2023 | 7.0.2 |
| Interface | React | 19.3.1 |
| State | zustand | 5.1.0 |
| KDBX | kdbxweb | 2.1.1 |
| Argon2 | hash-wasm (WebAssembly) | 4.13.0 |
| Browser cryptography | tweetnacl | 1.0.3 |
| Icons | Font Awesome Free, solid and brands, SVG data only | 7.3.1 |
| Tests | Vitest; playwright-core for end-to-end scripts | 5.1.2 / 1.65.1 |

Node.js 22 or later is required to build. All packages are development dependencies with exact versions. Code style: single quotes, no semicolons, no trailing commas, lines of about 160 characters.

```
src/main/index.ts          windows, menus, dialogs, file access, clipboard, settings, auto-lock
src/main/browser/host.ts       native messaging relay (no window)
src/main/browser/transport.ts  socket location and message framing
src/main/browser/server.ts     encrypted protocol server
src/main/browser/install.ts    registration with the browsers
src/preload/               the API exposed to the window
src/shared/api.ts          types, default settings and sanitizers used by both sides
src/shared/i18n/           the interface's texts, one file per language, used by both sides
src/renderer/src/kdbx/     database layer, no interface code: database, totp, urls, notes, search, browser, browserAccess, customData, itemData, diskDiff
src/renderer/src/store.ts  application state and every user action
src/renderer/src/selection.ts  rules of the multiple selection
src/renderer/src/browserBridge.ts  answers the browser extension
src/renderer/src/components, views
tests/
```

**Division of work.** The *main process* reads and writes files, shows native dialogs and menus, owns the settings and clipboard, and runs the browser socket. The *renderer* (the window) decrypts, edits and encrypts databases. The *preload* script exposes one object, `window.keestore` (appendix B). A third mode of the same program, the *relay*, is started by browsers and opens no window.

kdbxweb has no Argon2: the app plugs in hash-wasm's `argon2id` and `argon2d`. Only Argon2 version 0x13 is accepted. The Node `crypto` import of kdbxweb is aliased to an empty module, since the window has Web Crypto.

kdbxweb databases are mutated in place. The store keeps a `rev` counter that is increased after every mutation so that components render again.

## 3. Security requirements

### 3.1 Window

- `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, `spellcheck: false`. Developer tools only in development.
- Content Security Policy:

  ```
  default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'
  ```

  Development builds add `'unsafe-inline'` to scripts and `ws://localhost:* http://localhost:*` to connections. Production must not.
- Navigation is always prevented. New windows are always denied; an `http(s)` URL is opened in the default browser instead.
- Every web permission request is denied.

### 3.2 File access

The window may read or write a database only if its path is in the main process's allow-list. A path joins the list when the user picks it in an open or save dialog, opens it from the operating system or command line, or when it is in the recent files. Any other path fails with "Access to this file was not granted."

The window never names a key file to read. It names a database, and main reads the key file remembered for it. Only a key file chosen in a dialog during this session (or already remembered for that database) may be remembered.

Everything the window sends (settings, context menus, browser replies, watch lists) is validated in the main process and unknown fields are dropped.

### 3.3 Secrets

- Passwords and protected fields are kept as kdbxweb `ProtectedValue`s.
- Settings contain no password, key file content or database content. They do contain recent paths, key file paths and recent search queries in plain text.
- Entries copied inside KeeStore never touch the system clipboard.
- Copied secrets are cleared from the system clipboard after a delay (default 30 s), **only if the clipboard still holds that secret**. A pending secret is also cleared on quit, whatever the delay setting.
- Locking drops the decrypted database. JavaScript memory cannot be wiped, so traces may remain until garbage collection. This limit is documented to users.

### 3.4 Packaged program

Electron fuses: `runAsNode` off, Node options variable off, Node inspect arguments off, cookie encryption on, embedded ASAR integrity validation on, load app only from ASAR on.

## 21. Limits

To check on each system: whether ⌘Backspace (macOS) and Delete (Windows, Linux), used as menu shortcuts for Delete, interfere with editing text.

- A connection or pinned search removed elsewhere is recognized only by comparison with the file last read or written. If another app rewrites the file from an old copy, it comes back.
- A database file put back to an older version is noticed at the next check, within 2 seconds: closing or locking before that does not ask. A browser connection missing from the older file counts as removed there.
- Auto-lock and the browser's lock request cannot ask about changes the file lacks: they save them.
- A permission in the database, removed on one side, comes back after a merge if the other side has it.
- Saving replaces the file by renaming: a symbolic link is replaced by a file, and permissions are those of a new file. Database writes are not explicitly flushed to disk.
- Custom icons used by no entry or group are removed by a merge.
- Browsers installed as Snap or Flatpak cannot start the relay.
- `{REF:…}` field references are not resolved.
- Detailed errors from the system or kdbxweb stay in English. Buttons of system dialogs, date pickers and items macOS adds to menus may follow the system language. A message already shown keeps its language.
- The macOS View menu offers no Fn F for full screen.
- Custom data of entries and groups lost in a merge by a version before 1.3.0 cannot be recovered.

## 22. Out of scope

Not included. The first three are on the roadmap:

- autotype (limited under Wayland);
- passkeys in the browser;
- signed and notarized releases, automatic updates;
- KDB (KeePass 1) files, plugins, synchronization services, hardware keys, biometric unlock, sharing, importing other formats, Apple Silicon and universal macOS builds, languages other than English and French.
