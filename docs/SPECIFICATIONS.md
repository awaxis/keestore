# KeeStore product specifications

Reference version: **1.16.0** (tag `v1.16.0`).

This document and its parts describe what KeeStore does in enough detail to rebuild it without the source code. The [README](../README.md) presents the product; the specifications define it. They are updated once per release, from the change requests and bug reports finished since the last one.

- **Must** marks a requirement. Plain present tense describes behavior that is equally part of the specification.
- Text in quotation marks or in **bold** in the interface sections is the exact English interface text. Other languages: see 9.4.
- Section numbers are the same in every part.

## Parts

| Part | Sections |
|---|---|
| This document | Product and principles (1), Technology and architecture (2), Security requirements (3), Limits (21), Out of scope (22) |
| [Data and files](specifications/data.md) | Settings and stored state (5), Database format and operations (6), Saving, watching and merging (8) |
| [Interface](specifications/interface.md) | Application lifecycle (4), Databases, tabs and locking (7), Main window layout (9), Sidebar (10), Entry list (11), Inspector and editing (12), Item operations and context menus (13), Search (14), Password generator (15), Dialogs (16), Menus and keyboard (17), Visual design (19), Sharing (23), Appendix A: standard icons, Appendix C: messages |
| [Browser integration](specifications/browser.md) | Browser integration (18) |
| [Build, tests and internal API](specifications/build.md) | Build, packaging and tests (20), Appendix B: window API and IPC channels |

## 1. Product and principles

KeeStore is a desktop password manager for macOS, Windows and Linux. It opens and saves KeePass `.kdbx` files and has no file format of its own. Its only service, share.keestore.app, is used for sharing (23), with an account the user creates only to share.

Principles, in order of priority:

1. **Never lose data.** Writes are atomic, changes made elsewhere are merged before saving, edits keep the previous version, and unsaved work is never dropped silently.
2. **Secrets stay local.** The app makes no network request, except to the site of an entry when the user clicks **Load from URL** (3.5), the update check, which asks GitHub for the latest version only when the user allowed it or asked (3.9), and sharing, only when the user signs in, shares, or opens a shared link (3.10). Secrets never reach the settings file, and the share service never gets a share's key.
3. **Compatible.** A database used in KeeStore still works in KeePass, KeePassXC, MacPass, KeeWeb and mobile apps.
4. **Simple three-pane interface**: groups, entries, inspector. One click on a group shows its entries *and* its details. Details are read-only until the user chooses **Edit**.
5. **Native conventions** on each operating system: menus, shortcuts, theme, native context menus and file dialogs.

Licensing constraints: KeeStore is MIT. The MacPass layout is an inspiration and the KeePassXC-Browser protocol is implemented for compatibility, but the project must contain no MacPass or KeePassXC code or assets. Standard icons come from Font Awesome Free (icons CC BY 4.0, code MIT) and are credited in the README.

The interface is in English and French (9.4).

## 2. Technology and architecture

| Role | Component | Version in 1.16.0 |
|---|---|---|
| Shell | Electron | 45.5.0 |
| Build | electron-vite / Vite / electron-builder | 6.0.0 / 8.4.0 / 26.18.0 |
| Language | TypeScript, strict mode, target ES2023 | 7.0.2 |
| Interface | React | 19.3.1 |
| State | zustand | 5.1.0 |
| KDBX | kdbxweb | 2.1.1 |
| Argon2 | hash-wasm (WebAssembly) | 4.13.0 |
| Browser cryptography | tweetnacl | 1.0.3 |
| Public Suffix List, for passkeys (18.10) | tldts | 7.5.4 |
| System calls | koffi, prebuilt library only (3.6) | 3.3.8 |
| SSH key passphrases | bcrypt-pbkdf | 1.0.2 |
| QR codes: reading (12.6) / making (23) | jsQR / uqr | 1.4.0 / 0.1.3 |
| Icons | Font Awesome Free, solid and brands, SVG data only | 7.3.1 |
| Tests | Vitest; playwright-core for end-to-end scripts | 5.1.2 / 1.65.1 |

Node.js 22 or later is required to build. All packages are development dependencies with exact versions. Code style: single quotes, no semicolons, no trailing commas, lines of about 160 characters.

