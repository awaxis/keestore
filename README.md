# KeeStore

A cross-platform KeePass-compatible password manager, runs on **macOS, Windows and Linux**.

KeeStore opens and saves standard `.kdbx` files (KDBX 3.1 and 4), so it works alongside KeePass, KeePassXC, MacPass, KeeWeb and the mobile KeePass apps.

> **Version 1.0.** As with any password manager, keep a backup of your databases.

## Why another KeePass client?

User interfaces for KeePass databases are often cluttered and confusing. KeeStore is designed to be simple, fast and secure, with a modern interface that follows the conventions of the operating system.
Preserve your existing databases and workflow, but with a better experience.


## Features

- Open, create, lock and save KDBX databases with a password, a key file, or both
- **File → Open Recent** lists the last ten databases, as the start screen does
- Several databases open at once, each in its own tab. Each tab keeps its own selection and search, and you can copy entries and groups from one database to another
- Works with databases in a synced folder (iCloud Drive, Dropbox, OneDrive, Google Drive, Nextcloud…): when another computer changes the file, KeeStore merges those changes in, and keeps any edits you haven't saved yet. Saving merges first too, so nobody's changes are lost
- New databases use KDBX 4 with Argon2id (64 MiB, 4 iterations)
- Group tree with entry counts, drag-and-drop moves and a recycle bin. Right-click the recycle bin to empty it
- Export a group, with its subgroups, to a new database protected by its own master key
- Search field in the toolbar (above the entry list when the toolbar is hidden), with options: which fields to search (title, username, website, notes, custom fields, tags), case-sensitive, regular expressions, passwords and protected fields, history, and the selected group only. Field prefixes such as `tag:work` or `user:alice` search one field (see below)
- **Searches & Tags** at the top of the sidebar: pinned searches (saved in the database), your last ten searches (kept on this computer only), and every tag. Click one to run it
- Remembers the key file of each database if you want it to (off by default; choose per database on the unlock screen, and clear them all in Settings). Only the file's location is stored, never its contents
- Sortable entry list with resizable columns. Right-click the header to show or hide columns, or to fit them to the window instead of scrolling sideways. Double-click a username, password or URL cell to copy it
- Copy, paste and duplicate entries and whole groups
- Right-click menus in the group tree, the entry list and the toolbar
- Custom icons: shows the icons other apps store in the database (KeePassXC's website icons, for example), and lets you add your own from an image file
- Resizable sidebar and inspector
- Inspector tabs: General, Files (attachments), Custom fields, History
- Entry history: view any earlier version of an entry, restore it (the current version is kept in the history), or delete it
- Settings in three tabs: General, Security, Browser
- Database settings: name, description, default username, master key (password and/or key file), encryption (AES-256 or ChaCha20), key derivation (Argon2id, Argon2d or AES-KDF, with an unlock-time test), upgrade from KDBX 3.1, recycle bin and history limits
- Browser integration with the [KeePassXC-Browser](https://github.com/keepassxreboot/keepassxc-browser) extension (see below)
- Password generator with a strength meter and presets: keep several sets of options (length, character sets, look-alike characters, additional characters) and switch between them. Default is always there; check "Select when the generator opens" on the preset you use most
- Copied passwords are cleared from the clipboard after a delay (30 s by default)
- Auto-lock after idle time, on sleep and when the screen locks
- Light and dark themes: follow the OS, or choose one in Settings

## Installing

Download the file for your system from the releases page:

| System | File | How to install |
|---|---|---|
| macOS | `KeeStore-1.0.1.dmg` | Open it and drag KeeStore to Applications. (`KeeStore-1.0.1-mac.zip` holds the same app.) |
| Windows | `KeeStore Setup 1.0.1.exe` | Run it. You can choose the folder, and whether to install for you or for all users. |
| Linux (Ubuntu, Debian) | `keestore_1.0.1_amd64.deb` | `sudo apt install ./keestore_1.0.1_amd64.deb` |
| Linux (any) | `KeeStore-1.0.1.AppImage` | `chmod +x KeeStore-1.0.1.AppImage`, then run it. On Ubuntu 22.04 and later, install `libfuse2` first (`libfuse2t64` on 24.04). |

KeeStore opens `.kdbx` files you double-click once it is installed.

### The first time you open it

The 1.0 releases are not signed yet, so your system warns you the first time:

- **macOS:** "KeeStore can't be opened" or "Apple could not verify…". Click **Done**, open **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to KeeStore, then confirm. You only do this once.
- **Windows:** "Windows protected your PC" (SmartScreen). Click **More info**, then **Run anyway**.
- **Linux:** no warning.

### Updating

KeeStore doesn't update itself yet. Download the new version and install it over the old one; your settings and databases are kept.

### Uninstalling

If you turned on browser integration, uncheck your browsers in **Settings → Browser** first: KeeStore then puts back KeePassXC's registration if it replaced it. Then remove the app (drag it to the Trash on macOS, **Settings → Apps** on Windows, `sudo apt remove keestore` for the .deb, or delete the AppImage).

Your databases are never stored inside the app. KeeStore's settings (recent files, presets, remembered key file locations) are in:

- macOS: `~/Library/Application Support/KeeStore`
- Windows: `%APPDATA%\KeeStore`
- Linux: `~/.config/KeeStore`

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
| Database settings | ⇧⌘, | Ctrl+Shift+, |
| Next / previous database tab | ⌃Tab / ⌃⇧Tab | Ctrl+Tab / Ctrl+Shift+Tab |

## Searching

Type words to find entries containing all of them. Click the magnifier for the search options; click the pin at the right of the field to save the search in the database.

| Query | Finds |
|---|---|
| `git alice` | entries containing both words in any checked field |
| `"my bank"` | the exact phrase |
| `tag:work` | entries tagged exactly "work" (`tag:"two words"` for tags with spaces) |
| `title:bank` `user:alice` `url:github` `notes:pin` | the word in that field only |
| `"API key":abc` | a custom field, by its name |
| `pass:abc` | the password (only with "Passwords and protected fields" checked) |

A prefix searches its field even when that field is unchecked in the options. Anything else before a colon, such as `https://`, is plain text. A search counts as recent when you press Enter or open one of its results.

## Databases in a synced folder

KeeStore checks every open database file for changes made by another app or computer, every couple of seconds. When the file changes, KeeStore merges it into what you have open, entry by entry, the way KeePass does: the most recently modified version of each entry wins, earlier versions stay in its history, and deletions are applied. Your unsaved edits stay unsaved, and nothing is written back until you save. When you save, KeeStore reads the file once more and merges any changes it hasn't seen yet before writing.

If the file on disk now has a different master key, KeeStore can't merge it. It tells you once, and Save refuses to overwrite that file: use **Save As** to keep your changes in another file.

## Browser integration

KeeStore works with the official KeePassXC-Browser extension for Chrome, Chromium, Edge, Brave, Vivaldi and Firefox. It speaks the same protocol as KeePassXC, so the extension needs no changes.

1. In KeeStore, open Settings, turn on **Browser integration** and check your browsers.
2. Install KeePassXC-Browser in the browser, open a database in KeeStore, and click **Connect** in the extension. Give the connection a name when KeeStore asks.
3. The first time a site asks for a login, KeeStore asks you which entries it may use. With **Remember this decision on this computer** checked (the default), it doesn't ask again for those logins on that site.

With several databases open, the extension finds logins in every unlocked database it is connected to, and saves new logins in the database of the active tab. Connecting, groups and locking apply to the active tab.

What the extension can do once connected: fill logins, save new logins (into the "KeePassXC-Browser Passwords" group, or a group you pick), update a password (KeeStore asks first and keeps the old one in the entry history), generate passwords, and lock the database. TOTP codes and passkeys are not supported yet.

KeeStore stores connections in the database the same way KeePassXC does, so a database works with both apps. Your answers to access requests are remembered on each computer instead, so allowing a site never changes the database; clear them in **Settings → Browser**. Permissions KeePassXC stored in the database still apply, unless you decided otherwise on this computer. Only one app can be the extension's host at a time: when KeePassXC is registered for a browser, KeeStore backs up its registration and puts it back when you uncheck that browser.

How it works: the browser starts KeeStore's program as a small relay with no window. The relay forwards the extension's messages over a local socket (a named pipe on Windows) that only your user account can open, to the KeeStore window you already have open. Messages are encrypted end to end between the extension and that window with NaCl (X25519, XSalsa20-Poly1305). Browsers installed as Snap or Flatpak packages on Linux cannot start outside programs, so the integration does not work with them.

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
  browser/      KeePassXC-Browser protocol: native messaging relay, encrypted session server, browser registration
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
- Settings (`settings.json` in the app's data folder) hold no secrets, but they do list recent files, remembered key file locations and recent searches, in plain text. Remembered browser decisions are stored as hashes that don't reveal the site or the login. Clear them in Settings and from the sidebar's right-click menu.
- Passwords are stored in memory as kdbxweb `ProtectedValue`s. JavaScript strings cannot be wiped from memory, so unlocked secrets can stay in the process until garbage collection. Lock the database when you step away.

## Roadmap

- Autotype (global hotkey, window matching). Under Wayland, Linux restricts typing into other apps, so support there will be limited.
- TOTP codes
- TOTP codes and passkeys in the browser integration
- Signed and notarized releases, and auto-update

## Credits and licence

KeeStore is free software under the **MIT License**. See [LICENSE](LICENSE).

- The entry and group icons are drawn with [Font Awesome Free](https://fontawesome.com) by Fonticons, Inc. The icons are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and the code under MIT.
- The KDBX format support comes from [kdbxweb](https://github.com/keeweb/kdbxweb) (MIT), with Argon2 from [hash-wasm](https://github.com/Daninet/hash-wasm) (MIT).
- The browser integration uses [TweetNaCl.js](https://github.com/dchest/tweetnacl-js) (public domain) and is compatible with the [KeePassXC-Browser](https://github.com/keepassxreboot/keepassxc-browser) protocol. KeeStore contains no KeePassXC code.
- The layout is inspired by [MacPass](https://github.com/MacPass/MacPass). KeeStore is an independent project, shares no code with MacPass and is not affiliated with it.
