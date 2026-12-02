# KeeStore specifications: browser integration

Part of the [specifications](../SPECIFICATIONS.md).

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
- Windows: `<user data>\NativeMessagingHosts\<id>\<host>.json`, pointed to by the default value of `<key>\NativeMessagingHosts\<host>`. The previous value is saved in `registry.keestore-backup` and restored on removal if the file it names still exists. The value is read with `reg export`, whose file is UTF-16: the output of `reg query` garbles accents.
- A browser is listed if its folder (or registry key) exists or if KeeStore is registered with it.
- Copies of KeeStore with different data folders (a development copy, another profile) each have their own registration. A registration is a copy's own when its manifest's `path` is that copy's program, or names a program that no longer exists (an app that moved): only then is the browser checked, removed on unchecking, and rewritten at startup. Another copy's, whose program exists, shows the note "Another copy of KeeStore is connected to {name} now. Checking this switches it to this copy." and is backed up like KeePassXC's when checking, but never in place of a backup of another app: KeePassXC is always the one put back last. On macOS and Linux all copies share one manifest file and one backup; on Windows each has its own.
- The program is the packaged executable (the AppImage itself when running as one), except on Windows, where Electron cannot relay (it writes to stdout at startup and its stdin ends at once): there it is `<user data>\browser-host\keestore-host.cmd`, which runs the relay `keestore-host.ps1` beside it with Windows PowerShell. Both are written at registration. On macOS and Linux, development copies write a small script in `<user data>/browser-host` that starts Electron with `--native-messaging-host` and the same profile.
- Packaged builds rewrite their manifests at startup in case the app moved. Development copies do not.

### 18.2 Relay

The program runs as a relay if an argument is `--native-messaging-host`, starts with `chrome-extension://`, or is the Firefox extension id. On Windows the script does the same (18.1). It shows no window or Dock icon and relays whole messages between the browser (stdin/stdout) and the socket, without decrypting.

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

`get-logins`, `set-login`, `get-database-groups`, `create-new-group` and `get-totp` require a successful `associate` or `test-associate` in the session, and the group, `set-login` and `get-totp` requests also verify the database concerned. The session keeps up to 100 connections the extension presented (the `id` and `key` of `test-associate`, the `keys` of `get-logins`, an accepted `associate`), and the request is refused with error 8 unless the database stores one of them with the same key. A key exchange and locking the last database clear them.

The server sends `database-unlocked` or `database-locked` to every session whenever the database that answers changes (tab switch, lock, unlock), so the extension tests its connection again. Locking resets associations.

### 18.5 Data in the database

As KeePassXC stores it:

- connection: database custom data `KPXC_BROWSER_<name>` = the extension's identity key; `_CREATED_<name>` = date;
- database hash: SHA-256, in hex, of the root UUID written as 32 lowercase hex digits;
- new logins: group "KeePassXC-Browser Passwords" (icon 1), created in the root when needed;
- additional URLs: fields `KP2A_URL`, `KP2A_URL_1`… (6.2), shown and edited in General; extra fields sent to the browser: names starting with `KPH: `;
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

A scheme written in the entry must be the page's; a port in the entry must match. An entry without a scheme is read as https but matches any scheme. The best of an entry's URLs counts. Excluded: the recycle bin, the templates group, hidden entries, expired entries. Results are sorted by score, then title.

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
| `get-totp` | the current code of the entry `uuid`, if a `get-logins` reply gave that entry to one of the session's connections since its database was unlocked, and it is not in the bin, in the templates group, hidden or expired. Otherwise an empty code, whatever the reason. Error 8 if no unlocked database is connected |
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