```
src/main/index.ts          windows, menus, dialogs, file access, clipboard, settings, auto-lock; startup.ts: launch at login
src/main/engine.ts         starts the vault engine and gives each window its port; vaultSecrets.ts: requests only the main process may make (copies, auto-type, SSH keys, Touch ID, key files, imports, exports); zipAes.ts: encrypted ZIP files
src/main/storage.ts        storage providers: reading, versioned writing and watching databases (the file provider)
src/main/browser/host.ts       native messaging relay (no window); relayLaunch.ts: hands launches over to KeeStore (macOS)
src/main/browser/transport.ts  socket location and message framing
src/main/browser/server.ts     encrypted protocol server
src/main/browser/install.ts    registration with the browsers
src/main/autotype.ts       runs an auto-type; quickUnlock.ts: Touch ID; siteIcon.ts, siteIconNet.ts: icon from the URL; updateCheck.ts, updateNet.ts: the update check; openedFiles.ts: attachments opened elsewhere
src/main/panel.ts          the search panel's window, global shortcut and relay to the main window
src/main/questionWindow.ts the browser questions' window (18.9); noticeWindow.ts: KeeStore's notifications; browser/questions.ts: the questions' queue
src/main/share.ts          sharing (23): creating, opening and revoking shares; shareNet.ts: the share service's API; account.ts, accountNet.ts: the account; deviceKey.ts: the device keys; pow.ts: the proof of work before a sign-in code
src/main/native/           calls to the system through koffi: typing, pasteboard, Touch ID, the title of the window in front
src/main/ssh/              SSH keys (OpenSSH and PEM) and the client of the SSH agents
src/preload/               the API exposed to the window (index.ts), to the search panel (panel.ts), to the question window (question.ts) and to the vault engine (engine.ts)
src/shared/api.ts          types, default settings and sanitizers used by both sides; engine.ts: the vault engine's requests and views; panel.ts: the search panel's; attachments.ts: what is shown and opened; updates.ts: versions, GitHub's answer and release notes; share.ts: share links, keys, choices and the service's answers; shareWrap.ts: share keys encrypted to accounts; account.ts: the account's state; powCore.ts: the proof of work; toolbar.ts: the toolbar's items
src/shared/i18n/           the interface's texts, one file per language, used by both sides
src/renderer/src/engine/   the vault engine's page (engine.html, main.ts): vault.ts holds the unlocked databases and answers requests; check.ts checks them; views.ts builds what windows are sent; browser.ts answers the browser extension and the search panel; imports.ts adds imported items
src/renderer/src/kdbx/     database layer, no interface code: database, totp, urls, notes, search, templates, treeState, autotype, ssh, browser, browserAccess, passkey, customData, generatorPresets, itemData, diskDiff, panel, groupPath, tags, fieldNames, windowMatch (with regexRunner and regexWorker); csvImport, importApps, importCrypto, importEntry, importKeePass, zip: imports (16); exportFile: exports (16); passkeyFile: .passkey files; share, shareExclude: share databases and what they leave out (23)
src/renderer/src/store.ts  the window's state and every user action; vaultLink.ts: the window's port to the vault engine
src/renderer/src/saveFlow.ts  writing without overwriting a newer copy; undo.ts: undo and redo steps; recentPasswords.ts: passwords not saved yet; fileDrop.ts: files dropped on entries
src/renderer/src/selection.ts  rules of the multiple selection; unsaved.ts: the unsaved changes stripe, auto-save and the Save button's state; sidebarSplit.ts: the sidebar's two panes; dropPlace.ts: where a drag over a group row drops
src/renderer/src/panel/    the search panel's page (panel.html); zones.ts: its keyboard zones
src/renderer/src/question/ the question window's page and the notifications' page (question.html)
src/renderer/src/components, views   (components/standardIcons.ts: the standard icons; CustomFieldEdit.tsx: custom fields being edited; TotpFields.tsx: one-time codes and their settings)
tests/
```

**Division of work.** The *main process* reads and writes files, shows native dialogs and menus, owns the settings and clipboard, and runs the browser socket. The *vault engine* (2.1) decrypts, edits, searches and encrypts the databases. The *windows* show them: they hold no database, only what they show. The *preload* script exposes one object, `window.keestore` (appendix B). A third mode of the same program, the *relay*, is started by browsers and opens no window. The *search panel* (14.6) is another window with its own preload, `window.keestorePanel`; it holds no database and asks the main process, which asks the engine. The *question window* (18.9) and the notifications have their own page and preload, `window.keestoreQuestion`: they get only what a question or a notification shows.

