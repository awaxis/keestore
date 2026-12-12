# KeeStore specifications: build, tests and internal API

Part of the [specifications](../SPECIFICATIONS.md).

**Git flow and versions:**

- **Main and snapshots:** `main` holds the next release. Its version is the next minor version with a `-snapshot` suffix, for example `1.14.0-snapshot`. Builds made between releases (manual CI runs) can then be told apart from the release. In SemVer, `1.14.0-snapshot` comes before `1.14.0`.
- **Changes:** each CR or bug gets its own branch from `main`, for example `cr-056-qr-paste`. Push the branch so it can be continued from another computer. Pull with `--ff-only` before continuing on it, and rebase local commits if the branch has moved on in the meantime. When the change is done, `main` is fast-forwarded to the branch and the branch is deleted.
- **Release:** on `main`, set the version to the release (`1.14.0`) and commit it with `docs/release-notes/v1.14.0.md`. Tag that commit `v1.14.0`, then set the version to the next snapshot (`1.15.0-snapshot`) and commit. A `release/*` branch is optional: use one only to stabilise a release candidate while features keep landing on `main`.
- **Hotfix:** create a `hotfix/*` branch from the release tag, for example `v1.14.0`, and set the version to the next patch (`1.14.1`). Commit the fix and tag `v1.14.1`. Then cherry-pick the fix onto `main`, so the next minor release includes it; the snapshot version on `main` is left unchanged.
- **Caveat:** dpkg may treat `1.14.0-snapshot` as newer than `1.14.0`, because of the hyphen. Check this before installing snapshot `.deb` packages over releases.

## 20. Build, packaging and tests

| Command | Effect |
|---|---|
| `npm run dev` | run with hot reload; first installs Electron if it is missing or belongs to another system |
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

CI (Forgejo Actions): pushes to `main` and pull requests run the type check and the tests only. A manual run also builds the Linux and Windows (with Wine) x64 installers on a Linux runner, and the macOS installers on a Mac runner when the variable `MACOS_RUNNER` is `true`. A `v*` tag must match the version in `package.json`; it does the same, then publishes a release with the installers, whose description is `docs/release-notes/<tag>.md` (the text of the release notes, committed with each release); the release fails before publishing if that file is missing or empty. The Mac runner is a forgejo-runner on a Mac, registered with the label `macos-latest:host`, whose jobs run on the Mac itself, without containers. A newer push to a branch cancels the run in progress; a tag's run is never cancelled.

Every package has the koffi library of its own system (3.6). npm installs only that of the system it runs on: packages are built on their system and architecture, except the Windows installer of Forgejo, whose job first downloads the library. `scripts/after-pack.cjs` fails the build if the library is missing or not the expected one.

### Required test coverage

The database layer is tested without the interface, using a small key derivation (1 MiB, 2 iterations, parallelism 1). Tests must cover:

