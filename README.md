# KeeStore

A cross-platform KeePass-compatible password manager, runs on **macOS, Windows and Linux**.

KeeStore opens and saves standard `.kdbx` files (KDBX 3.1 and 4), so it works alongside KeePass, KeePassXC, MacPass, KeeWeb and the mobile KeePass apps.

> **Version 1.0.** As with any password manager, keep a backup of your databases.

## Why another KeePass client?

User interfaces for KeePass databases are often cluttered and confusing. KeeStore is designed to be simple, fast and secure, with a modern interface that follows the conventions of the operating system.
Preserve your existing databases and workflow, but with a better experience.


## Features

- Open, create, lock and save KDBX databases with a password, a key file, or both
- Several databases open at once, each in its own tab. Each tab keeps its own selection and search, and you can copy entries and groups from one database to another
- Works with databases in a synced folder (iCloud Drive, Dropbox, OneDrive, Google Drive, Nextcloud…): when another computer changes the file, KeeStore merges those changes in, and keeps any edits you haven't saved yet. Saving merges first too, so nobody's changes are lost
- Saving never overwrites changes saved elsewhere in the meantime: KeeStore merges them and saves again
- A database file you can't write to opens read only: you can look, search, copy and auto-type, and Save As keeps a copy you can change
- Undo and redo (⌘/Ctrl+Z) of edits, additions, deletions and moves of entries and groups. Undoing an edit keeps every version in the history
- New databases use KDBX 4 with Argon2id (64 MiB, 4 iterations)
- Export a group, with its subgroups, to a new database protected by its own master key
- Standard icons that match those of other KeePass apps, all on one page with your custom icons below them
- Custom icons: shows the icons other apps store in the database (KeePassXC's website icons, for example), and lets you add your own from an image file
- Entry history: view any earlier version of an entry, restore it (the current version is kept in the history), or delete it
- Several URLs per entry: the browser extension and searches look at all of them
- The inspector shows the full path of an entry's group (General › Business › IT); click a group to go to it
- Tags as chips: type a comma or Enter to add one, pick from the tags the database already has, click a tag to change it
- Entry colors: give an entry a text color and a background color (Custom tab) to make it stand out in the list. They are the colors KeePass and KeePassXC use, so they show there too
- Drop files on an entry, in the list or the inspector, to attach them, without opening an edit. Attachments are meant for small files, such as keys and certificates: KeeStore asks first above 1 MB
- Custom fields keep their line breaks, get a name of their own as you add them, suggest the names the database already uses, and ask before being removed
- Attachments: preview text, images, audio and video inside KeeStore, open a file in its usual application (it is deleted when you lock or close the database), or save it. A paper clip in the entry list shows which entries have attachments
- Links in notes open in your browser, and notes can be shown in a fixed-width font. **Preview** shows long notes in a larger window
- Select several entries or groups to move or delete them, or several entries to copy them
- Put groups in the order you want: drag a group above, below or into another one, or use Move Up and Move Down (⌘/Ctrl+Alt+↑ and ↓). Other KeePass apps show the same order
- The inspector stays on the tab you chose (General, Custom, Files…) as you go from entry to entry
- The sidebar has two parts that scroll on their own, Searches & Tags and the groups, with a divider you can drag between them
- An **Actions** button on the toolbar opens the menu of the selected entry or group, the same as a right-click, and a **Database** button opens the database settings
- Entry templates: choose a group of templates, and create entries from them in the selected group. Templates made with KeePass's KPEntryTemplates plugin keep their field order, labels and dividers
- The groups you expand or collapse are saved with the next change to the database
- In English and French, following the system's language or your choice. The language changes at once, without a restart
- Settings in four categories: General, Security, Browser, SSH Agent. In every dialog, the title and the buttons stay in sight while the content scrolls, and × closes it
- Database settings: name, description, default username, master key (password and/or key file), encryption (AES-256 or ChaCha20), key derivation (Argon2id, Argon2d or AES-KDF, with an unlock-time test), upgrade from KDBX 3.1, recycle bin, templates group and history limits
- Browser integration with the [KeePassXC-Browser](https://github.com/keepassxreboot/keepassxc-browser) extension (see below)
- Passkeys: create and use passkeys on websites through the browser extension. They are stored in your database the way KeePassXC stores them, so other KeePass apps can use them too
- Password generator with a strength meter and presets: keep several sets of options (length, character sets, look-alike characters, additional characters) and switch between them. Default is always there; check "Select when the generator opens" on the preset you use most. Presets are kept in the database, so they follow it to every computer where KeeStore opens it. A password generated for the browser stays in the generator's "Not Saved Yet" list until a login holds it, so you can save it as an entry if the browser doesn't
- One-time codes (TOTP, including Steam): set up from a secret key or an `otpauth://` address, shown with a countdown and copied with one click. While editing, the entry shows the code at once, so you can give a site its first code before saving; the settings are in a popup. Reads the formats of KeePassXC, KeePass 2 and the older plugins, and keeps the one an entry uses
- Copied passwords and one-time codes are cleared from the clipboard after a delay (30 s by default). A countdown shows the time left, and a click on it clears the clipboard at once. On macOS, they stay on this Mac
- Auto-type: types the username and password into the application behind KeeStore, on macOS, Windows and Linux (X11), with sequences per entry or group, and windows per entry: give a window title (`*` for any text) and the search panel finds the entry as soon as you open it over that window
- Search panel: a shortcut from any application (⌥⌘K on macOS, Ctrl+Alt+K on Windows and Linux) brings up a small search box over the application you are in. Type a few letters, press Enter to auto-type the entry into that application, or copy its fields with the buttons under the results. Entries with a one-time code show it on their row, with its countdown: click it to copy. It works from the keyboard alone: Tab goes from the searches to the tags, the results and the actions, ← → choose in a row, Enter uses it
- A stripe under the toolbar reminds you when a database has unsaved changes, with a Save button. Or let KeeStore save on its own after each change (Settings > General > Save automatically): the Save button then shows Saved, Saving… or Not Saved
- SSH keys kept in entries and given to the system's SSH agent while the database is unlocked, with the settings of KeePassXC and KeeAgent: on macOS and Linux the agent of `SSH_AUTH_SOCK`, on Windows the OpenSSH agent, Pageant (PuTTY), or both. Keys in the OpenSSH format or in PEM (`BEGIN RSA PRIVATE KEY`, PKCS#8, `BEGIN EC PRIVATE KEY`)
- Unlock again with Touch ID on macOS, during a session
- Searches for expired entries, weak passwords, one-time codes, SSH keys and passkeys, with a warning when entries have expired
- Load an entry's icon from its site, only when you ask
- Can reopen the last database on launch
- Auto-lock after idle time, on sleep and when the screen locks

## Installing

Download the file for your system from the releases page:

| System | File | How to install |
|---|---|---|
| macOS | `KeeStore-1.12.0.dmg` | Open it and drag KeeStore to Applications. (`KeeStore-1.12.0-mac.zip` holds the same app.) |
| Windows | `KeeStore Setup 1.12.0.exe` | Run it. You can choose the folder, and whether to install for you or for all users. |
| Linux (Ubuntu, Debian) | `keestore_1.12.0_amd64.deb` | `sudo apt install ./keestore_1.12.0_amd64.deb` |
| Linux (any) | `KeeStore-1.12.0.AppImage` | `chmod +x KeeStore-1.12.0.AppImage`, then run it. On Ubuntu 22.04 and later, install `libfuse2` first (`libfuse2t64` on 24.04). |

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
| Copy one-time code | ⌘T | Ctrl+T |
| Copy URL | ⌘U | Ctrl+U |
| Auto-type the selected entry | ⇧⌘V | Ctrl+Shift+V |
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
| Search panel, from any application | ⌥⌘K | Ctrl+Alt+K |

## Searching

Type words to find entries containing all of them. Click the magnifier for the search options; click the pin at the right of the field to save the search in the database.

| Query | Finds |
|---|---|
| `git alice` | entries containing both words in any checked field |
| `"my bank"` | the exact phrase |
| `tag:work` | entries tagged exactly "work" (`tag:"two words"` for tags with spaces) |
| `title:bank` `user:alice` `url:github` `notes:pin` | the word in that field only |
| `title:=Gmail` `title:="My Bank"` | a field that is exactly the text (`user:=""` for an empty one) |
| `is:expired` `is:weak` `has:totp` `has:ssh` `has:passkey` | expired entries, weak passwords, entries with a one-time code, an SSH key or a passkey |
| `"API key":abc` | a custom field, by its name |
| `pass:abc` | the password (only with "Passwords and protected fields" checked) |

A prefix searches its field even when that field is unchecked in the options. Anything else before a colon, such as `https://`, is plain text. A search counts as recent when you press Enter or open one of its results.

### Search panel

Press ⌥⌘K (macOS) or Ctrl+Alt+K (Windows, Linux) in any application, or choose Window > Search Panel. A search box comes up over the application you are in, with your pinned and predefined searches and your tags under it. It searches every unlocked database; if they are locked, you can unlock one from the panel.

| Key | In the search panel |
|---|---|
| ↑ ↓ | Choose an entry |
| Enter | Auto-type it into the application you came from |
| ⌘B / ⇧⌘C / ⌘T / ⌘U (Ctrl on Windows and Linux) | Copy the username, password, one-time code or URL |
| ⌘O | Open the URL in the browser |
| ⌘E / ⌘Return | Edit the entry, or show it, in the KeeStore window |
| Esc | Close the panel |

Opened over a window that one of your entries names in its Windows list (Edit, General tab, under Autotype), the panel lists those entries at once under "For this window": press Enter to type the first one, with that window's sequence if it has one. A title pattern matches the whole title, case ignored, `*` standing for any text; `//…//` is a regular expression. To also find entries whose title or website appears in the window's title, turn on "Match window titles with entry titles" in Settings > General. On macOS this needs the permission to type that auto-type already uses; under Wayland it is not available.

Entries with a one-time code show the code and the seconds left on their row; click the code to copy it. To keep codes off the screen, turn off "Show one-time codes in the search panel" in Settings > General. Right-click a result for the auto-type variants. The shortcut can be changed or turned off in Settings > General. Under Wayland, where applications cannot set a global shortcut, add one in the desktop's keyboard settings that runs `keestore --search-panel`. KeeStore must be running for the panel to open.

## Databases in a synced folder

KeeStore checks every open database file for changes made by another app or computer, every couple of seconds. When the file changes, KeeStore merges it into what you have open, entry by entry, the way KeePass does: the most recently modified version of each entry wins, earlier versions stay in its history, and deletions are applied. Your unsaved edits stay unsaved, and nothing is written back until you save (or until auto-save does, if you turned it on). When you save, KeeStore reads the file once more and merges any changes it hasn't seen yet before writing.

If the file on disk now has a different master key, KeeStore can't merge it. It tells you once, and Save refuses to overwrite that file: use **Save As** to keep your changes in another file.

## Saving

A database with unsaved changes shows a dot on its tab, "Edited" in the window title, and an amber stripe under the toolbar with a **Save** button. Close the stripe with ×: it comes back at your next change, or ten minutes later if the database is still unsaved. When a save fails, the stripe says why, with **Retry**.

To save without thinking about it, choose **Settings > General > Save automatically: After each change**. KeeStore then saves two seconds after your last change, merging changes made elsewhere first, and never in the middle of an edit: it waits for **Done**. It is off by default, because each save rewrites the whole file, and a synced folder keeps every version.

## Browser integration

KeeStore works with the official KeePassXC-Browser extension for Chrome, Chromium, Edge, Brave, Vivaldi and Firefox. It speaks the same protocol as KeePassXC, so the extension needs no changes.

1. In KeeStore, open Settings, turn on **Browser integration** and check your browsers.
2. Install KeePassXC-Browser in the browser, open a database in KeeStore, and click **Connect** in the extension. Give the connection a name when KeeStore asks.
3. The first time a site asks for a login, KeeStore asks you which entries it may use. With **Remember this decision on this computer** checked (the default), it doesn't ask again for those logins on that site.

With several databases open, the extension finds logins in every unlocked database it is connected to, and saves new logins in the database of the active tab. Connecting, groups and locking apply to the active tab.

What the extension can do once connected: fill logins, save new logins (into the "KeePassXC-Browser Passwords" group, or a group you pick), update a password (KeeStore asks first and keeps the old one in the entry history), fill one-time codes (TOTP), only for logins you allowed it to fill, generate passwords, lock the database, and create and use passkeys (see below).

KeeStore stores connections in the database, so a database works with both apps. Your answers to access requests are remembered on each computer instead, so allowing a site never changes the database; clear them in **Settings → Browser**. Permissions KeePassXC stored in the database still apply, unless you decided otherwise on this computer. Only one app can be the extension's host at a time: when KeePassXC is registered for a browser, KeeStore backs up its registration and puts it back when you uncheck that browser.

How it works: the browser starts KeeStore's program as a small relay with no window (on Windows, a script that KeeStore writes in its data folder, run by Windows PowerShell). The relay forwards the extension's messages over a local socket (a named pipe on Windows) that only your user account can open, to the KeeStore window you already have open. Messages are encrypted end to end between the extension and that window with NaCl (X25519, XSalsa20-Poly1305). Browsers installed as Snap or Flatpak packages on Linux cannot start outside programs, so the integration does not work with them.

### Passkeys

KeeStore creates and uses passkeys for websites, as KeePassXC does. First turn on passkeys in the extension's settings: they are off there by default.

- When a site offers to create a passkey, KeeStore asks **Create a Passkey?** with the site and your username. Save it as a new entry in the "KeePassXC-Browser Passkeys" group, or add it to the site's existing entry.
- When a site asks you to sign in with a passkey, KeeStore asks **Sign In with a Passkey?** every time, and lists the site's passkeys to choose from.
- Passkeys are kept in the entry's fields, under the names KeePassXC uses, so the same database works in KeePassXC, Strongbox and KeePassDX. The entry shows the passkey's site and username, never its private key. To remove a passkey, edit the entry: the site will then refuse it.
- A site's own two-step check, such as Google's "approve" step, asks for security keys or phones the site already knows. KeeStore has none of those, so the browser takes over there.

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
- KeeStore makes no network request, except to an entry's own site when you click **Load from URL**.
- Saves are atomic: KeeStore writes a temporary file, then renames it over the database.
- Settings (`settings.json` in the app's data folder) hold no secrets, but they do list recent files, remembered key file locations and recent searches, in plain text. Remembered browser decisions are stored as hashes that don't reveal the site or the login. Clear them in Settings and from the sidebar's right-click menu.
- Passwords are stored in memory as kdbxweb `ProtectedValue`s. JavaScript strings cannot be wiped from memory, so unlocked secrets can stay in the process until garbage collection. Lock the database when you step away.

## Roadmap

- A global auto-type shortcut that finds the entry by window title. Under Wayland, Linux restricts typing into other apps, so support there will be limited.
- Signed and notarized releases, and auto-update

## Credits and licence

KeeStore is free software under the **MIT License**. See [LICENSE](LICENSE).

- The entry and group icons are drawn with [Font Awesome Free](https://fontawesome.com) by Fonticons, Inc. The icons are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and the code under MIT.
- The KDBX format support comes from [kdbxweb](https://github.com/keeweb/kdbxweb) (MIT), with Argon2 from [hash-wasm](https://github.com/Daninet/hash-wasm) (MIT).
- Calls to the system use [koffi](https://koffi.dev) (MIT), and SSH key passphrases [bcrypt-pbkdf](https://github.com/joyent/node-bcrypt-pbkdf) (BSD).
- The browser integration uses [TweetNaCl.js](https://github.com/dchest/tweetnacl-js) (public domain) and is compatible with the [KeePassXC-Browser](https://github.com/keepassxreboot/keepassxc-browser) protocol. KeeStore contains no KeePassXC code.
- The layout is inspired by [MacPass](https://github.com/MacPass/MacPass). KeeStore is an independent project, shares no code with MacPass and is not affiliated with it.