### 2.1 Vault engine

The unlocked databases live in one place, the vault engine, not in the windows, which are the most exposed part of the app (they render notes, links, previews, site icons and pasted images).

- **A hidden page under Chromium's sandbox** (`sandbox`, context isolation, no Node, no WebGL), never shown, started with the first window. Its own session refuses every request that is not one of its own files, every permission, navigation, new windows and web views. It is not an Electron utility process: those run without Chromium's sandbox. It is not the main process either: Argon2, saving and regular expressions would freeze every window. Its regular expressions run in a worker of its own (3.7).
- **Ports:** the main process gives each window its own `MessagePort` to the engine, and keeps one for itself. Requests and replies go straight between a window and the engine. Each request is checked on arrival: known action, shape, sizes (`engine/check.ts`). The engine never runs code sent to it.
- **Windows:** the engine knows each window by a name the main process gives it, and answers a window only about the databases of its own tabs (7.1). Moving a tab to another window hands its database to that window.
- **Main-only requests:** copies to the clipboard, auto-type steps, SSH keys, Touch ID master keys, key files, reading imports and writing exports go between the engine and the main process only. The engine refuses them to windows.
- **Files** stay with the main process: the engine asks for encrypted bytes and gives encrypted bytes back (6.1, 8.1).
- **Lifetime:** a window that reloads or closes locks its databases in the engine. If the engine stops (a crash), every database is locked, and each window is told and gets a new port; nothing is written half.

kdbxweb has no Argon2: the engine plugs in hash-wasm's `argon2id` and `argon2d`. Only Argon2 version 0x13 is accepted. The Node `crypto` import of kdbxweb is aliased to an empty module, since the engine has Web Crypto.

The window's store holds views (lists, the inspector's item, counts, menus) and is updated by the engine's answers and change events.

## 3. Security requirements

### 3.1 Window

- `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, `spellcheck: false`. Developer tools only in development. The same for the vault engine's page (2.1), with its own session.
- Content Security Policy:

  ```
  default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob:; media-src blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'
  ```

  Development builds add `'unsafe-inline'` to scripts and `ws://localhost:* http://localhost:*` to connections. Production must not.
- Navigation is always prevented. New windows are always denied; an `http(s)` URL is opened in the default browser instead.
- Every web permission request is denied.

### 3.2 File access

The window may read or write a database only if its path is in the main process's allow-list. A path joins the list when the user picks it in an open or save dialog, opens it from the operating system or command line, or when it is in the recent files. Any other path fails with "Access to this file was not granted."

The window never reads a key file. It names one (chosen in a dialog during this session, created, or remembered for that database), and the main process reads it and adds its bytes to the request it sends the engine: unlock, new database, master key change, export, KeePass imports (16). Only a key file chosen in a dialog during this session (or already remembered for that database) may be remembered.

Everything the window sends (settings, context menus, browser replies, watch lists) is validated in the main process and unknown fields are dropped.

### 3.3 Secrets

- Passwords and protected fields are kept as kdbxweb `ProtectedValue`s, in the vault engine (2.1).
- **What a window receives:** titles, user names, URLs, groups, tags, icons, dates, counts, notes, and which fields exist. Passwords and protected fields come as hidden marks. A value comes to a window only when the user shows it (eye button, preview), edits the entry (the draft holds it until **Done** or **Cancel**), or generates a password. One-time codes: the current code and its end, never the secret. Attachments: their bytes only when previewed, opened or saved. The master key, the SSH key and its passphrase are never sent to a window.
- **Copies and auto-type** go from the engine to the main process, never through a window.
- Settings contain no password, key file content or database content. They do contain recent paths, key file paths and recent search queries in plain text.
- Entries copied inside KeeStore never touch the system clipboard.
- Copied secrets are cleared from the system clipboard after a delay (default 30 s), **only if the clipboard still holds that secret**. With "Clear the clipboard on quit" (default), a pending secret is also cleared on quit, whatever the delay. Time spent asleep counts: on waking, the secret is cleared at once if the delay has passed.
- Locking drops the decrypted database from the engine. JavaScript memory cannot be wiped, so traces may remain until garbage collection. This limit is documented to users.
- On macOS, copied secrets are marked `org.nspasteboard.ConcealedType`, for clipboard managers. With "Keep copied passwords on this Mac" (default), they are also limited to this Mac, away from Universal Clipboard; if that fails, nothing is copied. With it off, a failure falls back to an ordinary copy. Selected text that includes a secret shown on screen is copied as a secret.
- **Touch ID** (macOS, off by default): a Secure Enclave key of the session, usable only with a currently enrolled fingerprint, encrypts the hashes of the password and key file. The result stays in the memory of the main process and is never written to disk. See 7.5.
- **Passkeys:** private keys are decrypted, made and used only in the vault engine, with Web Crypto. The main process and the relay carry only the encrypted messages (18.10).
- **SSH keys** are decrypted in memory and never written to disk. The window can only ask to add, remove and list keys, and cannot choose the socket.
- **Imports and exports** (16): the file read for an import goes from the main process to the engine, which parses it; the window sees counts and names only. An export in clear is made by the engine for the main process only, which encrypts it if asked and writes it (mode 600); the window learns its path only. A clear export asks for the master key, or Touch ID, again.