- **Database:** create, edit, save, reopen; wrong password; key file; recycle bin then permanent deletion, surviving a save; duplicate, copy and paste; custom icons; UUID form.
- **Settings and history:** round trip, switching key derivation, master key change, restore, version limit.
- **Additional URLs:** names, storing, clashes with typed fields, notices, search, history.
- **Notes:** links and their ends, monospace stored, removed and restored.
- **Multiple selection:** adding, ranges, all, rows that cannot be selected or are no longer shown, items handled once.
- **Window state:** exact restoration, screen gone, title bar out of reach, too large, cleaning.
- **Generator:** length, sets, additional characters, only additional characters, preset cleaning.
- **One-time passwords:** RFC 6238 vectors for the three algorithms, Steam, countdown, every convention, refusals, round trips, keeping the convention and the address, removal, unreadable fields; the text of a QR code (12.6): an address with its settings, the defaults, and the refusals (HOTP, authenticator export, other text, a bare secret, a bad secret).
- **Search:** parsing, all terms, fields, prefixes, tags, protected fields, case, regular expressions, history, group, bin excluded, tag counts, pinned, recent.
- **Merge and export:** changes on both sides, custom data of entries, groups and history versions, changed master key, export with attachments and icons, emptying the bin, copying between databases.
- **File put back to an older version:** every kind of change kept and reported, history, ordinary changes not reported, times to the second.
- **Corrections:** every bug report. Closing the window during an edit, and the browser's connection checks, need the running app.
- **Browser:** URL scores, remembered and stored decisions, adding and updating logins, connections, hash, merging permissions, cleaning decisions.
- **Auto-type:** sequences, inheritance, refusals, limits, the typing run with a simulated system, the Windows and X11 code with simulated system functions.
- **Clipboard countdown:** rounding, ticks, clock moved.
- **SSH:** key formats against keys made by ssh-keygen and OpenSSL (OpenSSH, and PEM: PKCS#1 with and without the old encryption, PKCS#8 plain and encrypted for RSA, ECDSA and Ed25519, SEC1), wrong and missing passphrases, DSA and damaged files, the settings attachment, agent messages, the Windows agents (the Pageant pipe among names, the agents for each platform and setting, two agents at once with private ssh-agents, one that can't be reached, limits refused). Tests must use separate ssh-agents, never the user's.
- **Group order:** before, after and into, both ends, the bin kept last, several groups, refused moves, the order after save and reopen, Move Up and Move Down, the drop place on a row.
- **Save button:** its state from the settings, the draft, a write in progress and a failure.
- **Search panel keyboard:** the zones in order with those hidden, steps in a row, the keys that type a character.
- **Touch ID:** expiry, failures, change of master key, dropping.
- **Icon from the URL:** finding and choosing icons, limits, redirects, local addresses.
- **Predefined and exact searches:** each term alone and combined, quoting, empty values, history, regular expressions.
- **Templates:** the group, the menu and its limits, what is copied, layout, linked entries, making a template, merge of the setting, searches and browser.
- **State of the tree:** written at saving, dates unchanged, root and groups without subgroups, a group added by a merge.
- **Browser on Windows:** values read from the registry on every system; the relay script and the registry itself on Windows only.
- **Several copies:** whose registration it is; on macOS and Linux, two copies registering and removing in turn, with KeePassXC, and a copy whose program is gone, in a temporary home folder.
- **Native library:** missing or modified, when loading and when packaging. Dialog position: inside the window.
- **Passkeys:** base64url, CBOR, `clientDataJSON`, DER signatures, origins and relying parties with public suffixes, algorithms, challenge and user ID, registration and sign-in for ES256, EdDSA and RS256 checked with Web Crypto as a site does, authenticator data layout, credential lists and transports, excluded credentials, the recycle bin and expiry, existing entries and their history, Strongbox fields, keys in other line endings.
- **Relay launches (macOS):** the application folder, the arguments of `open`, reopens ignored while starting and when repeated, files passed on at once and never to Electron, nothing on other systems or in development.
- **Search panel:** ranking, every database, no secret in the results, invalid queries, pinned searches with their options, the limit, actions and variants per entry, chips merged across databases, keys, shortcut labels, cleaning and refusing shortcuts, what the panel's page may ask, one-time codes (the code and its end only, never the secret, and what the main process lets through).
- **Unsaved changes and auto-save:** what the stripe shows and when, the auto-save conditions, the timers of a tab.
- **Generator presets in the database:** stored and read with the checks of the settings, nothing written on opening, three-way merge preset by preset and of the start preset.
- **Group path:** from the root's child, the root alone, collapsing, the text in the search panel.
- **Tags:** splitting, duplicates whatever the case, inserting where the text is, editing a chip, suggestions; adding and removing a tag on several entries (13.1): unchanged entries, history, one undo step; pinned search names, and naming a search that is not pinned.
- **Attachments:** text decoding and its limit, control characters, binary files, media by extension, programs refused whatever their spelling, safe file names, private folders and files, deletion per database, at quit and after a crash.
- **Window associations:** wildcard and regular expression patterns, invalid and too long ones, a time limit, the KDBX round trip with and without a sequence, history and merge, the entries offered and the sequence typed, the setting, and the window title never in what the panel gets.
- **Entry colors:** saved and read back as `#RRGGBB`, cleared, an unreadable value kept and ignored, history and merge, black or white text on a background.
- **Sidebar panes:** the top pane's share, its content, the minimums of both panes on a short sidebar, the share from a drag.
- **Storage:** the file provider's read, versioned write, conflict and read-only detection, locations with a scheme; saving that merges a newer copy and tries again, then gives up.
- **Custom fields:** line breaks kept, new names with a number, names in use and their order, names refused.
- **Undo and redo:** moves, deletions for good, adds, edits keeping the history, group edits, deleted versions, group order with the bin, labels, the limit, steps taken together.
- **Standard icons:** 69 icons, one per index, the brands.
- **Passwords not saved yet:** remembered, saved, removed, the limit, expiry, cleared.
- **Dropped files:** files and folders, names taken, the size limit, the history.
- **Update check:** versions (v prefix, pre-release ignored, older and equal), refused answers (bad JSON, missing tag, page elsewhere, too large), the skipped version, once a day including a clock moved back, no request while the setting is off or unanswered, silent automatic failures, release notes kept as text.

End-to-end scripts drive the built app with playwright-core, each with its own `KEESTORE_USER_DATA` folder, and a fake extension that talks to the relay. They must never use the real profile or registrations.

Unit tests also check the languages: same keys, placeholders and plurals, no text shown by the source outside the dictionaries, and no unused text.

### Acceptance checklist

A rebuild conforms when:

1. a database created in KeeStore opens in KeePassXC and the reverse, with entries, attachments, history and custom icons intact;
2. two computers editing the same synced file lose no edit;
3. killing the app during a save leaves a readable database and settings file;
4. the unmodified KeePassXC-Browser extension connects, fills, saves and updates logins;
5. allowing a site leaves the database file unchanged;
6. the window cannot read a file the user did not choose;
7. no network connection is made, except by Load from URL and the update check, which makes none while it is off;
8. none of the bugs corrected so far is present.

## Appendix B: window API and IPC channels

`window.keestore` also has `platform`, `systemLocale` (the system's first preferred language, passed by main as the window argument `--keestore-locale=`) and `version` (the app's, passed as `--keestore-version=`). *Invoke* calls return a promise; *send* calls return nothing; *event* subscriptions return an unsubscribe function.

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
| `readDatabase(location)` | `db:read` | invoke | `{ data, version, readOnly }` through the location's provider (6.1); adds to recent |
| `writeDatabase(location, data, expected)` | `db:write` | invoke | `{ version }`, or `{ conflict: true }` when the stored copy is no longer `expected` (null: no check); adds to recent |
| `saveAttachment(name, data)` | `dialog:save-attachment` | invoke | boolean |
| `openAttachment(owner, name, data)` | `attachment:open` | invoke | `ok`, `refused` (a program) or `failed`; 3.8 |
| `forgetOpenedFiles(owner)` | `attachment:forget` | invoke | deletes the files of a database, on lock and close |
| `openAttachmentDialog()` | `dialog:open-attachment` | invoke | `{ name, data }` or null |
| `openImageDialog()` | `dialog:open-image` | invoke | 2 MB at most |
| `showContextMenu(items, at?)` | `menu:context` | invoke | chosen id or null; at the pointer, or at `at` (`{ x, y }` in the window, rounded; the Actions button, 9.1) |
| `getSettings()` / `setSettings(patch)` | `settings:get` / `settings:set` | invoke | settings |
| `copySecret(text)` / `copyText(text)` | `clipboard:copy-secret` / `clipboard:copy-text` | invoke | |
| `clearSecret()` / `getClipboardClear()` | `clipboard:clear-secret` / `clipboard:get-clear-at` | invoke | boolean / `{ until, total }` or null |
| `checkClipboard()` | `clipboard:check` | send | after an ordinary copy |
| `clipboardHasImage()` / `clipboardImage()` | `clipboard:has-image` / `clipboard:image` | invoke | whether the clipboard holds a PNG image / that image as PNG bytes, or null; only for Paste QR Code (12.6) |
| `loadSiteIcon(url)` / `cancelSiteIcon()` | `icon:load` / `icon:cancel` | invoke / send | bytes or null |
| `updateNotice()` / `checkForUpdates()` | `update:notice` / `update:check` | invoke | the stripe's state (`{ kind: 'ask' }`, `{ kind: 'available', release }` or null) / `{ status: 'available', release }`, `{ status: 'latest', version }` or `{ status: 'failed', error }` (3.9) |
| `answerUpdateCheck(check)`, `skipUpdate(version)`, `dismissUpdate()`, `openReleasePage(page)` | `update:answer`, `update:skip`, `update:dismiss`, `update:open` | send | the stripe's buttons (9.6); main opens only a KeeStore release page |
| `sshStatus()`, `sshKeyInfo(file, passphrase?)`, `sshAdd(doc, file, passphrase, options)`, `sshRemove(file, passphrase?)` | `ssh:status`, `ssh:info`, `ssh:add`, `ssh:remove` | invoke | the passphrase of info and remove is needed only for an encrypted PEM key (12.4) |
| `sshRelease(doc)` | `ssh:release` | send | removes the keys added for a database |
| `touchIdAvailable()`, `touchIdKeep(doc, secret, at)`, `touchIdReady(doc)`, `touchIdOpen(doc)` | `touch:available`, `touch:keep`, `touch:ready`, `touch:open` | invoke | |
| `touchIdForget(doc)` | `touch:forget` | send | |
| `autoType(steps)` / `autoTypePermission()` | `autotype:run` / `autotype:permission` | invoke | result / nothing |
| `getBrowserHosts()` / `setBrowserHost(id, on)` | `browser:hosts` / `browser:set-host` | invoke | `[{ id, name, available, installed, otherHost, otherKeeStore }]` |
| `setDocumentState(state)` | `document:state` | send | `{ title, edited, open, browserDoc }` |
| `replyToBrowser(id, reply)` | `browser:reply` | send | `{ params }` or `{ error }` |
| `focusWindow()` | `window:focus` | send | |
| `setTemplates(items, enabled)` | `menu:templates` | send | Add from Template of the Entry menu; null removes it |
| `watchFiles(locations)` | `db:watch` | send | replaces the list |
| `setUndoLabels(labels)` | `menu:undo-labels` | send | `{ undo, redo }`, the names of the next steps or null (17.1) |
| `onMenuCommand` | `menu:command` | event | command id |
| `onTemplate` | `menu:template` | event | id of the template chosen |
| `onLockRequest` | `app:lock` | event | `idle`, `sleep`, `screen-lock` |
| `onOpenFile` | `app:open-file` | event | path |
| `onSettingsChanged` | `settings:changed` | event | settings |
| `onUpdateNotice` | `update:notice` | event | the stripe's state |
| `onBrowserRequest` | `browser:request` | event | `{ id, action, message, connections }` |
| `onFileChanged` | `db:changed` | event | location |
| `onClipboardClear` | `clipboard:clear-at` | event | `{ until, total }` or null |
| `onPanelRequest` / `replyToPanel(id, reply)` | `panel:request` / `panel:reply` | event / send | the search panel's questions and their answers |
| `panelShortcutStatus()` / `showPanel()` | `panel:shortcut-status` / `panel:show` | invoke / send | `ok`, `off`, `taken` or `unsupported` |

`window.keestorePanel`, in the search panel only, has `platform` and `systemLocale`. The main process answers its channels only for the panel's page.

| Method | Channel | Kind | Notes |
|---|---|---|---|
| `getState()` | `panel:state` | invoke | `none` with the last file, `locked` with the locked tabs, or `open` with the chips |
| `search(query)` | `panel:search` | invoke | `{ results, error, forWindow }`, 1000 characters at most; with an empty query, the entries for the window in front (14.6) |
| `act(doc, id, action)` | `panel:act` | invoke | null when done, otherwise the message; never `autotype` |
| `totp(doc, id)` | `panel:totp` | invoke | `{ code, ends, steam }` or null; only while the panel is shown and `panelTotp` is on (14.6) |
| `autoType({ doc, id, sequence })` | `panel:autotype` | invoke | null or `{ message, permission? }`; sequence null or one of the variants |
| `unlock(doc, password)` / `touchId(doc)` / `openLast(path)` | `panel:unlock` / `panel:touch-id` / `panel:open-last` | invoke | `openLast` only for the most recent file |
| `language()` / `showContextMenu(items)` | `panel:language` / `menu:context` | invoke | |
| `autoTypePermission()`, `resize(height)`, `hide()`, `showMain()` | `panel:autotype-permission`, `panel:resize`, `panel:hide`, `panel:show-main` | send | height kept within 64–560 |
| `onHidden(cb)` | `panel:hidden` | event | the panel was hidden: it drops its one-time codes |
| `onShown` / `onChanged` | `panel:shown` / `panel:changed` | event | |

The main window's page answers `state`, `search`, `action`, `unlock`, `touch-id`, `open-last` and, for the main process only, `steps`. The main process adds the window title (`window`) to an empty `search` and to `steps` without a variant; the panel's page cannot set it, and gets back only `results`, `error` and `forWindow`.

Menu commands: `about`, `new-database`, `open-database`, `save`, `save-as`, `close-database`, `lock`, `add-entry`, `add-group`, `delete`, `edit`, `duplicate`, `copy-item`, `paste-item`, `find`, `copy-username`, `copy-password`, `copy-totp`, `copy-url`, `auto-type`, `toggle-inspector`, `password-generator`, `preferences`, `database-settings`, `next-tab`, `previous-tab`.
