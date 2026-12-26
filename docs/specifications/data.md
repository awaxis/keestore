# KeeStore specifications: data and files

Part of the [specifications](../SPECIFICATIONS.md).

## 5. Settings and stored state

### 5.1 `settings.json`

JSON with two-space indentation in the user data folder. Read at startup over the defaults; an unreadable file gives the defaults.

| Key | Type | Default | Rules |
|---|---|---|---|
| `theme` | `system` \| `light` \| `dark` | `system` | applied to `nativeTheme.themeSource` |
| `language` | `system` \| `en` \| `fr` | `system` | see 9.4; an invalid value counts as `system` |
| `toolbarPosition` | `top` \| `bottom` | `top` | |
| `toolbarStyle` | `icons-text` \| `icons` \| `hidden` | `icons-text` | |
| `toolbarItems` | item names | the default toolbar | the toolbar's items in order (9.1); unknown names left out, each item once except `spacer` and `separator`, 64 at most; not a list: the default |
| `showInspector` | boolean | `true` | |
| `alwaysShowTabBar` | boolean | `false` | the tab bar shows even with one tab (7.1) |
| `inspectorPosition` | `right` \| `bottom` | `right` | the inspector right of the list or under it (9) |
| `reopenLast` | boolean | `false` | see 4 |
| `launchAtStartup` | boolean | `false` | open at login (4); registered by an installed KeeStore only |
| `launchMinimized` | boolean | `false` | see 4 |
| `minimizeAfterUnlock` | boolean | `false` | see 7.4 |
| `hideAfterCopy` | boolean | `false` | see 16 |
| `textSize` | integer | 100 | percent, 50–300; out of range is brought within it (4) |
| `confirmTrash` | boolean | `true` | ask before moving to the recycle bin (13) |
| `newEntryPassword` | boolean | `false` | see 12.2 |
| `newEntryGroupIcon` | boolean | `false` | see 12.2 |
| `hideTotp` | boolean | `true` | one-time codes hidden until clicked (12.1) |
| `browserExpired` | boolean | `false` | expired entries go to the browser too (18.7) |
| `browserAllDatabases` | boolean | `true` | off: the browser gets logins from the active database only (18.7) |
| `browserAutoAllow` | boolean | `false` | access to logins given without asking, with a notification (18.9) |
| `systemNotifications` | boolean | `false` | notifications shown by the system instead of KeeStore's own (18.9) |
| `autoSave` | `off` \| `change` | `off` | see 8.5; an invalid value counts as `off` |
| `clipboardClearSeconds` | integer | 30 | 0–600; 0 = never |
| `clipboardClearOnQuit` | boolean | `true` | see 3.3 |
| `clipboardThisMacOnly` | boolean | `true` | macOS, see 3.3 |
| `lockAfterIdleMinutes` | integer | 10 | 0–1440; 0 = never |
| `lockOnSleep` | boolean | `true` | sleep and screen lock |
| `touchId` | boolean | `false` | macOS, see 7.5 |
| `sshAgent` | boolean | `false` | see 12.4 |
| `sshWindowsAgent` | `openssh` \| `pageant` \| `both` | `openssh` | Windows, see 12.4; an invalid value counts as `openssh` |
| `browserIntegration` | boolean | `false` | |
| `recentFiles` | paths | `[]` | newest first, 10 at most; managed by main |
| `rememberKeyFiles` | boolean | `false` | default of the unlock screen's checkbox |
| `keyFiles` | database path → key file path | `{}` | managed by main |
| `recentSearches` | database path → queries | `{}` | 100 databases, 20 queries each, 1000 characters per query, 4096 per path |
| `generatorPresets` | presets | Default only | this computer's presets, see 15.2 |
| `generatorStartPreset` | preset id | `default` | 64 characters at most |
| `browserDecisions` | SHA-256 hex → boolean | `{}` | newest 5000 kept, see 18.6 |
| `windowState` | `{ x, y, width, height, maximized }` or null | `null` | the window in front; managed by main, see 4; an invalid value counts as null |
| `session` | `[{ state, files }]` | `[]` | the windows open at the last quit (state as `windowState`) and their database paths, the active one last; 20 windows, 50 files each; managed by main, see 4 |
| `panelShortcut` | accelerator, `''` or null | `null` | the search panel's global shortcut (14.6); null: the system's default, `''`: none. At least one modifier other than Shift, modifiers in the order Command, Control, Alt, Shift, Super; an invalid value counts as null |
| `panelTotp` | boolean | `true` | one-time codes in the search panel (14.6) |
| `panelKeepSearch` | boolean | `false` | the search panel opens with its last search (14.6) |
| `confirmOpenFile` | boolean | `true` | ask before opening an attachment in another application (12.1, 3.8) |
| `matchWindowTitles` | boolean | `false` | the search panel also matches window titles with entry titles and hosts (14.6) |
| `updateCheck` | boolean \| `null` | `null` | check for updates once a day (3.9); `null` until the user answers the update stripe's question (9.6); any other value counts as `null` |
| `updateCheckedAt` | number (ms) | `0` | when the last check succeeded; set by the main process only |
| `updateSkipped` | string | `''` | the version the user skipped, 64 characters at most; set by the main process only |
| `shareNoticeSeen` | boolean | `false` | the first-share notice was shown (23.2) |
| `shareKeyInLink` | boolean | `false` | new shares carry their key in the link (23.2); set after the user confirms it once |
| `goneSharesSeen` | share ids | `[]` | gone shares already told about at unlock (23.3); 500 newest, 64 characters each |