### 3.4 Packaged program

Electron fuses: `runAsNode` off, Node options variable off, Node inspect arguments off, cookie encryption on, embedded ASAR integrity validation on, load app only from ASAR on.

### 3.5 Icon from the URL

A network request made by the main process when the user clicks **Load from URL**; the only others are the update check (3.9) and sharing (3.10). The window gives a URL and receives an image; its Content Security Policy does not change.

- Only the origin of the URL is requested, without its path, query, user name or password, and never an icon service. A separate in-memory session: no cookies, credentials, cache or referrer, and a neutral user agent. Certificate errors are refused.
- Looked for: the icons declared by the home page, the Apple touch icon, then `/favicon.ico`. The best is the smallest of at least 64 px, otherwise the largest.
- Limits: http and https, 5 redirects, 10 seconds in all, 1 MB for the page, 2 MB per image. A public site must not lead to an address of the local network. The page is only searched for its icon links: it is never rendered and its scripts never run.

### 3.6 Native library

Calls to the system go through koffi's prebuilt library, without its JavaScript or install script. It is packaged as `native/koffi.node`, outside the ASAR and not signed again. Its SHA-256 must be checked before loading, and packaging must fail if it is missing or different. The hashes of the six systems are in `src/main/native/koffi-sha256.json`: changing the version means changing them.

### 3.7 Auto-type

Secrets are never passed on a command line or through the clipboard. The sequence is worked out in the vault engine before anything is typed, and the main process validates the steps. The application in front must be checked before every character and key, and during delays; typing stops if it changes. Nothing is typed while the screen is locked, into KeeStore (the main window or the search panel), or, on Windows, into an administrator's application. From the search panel, the main process asks for the steps itself, and types only while the panel is visible and in front: the panel's page cannot ask for steps or start typing an entry it did not choose from its results. See 12.3 and 14.6.

**Window titles** (12.3, 14.6): the title of the window in front is read only when the search panel comes up, and only where the system allows it without asking: on macOS, only if KeeStore already has the Accessibility permission, which is never requested for this. It stays in the memory of the main process until the panel comes up again, and is given to the vault engine only, to find the entries for it. It is never written to disk, logged or sent to the panel. The regular expressions of window associations run in a worker, at most 500 characters each and stopped after 100 ms.

### 3.8 Attachments opened elsewhere

Opening an attachment in another application (12.1) writes it to a temporary file: in a folder of the system's temporary folder named after a hash of the user data folder, one subfolder per file, readable only by the user (folders 700, files 600), with a name made safe for every system. The files of a database are deleted when it is locked or closed, all of them when KeeStore quits, and what a crash left at the next start. Programs and scripts (by their extension, also after trailing dots or spaces and with a stream name) are never written or opened, on any system. By default KeeStore asks first. The built-in preview writes nothing: the content stays in memory, text is shown as plain text, and media are played from `blob:` addresses.

### 3.9 Update check

A network request besides 3.5 and 3.10. Made by the main process, never by the window, whose Content Security Policy does not change.

