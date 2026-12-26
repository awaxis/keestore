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
- **macOS, packaged builds:** the system takes the relay for the KeeStore application, so opening KeeStore (Dock, Finder, Spotlight) or a `.kdbx` file while only the relay runs reaches the relay. It hands each launch over and goes on relaying: a reopen starts KeeStore as a new process with `/usr/bin/open -n <app folder>`, except during the relay's first second (the browser starting it) and within a second of the previous one; a file is passed on with `open -n -a <app folder> <file>`, and never opened by the relay. The new process is detached and never writes to the relay's output. The relay then hides again. KeeStore, receiving a launch while it has no window, opens one.

### 18.3 Transport

Framing on both sides: 4-byte little-endian length, then UTF-8 JSON, 4 MiB at most; a larger frame closes the connection.

Socket name: `keestore-<first 10 hex digits of SHA-256(user data path)>`. Windows: `\\.\pipe\<name>-<username>`. Linux: `<name>.sock` in `XDG_RUNTIME_DIR`, else the user data folder. macOS: in the per-user temporary folder. Mode 0600. A stale socket is removed on start.

### 18.4 Session and encryption

One session per connection. `change-public-keys` gives the extension's key (32 bytes) and a nonce (24 bytes); KeeStore creates a key pair and replies in clear with its public key, the version, `success: "true"` and the nonce + 1 (little-endian increment). It resets the association.

Every other message is `{ action, message, nonce, clientID }`, where `message` is a base64 NaCl box (X25519, XSalsa20-Poly1305). The reply is encrypted with the nonce + 1 and contains the parameters plus `version`, `success: "true"` and `nonce`. `requestID` is returned if given. Errors are in clear: `{ action, errorCode, error }`. An inner action that differs from the outer is refused.

Requests are answered by the vault engine (2.1), asked by the main process; questions to the user show in the window holding the database concerned. Requests time out after 5 minutes, including the user's answer. They fail if that window closes or reloads. With no open database the reply is error 1, and `triggerUnlock`, or a passkey request, brings KeeStore to the front.

`get-logins`, `set-login`, `get-database-groups`, `create-new-group`, `get-totp`, `passkeys-register` and `passkeys-get` require a successful `associate` or `test-associate` in the session, and the group, `set-login` and `get-totp` requests also verify the database concerned. The session keeps up to 100 connections the extension presented (the `id` and `key` of `test-associate`, the `keys` of `get-logins` and of the passkey requests, an accepted `associate`), and the request is refused with error 8 unless the database stores one of them with the same key. A key exchange and locking the last database clear them.

The server sends `database-unlocked` or `database-locked` to every session whenever the database that answers changes (tab switch, lock, unlock), so the extension tests its connection again. Locking resets associations.

### 18.5 Data in the database

As KeePassXC stores it:

- connection: database custom data `KPXC_BROWSER_<name>` = the extension's identity key; `_CREATED_<name>` = date;
- database hash: SHA-256, in hex, of the root UUID written as 32 lowercase hex digits;
- new logins: group "KeePassXC-Browser Passwords" (icon 1), created in the root when needed;
- additional URLs: fields `KP2A_URL`, `KP2A_URL_1`… (6.2), shown and edited in General; extra fields sent to the browser: names starting with `KPH: `;
- passkeys: see 18.10;
- entry custom data: `BrowserHideEntry` = `true` hides it, `BrowserSkipAutoSubmit` is passed on, `BrowserOnlyHttpAuth` and `BrowserNotHttpAuth` limit it to, or keep it from, the browser's sign-in dialog (18.7); `KeePassXC-Browser Settings` holds JSON with `Allow` and `Deny` host lists (read and merged, never written by access requests; a site revoked in the inspector is taken out of them). These options are set in the inspector's Browser tab (12.1) with **Edit**.

### 18.6 Access decisions

Answers are remembered **on this computer** and never modify the database. Key: SHA-256 hex of `<root UUID>|<entry UUID>|<host>`, with UUIDs in base64. Since UUIDs are random and inside the encrypted file, settings do not reveal sites or logins. Value: allowed or denied.

