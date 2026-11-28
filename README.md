# KeeStore

A KeePass-compatible password manager for **macOS, Windows and Linux**, with a three-pane interface inspired by [MacPass](https://github.com/MacPass/MacPass).

KeeStore opens and saves standard `.kdbx` files (KDBX 3.1 and 4), so it works alongside KeePass, KeePassXC, MacPass, KeeWeb and the mobile KeePass apps.

> **Status: early development (0.1).** Back up your databases before you use KeeStore on them.

## Why another KeePass client?

MacPass has a clear, three-pane layout, but it only runs on macOS. KeeStore keeps that layout on every desktop OS and adds a few behaviours:

- **One click selects a group.** The disclosure triangle opens and closes it. Nothing needs a double-click.
- **Group details show in the inspector.** Selecting a group shows its notes, expiry and autotype settings right away.
- **Read-only while browsing.** Entries and groups only become editable after you click **Edit** (⌘E / Ctrl+E). **Done** applies the changes and **Cancel** or Esc throws them away. If you select another item with edits pending, KeeStore asks what to do with them.
- **The toolbar is yours to arrange.** It can sit at the top or the bottom, show icons with text or icons only, or be hidden (View → Toolbar, right-click the toolbar, or Settings).

## Features (0.1)

- Open, create, lock and save KDBX databases with a password, a key file, or both
- New databases use KDBX 4 with Argon2id (64 MiB, 4 iterations)
- Group tree with entry counts, drag-and-drop moves and a recycle bin
- Sortable entry list with resizable columns. Right-click the header to show or hide columns, or to fit them to the window instead of scrolling sideways. Double-click a username, password or URL cell to copy it
- Copy, paste and duplicate entries and whole groups
- Right-click menus in the group tree, the entry list and the toolbar
- Custom icons: shows the icons other apps store in the database (KeePassXC's website icons, for example), and lets you add your own from an image file
- Resizable sidebar and inspector
- Inspector tabs: General, Files (attachments), Custom fields, History
- Password generator with a strength meter
- Copied passwords are cleared from the clipboard after a delay (30 s by default)
- Auto-lock after idle time, on sleep and when the screen locks
- Light and dark themes that follow the OS

## Keyboard shortcuts

| Action | macOS | Windows / Linux |
|---|---|---|
| Copy password | ⌘C (in the entry list) or ⇧⌘C | Ctrl+C (in the entry list) or Ctrl+Shift+C |
| Copy username | ⌘B | Ctrl+B |
| Copy URL | ⌘U | Ctrl+U |
| Edit selected item | ⌘E or Return | Ctrl+E or Enter |
| Duplicate entry or group | ⌘D | Ctrl+D |
| Copy entry or group | ⌥⌘C (⌘C in the group tree) | Ctrl+Alt+C (Ctrl+C in the group tree) |
| Paste entry or group | ⌘V (in the list or tree) | Ctrl+V (in the list or tree) |
| Cancel editing | Esc | Esc |
| Add entry / group | ⌘N / ⌥⌘N | Ctrl+N / Ctrl+Alt+N |
| Find | ⌘F | Ctrl+F |
| Save | ⌘S | Ctrl+S |
| Lock | ⌘L | Ctrl+L |
| Toggle inspector | ⌘I | Ctrl+I |
| Password generator | ⌘G | Ctrl+G |

## Development

Requires Node.js 22 or later.

```bash
npm install
npm run dev          # run with hot reload
npm test             # unit tests for the database layer
npm run typecheck
npm run dist         # build installers for the current OS into dist/
```

### Project layout

```
src/main/       Electron main process: windows, menus, file access, clipboard, auto-lock
src/preload/    The small API the window may call (contextBridge)
src/shared/     Types shared by both sides
src/renderer/   React UI
  src/kdbx/     Database layer on top of kdbxweb (no UI code, unit-tested)
  src/components, src/views
tests/          Vitest tests
```

### Security model

- The window runs sandboxed with context isolation, no Node.js access, a strict Content Security Policy and no remote content. It cannot navigate away or open new windows.
- Decryption happens in the window, using [kdbxweb](https://github.com/keeweb/kdbxweb) with Argon2 from [hash-wasm](https://github.com/Daninet/hash-wasm). The main process only reads and writes files. It refuses any path the user did not choose in a dialog, open from the OS, or have in the recent-files list.
- Saves are atomic: KeeStore writes a temporary file, then renames it over the database.
- Passwords are stored in memory as kdbxweb `ProtectedValue`s. JavaScript strings cannot be wiped from memory, so unlocked secrets can stay in the process until garbage collection. Lock the database when you step away.

## Roadmap

- Autotype (global hotkey, window matching). Under Wayland, Linux restricts typing into other apps, so support there will be limited.
- TOTP codes
- Database settings (name, KDF parameters, recycle bin, history limits) and changing the master key
- Restoring an entry from its history, and merging changes when the file changed on disk
- Signed and notarized releases, and auto-update

## Credits and licence

KeeStore is free software under the **MIT License**. See [LICENSE](LICENSE).

- The entry and group icons are drawn with [Font Awesome Free](https://fontawesome.com) by Fonticons, Inc. The icons are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and the code under MIT.
- The KDBX format support comes from [kdbxweb](https://github.com/keeweb/kdbxweb) (MIT), with Argon2 from [hash-wasm](https://github.com/Daninet/hash-wasm) (MIT).
- The layout is inspired by [MacPass](https://github.com/MacPass/MacPass). KeeStore is an independent project, shares no code with MacPass and is not affiliated with it.