- When: 30 seconds after launch, then at most once a day while KeeStore runs, only if **Check for updates once a day** is on (off until the user answers the question of the update stripe, 9.6); and at once when the user chooses **Check for Updates…**, whatever the setting. A clock moved back counts as a day passed.
- What: one `GET https://api.github.com/repos/awaxis/keestore/releases/latest`, which lists published releases only. Nothing about the databases or settings is sent. A separate in-memory session: no cookies, credentials, cache or referrer; User-Agent `KeeStore`; https only, certificate errors refused, redirects refused, 10 seconds, 1 MB.
- The answer must be JSON with a tag `vX.Y.Z` (a pre-release suffix is ignored when comparing) and a release page starting with `https://github.com/awaxis/keestore/releases/`. Anything else is a failure: silent for the automatic check, shown for the menu command.
- KeeStore downloads and installs nothing. **Download…** opens the release page in the browser, and only an address with that prefix. The release notes are shown as text (headings, list items, bold, code); links, images and HTML stay as the text they were written with.

### 3.10 Sharing

Requests to the share service (23), `https://share.keestore.app`, made by the main process only, and only when the user signs in, creates, opens or revokes a share, opens Settings → Account, or unlocks a database that has shares (their state, once per session). The window's Content Security Policy does not change.

- **A share is a small KDBX 4 database** (23.1) built by the vault engine, encrypted with a random **160-bit key** given to KeePass as a key file. Without a share password the KDF is light (Argon2, 1 MiB, 1 iteration): the key can't be guessed. With one, the password joins the composite key and Argon2id runs at the usual strength.
- **The key never reaches the service.** In a link it follows `#`, which browsers don't send; sent separately (the default) it is not in the link at all. The upload carries a **key check**, HKDF-SHA256 of the key (info "KeeStore share key check v1"), 128 bits: the service keeps its SHA-256 and refuses an open with a wrong check before counting a view or sending the file. It says nothing about the key.
- **Owner token:** each share's upload returns a token kept in the source database (5.3, `KeeStore.Shares`), encrypted with it. It revokes the share, revokes one recipient, and opens the share without using a view, from any computer that opens the database.
- **Account and device keys:** signing in takes an email code (6 digits, 10 minutes), asked after a proof of work (SHA-256 with leading zero bits, at most 28, solved in a worker thread). Each computer then makes an **Ed25519** signing key and an **X25519** encryption key. Their private parts never leave it: encrypted by the system's secret store (Electron safeStorage: Keychain, DPAPI, libsecret) in `device-keys.json` (5.1), one record per service, never exported; the service keeps the public parts. Signed requests cover the method, the path, the time and a SHA-256 of the body; the service refuses a time more than 5 minutes off and a signature already seen. Signing out deletes the record. Where the secret store is weak (Linux without a keyring), signing in asks first.
- **Recipients:** the share's key is encrypted to each public key the service returns for a recipient's address (X25519, HKDF-SHA256, AES-256-GCM). The service returns 8 keys for every address, stand-ins made from the address and a server secret for unknown ones, so the answer doesn't tell whether an account exists. The service emails each recipient their link without the key.
- **Opening** a share decrypts it in the vault engine and shows it as a read-only tab (23.4). The window receives its views as for any database (3.3).
- Answers are JSON of 64 KB at most, except a share's bytes (25 MB at most); 30 seconds per request; https only.

## 21. Limits

To check on each system: whether ⌘Backspace (macOS) and Delete (Windows, Linux), used as menu shortcuts for Delete, interfere with editing text.