Writes are serialized, one at a time. Each goes to `settings.json.tmp`, is flushed to disk, then renamed over the file, so the file is always complete. A change rebuilds the menu, applies the theme and language, registers the search panel's shortcut, and starts or stops the browser server. Changes made by the main process (menu, recent files) are sent to every window.

**`device-keys.json`**, beside the settings: this computer's account on each share service (3.10, 23.5), one record per service origin: the address, the device id and name, the plan's limits as last given, the signing and encryption keys' private parts encrypted by the system's secret store, and the encryption key's public part. Written by the main process only; deleted with its last record at sign-out.

Reading or writing a database puts its path first in the recent files and, on macOS and Windows, in the system's recent documents.

### 5.2 Window storage

Layout preferences only; failures are ignored. In `localStorage`:

| Key | Content |
|---|---|
| `keestore.sidebar` | sidebar width, default 220 |
| `keestore.inspector` | inspector width, default 320 |
| `keestore.inspectorHeight` | inspector height under the list, default 300 |
| `keestore.columns` | `{ widths, hidden, fit }` |
| `keestore.searchOptions` | search options |
| `keestore.sidebarSections` | collapsed state: `{ searches, tags }`, and `predefined`: the predefined searches are hidden (`section`, from before 1.10.0, is ignored) |
| `keestore.sidebarSplit` | the most the Searches & Tags pane may take, as a share of the sidebar's height (10), default 1/3 |

In `sessionStorage`: `keestore.prefTab`, the last Settings tab.

### 5.3 Stored in the database