A decision on this computer wins over the database's; in the database, Allow is read before Deny. An entry is sent without asking if every host concerned (the page's, and the form target's if given) is allowed. It is not sent if any is denied. Otherwise the user is asked, unless **Allow access to logins without asking** is on (18.9). A decision made again counts as the newest.

**Revoking** (the inspector's Browser tab, 12.1): the tab lists the sites allowed or denied for an entry, those in its `KeePassXC-Browser Settings` and those remembered on this computer for the hosts of its URL and additional URLs (the settings keep no host in clear, so other ones can only be forgotten all together). Revoke deletes the remembered answer, or takes the host out of the entry's lists, a change to the database that can be undone. The next request asks again.

### 18.7 URL matching

| Situation | Score |
|---|---|
| Same origin and path (query ignored) | 100 |
| Same host, page path starts with the entry's path (not `/`) | 90 |
| Same host | 80 |
| Page is on a subdomain of the entry's host | 60 |
| Otherwise | 0 |

A scheme written in the entry must be the page's; a port in the entry must match. An entry without a scheme is read as https but matches any scheme. The best of an entry's URLs counts. When the extension asks for the browser's sign-in dialog (`httpAuth`), entries marked "Forms only" (`BrowserNotHttpAuth`) are left out; otherwise, entries marked "Sign-in dialog only" (`BrowserOnlyHttpAuth`) are. Excluded: the recycle bin, the templates group, hidden entries, and expired entries unless "Return expired logins too" is on (16, `browserExpired`); those are marked "Expired" in the access question. Results are sorted by score, then title.

### 18.8 Actions

The active tab answers for "the" database. If it is locked, the first unlocked tab does. With "Search all unlocked databases" on, `get-databasehash` gives the hash of a database the extension is connected to (one the session proved, else one holding a connection), and `test-associate` succeeds against whichever database holds the connection: an active tab that isn't connected doesn't turn fills off. Database Settings → Browser can connect a database with a connection of another unlocked database, without showing its key. An unlock started for the browser finishes in its own tab when another comes to the front.

| Action | Behavior |
|---|---|
| `get-databasehash` | hash |
| `associate` | `key` must be the session's key. Asks for a name ("Connect a Browser?"), warns if it exists, stores `idKey` (or `key`) |
| `test-associate` | checks the stored key for this name |
| `get-logins` | searches every unlocked database the extension's `keys` prove connected, in every window; with "Search all unlocked databases" off (16, `browserAllDatabases`), the active database only. Asks for undecided entries. Errors: 14 no URL, 8 not connected, 15 none found, 19 all denied. An entry with a one-time password has its current code in `totp` |
| `set-login` | without `uuid`: adds a login (title = host, with port) to the active database if connected, else the first connected one, in `groupUuid` or the browser group. With `uuid`: asks, then updates username and password, keeping history. Values containing `{REF:` are refused (34). The password saved leaves the passwords not saved yet (15.4) |
| `generate-password` | opens the generator; one at a time per session. The password used is remembered until a login holds it (15.4) |
| `get-database-groups` | the active database must be connected; tree without the recycle bin |
| `create-new-group` | the active database must be connected; path such as `Internet/Shops`; returns it if it exists, else asks and creates the missing groups |
| `lock-database` | replies, then saves and locks the active database |
| `get-totp` | the current code of the entry `uuid`, if a `get-logins` reply gave that entry to one of the session's connections since its database was unlocked, and it is not in the bin, in the templates group, hidden or expired. Otherwise an empty code, whatever the reason. Error 8 if no unlocked database is connected |
| `passkeys-register` | creates a passkey (18.10). Error 8 if no unlocked database is connected |
| `passkeys-get` | signs in with a passkey (18.10). Error 8 if no unlocked database is connected |
| anything else | error 12 |

Error codes: 1 database not opened, 2 hash not available, 3 client key missing, 4 cannot decrypt, 5 timeout, 6 cancelled or denied, 7 cannot encrypt, 8 association failed, 9 key change failed, 10 key not recognized, 11 no saved databases, 12 incorrect action, 13 empty message, 14 no URL, 15 no logins, 16 no groups, 17 cannot create group, 18 invalid UUID, 19 access to all entries denied, 34 references not allowed. Passkey errors, inside the reply (18.10): 15 no passkey, 21 credential excluded, 22 cancelled, 24 empty request, 25 invalid URL, 26 origin not allowed, 27 domain not valid, 28 origin and relying party do not match, 29 no supported algorithm, 31 unknown error, 32 challenge too short, 33 invalid user ID.

A change made by the browser is saved immediately, unless the user is editing in that database. It cannot be undone, and it forgets the undo steps of that database (17.1). After every question the app checks that the database is still open before replying.

### 18.9 Questions

Questions appear in the **question window**, never in the main window: a small window without frame, above other windows, out of the taskbar, centred in the upper third of the screen with the mouse pointer. KeeStore doesn't become the active application for it, so the browser stays in front. It takes the keyboard (Enter, Esc) and stays until every question is answered. Its own sandboxed page and preload (2) get only what a question shows: site, entry titles and usernames, database names, never a password; the answer goes to the main process.

- Questions queue up; only one shows at a time, with "*n* more questions waiting" when others wait. Identical questions waiting (same kind, site and entries) are shown once and the answer goes to all. Esc refuses.
- A request that needs a locked database brings up the search panel (14.6) at the pointer, with its unlock view.
- **Generate a Password for the Browser** still opens the generator in the main window, brought to the front.
- **Allow access to logins without asking** (Settings → Browser, `browserAutoAllow`, off by default; "Any page of a site can then read that site's logins through the extension. Logins you denied and remembered stay denied. …"): access to logins is given without the question. Each time, a notification says "*site* got *n* logins without asking.", at most once a minute per site: KeeStore's own (a small window in the upper right corner, never focused, closing by itself), or the system's with **Use system notifications** (`systemNotifications`; macOS shows them for signed apps only). While it is on, the Dock menu (macOS) says "Browser: logins given without asking". Connecting a browser, saving or updating logins, creating groups and passkeys still ask.

- **Connect a Browser?** Name this connection; **Deny**, **Connect**.
- **Allow Access to Logins?** Site; entries with checkboxes (all checked), usernames, and the database name if several are open; "Remember this decision on this computer" (checked); **Deny**, **Allow Selected**. Unchecked entries are denied. Deny denies all. Esc decides nothing and remembers nothing.
- **Update Login?** Entry, and the username change if any; **Cancel**, **Update**.
- **Create Group?** **Cancel**, **Create**.
- **Generate a Password for the Browser**: the generator.
- **Create a Passkey?** "*site* wants to create a passkey for *username*.", the database name if several are open, and, when the site has entries, "Save it in:" with **A new entry** and those entries (with "replaces its passkey" for one that has a passkey); the site's passkey for the same user is chosen, else a new entry. **Cancel**, **Create Passkey**.
- **Sign In with a Passkey?** "*site* asks to sign in with this passkey:" (or "with a passkey. Choose one:"), the passkeys with username, title and database name if several are open, the first chosen; **Cancel**, **Sign In**. Always asked, even with a remembered decision, since the reply tells the site the user was verified.

### 18.10 Passkeys

KeeStore is the authenticator of the extension's passkey requests, compatible with KeePassXC. The extension sends them only when its own Passkeys setting is on.

**Requests.** `passkeys-register` and `passkeys-get` carry `publicKey` (the page's options, with binary values in base64url without padding), `origin` (the page's), `keys`, and for registration `groupName` (the extension's default passkey group). An empty `publicKey` gives 24. Errors go inside the reply, as `response: { errorCode }` with `success: "true"`, so the extension tells the page why; association errors stay in clear.

**Origin and relying party.**
- The origin must be `https`, or `http` on `localhost` or a `.localhost` name (25), with a host that is a domain, not an IP address (27); an empty origin gives 26.
- The relying party is `rp.id` (registration) or `rpId` (sign-in), lowercased, else the page's host. It must be the host, or a parent domain of it that is not a public suffix, within the host's registrable domain, by the Public Suffix List with its private domains (tldts): `login.example.com` may use `example.com`, a page on `github.io` may not use `github.io` (28).
- The challenge must be base64url of at least 16 characters (32). The user ID, decoded, 1 to 64 bytes (33).

**Algorithms.** The first of `pubKeyCredParams` of type `public-key` that KeeStore supports: ES256 (-7, ECDSA P-256), EdDSA (-8, Ed25519), RS256 (-257, RSA 2048, exponent 65537). No list: ES256. None supported: 29. Keys are made and used with Web Crypto in the window.

**Registration.**
- If a passkey of an `excludeCredentials` ID exists for the relying party in a connected database: 21, without asking.
- It goes to the active database if connected, else the first connected one. The question (18.9) offers the site's passkeys of the same user ID, then the site's logins (18.7) without a passkey. Cancel: 22.
- A new entry goes to the group `groupName` (a path; missing groups created), else "KeePassXC-Browser Passkeys" (icon 13, created in the root when needed). Title "*relying party name* (Passkey)" (the relying party ID without a name), username `user.name` (else `displayName`), URL the origin, icon 13. An existing entry keeps its fields; its old version goes to the history and its earlier passkey fields are replaced.
- Credential ID: 32 random bytes. Reply `response`: `id` (base64url), `type: "public-key"`, `authenticatorAttachment: "platform"`, `clientExtensionResults` (`credProps: { rk: true }` if asked, else empty), and `response` with `clientDataJSON`, `attestationObject`, `authenticatorData`, `publicKey` (SubjectPublicKeyInfo), `publicKeyAlgorithm` and `clientExtensionResults`. Binary values in base64url without padding.

**Sign-in.**
- Candidates: in every connected database, entries with a passkey for the relying party, outside the recycle bin and the templates group, not expired. With `allowCredentials`, only those whose credential ID is listed (compared as bytes), keeping listed items of type `public-key` whose transports are none, `internal`, `usb` or `nfc`; if the site lists items and none is kept, there is no candidate. Without it, those with a user handle. None: 15. Cancel: 22.
- Reply `response`: `id`, `type`, `authenticatorAttachment: "platform"`, `clientExtensionResults: {}`, and `response` with `authenticatorData`, `clientDataJSON`, `signature` and `userHandle` (the stored value, else null).

**Data.**
- `clientDataJSON`: `{"type":"webauthn.create" or "webauthn.get","challenge":<as sent>,"origin":<origin>,"crossOrigin":false}`, in that order.
- Authenticator data: SHA-256 of the relying party ID, flags, counter 0 (4 bytes). Flags: user present, user verified, backup eligible, backed up (`0x1D`), and attested data at registration (`0x5D`); at sign-in, backup eligible and backed up follow `KPEX_PASSKEY_FLAG_BE` and `_BS` (off only if "0"). The same authenticator data is in the attestation and in `authenticatorData`.
- Attested credential data: AAGUID `fdb141b2-5d84-443e-8a35-4698c205a502` (KeePassXC's), ID length on 2 bytes, credential ID, and the COSE key: ES256 `{1: 2, 3: -7, -1: 1, -2: x, -3: y}`, EdDSA `{1: 1, 3: -8, -1: 6, -2: x}`, RS256 `{1: 3, 3: -257, -1: n, -2: e}`.
- Attestation object: CBOR `{"fmt": "none", "attStmt": {}, "authData": …}`.
- Signature: over the authenticator data followed by SHA-256 of `clientDataJSON`. ES256 in DER, RS256 PKCS#1 v1.5 with SHA-256, EdDSA raw.

**In the entry** (written as KeePassXC writes them; protected marked *):
`KPEX_PASSKEY_USERNAME`, `KPEX_PASSKEY_CREDENTIAL_ID`*, `KPEX_PASSKEY_PRIVATE_KEY_PEM`* (PKCS#8, `-----BEGIN PRIVATE KEY-----`), `KPEX_PASSKEY_RELYING_PARTY`, `KPEX_PASSKEY_USER_HANDLE`* (the user ID as sent), `KPEX_PASSKEY_FLAG_BE` and `KPEX_PASSKEY_FLAG_BS` = `1`, and the tag `Passkey`. Strongbox's `KPEX_PASSKEY_GENERATED_USER_ID` is read as the credential ID when present, and `KPXC_PASSKEY_USERNAME` as the username; neither is written. A stored key whose algorithm is EC P-256, Ed25519 or RSA is read whichever app made it. An entry has a passkey when it has a private key and a credential ID.