- A connection or pinned search removed elsewhere is recognized only by comparison with the file last read or written. If another app rewrites the file from an old copy, it comes back.
- A database file put back to an older version is noticed at the next check, within 2 seconds: closing or locking before that does not ask. A browser connection missing from the older file counts as removed there.
- Auto-lock and the browser's lock request cannot ask about changes the file lacks: they save them.
- A permission in the database, removed on one side, comes back after a merge if the other side has it.
- Saving replaces the file by renaming: a symbolic link is replaced by a file, and permissions are those of a new file. Database writes are not explicitly flushed to disk.
- Custom icons used by no entry or group are removed by a merge.
- Browsers installed as Snap or Flatpak cannot start the relay.
- `{REF:…}` field references are not resolved, and are exported as they are.
- Detailed errors from the system or kdbxweb stay in English. Buttons of system dialogs, date pickers and items macOS adds to menus may follow the system language. A message already shown keeps its language.
- The macOS View menu offers no Fn F for full screen.
- Custom data of entries and groups lost in a merge by a version before 1.3.0 cannot be recovered.
- Auto-type: a move to another field of the same window is not noticed. Under Wayland nothing is typed. Under X11, other programs of the session can read the keys, a screen locked while typing may not be noticed, and characters that the layout lacks may be lost. It has not been checked on a real Linux computer. A remote desktop may not accept the characters.
- SSH agent: on Windows, Pageant before 0.75 is not supported, nor PuTTY `.ppk` keys; the Windows agents have been checked by hand only. If KeeStore crashes, the keys stay in the agent until it restarts, their lifetime ends, or they are removed by hand.
- Touch ID works within a session only: after a restart, it needs signed releases.
- The macOS permission to type may have to be given again after an update, as KeeStore is not signed.
- The countdown of the clipboard notices a copy made in another application only when KeeStore's window becomes active.
- Copies are not marked for clipboard managers or histories on Windows and Linux.
- The state of the group tree is shared by every computer that uses the file and is not merged: the last one to save wins. A change of state alone is lost when the database is closed.
- On Windows, the browser relay is a PowerShell script: a computer whose policies forbid unsigned scripts (execution policy set by group policy, AppLocker, WDAC) can block it, without a message. Removing the registration leaves the script in place.
- The entry templates and the state of the group tree have not been checked in MacPass, in KeePass with the KPEntryTemplates plugin, or on Windows and Linux.
- Passkeys: the extension's own Passkeys setting must be on. The signature counter is always 0 and the attestation is "none", as in KeePassXC: a site that requires attestation or accepts only listed authenticators refuses them. Confirming a passkey with Touch ID is not available.
- Attachments opened elsewhere: while open there, they are on disk in plain form, and the other application may keep copies (recent files, autosave). A file still in use on Windows is deleted at quit or at the next start.
- Window associations: the title is not read under Wayland, nor on macOS without the Accessibility permission. They have not been checked on Windows and Linux. The obfuscation option of KDBX is kept but not used.
- Entry colors are shown in the entry list only, not in the search panel or the browser extension. The Actions menu opens downward from its button even with the toolbar at the bottom; the system keeps it inside the window.
- Read only: a file is read only when it or its folder cannot be written; a change of permissions is noticed at the next opening. The browser extension can still add or update a login in a read-only database: it stays in memory, and saving it is refused.
- Undo and redo last for the session of an unlocked tab only. Undoing an edit adds versions to the history.
- Passwords not saved yet are lost if KeeStore quits or every database locks before the browser saves the login.
- Search panel: it needs KeeStore running with a window. Most Wayland desktops give no global shortcut to applications: a desktop shortcut that runs `keestore --search-panel` is needed. It has not been checked on Linux, on full-screen Spaces of macOS, or with several screens.

- Several windows: dragging tabs between windows and several screens have been checked on macOS only. On Windows and Linux, the title bar KeeStore draws (9) has not been checked; some Linux window managers draw their own bar above it.
- Launch at login: only an installed KeeStore registers itself. Not checked on Linux.
- Imports: Twofish `.kdb` files, Proton Pass exports encrypted with PGP and Bitwarden exports encrypted with the account key are refused. `.opvault` attachments and Proton Pass passkeys are not imported. `.kdb` dates are read as local time, and two groups of the same name under the same parent become one. The `.kdb` reader is tested with files written from the published format, not by KeePass 1.x.
- Exports: a ZIP file is protected by a password only (a key file: use **Group to a New Database…**). CSV holds no attachments.
- Sharing: a share is a copy made when the link is created; later changes are not sent. Recipients see the sender's name and email address. A recipient's computer that signed in after a share was sent opens it with the key, until **Make Readable on My Other Devices** is used on a computer that can open it. The service has no account deletion yet: it is done on request. The Pro plan can't be bought yet.

## 22. Out of scope

Not included. The first two are on the roadmap:

- a global auto-type shortcut that finds the entry by window title (the search panel, 14.6, finds it by search), and auto-type under Wayland;
- signed and notarized releases, downloading and installing updates inside KeeStore (it only tells about them, 3.9);
- opening KDB (KeePass 1) files (they can be imported, 16), a tray or menu bar icon keeping KeeStore running without its window, editing in the search panel, plugins, synchronization services, hardware keys, passkeys for desktop applications, Windows Hello and Linux fingerprint readers, shared databases that stay in sync and teams (sharing sends a copy, 23), importing formats other than those of 16 (LastPass, Dashlane, Enpass, NordPass: through CSV), the same database in two windows at once, ready-made templates, templates from another database, universal macOS builds, languages other than English and French.
