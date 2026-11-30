# KeeStore product specifications

Reference version: **1.1.0** (tag `v1.1.0`).

This document describes what KeeStore does in enough detail to rebuild it without the source code. The [README](../README.md) presents the product; this document defines it.

- **Must** marks a requirement. Plain present tense describes behavior that is equally part of the specification.
- Text in quotation marks or in **bold** in the interface sections is the exact interface text.
- **D1**, **D2**… refer to defects of 1.0.1, corrected in 1.0.2, in [section 21](#21-corrected-defects-and-limits).

## Contents

1. [Product and principles](#1-product-and-principles)
2. [Technology and architecture](#2-technology-and-architecture)
3. [Security requirements](#3-security-requirements)
4. [Application lifecycle](#4-application-lifecycle)
5. [Settings and stored state](#5-settings-and-stored-state)
6. [Database format and operations](#6-database-format-and-operations)
7. [Databases, tabs and locking](#7-databases-tabs-and-locking)
8. [Saving, watching and merging](#8-saving-watching-and-merging)
9. [Main window layout](#9-main-window-layout)
10. [Sidebar](#10-sidebar)
11. [Entry list](#11-entry-list)
12. [Inspector and editing](#12-inspector-and-editing)
13. [Item operations and context menus](#13-item-operations-and-context-menus)
14. [Search](#14-search)
15. [Password generator](#15-password-generator)
16. [Dialogs](#16-dialogs)
17. [Menus and keyboard](#17-menus-and-keyboard)
18. [Browser integration](#18-browser-integration)
19. [Visual design](#19-visual-design)
20. [Build, packaging and tests](#20-build-packaging-and-tests)
21. [Corrected defects and limits](#21-corrected-defects-and-limits)
22. [Out of scope](#22-out-of-scope)
- [Appendix A: standard icons](#appendix-a-standard-icons)
- [Appendix B: window API and IPC channels](#appendix-b-window-api-and-ipc-channels)
- [Appendix C: messages](#appendix-c-messages)

---

## 1. Product and principles

KeeStore is a desktop password manager for macOS, Windows and Linux. It opens and saves KeePass `.kdbx` files and has no file format, account or server of its own.

Principles, in order of priority:

1. **Never lose data.** Writes are atomic, changes made elsewhere are merged before saving, edits keep the previous version, and unsaved work is never dropped silently.
2. **Secrets stay local.** The app makes no network request. Secrets never reach the settings file.
3. **Compatible.** A database used in KeeStore still works in KeePass, KeePassXC, MacPass, KeeWeb and mobile apps.
4. **Simple three-pane interface**: groups, entries, inspector. One click on a group shows its entries *and* its details. Details are read-only until the user chooses **Edit**.
5. **Native conventions** on each operating system: menus, shortcuts, theme, native context menus and file dialogs.

Licensing constraints: KeeStore is MIT. The MacPass layout is an inspiration and the KeePassXC-Browser protocol is implemented for compatibility, but the project must contain no MacPass or KeePassXC code or assets. Standard icons come from Font Awesome Free (icons CC BY 4.0, code MIT) and are credited in the README.

The interface language is English.

## 2. Technology and architecture

| Role | Component | Version in 1.1.0 |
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
src/renderer/src/kdbx/     database layer, no interface code: database, totp, search, browser, browserAccess, customData
src/renderer/src/store.ts  application state and every user action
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

## 4. Application lifecycle

- Application name "KeeStore". User data folder: `<appData>/KeeStore` (macOS `~/Library/Application Support/KeeStore`, Windows `%APPDATA%\KeeStore`, Linux `~/.config/KeeStore`).
- An unpackaged build uses the folder in the `KEESTORE_USER_DATA` environment variable when set. Packaged builds ignore it.
- **Single instance.** A second start hands its `.kdbx` argument to the first, whose window is restored and focused, and exits. The relay mode is exempt.
- A `.kdbx` file can be opened by double-click (file association), command-line argument or the macOS `open-file` event. A file received before the window has loaded is opened once it has.
- One window: 1100 × 720 the first time, minimum 760 × 480, shown when ready. Its title is "KeeStore" with no database, otherwise the file name, followed by " — Edited" when the active database has unsaved changes. On macOS the window's edited mark is set if *any* tab has unsaved changes.
- **Size and position** are saved half a second after the window stops moving or resizing, when it closes and on quit, and restored when a window is created. Maximized is restored too (on macOS a zoomed window is an ordinary size); full screen and minimized are not, and leave the saved state as it was. The window goes exactly where it was, even across screens or partly off one. It is centered on the primary screen, and reduced to it if larger, when less than 100 px of its width is on a screen, its top is above a screen or within 100 px of its bottom, or it is larger than all screens together (10 px of tolerance for invisible borders). Under Wayland, apps cannot know or set their position: only the size is restored.
- Startup order: deny permissions, load settings, register IPC, build the menu, create the window, start the lock monitor, start the browser server if enabled, refresh browser registrations (packaged builds only).
- **Closing the window** with unsaved changes asks: "Some databases have unsaved changes." with **Cancel** (default) and **Discard Changes**. An edit in progress counts as an unsaved change (**D6**).
- Closing the last window quits, except on macOS, where the app stays and clicking the Dock icon, or choosing a recent file, opens a window again.
- **Quit** is held while a copied secret must be cleared or settings are being written, then resumes. If the user cancels that quit, the next one is held again in the same way.

## 5. Settings and stored state

### 5.1 `settings.json`

JSON with two-space indentation in the user data folder. Read at startup over the defaults; an unreadable file gives the defaults.

| Key | Type | Default | Rules |
|---|---|---|---|
| `theme` | `system` \| `light` \| `dark` | `system` | applied to `nativeTheme.themeSource` |
| `toolbarPosition` | `top` \| `bottom` | `top` | |
| `toolbarStyle` | `icons-text` \| `icons` \| `hidden` | `icons-text` | |
| `showInspector` | boolean | `true` | |
| `clipboardClearSeconds` | integer | 30 | 0–600; 0 = never |
| `lockAfterIdleMinutes` | integer | 10 | 0–1440; 0 = never |
| `lockOnSleep` | boolean | `true` | sleep and screen lock |
| `browserIntegration` | boolean | `false` | |
| `recentFiles` | paths | `[]` | newest first, 10 at most; managed by main |
| `rememberKeyFiles` | boolean | `false` | default of the unlock screen's checkbox |
| `keyFiles` | database path → key file path | `{}` | managed by main |
| `recentSearches` | database path → queries | `{}` | 100 databases, 20 queries each, 1000 characters per query, 4096 per path |
| `generatorPresets` | presets | Default only | see 15 |
| `generatorStartPreset` | preset id | `default` | 64 characters at most |
| `browserDecisions` | SHA-256 hex → boolean | `{}` | newest 5000 kept, see 18.6 |
| `windowState` | `{ x, y, width, height, maximized }` or null | `null` | managed by main, see 4; an invalid value counts as null |

Writes are serialized, one at a time. Each goes to `settings.json.tmp`, is flushed to disk, then renamed over the file, so the file is always complete. A change rebuilds the menu, applies the theme and starts or stops the browser server. Changes made by the main process (menu, recent files) are sent to the window.

Reading or writing a database puts its path first in the recent files and, on macOS and Windows, in the system's recent documents.

### 5.2 Window storage

Layout preferences only; failures are ignored. In `localStorage`:

| Key | Content |
|---|---|
| `keestore.sidebar` | sidebar width, default 220 |
| `keestore.inspector` | inspector width, default 320 |
| `keestore.columns` | `{ widths, hidden, fit }` |
| `keestore.searchOptions` | search options |
| `keestore.sidebarSections` | collapsed state: `{ section, searches, tags }` |

In `sessionStorage`: `keestore.prefTab`, the last Settings tab.

### 5.3 Stored in the database

Database custom data: pinned searches (`KeeStore.PinnedSearches`) and browser connections (18.5). Nothing else is specific to KeeStore.

## 6. Database format and operations

### 6.1 Opening and creating

- Formats: KDBX 3.1 and 4.x. KDB (KeePass 1) is not supported.
- Credentials: password, key file, or both. An empty password with a key file means the key file alone.
- A wrong key gives "Wrong password or key file."; a foreign file gives "This file is not a KeePass database."
- **New databases:** KDBX 4, AES-256, Argon2id with 64 MiB, 4 iterations and parallelism 2; root group named after the database with icon 48; a "Recycle Bin" group (icon 43, autotype and search disabled); history limits of 10 versions and 6 MiB per entry; passwords protected in memory.
- **New key files:** KeePass 2.x XML version 2 with random data. Suggested name `KeeStore.keyx`.

### 6.2 Entries

Standard fields: Title, UserName, Password, URL, Notes. The password is always saved as protected. Other fields are custom fields, each plain or protected. A custom field with an empty name or a standard field's name is ignored when applied.

**One-time passwords** (TOTP, RFC 6238) are kept in custom fields. Three conventions are read, in this order:

- `otp`: an `otpauth://totp/` address (`secret`, `period`, `digits`, `algorithm`, `encoder=steam`), `key=…&step=…&size=…`, or a bare Base32 secret;
- `TimeOtp-Secret-Base32`, `-Hex`, `-Base64` or `TimeOtp-Secret` (UTF-8), with `TimeOtp-Period`, `TimeOtp-Length` and `TimeOtp-Algorithm` (`HMAC-SHA-1`, `HMAC-SHA-256`, `HMAC-SHA-512`);
- `TOTP Seed` (Base32) with `TOTP Settings` (`30;6`, or `30;S` for Steam).

Defaults: 30 seconds, 6 digits, SHA-1. Periods go from 1 to 86400 seconds and digits from 1 to 10; Steam codes have 5 characters and use SHA-1. A setting that makes no sense makes that convention unreadable. Base32 ignores case, spaces, dashes and padding.

A new secret goes to a protected `otp` field, as an `otpauth://` address. Changing one rewrites the conventions the entry already uses, with a Base32 secret, unless they cannot hold the settings (`TimeOtp`: no Steam, 8 digits at most; `TOTP Seed`: SHA-1 only), and keeps the address's label, issuer and unknown parameters. Removing it removes the fields that could be read. Fields that cannot be read, such as a counter-based `otp`, are ordinary custom fields; only a new secret with nowhere else to go replaces an unreadable `otp`.

Entries also have an icon (0–68), an optional custom icon, tags, an optional expiry date, attachments and history. Unknown data (autotype settings, colors, custom data) must be preserved.

A new entry has the title "New Entry", icon 0, the database's default username and an empty password.

Applying an edit, in order: push the current version to the history, write all fields, remove custom fields and attachments that are gone, add new attachments, trim tags and drop empty ones, set the expiry, update the modification time, trim the history. Replacing an attachment by another of the same name must store the new content (**D2**).

### 6.3 Groups

Fields: name, notes, icon, custom icon, expiry, autotype (inherit / enabled / disabled), default autotype sequence, include in search (inherit / enabled / disabled). New groups are named "New Group" with icon 48.

Autotype values are stored for other apps; KeeStore does not perform autotype. "Include in search" must be honored by search and the tag list, with inheritance (**D3**). "Selected group only" includes the selected group whatever its setting.

### 6.4 Recycle bin

The bin is enabled unless the database says otherwise. It exists when it is enabled and its group is found. Deleting an item outside the bin moves it there. Deleting an item inside the bin, or when the bin is disabled, deletes it permanently. Enabled with no group chosen ("Create one when needed") must create the bin at the first deletion (**D1**).

Permanent deletion detaches the item and records a deleted object for it and, for a group, everything inside it. Emptying the bin does this for each of its children.

### 6.5 History

Limits come from the database: number of versions and total size per entry, −1 = unlimited. The oldest versions are removed first. The size of a version is its field names and values plus its attachments.

Restoring a version first pushes the current one, then copies the old version while keeping the UUID, custom data and times; expiry comes from the old version and the modification time is updated. Deleting a version removes only it.

### 6.6 Copying

- **Within a database** (duplicate, paste): new UUIDs for everything, creation, modification, access and location times set to now, usage count 0, no history. Custom data is copied.
- **Duplicate** inserts the copy just after the original and adds " - Copy" to its name.
- **Between databases** (paste, export): new UUIDs; history, attachments and the custom icons in use come along. Group properties must be copied too (**D4**), except that the root of an export always has "Include in search" set to inherit: otherwise nothing in it could be found.
- **Export**: a new database with a copy of a group as its root, named after the group ("Export" if unnamed), with its own master key and the default key derivation.

### 6.7 Custom icons

Images stored in the database, shown instead of the standard icon. Images are recognized by their first bytes: PNG, JPEG, GIF, BMP, ICO, WebP, SVG. An added image (2 MB at most) is converted to PNG and reduced to fit 64 × 64. Deleting an icon makes the entries and groups using it fall back to their standard icon; history is not changed.

### 6.8 Database settings

| Setting | Values |
|---|---|
| Name, description, default username | text |
| Cipher (KDBX 4) | AES-256, ChaCha20 |
| Key derivation (KDBX 4) | Argon2id, Argon2d, AES-KDF |
| Argon2 memory / iterations / parallelism | 1–4096 MiB / 1–1000 / 1–64 |
| AES-KDF rounds | 1000–10⁹; proposed default 600000 |
| Recycle bin | on/off, group |
| History versions | 0–10000 or unlimited |
| History size | 0–1024 MiB or unlimited |

Numbers are rounded and clamped. Applying the settings trims the history of every entry. KDBX 3.1 allows only AES rounds; it can be upgraded to KDBX 4, proposing Argon2id with 64 MiB, 2 iterations and parallelism 2.

**Master key change:** set a new password and keep, remove or replace the key file. At least one of them is required. It takes effect on the next save.

**Test Unlock Time** runs the chosen Argon2 settings once and reports the time.

### 6.9 UUID display

32 lowercase hex digits of the raw bytes in the form 8-4-4-4-12.

## 7. Databases, tabs and locking

### 7.1 Tabs

Each open database is a tab with its own file, database, dirty flag, view, selected group and entry, focus, expanded groups, search text and edit in progress. Search *options* are shared by all tabs.

- The tab bar appears only with two or more tabs, above everything else in the window.
- A tab shows the file name, a lock if locked, and a dot if it has unsaved changes. Its tooltip is the path. A close button appears on hover, on the left.
- Click selects; middle click closes; right-click selects it and offers **Lock Database** and **Close Database**.
- Opening a file that is already open shows its tab. A dialog that is open blocks tab changes.
- Closing a tab shows the one that takes its place, or the last one; with none left, the welcome view. Next and previous wrap around.
- Opening a database selects its root group, with the root and the groups marked expanded in the file open.

### 7.2 Welcome view

The app icon (80 px), "KeeStore", "A KeePass password manager for macOS, Windows and Linux", **Open Database…** and **New Database…**, then **Recent**: name and path of each recent file. Clicking one opens it.

### 7.3 Unlock view

Shows a lock badge, the file name and its path, then:

- a "Master password" field, focused, with a show/hide button;
- **Use a key file…**, or "Key file: *name*" with **Remove**, or a warning "Key file not found: *name*" with **Choose…** when the remembered one is gone;
- with a key file, **Remember this key file for this database**, initially the global default, or checked if one is remembered;
- **Close** and **Unlock**. Unlock is disabled with neither password nor key file, and reads "Unlocking…" while busy.

A remembered key file is proposed automatically and read only on unlock. After a successful unlock the choice is stored, or forgotten if unchecked or if no key file was used. After an error the message is shown and the password selected.

### 7.4 Locking

**Manual lock** and **close** concern the active tab. They first deal with an edit in progress (12.2), then with unsaved changes ("Save the database?"). Locking discards the decrypted database, search and edit, and shows the unlock view in the same tab.

**Auto-lock** concerns every open database and cannot ask. It applies edits in progress, saves changed databases, then locks. A database that cannot be saved stays unlocked, with a message. It is triggered by:

- system idle time reaching the limit, checked every 10 s, once per idle period;
- sleep or screen lock, if enabled.

When no database remains unlocked, pending browser questions are refused. Locking or closing a database clears the items copied from it.

## 8. Saving, watching and merging

### 8.1 Saving

Saves and merges run in one queue and never overlap. To save a database:

1. Apply the edit in progress (active tab).
2. For Save As, or with no file, ask for a path. The suggested name is the database name with `\ / : * ? " < > |` replaced by `_`.
3. Except for a new file, read the file on disk. If its SHA-256 differs from that of the last read or write, merge it. A missing file is simply written again.
4. Encrypt, write to `<path>.keestore-tmp`, and rename over the file. On failure, delete the temporary file.
5. Remember the new hash and mark local edits as saved. The database stays "edited" if it changed while being encrypted.

A failure leaves the database edited and shows the reason. If the file now has another master key, saving refuses to overwrite it and suggests Save As.

### 8.2 Watching

Files of unlocked databases are polled every 2 s for a change in modification time or size. Polling is required: native file events miss changes by cloud drives and network folders.

When a file changes, it is read and, if its hash is new, merged. An unreadable file is ignored until the next notice. A version that cannot be merged is reported once. With no unsaved edits, the merged database counts as saved. With unsaved edits, they stay unsaved. Nothing is written until the user saves.

### 8.3 Merge rules

The file is decrypted with the open database's credentials and merged by UUID:

- the most recently modified version of each entry wins; the other joins its history, and histories are combined;
- the most recently modified properties of each group win;
- the most recent move wins;
- deletions on either side apply;
- database name, description, default username and bin follow the most recent change;
- history limits follow the file unless changed locally since the last save;
- database custom data is merged three ways, against the file as last read or successfully written: a change or removal on one side wins over no change; a new value wins over a removal; if both sides have new values, the most recent dated one wins, else the local one. Pinned searches are merged one by one, where a removal always wins and, if both sides changed the options, the local ones are kept (**D5**). Changes made while a file is being written are not part of it, and a failed write does not count;
- custom icons are combined, the most recent winning;
- unused custom icons and attachments are removed, and history limits applied.

Browser permissions stored in entries need extra care, since kdbxweb keeps only one side. Both sides are collected before the merge and their Allow and Deny lists combined afterwards. If they disagree about a host, the most recent wins: by the custom data item's date when both sides have one, otherwise by the entry's date. If they are equal, deny wins. A permission on one side only is kept.

Databases whose root UUIDs differ cannot be merged.

## 9. Main window layout

From top to bottom: tab bar (if any), toolbar (if at the top), panes, toolbar (if at the bottom). Panes from left to right: sidebar, entry list, inspector.

- Dividers are 1 px with a 9 px grab area and follow the pointer exactly. Minimum widths: sidebar 150, list 260, inspector 260. The sidebar and inspector may take any width that leaves the list its minimum, and are limited again when the window shrinks, without losing the preferred widths.
- The **inspector** can be hidden.

### 9.1 Toolbar

Left: **Add Entry**, **Delete**, **Add Group**, **Save**. Center: search field. Right: **Lock**, **Inspector** (a toggle, filled when on).

- Icons over labels, icons only, or hidden; at the top or bottom. Right-clicking the toolbar (outside the search field) offers **Icon and Text**, **Icon Only**, **Hide Toolbar**, **Toolbar at Top**, **Toolbar at Bottom**.
- Delete is disabled with no entry selected (entry focus), on the root group (group focus), or while editing. Save is disabled with neither unsaved changes nor an edit in progress.
- Buttons do not take the keyboard focus.
- The search field is centered on the window, with width `max(140px, min(420px, 100% − 540px))`.
- With the toolbar hidden, the search field moves above the entry list.

### 9.2 Focus

The store tracks whether the *group tree* or the *entry list* has focus. It decides what the inspector shows and what Edit, Delete, Copy and Duplicate act on. While editing, focus changes are ignored: the inspector keeps showing the item being edited.

### 9.3 Toasts

Short messages at the bottom center for 2.5 s (appendix C). A new one replaces the previous.

## 10. Sidebar

### 10.1 Searches & Tags

A collapsible section above the groups, with two collapsible parts:

- **Searches**: pinned searches first (pin icon), then the last 10 recent searches that are not pinned (clock icon). Empty: "Searches you run appear here".
- **Tags**: every tag outside the recycle bin, with its number of entries, sorted by name, compared without case. Empty: "No tags".

Clicking a row runs the search; the row of the current search is highlighted. A pinned search restores the options it was pinned with. A pin button appears on hover on searches. Right-click:

- pinned: **Unpin Search**;
- recent: **Pin Search**, **Remove from Recent Searches**, **Clear Recent Searches**;
- tag: **Pin Search** or **Unpin Search**.

### 10.2 Group tree

Headed by the database name ("Database" if empty).

- Each row: disclosure triangle, icon, name ("Untitled" if empty), and the number of entries directly in the group, if any. Indentation 16 px per level. The bin always comes last among its siblings and shows icon 43. Expired groups are struck through.
- One click selects the group, shows its entries and shows its details in the inspector. It also clears the search, except with "Selected group only".
- During a search of the whole database no group is highlighted.
- Keyboard: Up and Down move; Right opens, then goes to the first child; Left closes, then goes to the parent.
- Groups and entries can be dragged onto a group to move them. The root and the bin cannot be dragged, and a group cannot be moved into itself or a descendant.
- Expanding a group is a view state; it does not change the database.

## 11. Entry list

Shows the entries directly in the selected group, or the search results.

| Column | Default width | Double-click |
|---|---|---|
| Title (with icon) | 200 | |
| Username | 150 | copies the username |
| Password (eight bullets, or empty) | 100 | copies the password |
| URL | 180 | copies the URL |
| Group (search results only) | 120 | leaves the search and shows the entry in its group: the group is selected, it and its parents are expanded in the tree, and the entry stays selected |
| Modified | 150 | |

- Clicking a header sorts by it; clicking again reverses. Initially Title, ascending. Text is compared in lowercase. The sort is not stored.
- Dragging a header's right edge resizes the column (minimum 40); double-clicking it restores the default width.
- Right-clicking the header lists the columns with checkmarks (Title cannot be hidden), **Fit Columns to Width** and **Reset Column Widths**. Hiding the sorted column sorts by Title.
- Normally columns keep their width and the list scrolls sideways. With Fit, they share the width in proportion to their widths, each at least 60 px.
- Rows are 24 px with a striped background that continues below the last row. The header stays visible while scrolling. Expired entries' titles are struck through. The selected row is accented, or gray when the list does not have focus.
- Up and Down move the selection and scroll to it. Rows can be dragged to a group.
- Empty: "No entries in this group" or "No matching entries".
- Footer: "*n* entries" ("1 entry"), and while searching: matching “*query*”.

## 12. Inspector and editing

### 12.1 Content

Shows the selected entry (entry focus), else the selected group when not searching, else "No selection".

**Header:** icon (32 px), name, subtitle (an entry's group; "in *parent*" or "Root group" for a group), and **Edit**, or **Cancel** and **Done** while editing. While editing, the icon opens the icon picker.

**Entry tabs:** General, Files, Custom and History; the last three show a count.

- **General, reading:** Username, Password (hidden), One-time code (if set up: the code, the seconds left, in red for the last 5, and a copy button), URL, Expires (if set, in red when past), Tags (if any), Notes, then Created, Modified and UUID. Values have buttons on hover: show/hide (secrets), open in browser (http and https URLs), copy. An empty value shows "None".
- **General, editing:** Title (focused), Username, Password (show/hide, generate, strength meter), One-time password secret (hidden, show/hide; a Base32 secret or an `otpauth://` address, which is replaced by its secret) with type (SHA-1, SHA-256, SHA-512, Steam), digits and period once it is valid, URL, Expires with date and time (proposed: in 90 days), Tags (comma separated), Notes.
  A secret that is not valid shows "This is not a valid secret key or otpauth:// address." and disables **Done**. If the edit is applied another way, the last valid secret is kept and a message says so. Clearing the secret removes the one-time password; typing another in the same edit keeps its settings.
- **Files:** name and size; **Save to disk** when reading; remove and **Add File…** when editing. An added file whose name is taken becomes "*name* (2)" and so on. Empty: "No attachments".
- **Custom:** name and value, hidden if protected. Editing: name, value, **Hidden**, remove, **Add Field**. The fields of a one-time password that can be read are left to General. Empty: "No custom fields".
- **History:** newest first, with icon, date and what the following edit changed: "Changed: title, username, password, URL, notes, one-time password, files" (those that differ) or "Other changes". A version opens read-only with **‹ All Versions**, **Restore This Version** and **Delete** (confirmed in place: "Delete this version for good?"). Both are disabled while editing. Empty: "No previous versions".

**Group, reading:** three figures (entries here, subgroups, entries in total), Expires, Autotype, Default autotype sequence (if set), Include in search, Notes, Created, Modified, UUID. **Editing:** Name, Expires, Autotype, Default autotype sequence (placeholder `{USERNAME}{TAB}{PASSWORD}{ENTER}`), Include in search, Notes.

Changing the selected item resets the inspector's tab and hides revealed values.

**Strength meter:** entropy = length × log₂(pool), where the pool adds 26 for lowercase, 26 for uppercase, 10 for digits and 33 for anything else. The bar's width is the bits as a percentage, at most 100. Colors: red above 0, orange from 50, light green from 75, green from 100. Tooltip: "About *n* bits of entropy".

### 12.2 Edit mode

Details are read-only until Edit. Editing works on a *draft*; the database changes only with **Done**, which applies it in memory. Saving to disk is separate, but Save applies the draft first. Esc or Cancel drops the draft. The inspector's background is tinted while editing.

**Guard.** Any action that would leave a changed draft (selection, search, add, delete, paste, lock, close…) first asks "Save your changes?": **Keep Editing**, **Discard**, **Apply**. An unchanged draft is dropped silently. Switching tabs does not ask: each tab keeps its draft.

New entries and groups open directly in edit mode, in the selected group, or in the root if the selection is in the recycle bin.

## 13. Item operations and context menus

- **Delete** asks for confirmation: "Move “*name*” to the Recycle Bin?" ("You can restore it from the Recycle Bin later.") or "Delete “*name*” permanently?" ("This cannot be undone once the database is saved."). For a group: "All entries and subgroups inside it are included." Cancel is the default. Deleting the bin itself empties it; the root cannot be deleted.
- **Empty Recycle Bin** states the number of entries and groups and asks for confirmation.
- **Copy Entry or Group** takes a snapshot in an internal clipboard. **Paste** inserts it in the selected group, or in the root if the selection is in the bin, and selects it. It can be pasted several times and into other open databases. The root and the bin cannot be copied or duplicated.

Native context menus, with shortcuts shown as hints only. A right-click selects the item first (after the guard).

| On | Items |
|---|---|
| Entry | Copy Username · Copy Password · Copy One-Time Code · Copy URL · Open URL — Edit · Duplicate — Copy Entry · Paste — Move to Recycle Bin… *or* Delete… |
| Empty part of the list | Add Entry · Paste |
| Group | Add Entry · Add Group — Edit · Duplicate · Expand *or* Collapse (if it has subgroups) — Copy Group · Paste — Export to New Database… — Move to Recycle Bin… *or* Delete… |
| Recycle bin | same, with Empty Recycle Bin… instead of deletion |

Items that do not apply are disabled: copying an empty field or the code of an entry without one, opening a URL that is not http(s), adding in or exporting from the bin, duplicating or copying the root or the bin, deleting the root, pasting with nothing copied, emptying an empty bin.

The main process builds context menus from window data under limits: 40 items per menu, three levels (the menu and two levels of submenus), labels of 80 characters.

## 14. Search

### 14.1 Field

Placeholder "Search (⌘F)" or "Search (Ctrl+F)". The magnifier at its left opens the options and is tinted when they differ from the defaults. The pin at its right pins or unpins the query; it is disabled when empty. An invalid regular expression gives a red field with the error as tooltip.

Results update as the user types, over the whole database unless limited. Typing clears the selected entry. Esc in the field clears the search and leaves it. In the toolbar, the options are a popover closed by Esc or a click elsewhere; Esc then does not also cancel an edit. With the toolbar hidden they open as a panel below the field.

### 14.2 Options

**Fields:** Title, Username, Website, Notes, Custom fields, Tags (all on). **Options** (all off): Case-sensitive, Regular expression, Passwords and protected fields, History, Selected group only. **Reset** restores the defaults. A hint explains the prefixes.

### 14.3 Query language

A query is a list of terms separated by spaces; an entry must match **all** of them.

- A word or a "quoted phrase" matches if any checked field contains it. An unclosed quote runs to the end.
- `prefix:value` searches one field, even if unchecked. Prefixes, in any case: `title`; `user`, `username`; `url`, `website`; `notes`; `pass`, `password`; `tag`, `tags`; or any custom field name in the searched entries (quoted if it has spaces: `"API key":abc`). The value may be quoted. An empty value is ignored.
- `pass:` is a prefix only with "Passwords and protected fields"; otherwise it is plain text.
- Any other text before a colon, such as `https://…`, makes the whole token plain text.
- `tag:` matches the whole tag; tags as plain words match partially.
- Regular expressions apply per term, with the `u` flag, plus `i` unless case-sensitive. An invalid expression gives no result.
- Protected fields match only with their option on.
- With History, an entry matches if one of its versions matches all terms.
- Entries in the recycle bin are excluded, unless searching "Selected group only" within the bin.
- With "Selected group only", the scope is the selected group and its descendants, and selecting another group keeps the search.

### 14.4 Recent and pinned searches

A search becomes recent when the user presses Enter or opens a result. Recent searches are per database file, unique, newest first, 20 stored and 10 shown, on this computer only.

Pinned searches are stored in the database under `KeeStore.PinnedSearches`, as a JSON array of `{ "query", "options" }`, with a modification date. Options have the shape `{ fields: { title, username, url, notes, custom, tags }, caseSensitive, regex, protectedFields, history, groupOnly }`. Malformed items are ignored and missing options take the defaults. The key is removed when the list is empty. Pinning marks the database as edited.

A clicked tag runs `tag:name`, quoted if it contains spaces or quotes (quotes inside are removed).

## 15. Password generator

### 15.1 Generation

Randomness comes from Web Crypto, with rejection sampling so it is unbiased.

| Set | Characters |
|---|---|
| A–Z, a–z, 0–9 | the usual |
| Symbols | `!#$%&()*+,-./:;<=>?@[]^_{\|}~` |
| Look-alikes | `I l 1 O 0 o \|` |

1. Take the checked sets, without look-alikes if asked.
2. Add the additional characters, split by code point, without duplicates or control characters. Look-alikes among them are kept.
3. Take one character from each checked set, fill to the length from the whole pool, shuffle (Fisher–Yates).

The length is at least the number of checked sets and at most 256. With no character available the result is empty, shown as "—".

### 15.2 Presets

`{ id, name, length, upper, lower, digits, symbols, excludeAmbiguous, include }`

- Length 4–64, name up to 60 characters, additional characters up to 100, 50 presets at most.
- **Default** (id `default`): length 20, all four sets, no look-alike filter, no additional characters. It is always first, can be edited but not renamed or removed, and is recreated if missing.
- Invalid values take Default's; duplicate ids and presets without an id are dropped.

### 15.3 Dialog

A 620 px dialog. Left: the list of presets with **+** and **−** below. Right: the password with a "Generate another" button, the strength meter, Name, Length (slider), the four sets, "Avoid look-alike characters (I l 1 O 0 o |)", "Additional characters to include", and "Select when the generator opens".

- **+** copies the selected preset as "New Preset" ("New Preset 2"…) and focuses its name. **−** removes it and selects its neighbor; it is disabled for Default.
- Changes are saved immediately. Any change but the name generates a new password.
- A check in the list marks the preset selected on opening. Unchecking it, or removing that preset, gives the role back to Default, which cannot be unchecked.
- **Copy** (as a secret) and **Close**. Opened from a password field or by the browser: **Cancel** and **Use Password**.

## 16. Dialogs

Dialogs are modal, inside the window, 400 px wide (wide: 520), 70 px from the top. Esc closes or cancels. Menu commands are ignored while a dialog is open, except Settings.

**New Database:** Name ("Passwords"), Master password with strength meter, Repeat password, Key file (**Choose…**, **Create…**, **Remove**), and "The database uses KDBX 4 with Argon2id. If you forget the master password, nobody can recover your data." **Create…** asks where to save, writes the file and opens it in a tab. Errors: "Set a password, a key file, or both.", "The passwords do not match."

**Export:** same master key fields, a description with the number of entries, and "Open the new database in a tab" (checked). The source does not change. Writing over a file open in a tab shows the new database there.

**Settings**, three tabs with icons, applied immediately, **Done**:

- *General:* Theme (System, Light, Dark); Toolbar position (Top, Bottom); Toolbar buttons (Icon and Text, Icon Only, Hide Toolbar).
- *Security:* Clear copied passwords after (10, 20, 30, 60, 120 seconds, Never); Lock after the computer is idle for (1, 5, 10, 15, 30, 60 minutes, Never); Lock when the computer sleeps or the screen locks; Remember the key file of each database; **Forget All Key File Locations** with the number stored.
- *Browser:* Fill logins in the browser with the KeePassXC-Browser extension; when on, a checkbox per installed browser, with a note if KeePassXC is registered for it; **Forget All Decisions** with the number remembered, and "Your answers are remembered on this computer only. They are never written to the database."; a note on several open databases.

**Database Settings**, wide, four tabs, **Cancel** and **OK** (nothing changes before OK, which marks the database as edited):

- *General:* Database name, Description, Default username for new entries.
- *Security:* **Change Master Key…**, File format with **Upgrade to KDBX 4**, Encryption, Key derivation and its parameters, **Test Unlock Time**.
- *Recycle Bin & History:* Move deleted items to a recycle bin; Recycle bin group ("Create one when needed", or any group as a "Parent / Child" path); the two history limits with **Unlimited**. Unchecking Unlimited proposes 10 versions and 6 MiB.
- *Browser:* connected browsers with their date, **Remove** or **Keep**.

**Choose Icon**, wide: *Standard* (69 icons) and *Custom* (with count), **Add Image…**. Right-clicking a custom icon offers **Delete Icon…**, confirmed in place with the number of items using it. Choosing a standard icon clears the custom one.

**Save the database?** on closing or locking: **Cancel**, **Discard Changes**, **Save**. If saving fails the action is abandoned.

## 17. Menus and keyboard

`⌘/Ctrl` means ⌘ on macOS and Ctrl elsewhere.

| Menu | Items |
|---|---|
| KeeStore (macOS) | About — Settings… ⌘, — Hide, Hide Others, Show All — Quit |
| File | New Database… ⌘/Ctrl+Shift+N · Open Database… ⌘/Ctrl+O · Open Recent ▸ — Save ⌘/Ctrl+S · Save As… ⌘/Ctrl+Shift+S — Database Settings… ⌘/Ctrl+Shift+, — Lock Database ⌘/Ctrl+L · Close Database ⌘/Ctrl+W — (Windows, Linux: Settings… Ctrl+, · Quit) |
| Edit | Undo, Redo — Cut, Copy, Paste, Select All — Find ⌘/Ctrl+F |
| Entry | Add Entry ⌘/Ctrl+N · Add Group ⌘/Ctrl+Alt+N · Edit ⌘/Ctrl+E · Duplicate ⌘/Ctrl+D · Delete (⌘Backspace, or Delete) — Copy Entry or Group ⌘/Ctrl+Alt+C · Paste Entry or Group — Copy Username ⌘/Ctrl+B · Copy Password ⌘/Ctrl+Shift+C · Copy One-Time Code ⌘/Ctrl+T · Copy URL ⌘/Ctrl+U — Password Generator… ⌘/Ctrl+G |
| View | Toggle Inspector ⌘/Ctrl+I · Toolbar ▸ (styles, positions, as radio items) — Actual Size, Zoom In, Zoom Out — Full Screen (development: Reload, Developer Tools) |
| Window | Minimize, Zoom — Show Next Database Ctrl+Tab · Show Previous Database Ctrl+Shift+Tab — (macOS: Bring All to Front) |

**Open Recent** lists the recent files by name, adding " — *folder*" when two share a name, with the path as tooltip, then **Clear Menu**. It is disabled when empty. `&` in names is doubled. On macOS, with no window, it opens one.

**In the list or tree**, outside text fields and dialogs:

- ⌘/Ctrl+C with no text selected: the password in the entry list; the group in the tree.
- ⌘/Ctrl+V: pastes the copied entry or group.
- Enter: edit. Esc: cancels the edit, from anywhere.

The menu item Paste Entry or Group has no accelerator, so ⌘/Ctrl+V keeps pasting text in fields.

## 18. Browser integration

KeeStore answers the unmodified KeePassXC-Browser extension, speaking for KeePassXC version **2.7.10**. Off by default.

### 18.1 Registration

Native messaging host name: `org.keepassxc.keepassxc_browser`. Manifest: `name`, `description`, `path`, `type: "stdio"`, and

- Chromium browsers: `allowed_origins`: `chrome-extension://oboonakemofpalcgghocfoadofidjkkk/`, `chrome-extension://pdffhmdngciaglkoonimfcmckehcpafo/`
- Firefox: `allowed_extensions`: `keepassxc-browser@keepassxc.org`

The description, "KeeStore browser integration (KeePassXC-Browser compatible)", is how KeeStore recognizes its own manifests.

| Browser | macOS, in `~/Library/Application Support` | Linux, in `~` | Windows, in `HKCU\Software` |
|---|---|---|---|
| Google Chrome | `Google/Chrome` | `.config/google-chrome` | `Google\Chrome` |
| Chromium | `Chromium` | `.config/chromium` | `Chromium` |
| Microsoft Edge | `Microsoft Edge` | `.config/microsoft-edge` | `Microsoft\Edge` |
| Brave | `BraveSoftware/Brave-Browser` | `.config/BraveSoftware/Brave-Browser` | `BraveSoftware\Brave-Browser` |
| Vivaldi | `Vivaldi` | `.config/vivaldi` | `Vivaldi` |
| Firefox | `Mozilla` | `.mozilla` | `Mozilla` |

- macOS and Linux: `<folder>/NativeMessagingHosts/<host>.json` (Firefox on Linux: `native-messaging-hosts`). Another app's manifest is renamed with `.keestore-backup` and put back on removal. Only KeeStore's own manifest is ever deleted.
- Windows: `<user data>\NativeMessagingHosts\<id>\<host>.json`, pointed to by the default value of `<key>\NativeMessagingHosts\<host>`. The previous value is saved in `registry.keestore-backup` and restored on removal.
- A browser is listed if its folder (or registry key) exists or if KeeStore is registered with it.
- The program is the packaged executable (the AppImage itself when running as one). Development copies write a small script in `<user data>/browser-host` that starts Electron with `--native-messaging-host` and the same profile.
- Packaged builds rewrite their manifests at startup in case the app moved. Development copies do not.

### 18.2 Relay

The program runs as a relay if an argument is `--native-messaging-host`, starts with `chrome-extension://`, or is the Firefox extension id. It shows no window or Dock icon and relays whole messages between the browser (stdin/stdout) and the socket, without decrypting.

- If KeeStore is not running it retries every second, dropping messages.
- If an established connection closes, it exits, so the browser reports the disconnection and the extension starts a new session.
- It exits when stdin ends.

### 18.3 Transport

Framing on both sides: 4-byte little-endian length, then UTF-8 JSON, 4 MiB at most; a larger frame closes the connection.

Socket name: `keestore-<first 10 hex digits of SHA-256(user data path)>`. Windows: `\\.\pipe\<name>-<username>`. Linux: `<name>.sock` in `XDG_RUNTIME_DIR`, else the user data folder. macOS: in the per-user temporary folder. Mode 0600. A stale socket is removed on start.

### 18.4 Session and encryption

One session per connection. `change-public-keys` gives the extension's key (32 bytes) and a nonce (24 bytes); KeeStore creates a key pair and replies in clear with its public key, the version, `success: "true"` and the nonce + 1 (little-endian increment). It resets the association.

Every other message is `{ action, message, nonce, clientID }`, where `message` is a base64 NaCl box (X25519, XSalsa20-Poly1305). The reply is encrypted with the nonce + 1 and contains the parameters plus `version`, `success: "true"` and `nonce`. `requestID` is returned if given. Errors are in clear: `{ action, errorCode, error }`. An inner action that differs from the outer is refused.

Requests time out after 5 minutes, including the user's answer. They fail if the window closes or reloads. With no open database the reply is error 1, and `triggerUnlock` brings KeeStore to the front.

`get-logins`, `set-login`, `get-database-groups`, `create-new-group` and `get-totp` require a successful `associate` or `test-associate` in the session, and the group, `set-login` and `get-totp` requests also verify the database concerned (**D7**). The session keeps up to 100 connections the extension presented (the `id` and `key` of `test-associate`, the `keys` of `get-logins`, an accepted `associate`), and the request is refused with error 8 unless the database stores one of them with the same key. A key exchange and locking the last database clear them.

The server sends `database-unlocked` or `database-locked` to every session whenever the database that answers changes (tab switch, lock, unlock), so the extension tests its connection again. Locking resets associations.

### 18.5 Data in the database

As KeePassXC stores it:

- connection: database custom data `KPXC_BROWSER_<name>` = the extension's identity key; `_CREATED_<name>` = date;
- database hash: SHA-256, in hex, of the root UUID written as 32 lowercase hex digits;
- new logins: group "KeePassXC-Browser Passwords" (icon 1), created in the root when needed;
- additional URLs: fields `KP2A_URL`, `KP2A_URL_1`…; extra fields sent to the browser: names starting with `KPH: `;
- entry custom data: `BrowserHideEntry` = `true` hides it, `BrowserSkipAutoSubmit` is passed on, `KeePassXC-Browser Settings` holds JSON with `Allow` and `Deny` host lists (read and merged, never written by access requests).

### 18.6 Access decisions

Answers are remembered **on this computer** and never modify the database. Key: SHA-256 hex of `<root UUID>|<entry UUID>|<host>`, with UUIDs in base64. Since UUIDs are random and inside the encrypted file, settings do not reveal sites or logins. Value: allowed or denied.

A decision on this computer wins over the database's; in the database, Allow is read before Deny. An entry is sent without asking if every host concerned (the page's, and the form target's if given) is allowed. It is not sent if any is denied. Otherwise the user is asked. A decision made again counts as the newest.

### 18.7 URL matching

| Situation | Score |
|---|---|
| Same origin and path (query ignored) | 100 |
| Same host, page path starts with the entry's path (not `/`) | 90 |
| Same host | 80 |
| Page is on a subdomain of the entry's host | 60 |
| Otherwise | 0 |

A scheme written in the entry must be the page's; a port in the entry must match. An entry without a scheme is read as https but matches any scheme. The best of an entry's URLs counts. Excluded: the recycle bin, hidden entries, expired entries. Results are sorted by score, then title.

### 18.8 Actions

The active tab answers for "the" database. If it is locked, the first unlocked tab does.

| Action | Behavior |
|---|---|
| `get-databasehash` | hash |
| `associate` | `key` must be the session's key. Asks for a name ("Connect a Browser?"), warns if it exists, stores `idKey` (or `key`) |
| `test-associate` | checks the stored key for this name |
| `get-logins` | searches every unlocked database the extension's `keys` prove connected. Asks for undecided entries. Errors: 14 no URL, 8 not connected, 15 none found, 19 all denied. An entry with a one-time password has its current code in `totp` |
| `set-login` | without `uuid`: adds a login (title = host, with port) to the active database if connected, else the first connected one, in `groupUuid` or the browser group. With `uuid`: asks, then updates username and password, keeping history. Values containing `{REF:` are refused (34) |
| `generate-password` | opens the generator; one at a time per session |
| `get-database-groups` | the active database must be connected; tree without the recycle bin |
| `create-new-group` | the active database must be connected; path such as `Internet/Shops`; returns it if it exists, else asks and creates the missing groups |
| `lock-database` | replies, then saves and locks the active database |
| `get-totp` | the current code of the entry `uuid`, if a `get-logins` reply gave that entry to one of the session's connections since its database was unlocked, and it is not in the bin, hidden or expired. Otherwise an empty code, whatever the reason. Error 8 if no unlocked database is connected |
| anything else | error 12 |

Error codes: 1 database not opened, 2 hash not available, 3 client key missing, 4 cannot decrypt, 5 timeout, 6 cancelled or denied, 7 cannot encrypt, 8 association failed, 9 key change failed, 10 key not recognized, 11 no saved databases, 12 incorrect action, 13 empty message, 14 no URL, 15 no logins, 16 no groups, 17 cannot create group, 18 invalid UUID, 19 access to all entries denied, 34 references not allowed.

A change made by the browser is saved immediately, unless the user is editing in that database. After every question the app checks that the database is still open before replying.

### 18.9 Questions

Questions queue up, bring KeeStore to the front, and appear above any dialog without replacing it. Only one shows at a time. Esc refuses.

- **Connect a Browser?** Name this connection; **Deny**, **Connect**.
- **Allow Access to Logins?** Site; entries with checkboxes (all checked), usernames, and the database name if several are open; "Remember this decision on this computer" (checked); **Deny**, **Allow Selected**. Unchecked entries are denied. Deny denies all. Esc decides nothing and remembers nothing.
- **Update Login?** Entry, and the username change if any; **Cancel**, **Update**.
- **Create Group?** **Cancel**, **Create**.
- **Generate a Password for the Browser**: the generator.

## 19. Visual design

System fonts, 13 px. Monospace for passwords and UUIDs. Text is not selectable except values. Light and dark follow `prefers-color-scheme`, which the theme setting drives through `nativeTheme`; menus, dialogs and title bar follow too.

| Token | Light | Dark |
|---|---|---|
| bg | `#ffffff` | `#1e1e1e` |
| bg-alt (stripes) | `#f4f5f5` | `#242425` |
| sidebar | `#e9e9eb` | `#2a2a2c` |
| toolbar | `#ececec` | `#323234` |
| toolbar-border | `#d0d0d0` | `#141414` |
| panel | `#f6f6f6` | `#262628` |
| border | `#d8d8d8` | `#3a3a3c` |
| text | `#1d1d1f` | `#ececec` |
| text-dim | `#6e6e73` | `#9a9aa0` |
| text-faint | `#a1a1a6` | `#6a6a70` |
| accent / on accent | `#0a64d6` / `#ffffff` | `#2f7cf6` / `#ffffff` |
| selection-inactive | `#dcdcdc` | `#3a3a3d` |
| sidebar-selection | `#d2d2d6` | `#434347` |
| input-bg / input-border | `#ffffff` / `#c8c8cc` | `#1c1c1e` / `#4a4a4e` |
| button-bg / button-border | `#ffffff` / `#c5c5c8` | `#3a3a3c` / `#4a4a4e` |
| danger | `#d0322c` | `#ff5a52` |
| warning | `#c26a00` | `#f0a030` |
| badge | `#8e8e93` | `#6e6e73` |
| hover / pressed | black 7% / 12% | white 9% / 16% |
| shadow | `0 10px 40px` black 25% | `0 10px 40px` black 60% |

Strength colors: danger, warning, `#7cb342`, `#2e9d4b`.

Sizes: buttons 24 px high (large 30) with radius 6; fields at least 24 px with radius 5 and a 3 px accent focus ring at 30%; dialogs radius 12; tree rows 24 px with radius 5; tabs 26 px, 260 wide at most; toolbar buttons at least 56 wide with a 36 × 24 icon area. The backdrop is black at 25%. Segmented controls fill the chosen segment with the accent. Editing tints the inspector with 5% accent.

Entry and group icons are drawn in the text color at 75% opacity, so they work in both themes. Interface glyphs are line icons on a 24 × 24 grid, stroke 1.6, round caps and joins: add entry (key and plus), delete (bin), add group (folder and plus), save (disk), lock, inspector (circled i), search, eye, eye off, copy, dice, link, plus, minus, check, chevron, close, globe, sliders, warning, pin, tag, recent (clock), download.

**App icon:** source artwork in `scripts/icon/keestore-3.png`; `build/icon.png`, `icon.icns` and `icon.ico` for packaging, and a 256 px copy for the welcome view. These are project assets to keep: they cannot be rebuilt from this document.

## 20. Build, packaging and tests

| Command | Effect |
|---|---|
| `npm run dev` | run with hot reload |
| `npm run typecheck` | main and renderer type checks |
| `npm test` | unit tests |
| `npm run dist` | installers for the current system (`dist:mac`, `dist:win`, `dist:linux`) |

electron-builder: application id `io.github.keestore.app`, ASAR, output in `dist/`, association with `.kdbx` ("KeePass Database", editor).

| System | Output | Notes |
|---|---|---|
| macOS | dmg, zip | category productivity, hardened runtime |
| Windows | nsis | not one-click, folder can be chosen |
| Linux | AppImage, deb | category Utility |

CI (GitHub Actions, Node 22): on pushes to `main`, `v*` tags and pull requests, type check and test on Ubuntu, then package on macOS, Windows and Ubuntu. A `v*` tag creates a draft release with the installers. Builds are unsigned.

CI (Forgejo Actions): pushes to `main` and pull requests run the type check and the tests only. A manual run also builds the Linux and Windows (with Wine) x64 installers on a Linux runner, and the macOS installers on a Mac runner when the variable `MACOS_RUNNER` is `true`. A `v*` tag must match the version in `package.json`; it does the same, then publishes a release with the installers. A newer push to a branch cancels the run in progress; a tag's run is never cancelled.

### Required test coverage

The database layer is tested without the interface, using a small key derivation (1 MiB, 2 iterations, parallelism 1). Tests must cover:

- **Database:** create, edit, save, reopen; wrong password; key file; recycle bin then permanent deletion, surviving a save; duplicate, copy and paste; custom icons; UUID form.
- **Settings and history:** round trip, switching key derivation, master key change, restore, version limit.
- **Window state:** exact restoration, screen gone, title bar out of reach, too large, cleaning.
- **Generator:** length, sets, additional characters, only additional characters, preset cleaning.
- **One-time passwords:** RFC 6238 vectors for the three algorithms, Steam, countdown, every convention, refusals, round trips, keeping the convention and the address, removal, unreadable fields.
- **Search:** parsing, all terms, fields, prefixes, tags, protected fields, case, regular expressions, history, group, bin excluded, tag counts, pinned, recent.
- **Merge and export:** changes on both sides, changed master key, export with attachments and icons, emptying the bin, copying between databases.
- **Corrections:** every defect of section 21. D6 and D7 need the running app.
- **Browser:** URL scores, remembered and stored decisions, adding and updating logins, connections, hash, merging permissions, cleaning decisions.

End-to-end scripts drive the built app with playwright-core, each with its own `KEESTORE_USER_DATA` folder, and a fake extension that talks to the relay. They must never use the real profile or registrations.

### Acceptance checklist

A rebuild conforms when:

1. a database created in KeeStore opens in KeePassXC and the reverse, with entries, attachments, history and custom icons intact;
2. two computers editing the same synced file lose no edit;
3. killing the app during a save leaves a readable database and settings file;
4. the unmodified KeePassXC-Browser extension connects, fills, saves and updates logins;
5. allowing a site leaves the database file unchanged;
6. the window cannot read a file the user did not choose;
7. no network connection is made;
8. none of the defects of section 21 is present.

## 21. Corrected defects and limits

### Defects of 1.0.1, corrected in 1.0.2

A rebuild must follow the requirements. These are the points where 1.0.1 itself did not.

| # | Defect in 1.0.1 | Requirement |
|---|---|---|
| **D1** | With the bin enabled and "Create one when needed", no bin was created: deletion was permanent | 6.4 |
| **D2** | Removing an attachment and adding another with the same name in one edit kept the old content | 6.2 |
| **D3** | "Include in search: Disabled" was ignored | 6.3 |
| **D4** | Exporting a group, or pasting it into another database, dropped its expiry, autotype, search setting and custom data | 6.6 |
| **D5** | A removed browser connection or pinned search came back when merging, and pinned searches were merged as one list | 8.3 |
| **D6** | Closing the window during an edit, in an otherwise saved database, lost the edit without asking | 4 |
| **D7** | Browser requests for groups, and saving logins, did not verify the connection to the database concerned | 18.4 |
| **D8** | Error 34 had no text | 18.8 |

To check on each system: whether ⌘Backspace (macOS) and Delete (Windows, Linux), used as menu shortcuts for Delete, interfere with editing text.

### Limits

- A connection or pinned search removed elsewhere is recognized only by comparison with the file last read or written. If another app rewrites the file from an old copy, it comes back.
- A permission in the database, removed on one side, comes back after a merge if the other side has it.
- Saving replaces the file by renaming: a symbolic link is replaced by a file, and permissions are those of a new file. Database writes are not explicitly flushed to disk.
- Custom icons used by no entry or group are removed by a merge.
- Browsers installed as Snap or Flatpak cannot start the relay.
- `{REF:…}` field references are not resolved.

## 22. Out of scope

Not included. The first three are on the roadmap:

- autotype (limited under Wayland);
- passkeys in the browser;
- signed and notarized releases, automatic updates;
- KDB (KeePass 1) files, plugins, synchronization services, hardware keys, biometric unlock, sharing, importing other formats, Apple Silicon and universal macOS builds, translations.

---

## Appendix A: standard icons

The file stores only the index. Names are Font Awesome Free solid icons; (b) marks brands.

| | | | |
|---|---|---|---|
| 0 key | 1 globe | 2 triangle-exclamation | 3 server |
| 4 thumbtack | 5 comments | 6 puzzle-piece | 7 file-lines |
| 8 plug | 9 id-card | 10 file-circle-check | 11 camera |
| 12 wifi | 13 vault | 14 bolt | 15 barcode |
| 16 bookmark | 17 compact-disc | 18 desktop | 19 envelope |
| 20 gear | 21 clipboard-check | 22 file-circle-plus | 23 tv |
| 24 plug-circle-exclamation | 25 inbox | 26 floppy-disk | 27 hard-drive |
| 28 file-circle-question | 29 shield-halved | 30 terminal | 31 print |
| 32 table-cells-large | 33 rocket | 34 sliders | 35 network-wired |
| 36 box-archive | 37 building-columns | 38 windows (b) | 39 clock |
| 40 magnifying-glass | 41 flag | 42 memory | 43 trash-can |
| 44 note-sticky | 45 circle-xmark | 46 circle-info | 47 box |
| 48 folder | 49 folder-open | 50 file-zipper | 51 lock-open |
| 52 file-shield | 53 circle-check | 54 pen | 55 image |
| 56 book | 57 list | 58 user-lock | 59 wrench |
| 60 house | 61 star | 62 linux (b) | 63 feather |
| 64 apple (b) | 65 wikipedia-w (b) | 66 money-bill | 67 certificate |
| 68 blackberry (b) | | | |

An unknown index shows icon 0.

## Appendix B: window API and IPC channels

`window.keestore` also has `platform`. *Invoke* calls return a promise; *send* calls return nothing; *event* subscriptions return an unsubscribe function.

| Method | Channel | Kind | Notes |
|---|---|---|---|
| `openDatabaseDialog()` | `dialog:open-database` | invoke | path or null; allows the path |
| `saveDatabaseDialog(name)` | `dialog:save-database` | invoke | path or null; allows the path |
| `openKeyFileDialog()` | `dialog:open-keyfile` | invoke | `{ name, path, data }` or null |
| `saveKeyFileDialog(data)` | `dialog:save-keyfile` | invoke | path or null |
| `keyFileStatus(db)` | `keyfile:status` | invoke | `{ path, exists }` or null |
| `readRememberedKeyFile(db)` | `keyfile:read` | invoke | `{ name, data }` |
| `rememberKeyFile(db, path \| null)` | `keyfile:remember` | invoke | settings |
| `forgetAllKeyFiles()` | `keyfile:forget-all` | invoke | settings |
| `readDatabase(path)` | `fs:read-database` | invoke | bytes; adds to recent |
| `writeDatabase(path, data)` | `fs:write-database` | invoke | atomic; adds to recent |
| `saveAttachment(name, data)` | `dialog:save-attachment` | invoke | boolean |
| `openAttachmentDialog()` | `dialog:open-attachment` | invoke | `{ name, data }` or null |
| `openImageDialog()` | `dialog:open-image` | invoke | 2 MB at most |
| `showContextMenu(items)` | `menu:context` | invoke | chosen id or null |
| `getSettings()` / `setSettings(patch)` | `settings:get` / `settings:set` | invoke | settings |
| `copySecret(text)` / `copyText(text)` | `clipboard:copy-secret` / `clipboard:copy-text` | invoke | |
| `getBrowserHosts()` / `setBrowserHost(id, on)` | `browser:hosts` / `browser:set-host` | invoke | `[{ id, name, available, installed, otherHost }]` |
| `setDocumentState(state)` | `document:state` | send | `{ title, edited, open, browserDoc }` |
| `replyToBrowser(id, reply)` | `browser:reply` | send | `{ params }` or `{ error }` |
| `focusWindow()` | `window:focus` | send | |
| `watchFiles(paths)` | `fs:watch` | send | replaces the list |
| `onMenuCommand` | `menu:command` | event | command id |
| `onLockRequest` | `app:lock` | event | `idle`, `sleep`, `screen-lock` |
| `onOpenFile` | `app:open-file` | event | path |
| `onSettingsChanged` | `settings:changed` | event | settings |
| `onBrowserRequest` | `browser:request` | event | `{ id, action, message, connections }` |
| `onFileChanged` | `fs:changed` | event | path |

Menu commands: `new-database`, `open-database`, `save`, `save-as`, `close-database`, `lock`, `add-entry`, `add-group`, `delete`, `edit`, `duplicate`, `copy-item`, `paste-item`, `find`, `copy-username`, `copy-password`, `copy-totp`, `copy-url`, `toggle-inspector`, `password-generator`, `preferences`, `database-settings`, `next-tab`, `previous-tab`.

## Appendix C: messages

| Situation | Text |
|---|---|
| Saved | Saved |
| Merged while saving | Merged changes made elsewhere into *file* |
| Merged from disk | *file* was updated with changes made elsewhere |
| Cannot merge | *file* changed elsewhere and can’t be merged: *reason* |
| Master key differs | The file on disk now uses a different master key. |
| Save failed | *file* was not saved: *reason* (+ " Use Save As to keep your changes." for a master key) |
| Auto-lock failed | Auto-lock skipped for *file*: it could not be saved. |
| Copied | Password copied — clears in *n*s · Password copied · One-time code copied — clears in *n*s · One-time code copied · Username copied · URL copied · *label* copied |
| Empty field | Nothing to copy |
| Items | Entry copied · Group copied · Entry pasted · Group pasted |
| One-time password | The one-time password secret is not valid: it was not changed |
| Root or bin | This group can’t be copied · This group can’t be duplicated |
| Bin | The recycle bin is empty · *n* items deleted for good |
| History | Version restored |
| Export | “*name*” exported |
| Attachment | Attachment saved |
| Image | The image is larger than 2 MB. · This file is not an image KeeStore can read. |
| Key file | Only a key file chosen in KeeStore can be remembered. · No key file is remembered for this database. |
| Argon2 | Argon2 version 1.0 databases are not supported. |