Database custom data: pinned searches with their optional names (`KeeStore.PinnedSearches`, 14.4), generator presets (`KeeStore.GeneratorPresets`, 15.2), browser connections (18.5), and the shares made from it (`KeeStore.Shares`, 23.3: a JSON array of id, service, owner token, dates, views, what was shared (entry or group, item UUIDs, title), the full link with its key, whether the key is sent separately, and the recipients' ids and addresses). A share database is marked `KeeStore.Share`. Entry and group custom data: `KeeStore_NotesMonospace` = `true` when the notes are in monospace (12.1), removed when not; `KeeStore_ShareExclude`, the fields (and, for an entry, attachments) kept out of every share (23.1). KDBX 4 only. KeePassXC's entry options are read and written under its own names: `BrowserHideEntry`, `BrowserSkipAutoSubmit`, `BrowserOnlyHttpAuth`, `BrowserNotHttpAuth` (`true` when on), beside `KeePassXC-Browser Settings` (18.6). Nothing else is specific to KeeStore.

## 6. Database format and operations

### 6.1 Opening and creating

- Formats: KDBX 3.1 and 4.x. KDB (KeePass 1) files cannot be opened, only imported (6.10).
- Credentials: password, key file, or both. An empty password with a key file means the key file alone.
- A wrong key gives "Wrong password or key file."; a foreign file gives "This file is not a KeePass database."
- **New databases:** KDBX 4, AES-256, Argon2id with 64 MiB, 4 iterations and parallelism 2; root group named after the database with icon 48; a "Recycle Bin" group (named in the interface language, 9.4; icon 43, autotype and search disabled); history limits of 10 versions and 6 MiB per entry; passwords protected in memory.
- **New key files:** KeePass 2.x XML version 2 with random data. Suggested name `KeeStore.keyx`.
- **Read only:** a file that cannot be written, or whose folder cannot be (saving writes a temporary file there, 8.1), opens read only. Its tab and window title say so (7.1); nothing that changes the database is offered, and an action that would change it shows "*file* is read only: it can’t be changed or saved there. Use Save As to keep a copy you can change." Selecting, searching, copying, auto-type, opening attachments and **Save As** still work.
- **Storage providers:** the main process reads, writes and watches a database through the provider of its location. A path is served by the file provider; a location with a scheme (`name://…`) belongs to another provider, and with none it fails with "KeeStore can’t open *location*." A provider only ever sees encrypted bytes. Each read returns a *version* of the stored copy (for files: modification time and size) and whether it can be written.

### 6.2 Entries

Standard fields: Title, UserName, Password, URL, Notes. The password is always saved as protected. Other fields are custom fields, each plain or protected. A custom field with an empty name or a standard field's name is ignored when applied.

**One-time passwords** (TOTP, RFC 6238) are kept in custom fields. Three conventions are read, in this order:

- `otp`: an `otpauth://totp/` address (`secret`, `period`, `digits`, `algorithm`, `encoder=steam`), `key=…&step=…&size=…`, or a bare Base32 secret;
- `TimeOtp-Secret-Base32`, `-Hex`, `-Base64` or `TimeOtp-Secret` (UTF-8), with `TimeOtp-Period`, `TimeOtp-Length` and `TimeOtp-Algorithm` (`HMAC-SHA-1`, `HMAC-SHA-256`, `HMAC-SHA-512`);
- `TOTP Seed` (Base32) with `TOTP Settings` (`30;6`, or `30;S` for Steam).

Defaults: 30 seconds, 6 digits, SHA-1. Periods go from 1 to 86400 seconds and digits from 1 to 10; Steam codes have 5 characters and use SHA-1. A setting that makes no sense makes that convention unreadable. Base32 ignores case, spaces, dashes and padding.

A new secret goes to a protected `otp` field, as an `otpauth://` address. Changing one rewrites the conventions the entry already uses, with a Base32 secret, unless they cannot hold the settings (`TimeOtp`: no Steam, 8 digits at most; `TOTP Seed`: SHA-1 only), and keeps the address's label, issuer and unknown parameters. Removing it removes the fields that could be read. Fields that cannot be read, such as a counter-based `otp`, are ordinary custom fields; only a new secret with nowhere else to go replaces an unreadable `otp`.

Entries also have an icon (0–68), an optional custom icon, tags, an optional expiry date, attachments and history. **Colors** (12.1) are the standard `ForegroundColor` and `BackgroundColor`, written `#RRGGBB` in capitals as KeePass does; a value that cannot be read as such is kept as it is, and ignored for display. Unknown data (custom data, the obfuscation option of autotype) must be preserved. Autotype on or off, the sequence of an entry and its window associations (12.3) are the standard KDBX fields; an association is read when it has a window, even without a sequence (KeePass writes it so, kdbxweb alone drops it). SSH settings are the attachment `KeeAgent.settings` (XML), as KeeAgent and KeePassXC write it: use of the key, add at opening, remove at closing, confirmation, lifetime in seconds, location of the key. Its unknown elements are kept.

A new entry has the title "New Entry" (in the interface language, as the names below), icon 0, the database's default username and an empty password.

**Additional URLs** are the fields `KP2A_URL`, `KP2A_URL_1`, `KP2A_URL_2`…, as in KeePassXC. A new one takes the first free name and is not protected. Existing ones keep their name and their protection; empty ones are removed when an edit is applied. If a custom field typed in the same edit takes the name of one, that URL is renamed. They are not part of the list's URL column nor of Copy URL.

Applying an edit, in order: push the current version to the history, write all fields and the colors, remove custom fields and attachments that are gone, add new attachments, trim tags and drop empty ones, set the expiry and autotype (the window associations without a pattern dropped), update the modification time, trim the history. Replacing an attachment by another of the same name must store the new content.

**Templates.** The templates are the entries of the templates group (6.8) and of its subgroups. The group counts as unset if it is missing, the root, the bin or inside the bin. The fields of a template are described in custom fields of its own, in the format of the KPEntryTemplates plugin of KeePass, where X is the name of a field:

- `_etm_template`: `1` for a template;
- `_etm_position_X`: position, from 0; `_etm_title_X`: label; `_etm_type_X`: type; `_etm_options_X`: not used. Types that start with `Protected` hide the field, `Divider` is a dividing title, and the others are plain text;
- `_etm_template_uuid`, in an entry made from a template: the template's UUID, 32 hexadecimal digits.

An entry that has `_etm_template_uuid` and is not a template itself is *linked*. See 12.5 for their use.

### 6.3 Groups

Fields: name, notes, icon, custom icon, expiry, autotype (inherit / enabled / disabled), default autotype sequence, include in search (inherit / enabled / disabled). New groups are named "New Group" with icon 48.

The order of groups among their siblings is the order of the file (10.2). The tree shows the bin last among its siblings, wherever it is in the file; a reorder of its level writes it last. A move or reorder sets the group's location time, as a move does.

Autotype values are inherited by entries when auto-typing (12.3). "Include in search" must be honored by search and the tag list, with inheritance. "Selected group only" includes the selected group whatever its setting.

### 6.4 Recycle bin

The bin is enabled unless the database says otherwise. It exists when it is enabled and its group is found. Deleting an item outside the bin moves it there. Deleting an item inside the bin, or when the bin is disabled, deletes it permanently. Enabled with no group chosen ("Create one when needed") must create the bin at the first deletion.

Permanent deletion detaches the item and records a deleted object for it and, for a group, everything inside it. Emptying the bin does this for each of its children.

### 6.5 History

Limits come from the database: number of versions and total size per entry, −1 = unlimited. The oldest versions are removed first. The size of a version is its field names and values plus its attachments.

Restoring a version first pushes the current one, then copies the old version while keeping the UUID, custom data and times; the monospace choice of the notes and the expiry come from the old version and the modification time is updated. A version in the history keeps its own custom data. Deleting a version removes only it.

### 6.6 Copying

- **Within a database** (duplicate, paste): new UUIDs for everything, creation, modification, access and location times set to now, usage count 0, no history. Custom data is copied.
- **Duplicate** inserts the copy just after the original and adds " - Copy" (in the interface language) to its name, for entries and groups.
- **Between databases** (paste, export): new UUIDs; history, attachments, custom data (also of history versions) and the custom icons in use come along. Group properties must be copied too, except that the root of an export always has "Include in search" set to inherit: otherwise nothing in it could be found.
- **Export**: a new database with a copy of a group as its root, named after the group ("Export" if unnamed), with its own master key and the default key derivation.

### 6.7 Custom icons

Images stored in the database, shown instead of the standard icon (Appendix A). Images are recognized by their first bytes: PNG, JPEG, GIF, BMP, ICO, WebP, SVG. An added image (2 MB at most) is converted to PNG and reduced to fit 64 × 64. Deleting an icon makes the entries and groups using it fall back to their standard icon; history is not changed.

### 6.8 Database settings

| Setting | Values |
|---|---|
| Name, description, default username | text |
| Cipher (KDBX 4) | AES-256, ChaCha20 |
| Key derivation (KDBX 4) | Argon2id, Argon2d, AES-KDF |
| Argon2 memory / iterations / parallelism | 1–4096 MiB / 1–1000 / 1–64 |
| AES-KDF rounds | 1000–10⁹; proposed default 600000 |
| Recycle bin | on/off, group |
| Templates group | none, or any group but the root, the bin and the groups in it. It has its own date of change |
| History versions | 0–10000 or unlimited |
| History size | 0–1024 MiB or unlimited |

Numbers are rounded and clamped. Applying the settings trims the history of every entry. KDBX 3.1 allows only AES rounds; it can be upgraded to KDBX 4, proposing Argon2id with 64 MiB, 2 iterations and parallelism 2.

**Master key change:** set a new password and keep, remove or replace the key file. At least one of them is required. It takes effect on the next save.

**Test Unlock Time** runs the chosen Argon2 settings once and reports the time.

### 6.9 UUID display

32 lowercase hex digits of the raw bytes in the form 8-4-4-4-12.

### 6.10 Imports

Every import makes a new group "Imported from *file name*" (16) under the chosen group; groups found in the file become its subgroups, and every item gets a new UUID, so importing twice makes copies. Nothing already there changes. Fields without a KeeStore place become custom fields, protected when the source hides them. The parsing is done by the vault engine (2.1).

- **CSV:** see 16. Group paths split on the chosen separator. A one-time password column takes an `otpauth://` address or a secret. Dates in ISO form, or day, month and year in the chosen order.
- **Browser CSV:** Chrome, Edge, Brave, Opera, Vivaldi (`name,url,username,password,note`), Firefox (`url,username,password,httpRealm,…,timeCreated,timePasswordChanged`) and Safari (`Title,URL,Username,Password,Notes,OTPAuth`), recognised from their header; dates and one-time passwords are kept.
- **1Password `.1pux`** (a ZIP with `export.data` and `files/`): accounts and vaults become groups. Logins: user name and password by designation, the first URL and the others as additional URLs, notes, tags, one-time passwords, section fields as custom fields (concealed ones protected), documents and file fields as attachments, created and updated dates. Other categories (Secure Note, Credit Card, Identity, Server, Database, Wi-Fi, SSH Key, API Credential, Software License, Bank Account…) become entries with their fields as custom fields and the category as a tag. Archived and deleted items are left out and counted.
- **1Password `.opvault`** (a folder): its master password decrypts it (PBKDF2-SHA512, `opdata01`: AES-256-CBC with HMAC-SHA256); the same mapping. Its attachments are not imported (counted).
- **Bitwarden `.json`**, plain or password protected (PBKDF2-SHA256 or Argon2id, AES-256-CBC with HMAC-SHA256): folders, and collections of an organisation's export, become groups. Logins: user name, password, URIs (URL and additional URLs), TOTP, notes, custom fields (text, hidden ones protected, boolean; linked ones left out), passkeys (`fido2Credentials`) as KeeStore passkeys (18.10). Secure notes, cards, identities and SSH keys as for 1Password. An export encrypted with the account's key is refused.
- **Proton Pass** `.zip` or `.json`, not encrypted: vaults become groups; logins (email and user name, password, URLs, TOTP), notes, aliases, cards, identities, extra fields (hidden ones protected). Passkeys are not imported (counted). A PGP-encrypted export is refused.
- **KeePass 2.x XML** (also KeePassXC's) and **KeePass `.kdbx`** (with its master key): the whole tree comes in, with custom fields, attachments, history, icons and custom icons, colors, tags, expiry and auto-type settings. The source's recycle bin is left out (counted).
- **KeePass 1.x XML** (`<pwlist>`): groups from the group path, title, user name, URL, password, notes, icon, created, modified, accessed, expires (`2999-12-28` is never), one attachment.
- **KeePass 1.x `.kdb`:** master password and/or key file (a 32-byte key, 64 hexadecimal digits, or the SHA-256 of any other file). AES only: a Twofish file is refused ("This KeePass 1.x database is encrypted with Twofish, which KeeStore can’t read. Open it in KeePass 1.x, choose AES in its settings, save it, and import it again."). The password is tried in UTF-8, then Windows-1252, as older KeePass versions stored it. Groups (empty ones and their icons too), entries, one attachment per entry; dates are local time, 2999 meaning never. Meta-stream entries (tree state, custom icons) are left out.
- **`.passkey` files** (KeePassXC's): a JSON object with `relyingParty`, `url`, `username`, `credentialId`, `userHandle` and `privateKey` (PEM, PKCS #8), each required, 64 KB at most. The relying party must be a domain name (or localhost), and the key must sign (P-256 or Ed25519). One file goes onto the selected entry when it has no passkey (asked before replacing one), otherwise each file makes a new entry titled after the relying party, with its user name and URL (12.1). Read by the vault engine for the main process only.
- **ZIP files** are read with the platform's `DecompressionStream('deflate-raw')`; a file over 1 GB unpacked in all, or with an entry over 100 times its packed size, is refused.

### 6.11 Exports

- **Scope:** the whole database, a group and its subgroups, or entries; the recycle bin only if asked, the root's entries before the subgroups.
- **CSV:** UTF-8, every value quoted, CRLF line ends, a header row. KeePass 2.x / KeePassXC style: `Group, Title, Username, Password, URL, Notes, TOTP, Icon, Last Modified, Created`, then, as chosen, `Tags`, `Expires`, `Additional URLs` (one per line) and one column per custom field name. The TOTP column holds an `otpauth://` address. KeePass 1.x style: `Account, Login Name, Password, Web Site, Comments`. Browser style: `name, url, username, password, note`.
- **KeePass 2.x XML:** the tree as KeePass writes it, with custom fields, attachments, history, icons and tags; protected values in clear, as KeePass does. A group exported alone becomes the root.
- **KeePass 1.x XML:** `<pwlist>` with groups and the standard fields.
- **Encrypted ZIP:** one file, WinZip AE-2: method 99 with the extra field `0x9901` (AE-2, strength 3: AES-256, then deflate); a 16-byte salt; PBKDF2-HMAC-SHA1, 1000 rounds, giving the AES key, the HMAC key and a 2-byte check; AES-256-CTR with a little-endian counter from 1; HMAC-SHA1 cut to 10 bytes; CRC 0, as AE-2 requires.
- **`.passkey` file:** one entry's passkey, in the same format, named `<relying party>-<user name>.passkey`, after a warning that the file holds the private key. Made by the vault engine for the main process only, never through a window.
- `{REF:…}` references are written as they are.

## 8. Saving, watching and merging

### 8.1 Saving

Saves and merges run in one queue and never overlap. To save a database:

1. Apply the edit in progress (active tab).
2. For Save As, or with no file, ask for a path. The suggested name is the database name with `\ / : * ? " < > |` replaced by `_`.
3. Except for a new file, read the file on disk. If its SHA-256 differs from that of the last read or write, merge it. A missing file is simply written again.
4. Set the `IsExpanded` value of each group from the tree of its tab, whatever the kind of save. The root and groups without subgroups keep theirs. Dates do not change and nothing joins the history. Encrypt, and write with the version last read: the provider writes only if the stored copy is still that version. The file provider writes to `<path>.keestore-tmp` and renames it over the file; on failure, it deletes the temporary file. If the stored copy changed in the meantime, nothing is written: the copy is read, merged, and the write tried again, 3 times in all, then "The database keeps changing elsewhere. Try again in a moment." Writing over a file chosen in Save As, or a new file, does not check its version.
5. Remember the new hash and mark local edits as saved. In memory, modification and location times of groups, entries and history versions drop their milliseconds, as files store times to the second: otherwise an entry would look newer than itself in the file, and each merge would add it to its own history. The same happens after a merge that leaves nothing to save. The database stays "edited" if it changed while being encrypted.

A failure leaves the database edited and shows the reason, in a toast and in the unsaved changes stripe (9.5), until a save succeeds. If the file now has another master key, saving refuses to overwrite it and suggests Save As. A read-only database (6.1) is never written: Save shows the read-only message.

### 8.2 Watching

Databases are watched through their provider (6.1). The file provider polls the files of unlocked databases every 2 s for a change in modification time or size. Polling is required: native file events miss changes by cloud drives and network folders.

When a file changes, it is read and, if its hash is new, merged. An unreadable file is ignored until the next notice. A version that cannot be merged is reported once. Nothing is written until the user saves.

The merge reports whether the result holds anything the file lacks (8.4). If it does, the database becomes "edited", so closing asks first. This happens with unsaved edits, but also when the file went back to an older version, such as another app dropping its autosaved changes. Otherwise the database counts as saved.

### 8.3 Merge rules

The file is decrypted with the open database's credentials and merged by UUID:

- the most recently modified version of each entry wins; the other joins its history, and histories are combined. The version in the file is kept in the history of a newer entry, unless the history is off (limit of 0 versions);
- the most recently modified properties of each group win;
- the most recent move wins;
- deletions on either side apply;
- database name, description, default username, bin and templates group follow the most recent change;
- history limits follow the file unless changed locally since the last save;
- database custom data is merged three ways, against the file as last read or successfully written: a change or removal on one side wins over no change; a new value wins over a removal; if both sides have new values, the most recent dated one wins, else the local one. Pinned searches are merged one by one, where a removal always wins and, if both sides changed the options, the local ones are kept. Generator presets are merged the same way, preset by preset by id, when both sides have some; the preset selected on opening follows the same three-way rule, the local one winning if both changed it, and gives way to Default if it is gone. A merged value equal to one side keeps that side's text. Changes made while a file is being written are not part of it, and a failed write does not count;
- custom icons are combined, the most recent winning;
- custom data of entries and groups, the tags of groups and the quality check setting of entries come from the side whose version won, and each history version keeps its own. kdbxweb leaves them out of a merge, so they must be put back after it;
- unused custom icons and attachments are removed, and history limits applied.

A group added by a merge is shown as the file has it, expanded or collapsed. The tree otherwise stays as it is.

Browser permissions stored in entries need extra care, since kdbxweb keeps only one side. Both sides are collected before the merge and their Allow and Deny lists combined afterwards. If they disagree about a host, the most recent wins: by the custom data item's date when both sides have one, otherwise by the entry's date. If they are equal, deny wins. A permission on one side only is kept.

Databases whose root UUIDs differ cannot be merged.

### 8.4 What the file lacks

After a merge, the result holds something the file lacks if any of these is true. Times are compared to the second.

- The groups and entries are not the same ones, or one is in another group.
- A group or an entry was modified later than in the file.
- A history version is neither in the file's history of that entry nor its current version there.
- A date of change of the database (name, description, default username, bin, templates group, master key, settings) is later than in the file.
- History limits, master key change reminders, maintenance days or the color differ.
- The database custom data differs.
- A custom icon is not in the file. Icons only in the file are unused ones, which the merge removes.
- The browser permissions stored in entries differ, whatever their order.

Other custom data of groups and entries is not compared: it follows the version that won.

### 8.5 Auto-save

With **Save automatically: After each change** (`autoSave` = `change`, off by default), a database is saved 2 s after the last change applied to it: Done, add, delete, move, paste, restore, settings, a browser change, a merge that leaves something the file lacks. Each change starts the delay again.

- The save goes through the queue of 8.1, so a changed file is merged first. It never applies an edit in progress: with a draft open, it waits for Done or Cancel.
- It shows no "Saved" toast and does not set the busy state. A change made while the file is being encrypted keeps the database edited and starts the delay again.
- After a failure, auto-save stops for that database and the stripe (9.5) shows the reason, without a toast, until a save succeeds (Retry, Save or Save As).
- Turning the setting on schedules the edited databases; turning it off cancels what was pending. Locking or closing a tab cancels its delay. Closing, locking and quitting still ask if something is unsaved.
