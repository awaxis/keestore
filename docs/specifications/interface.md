# KeeStore specifications: interface

Part of the [specifications](../SPECIFICATIONS.md).

## 4. Application lifecycle

- Application name "KeeStore". User data folder: `<appData>/KeeStore` (macOS `~/Library/Application Support/KeeStore`, Windows `%APPDATA%\KeeStore`, Linux `~/.config/KeeStore`).
- An unpackaged build uses the folder in the `KEESTORE_USER_DATA` environment variable when set. Packaged builds ignore it.
- **Single instance.** A second start hands its `.kdbx` argument to the first, whose window is restored and focused, and exits. The relay mode is exempt. A start with `--search-panel` shows the search panel instead (14.6), in the first instance or, at launch, once the window's page has loaded.
- A `.kdbx` file can be opened by double-click (file association), command-line argument or the macOS `open-file` event. A file received before the window has loaded is opened once it has, in the window in front. A file already open in a window brings that window and its tab to the front (7.1).
- **Windows** (7.6): 1100 × 720 the first time, minimum 760 × 480, shown when ready. A new window opens 28 px right of and below the one in front, with its size. A window's title is "KeeStore" with no database, otherwise the file name, followed by " — Edited" when the active database has unsaved changes. On macOS the window's edited mark is set if *any* of its tabs has unsaved changes.
- **Launch at login** ("Open KeeStore when you log in", 16): an installed KeeStore registers itself with the login items on macOS and Windows, or as `~/.config/autostart/keestore.desktop` on Linux; a development copy never does. Started at login (`--login` on Windows and Linux, the login item's own flag on macOS), it starts minimized.
- **Start minimized** (16): the first window starts minimized (on macOS hidden, shown when the Dock icon is clicked). Not when KeeStore is started to open a file.
- **Text size** (16): Small 90 %, Normal 100 %, Large 120 %, or Custom from 50 to 300 %. It is each window's zoom when it opens; the search panel keeps its size. Zoom In and Zoom Out change it for the moment; **Reset Zoom** comes back to it.
- **Size and position** of the window in front are saved half a second after the window stops moving or resizing, when it closes and on quit, and restored when a window is created. Maximized is restored too (on macOS a zoomed window is an ordinary size); full screen and minimized are not, and leave the saved state as it was. The window goes exactly where it was, even across screens or partly off one. It is centered on the primary screen, and reduced to it if larger, when less than 100 px of its width is on a screen, its top is above a screen or within 100 px of its bottom, or it is larger than all screens together (10 px of tolerance for invisible borders). Under Wayland, apps cannot know or set their position: only the size is restored.
- With "Reopen the last database on launch", the windows open at the last quit come back at launch, each where it was with the databases it held, locked, its active tab last (`session`, 5.1). Missing files are left out, and windows left without a file are not reopened, except the first. Without a saved session, the most recent file is shown. A file opened from the system or the command line wins; a missing file shows the welcome view without an error.
- Startup order: deny permissions, load settings, register IPC, build the menu, start the vault engine (2.1), create the windows, register the search panel's shortcut, start the lock monitor, start the browser server if enabled, start the update check (3.9), refresh browser registrations (packaged builds only). On Windows, packaged builds add the task **Search Panel** to the taskbar menu. Global shortcuts are released on quit.
- **Closing a window** with unsaved changes asks: "Some databases have unsaved changes." with **Cancel** (default) and **Discard Changes**. An edit in progress counts as an unsaved change. Its databases close with it.
- Closing the last window quits, except on macOS, where the app stays and clicking the Dock icon, or choosing a recent file, opens a window again. Closing the last window also closes the search panel. The Dock menu of macOS lists the open databases (7.6), then **Search Panel**.
- **Quit** is held while a copied secret must be cleared, settings are being written or SSH keys are being removed (3 seconds at most), then resumes. SIGINT, SIGTERM and SIGHUP quit in the same way. If the user cancels that quit, the next one is held again in the same way.

## 7. Databases, tabs and locking

### 7.1 Tabs

Each open database is a tab with its own file, database, dirty flag, view, selected group and entry, focus, expanded groups, search text and edit in progress. Search *options* are shared by all tabs. A database is open in one tab of one window only.

- The tab bar is under the title bar (9), above everything else in the window. It is shown with two tabs or more, the **+** button counting as one; with **Always Show Tab Bar** (View menu, `alwaysShowTabBar`, 5.1), always. Otherwise it appears only while a tab is dragged over the window, so it can be dropped there.
- **+**, after the last tab ("Open or create a database"), opens a menu: **Open Database…**, **New Database…**, then the recent files. They open in this window.
- A tab shows the database's name (the last one seen while it is locked; the file name when no name is known), "*name* — *file*" when two tabs' databases have the same name, a lock if locked, "Read only" for an unlocked read-only database (6.1), and a dot if it has unsaved changes. Its tooltip is the path. The window title is the active tab's file name, followed by " — Read only" for a read-only database, with or without the tab bar. A close button appears on hover, on the left.
- Tabs move by dragging, within the tab bar or to another window's (7.6): a line shows where the tab will be dropped.
- Click selects; middle click closes; right-click selects it and offers **Open in New Window** (with two tabs or more), **Lock Database** and **Close Database**.
- Opening a file that is already open, in this window or another, brings its window and tab to the front. A dialog that is open blocks tab changes.
- Closing a tab shows the one that takes its place, or the last one; with none left, the welcome view. Next and previous wrap around.
- Opening a database selects its root group, with the root and the groups marked expanded in the file open. The tree is kept while the database is locked, as identifiers of groups only, so unlocking shows it as it was left; a group added elsewhere meanwhile is shown as the file has it. Closing the tab forgets it.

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

**Minimize the window after unlocking** (16): once a database is unlocked from a window, that window minimizes. Not when unlocking from the search panel.

### 7.5 Touch ID

macOS, within a session, if the option is on and Touch ID is available. The unlock view of a database already unlocked since KeeStore started has an **Unlock with Touch ID** button; the password field stays.

- Each unlock, with Touch ID or the master key, gives 8 hours. Creating a database counts as typing its master key. Turning the option on covers the databases already unlocked, from their last unlock.
- The master key is needed again after 8 hours, 3 failures, a change of the enrolled fingerprints or of the master key, if the clock is set back, and if the window holding the database is closed or reloaded. A cancelled prompt is not a failure.
- Each Secure Enclave key serves for one successful unlock; every unlock makes a new one. Quitting drops everything; closing a database or turning the option off drops its part.

### 7.6 Several windows

Since the databases live in the vault engine (2.1), a window is only a view, and several windows can show different databases.

- **New Window** (File menu; Alt+Shift+N on Windows and Linux, none on macOS, where ⌥⇧N types a character every field would lose): an empty window with the welcome view.
- **Open in New Window** on a tab, or **Move Tab to New Window** (Window menu, the active tab; with two tabs or more): the tab leaves its window for a new one, unlocked or locked as it was, with its selection and search.
- **Dragging a tab** out of the tab bar does the same, the new window placed where it is dropped. Dropped on another window's tab bar, the tab moves there. A window whose last tab leaves closes.
- **Merge All Windows** (Window menu, with two windows or more): the tabs of the other windows join the window in front, after its own; windows left with no database close.
- The **Window menu** lists the open databases of every window, grouped by window; a window with none shows its title. Choosing one brings its window and tab to the front. On macOS this list replaces the system's list of windows, and the Dock menu shows it too.
- Menus, shortcuts and the toolbar act on the window in front. Auto-lock (7.4) and settings apply to every window. The search panel and the browser extension see the unlocked databases of every window; the active database is the active tab of the window last in front.
- An edit in progress moves with its tab. A window that closes or reloads locks its databases.

## 9. Main window layout

From top to bottom: title bar, tab bar (if any), toolbar (if at the top), unsaved changes stripe (9.5, when shown), panes, toolbar (if at the bottom). Panes from left to right: sidebar, entry list, inspector. The inspector can also go **under the list** (View menu **Inspector on the Right** / **Inspector at the Bottom**, as radio items, or Settings, General; `inspectorPosition`, 5.1): the list and its status bar on top, the inspector below.

- Dividers are 1 px with a 9 px grab area and follow the pointer exactly. Minimum widths: sidebar 150, list 260, inspector 260. The sidebar and inspector may take any width that leaves the list its minimum, and are limited again when the window shrinks, without losing the preferred widths.
- Under the list, a horizontal splitter sets the inspector's height (default 300, remembered apart from its width, 5.2): the list keeps 160 px and the inspector 180, and on a window too short for both the inspector shrinks first, down to 80. The splitter takes the keyboard focus; ↑ and ↓ move it by 16 px. Its tooltip: "Drag to share the height between the list and the inspector". The status bar (11) stays with the list.
- The **inspector** can be hidden, in both positions. Switching keeps the selection and an edit in progress.
- **Title bar**, drawn by KeeStore: 28 px on macOS, with room for the traffic lights (taken back in full screen); 34 px on Windows and Linux, where the system draws its window buttons at the right, in the bar's colors, which follow the theme. The window's title is centered. The bar moves the window, and a double click zooms or maximizes it as the system does; its buttons and menus don't. On Windows and Linux it replaces the menu bar: the menus (File, Edit, Entry, View, Window, Help) are drawn at its left, each opening the same menu under its name.
- **Auto-save**, at the right of the title bar, left of the inspector button: a switch that turns auto-save on or off (8.5; "Save automatically after each change" when off), whose free side shows the state as the Save button does (a check, a turning arrow, a dot while an edit holds the save, a warning), and, with auto-save on, the state as text: **Saved**, **Saving…**, **Editing**, **Not Saved** (with the reason in its tooltip).
- **Inspector button**, at the right of the title bar, wherever the toolbar is: a side panel or a bottom panel, as the inspector is placed, filled when it is shown. A click shows or hides it. A right-click offers **Show Inspector** (checked when shown), **Inspector on the Right** and **Inspector at the Bottom** (the current one checked).

### 9.1 Toolbar

The toolbar is a list of items the user chooses and orders (`toolbarItems`, 5.1). The default: **Add**, **Delete**, **Save**, **Actions**, a flexible space, the search field, a flexible space, **Password Generator**, **Settings**, **Database**, **Lock**. The inspector's button and auto-save are in the title bar (9).

- **Items:** Add (menu), **Add Entry** and **Add Group** (no menu), Delete, Save, Actions, **Copy Username**, **Copy Password**, **Copy URL** (the selected entry's field, as the menu commands; disabled without one entry selected or when the field is empty), **Auto-Type** (a click types the entry's sequence; its arrow, "Auto-Type variants", offers its sequences as the Actions menu does), **Share** (23.2), the **Search Bar** (once at most, taking the free width), **Search** (a button: focuses the search bar when it is in the toolbar, otherwise shows a search field above the entry list, kept while it holds text and hidden by Esc on an empty field or its ×; ⌘/Ctrl+F does the same, whatever the toolbar holds), Password Generator, Settings, Database, Lock, **Flexible Space** and **Separator** (both repeatable).
- **Customize Toolbar…** (View → Toolbar, and first in the toolbar's context menu) opens a dialog: "Toolbar", the current items in a row ("Empty: drag items here."), and "Available items". Items are dragged into the row, within it to reorder, and out of it to remove; each available item has a + ("Add *item*"), and a selected item of the row moves with ← → and is removed with Delete or its ×. **Restore Default** puts back the default; "Show" and "Position" set the style and place. Changes apply at once, in every window; **Done** closes it.
- **Narrow windows:** while the items don't fit, the labels are dropped first, then the last buttons go into a » menu ("More", "Buttons that don't fit") at the end.

- **Add** (a plus in a circle; "Add an entry, from a template, or a group") opens a menu: **Add Entry**, **Add from Template ▸** (12.5), **Add Group**. A click alone adds nothing.

- Icons over labels, icons only, or hidden; at the top or bottom. Right-clicking the toolbar (outside the search field) offers **Customize Toolbar…**, **Icon and Text**, **Icon Only**, **Hide Toolbar**, **Toolbar at Top**, **Toolbar at Bottom**.
- Delete is disabled with no entry selected (entry focus), on the root group (group focus), or while editing. It acts on a multiple selection (10.3). Save is disabled with neither unsaved changes nor an edit in progress.
- **Save with auto-save** (8.5, a database that has a file): the button shows the state in its icon and label, and stays enabled. **Saved** (disk with a check; "Saved automatically after each change. Click to save now.") when nothing is left to save; **Saving…** (disk with a turning arrow, still under reduced motion; "Saving automatically…") while a change waits for its delay or is being written, shown 0.5 s at least; **Save** (plain disk; "Saved when you click Done.") while an edit in progress with changes holds the save; **Not Saved** (disk with a warning, in the warning color; "*file* could not be saved: *reason*. Click to try again.") after a failure. The label keeps the width of the longest. A click saves at once, as ⌘/Ctrl+S does.
- **Password Generator** shows a dot while passwords given to the browser are not saved yet (15.4), with the tooltip "Password Generator: *n* passwords given to the browser are not saved yet".
- Add and Delete are disabled in a read-only database (6.1).
- **Actions** (tooltip "Actions on the selected entry or group") opens, under the button, the context menu (13) of what is selected: the group or groups when the sidebar has the focus, else the entry or entries, else the menu of the list's empty part. **Database** opens Database Settings (16), as the File menu does. Both are disabled with no database open.
- Buttons do not take the keyboard focus.
- The search field, in the default toolbar, is centered on the window, with width `max(140px, min(420px, 100% − 540px))`, reduced down to 140 px when the buttons need the room.
- With the toolbar hidden, the search field moves above the entry list.

### 9.2 Focus

The store tracks whether the *group tree* or the *entry list* has focus. It decides what the inspector shows and what Edit, Delete, Copy and Duplicate act on. While editing, focus changes are ignored: the inspector keeps showing the item being edited.

### 9.3 Toasts

Short messages at the bottom center for 2.5 s (appendix C). A new one replaces the previous.

### 9.4 Language

The interface is in English or French. The setting is **System** (default), **English** or **Français**; the two language names are never translated. System takes the first of the system's preferred languages, or English if KeeStore does not have it.

- A change applies at once to the window, menus and dialogs, without restarting, locking or losing an edit in progress. The page's `lang` follows.
- Texts are in one file per language with the same keys. English defines the keys, placeholders and plurals, and a missing translation fails the type check. Plurals follow `Intl.PluralRules`.
- Dates and decimals use the system's locale if it is in the interface language, otherwise the language alone.
- Electron menu roles have translated labels.
- **Not translated:** stored data (KDBX field names, existing names, custom data), search prefixes (14.3), the browser protocol and its errors, names of algorithms and products.
- New items are named in the interface language ("New Entry", "New Group", "Recycle Bin", " - Copy", "Passwords", "New Preset"). The name is then ordinary data. The generator's Default preset is stored as "Default" and shown in the interface language.
- Electron's prefix ("Error invoking remote method…") is removed from error messages.
- French puts a no-break space before `? ! : ;` and inside « ». Its toolbar label for the generator is shortened: "Générateur".
- The layout must fit both languages at the minimum window size.

### 9.5 Unsaved changes stripe

A stripe above the panes, wherever the toolbar is, for the active tab: 28 px high, amber background, text and bottom border from the colors `stripe-bg`, `stripe-text` and `stripe-border` (19). It shows a warning icon, the text, a button and a close button ×. Its buttons do not take the keyboard focus; screen readers announce it once (`role="status"`).

| Shown when | Text | Button |
|---|---|---|
| A save failed (8.1), until one succeeds | *file* could not be saved: *reason* | **Retry** |
| A merge left something the file lacks (8.2, 8.4) and nothing else changed since | *file* on disk lacks changes you have here. | **Save** |
| A change was applied and is not saved | This database has unsaved changes. | **Save** |

- The first that applies is shown. With auto-save on (8.5), only the failure.
- Not shown on a locked database, nor for a draft alone (the tinted inspector shows it). Expanding or collapsing groups is not a change.
- **Save** and **Retry** save as ⌘/Ctrl+S does, applying a draft first.
- × hides it for that tab. It comes back at the next applied change, or 10 minutes later if the database is still unsaved, and after a failure. Each tab keeps its own state. A save, by any means, hides it.

### 9.6 Update stripe

A stripe like 9.5, light blue (colors `update-bg`, `update-text`, `update-border`, 19), for the whole app: at the top of the welcome and unlock views, and in the main view under the unsaved changes stripe when both show. Its buttons do not take the keyboard focus.

| Shown when | Icon, text | Buttons |
|---|---|---|
| The user has not answered yet (first launch, or a copy older than the setting) | circled i, "Check for updates once a day? KeeStore asks GitHub for the latest version; nothing about your databases is sent." | **Check Once a Day**, **Not Now**; × counts as Not Now |
| A check found a newer version (3.9) | download, "KeeStore *x.y.z* is available." | **What's New** (16), **Download…** (opens the release page), **Skip This Version**; × ("Later") |

- The answer to the question is stored, and the question is never asked again; **Check Once a Day** checks at once. The setting can be changed in Settings → General.
- A skipped version is not offered again by the automatic check; a newer one is. × hides the stripe until the next launch, or until a check finds another version.

## 10. Sidebar

Two panes, each with a fixed title and scrolling on its own under it: Searches & Tags on top, the group tree below, with a horizontal splitter between them (1 px, a 9 px grab area, the row-resize pointer). The splitter sets the most the top pane may take, as a share of the sidebar's height, remembered on this computer (5.2): the top pane never takes more than its content needs, and the tree has the rest. Each pane keeps its title and two rows of 24 px; on a sidebar too short for both, the tree keeps its minimum and the top pane shrinks down to its title. Double-click on the splitter: back to a third. The splitter takes the keyboard focus (shown in the accent color); ↑ and ↓ move it by a row. Its tooltip: "Drag to share the height between Searches & Tags and the groups".

### 10.1 Searches & Tags

The top pane, titled "Searches & Tags" (not collapsible), with two collapsible parts:

- **Searches**: the predefined searches (14.5) first, then pinned searches (pin icon), then the last 10 recent searches that are not pinned (clock icon). Empty: "Searches you run appear here".
- **Tags**: every tag outside the recycle bin, with its number of entries, sorted by name, compared without case. Empty: "No tags".

Clicking a row runs the search; the row of the current search is highlighted. A pinned search restores the options it was pinned with, except "Selected group only", which stays as the user set it, and shows its name instead of its query when it has one, with "*name* (*query*)" as tooltip. A pin button appears on hover on searches, taking the place of the row's count. Right-click:

- pinned: **Rename…**, **Unpin Search**. Rename Pinned Search: "Shown instead of the query “*query*”. Leave it empty to show the query." The name is stored with the pinned search (14.4) and is not undone, like pinning;
- recent: **Pin Search**, **Remove from Recent Searches**, **Clear Recent Searches**;
- tag: **Pin Search** or **Unpin Search**, **Remove from All Entries…** (13.1).
- the title Searches, or a predefined search: **Predefined Searches**, with a check mark, hides or shows them all. This is remembered on this computer.

**Dropping entries on a tag:** entries dragged from the list (one, or the selection) can be dropped on a tag, outlined while they are over it: the tag is added to those that don't have it (13.1). Dropped on the Tags heading, they open **New Tag**.

### 10.2 Group tree

The bottom pane, titled with the database name ("Database" if empty). Selecting a group with the keyboard or elsewhere scrolls this pane only; dragging near its top or bottom edge scrolls it.

- Each row: disclosure triangle, icon, name ("Untitled" if empty), and the number of entries directly in the group, if any. Indentation 16 px per level. The bin always comes last among its siblings and shows icon 43. Expired groups are struck through.
- One click selects the group alone, shows its entries and shows its details in the inspector. It also clears the search, except with "Selected group only".
- During a search of the whole database no group is highlighted.
- Keyboard: Up and Down move; Right opens, then goes to the first child; Left closes, then goes to the parent. **Move Up** and **Move Down** (⌘/Ctrl+Alt+↑ and ↓, the Entry menu and the group's context menu) move the selected group one place among its siblings, when the tree has the focus and one group is selected; never past the bin, nor beyond either end.
- Groups and entries can be dragged onto a group to move them. Dragging groups, the top quarter of a row drops them **before** that group, the bottom quarter **after** it, the middle **into** it; entries go only into a group. Before and after show a 2 px accent line at the row's indent, into outlines the row in the accent color; the mark goes when the drag ends. The root takes only drops into it, and nothing goes after the bin, which stays last among its siblings: a drop after it goes before it. Several groups keep their tree order. The order is stored in the file and marks the database as edited. The root and the bin cannot be dragged, and a group cannot be moved into itself or a descendant. Dragging a selected row moves the whole selection, with the number of items as a label under the pointer; if one of the groups cannot be moved there, none is.
- Expanding or collapsing a group does not mark the database as edited. The state is stored in the file at the next save (8.1), including groups that KeeStore expanded itself.

### 10.3 Multiple selection

Several entries can be selected in the list, or several groups in the tree, never both.

- A click selects one row. ⌘/Ctrl+click adds or removes one. In the list, a rectangle selects too (11). Shift+click, and Shift+Up and Shift+Down, select from the anchor to the row. ⌘/Ctrl+A selects all the rows shown; in the tree, without the groups in the bin.
- The anchor is the last row clicked or added. Removing a row moves the anchor, and the starting point of Up and Down, to the nearest selected row. In the tree, at least one group stays selected.
- The root and the bin are never part of a multiple selection: ranges skip them. In the tree, the modifiers have no effect while no group is highlighted (a search of the whole database); a click then works as usual.
- A row that is no longer shown (another search, a collapsed parent, a merge) leaves the selection, so an action never applies to a hidden row. Selecting another item, another group or searching ends it. Each tab keeps its own.
- Only copying (entries), deleting and moving act on several items. A subgroup selected with one of its parents is handled once, with the parent.
- Edit, Duplicate, and the commands copying a field, do nothing but show "Select a single entry" or "Select a single group". So do adding and pasting with several groups selected, and copying several groups.
- Changing the selection goes through the guard (12.2).

## 11. Entry list

Shows the entries directly in the selected group, or the search results.

| Column | Default width | Double-click |
|---|---|---|
| Attachments (a paper clip, no title) | 26 | |
| Title (with icon) | 200 | |
| Username | 150 | copies the username |
| Password (eight bullets, or empty) | 100 | copies the password |
| URL | 180 | copies the URL |
| Group (search results only): its path from the root's child, as "General › Business › IT" | 120 | leaves the search and shows the entry in its group: the group is selected, it and its parents are expanded in the tree, and the entry stays selected |
| Modified | 150 | |

- Clicking a header sorts by it; clicking again reverses. Initially Title, ascending. Text is compared in lowercase. The sort is not stored.
- Dragging a header's right edge resizes the column (minimum 40); double-clicking it restores the default width.
- Right-clicking the header lists the columns with checkmarks (Title cannot be hidden), **Fit Columns to Width** and **Reset Column Widths**. Hiding the sorted column sorts by Title.
- Normally columns keep their width and the list scrolls sideways. With Fit, they share the width in proportion to their widths, each at least 60 px.
- An entry with a passkey has the passkey mark after its title. An entry with attachments has a paper clip in the first column, with the tooltip "*n* attachments"; sorting by that column sorts by their number. Its header shows the paper clip, and the header's menu names it Attachments.
- An entry with colors (12.1) draws its row with its background color and its text color; with only a background color, the text is black or white, whichever contrasts more (WCAG luminance). A selected row keeps the selection's colors.
- Rows are 24 px with a striped background that continues below the last row. The header stays visible while scrolling. Expired entries' titles are struck through. The selected row is accented, or gray when the list does not have focus. Several rows can be selected (10.3).
- Up and Down move the selection and scroll to it. Rows can be dragged to a group, with the rest of the selection if the row is part of it (10.2).
- **Selecting with a rectangle**, as in Finder's list view: pressing below the rows, or on a row outside its title and user name text, and dragging draws a rectangle; the rows it touches are selected as it moves. With ⌘/Ctrl held, the rows it touches are toggled; with Shift, they are added. Near the top or bottom edge the list scrolls and the rectangle follows. Pressing on a row's text still drags the entries.
- A click below the rows, or in an empty list, clears the selection, and so does Esc in the list: the inspector shows the group.
- Empty: "No entries in this group" or "No matching entries". With several groups selected, no entry is listed: "Several groups are selected".
- Footer: "*n* entries" ("1 entry"), and while searching: matching “*query*”. With several entries selected it adds " · *n* entries selected"; with several groups selected it is empty.
- Footer, right: if entries have expired, a warning icon and "*n* expired entries" as a link that runs `is:expired`. Entries left out of searches are not counted. An entry that expires while the database is open is noticed within 30 seconds.
- Footer, far right: the **clipboard countdown**. While a copied secret waits to be cleared, a ring that empties and the seconds left ("24s"), whatever the kind of copy and the tab. A click clears the clipboard if it still holds the secret ("Clipboard cleared"), and leaves another copy alone; the list keeps the keyboard. It is hidden with the delay at Never, after another copy made in KeeStore, and when the window becomes active after a copy made elsewhere; the delay itself still runs. On macOS the number of changes of the pasteboard is compared, without reading it; elsewhere the text is compared in the main process. A new window shows it again.

## 12. Inspector and editing

### 12.1 Content

Shows the selected entry (entry focus), else the selected group when not searching, else "No selection". With several items selected: "*n* entries selected" with **Copy Entries** and **Move to Recycle Bin…** or **Delete…** (when all are deleted permanently), or "*n* groups selected" with the deletion only.

**Header:** icon (32 px), name, subtitle (for an entry, the path of its group; "in *parent*" or "Root group" for a group), a **Share…** button (23.2) for an entry or group that can be shared, and **Edit**, or **Cancel** and **Done** while editing. **Edit** is disabled in a read-only database, with the tooltip "This database is read only." While editing, the icon opens the icon picker.

**Group path** of an entry: the groups from the root's child down to its group (the root alone for an entry in the root), separated by "›" (U+203A, in the system fonts of every system). When it does not fit, it keeps the first group and the last two, with "…" between them; the whole path is the tooltip. Each group is a link that selects it in the tree and shows its entries, except while editing; a click counts only if the mouse moved less than 4 px. The search panel and the Group column show the same path as text.

**Entry tabs,** in order: General, Custom, Autotype, Passkey (only for an entry with one), Browser (when browser integration is on, 18.6), SSH (when SSH Agent is on, 12.4), Files and History. They are a row of icon buttons drawn as the toolbar's (36 × 26 icon area, radius 6, the chosen tab drawn as pressed), each with its name as tooltip and the tab role: General an identity card, Custom a list with a pencil, Autotype a keyboard, Passkey the passkey icon, Browser a globe, SSH a terminal prompt, Files a paperclip, History a clock. Custom, Files and History show their count as a badge on the icon's corner (none at 0). General shows a warning mark when its one-time password can't be read, Autotype when one of its windows is refused. On the right of the list the buttons are 44 px at most and centred; under the list (9) they keep to the left, and from 620 px of width each shows its name next to its icon, the count after the name, with the hover and chosen backgrounds over the whole button. Another entry opens on the tab last chosen, for the session (General when that entry has no such tab, the choice being kept for the next one).

Under the list, from 788 px of width, **Notes** and **Created**, **Modified** and **UUID** move to a column of their own on the right, whatever the tab, reading or editing: the tab takes 60 % (760 px at most), the column the rest, with a line on its left. The column stays in place while the tab scrolls.

- **General, reading:** Username, Password (hidden), One-time code (if set up: the code, a ring that empties as the period runs out, with the seconds left, in red for the last 5, and a copy button; with "Hide one-time codes until clicked" (16, on by default) the code shows as dots until a click or the eye button shows it, until the next code, and a click then copies it; the copy button and shortcut work either way), URL, Additional URLs (if any: one per line, each with open and copy buttons, never hidden even if protected), a **Browser** line when browser integration is on and the entry has remembered sites or options ("Browser: allowed on 2 sites, denied on 1 · Manage"; Manage opens the Browser tab), Expires (if set, in red when past), Tags (if any), Notes, then Created, Modified and UUID. Values have buttons on hover: show/hide (secrets), open in browser (http and https URLs), copy. An empty value shows "None".
- **General, editing:** Title (focused), Username, Password (show/hide, generate, strength meter), One-time password (12.6), URL, Additional URLs, Tags, Expires with date and time (proposed: in 90 days), Notes.
  **Tags** are chips, each with × to remove it, followed by a text box ("Type a tag, then a comma or Enter"). A comma or Enter turns the text into chips (several at once from pasted text); a tag already there, whatever its case, is not added twice. Clicking a chip turns it back into text in its place; Backspace in an empty box at the start edits the chip before it. While typing, a list under the box (above it when there is no room, 200 px high at most, kept inside the window) offers the database's tags not yet on the entry, those starting with the text first, 50 at most; ↑ ↓ move in it, Enter or a click picks one, Esc closes it without cancelling the edit. Leaving the box keeps its text as a tag.
  Additional URLs has one box per URL, each with a **Remove URL** button, and an **Add URL** button. Enter in a filled box adds the next one. Empty boxes are not stored. Below a box that cannot match any site: "This URL can’t be read, so it won’t match any site." or "Wildcards are not supported. example.com also covers its subdomains."; **Done** stays enabled.
- **Autotype:** reading, "Disabled" when off, otherwise the entry's own sequence and its Windows (12.3) when set; editing, the Autotype checkbox, the sequence and the Windows. Kept in the history.
- **Passkey:** Site, Username and Credential ID (18.10), never the private key, and **Export Passkey…** (data 6.11). An entry without one gets it from **Import Passkey…** (Entry menu, 6.10); dropping `.passkey` files on the list or an entry imports them. Editing, the same, read-only, with **Remove Passkey…**, confirmed in place: "Once you save, *site* will no longer accept this passkey. To make a new one, sign in to the site another way.", **Cancel**, **Remove**; removing takes its fields and the `Passkey` tag out of the draft, and the tab stays until **Done** or **Cancel**, with "Passkey removed: click Done to keep the change, or Cancel to get it back."
- **Browser** (18.6): **Sites**, each site allowed or denied for this entry, with where it is kept ("this computer", "in the entry") and **Revoke** ("*site*: the browser will ask again"); sites kept on this computer are found for the entry's URLs only ("Sites remembered on this computer are found for this entry's URLs only. Settings → Browser forgets them all."). Empty: "No site remembered for this entry." **Options**, KeePassXC's: Hide from the browser extension, Skip auto-submit, HTTP Basic Auth (Forms and sign-in dialog, Sign-in dialog only, Forms only), read only, changed with **Edit**. Revoking a site kept in the entry is a change to the database.
- **Exclude from share** (23.1), KDBX 4 only: editing, a tick beside each field's label (username, password with its one-time password, URL with the additional URLs, notes, each custom field) and after each attachment's size, "Exclude from share: kept out of every link made from this entry"; the title has none. Reading, only the excluded ones show the mark "Excluded from share". A field a group above excludes shows it locked, "Excluded from share by the group “*group*”". A group, editing, has the same choice for field names ("Kept out of every share of the entries in this group and its subgroups. Only a share of this group can let them in, for that link."), and **Other field…** for a name its entries use.
- **Files:** name and size; **Preview**, **Open** and **Save to disk** when reading (a double click previews); remove and **Add File…** when editing. An added file whose name is taken becomes "*name* (2)" and so on. Empty: "No attachments".
  **Dropping files** from the system onto the inspector of an entry, or onto an entry's row in the list, attaches them, reading or editing, without opening an edit: the zone or row is outlined while files are over it. Outside an edit, the entry's current version goes to the history first, and the database is edited, as with **Done**; while editing that entry, the files join the draft. "*n* files attached to *title*". Folders are refused ("Folders can’t be attached: drop files.") or left out of a drop that also has files ("Folders were left out."). Dropping on another entry while one is edited: "Another entry is being edited: click Done or Cancel first." Above 1 MB in all, "Attach Large Files?" asks first: "These files take *size* in all. Attachments are kept inside the database file, which grows with them on every computer it syncs to: they are meant for small files such as keys or certificates." **Cancel**, **Attach**. Refused in a read-only database. The step can be undone (17.1).
  **Preview** shows the file in a wide dialog with its name and size: text as plain text whatever its extension (UTF-8 with or without a byte order mark, UTF-16 with one, otherwise Western text without control characters), the first 1 MB at most ("Only the first 1 MB is shown."), control characters shown as �, never interpreted; images (PNG, JPEG, GIF, WebP, BMP, ICO, SVG) fitted, a click toggles the actual size; audio (MP3, M4A, Ogg, Opus, WAV, FLAC) and video (MP4, M4V, WebM, OGV) with the player's controls. Anything else, or a file that cannot be decoded: "KeeStore can’t show this file." Buttons: **Open**, **Save to disk**, **Close**.
  **Open** opens the file in its default application (3.8), after "Open in another application?": "*name* will be written to a temporary file to open it in another application. KeeStore deletes it when the database is locked or closed, or when KeeStore quits.", "Don’t ask again", **Cancel**, **Open**. Programs and scripts cannot be opened: the button is disabled, with "KeeStore doesn’t run programs from a database. Save it to disk instead." If the system cannot open it: "*name* could not be opened."
- **Custom:** first, **Colors**: when reading, shown only if the entry has a color: Text color and Background color, each with a swatch and its `#RRGGBB` code, or "Default", then a **Fields** title. When editing, each color has a swatch that opens the system's color picker, its code (or "Default"), × ("No color") and eight quick colors in a row: text `#D93025` `#E8710A` `#B58900` `#2E9E44` `#00897B` `#1A73E8` `#8E44AD` `#808080`, background `#F4A6A6` `#F8C99A` `#F5E08A` `#A8DCA8` `#9ED9D4` `#A9C8F0` `#CDB4EE` `#C8C8C8`; below them a sample row, "How the entry looks in the list", drawn with the chosen colors. Colors are not counted in the tab's count. Then the custom fields: name above its value, hidden if protected; values keep their line breaks. Editing: each field has its name above, a button that turns into a text box with a click ("Click to rename the field"), then its value in a box that grows with its lines (Enter adds a line; a protected value stays masked), a lock button (pressed and closed when the field is protected, open when not; tooltip "Protect in memory and hide by default") and remove. **Add Field** adds "Field", or "Field 2", "Field 3"… when the name is taken, and focuses its value. While naming, a list offers the custom field names used in the database, the most used first, without those of this entry and the names kept for one-time passwords, additional URLs, passkeys and KeeStore. A name that is empty, a standard field's ("This name is kept for a standard field") or another field's of this entry ("Another field of this entry has this name") disables **Done**. Remove asks first: "Remove Field", "Remove the field “*name*” and its value? Until you click Done, Cancel brings it back; after that, it stays in the entry’s history." **Cancel**, **Remove**. The fields of a one-time password that can be read, the additional URLs and the passkey's fields are left to General and not counted. A field typed here with the name of an additional URL stays here until **Done**. Empty: "No custom fields".
- **History:** newest first, with icon, date and what the following edit changed: "Changed: title, username, password, URL, additional URLs, notes, one-time password, passkey, autotype, files, colors" (those that differ; autotype covers Autotype, the sequence and the windows) or "Other changes". A version opens read-only with **‹ All Versions**, **Restore This Version** and **Delete** (confirmed in place: "Delete this version for good?"). A version shows its additional URLs and its notes as General does, and its passkey's site, never its fields. Both are disabled while editing. Empty: "No previous versions".

**Group, reading:** three figures (entries here, subgroups, entries in total), Expires, Autotype, Default autotype sequence (if set), Include in search, Notes, Created, Modified, UUID. **Editing:** Name, Expires, Autotype, Default autotype sequence (placeholder `{USERNAME}{TAB}{PASSWORD}{ENTER}`), Include in search, Notes.

**Notes** (entries, groups, history versions): when reading, at most 300 px high, scrolling inside the field. `http://` and `https://` addresses are links, opened in the default browser by a click or Enter. The text is shown as stored and stays selectable: a click opens the link only if the mouse moved less than 4 px. Punctuation at the end is not part of the link, nor a closing bracket that was not opened in it, and invisible or direction characters end it. Other schemes are plain text. No markup is interpreted.

For entries and groups, when reading and the notes are not empty, the label row holds **Preview** (an expand icon, "Show the notes in a larger window") and the copy button, so the notes take the whole width. Preview opens a dialog titled "*title* — Notes" (760 px wide, 560 high, resizable from its corner), read-only: the notes as above, selectable, and a **Monospace** checkbox for this view only, set as the entry is; **Close** or Esc closes it, and so does locking. A version in History has no Preview.

When editing, a **Monospace** checkbox stands beside the label, with the tooltip "Fixed-width font, without line wrapping". Checked, the notes are in a fixed-width font and long lines scroll sideways, reading and editing. It is part of the draft. It needs KDBX 4; otherwise it is disabled, with the tooltip "Needs the KDBX 4 format. See Database Settings."

Changing the selected item resets the inspector's tab and hides revealed values.

**Strength meter:** entropy = length × log₂(pool), where the pool adds 26 for lowercase, 26 for uppercase, 10 for digits and 33 for anything else. The bar's width is the bits as a percentage, at most 100. Colors: red above 0, orange from 50, light green from 75, green from 100. Tooltip: "About *n* bits of entropy".

### 12.2 Edit mode

Details are read-only until Edit. Editing works on a *draft*; the database changes only with **Done**, which applies it in memory. Saving to disk is separate, but Save applies the draft first. Esc or Cancel drops the draft. The inspector's background is tinted while editing.

**Guard.** Any action that would leave a changed draft (selection, search, add, delete, paste, lock, close…) first asks "Save your changes?": **Keep Editing**, **Discard**, **Apply**. An unchanged draft is dropped silently. Switching tabs does not ask: each tab keeps its draft.

New entries and groups open directly in edit mode, in the selected group, or in the root if the selection is in the recycle bin. They are **drafts**, held by the vault engine apart from the database until **Done**: Cancel, or leaving one untouched, leaves nothing behind (no entry, no recycle bin item, no unsaved change). **Done** adds it, selected, as one undo step, with no empty first version in its history. The same holds for Add from Template (12.5), Save as Entry (15.4) and **Add** from the browser's password.

A new entry takes, with "Generate a password for new entries" (16), a password from the start preset of the generator (15.2) of its database, or this computer's; with "Use the group's icon for new entries", its group's icon, standard or custom, instead of the key. Not for entries from a template or from the browser.

A read-only database (6.1) cannot be edited: **Edit**, adding, deleting, moving, pasting, duplicating, templates, restoring or deleting versions, custom icons and Database Settings' **OK** are refused or disabled, with "This database is read only." or the read-only message.

### 12.3 Auto-type

Types the sequence of the selected entry into the application behind KeeStore: **Auto-Type** in the Entry menu and the context menu, ⌘/Ctrl+Shift+V. **Auto-Type Variants** in the context menu: `{USERNAME}{TAB}{PASSWORD}`, `{USERNAME}`, `{PASSWORD}`, `{URL}`, `{TOTP}`, each disabled when the entry has nothing for it.

- The sequence is the entry's, otherwise that of the nearest group that has one, otherwise `{USERNAME}{TAB}{PASSWORD}{ENTER}`. With autotype off for the entry or its group, the context menu item is disabled and the command shows a message.
- Understood: `{TITLE}`, `{USERNAME}`, `{PASSWORD}`, `{URL}`, `{TOTP}`, `{S:field}`, `{TAB}`, `{ENTER}`, `~` (Enter), `{SPACE}`, the arrows, `{BACKSPACE}`, repeats up to 100 (`{TAB 3}`), `{DELAY n}`, `{+} {^} {%} {~} {(} {)} {{} {}}` and literal text. Anything else is refused with a message and nothing is typed: `+ ^ %` and parentheses alone, `{DELAY=n}`, other placeholders, a field with a `{REF:…}` reference, a line break or a control character. Text from a field is never read as a sequence. An empty field types nothing.
- Limits: 60 seconds of delays, 20,000 characters, 2,000 steps.
- KeeStore hides (macOS) or minimizes its window, waits up to 2 seconds for another application and up to 3 seconds for the modifier keys to be released, then types. On any failure it comes back with a message. Typing stops when the application changes, and on Windows and X11 when the window changes or a modifier key is pressed, or, on X11, when the keyboard layout changes.
- **macOS:** CGEvent. Without the permission, the dialog "Allow KeeStore to Type" explains it; **Open System Settings** asks macOS and opens its Accessibility page.
- **Windows:** SendInput with the characters themselves. The desktop and the taskbar are not windows to type into.
- **X11:** XTest. Characters the layout lacks are put on unused keys while typing, then removed; without room for all of them, nothing is typed. KeeStore waits 500 ms after changing the keyboard and before restoring it. Caps Lock is turned off while typing. Under Wayland, nothing is typed and a message says why.
- A missing, damaged or unloadable native library (3.6) has its own message, and KeeStore does not hide.
- While editing a sequence, a menu beside it lists the placeholders with a hint, the keys, the special characters and, for an entry, its custom fields. The one chosen is inserted at the caret.
- **Windows** (window associations, the standard KDBX `AutoType/Association`): under the entry's sequence while editing, when Autotype is on. Each line has a title pattern ("Window title") with **Remove window**, and under it a sequence with the same menu, whose placeholder is the sequence the entry would type; **Add window** adds a line. Tooltip: "The whole title, case ignored. * stands for any text. Between // and //, a regular expression." A pattern matches the whole title, case ignored, `*` standing for any text, in linear time. A pattern written `//…//` is a regular expression found anywhere in the title, case ignored, at most 500 characters ("A regular expression has at most 500 characters."). An invalid one shows "This regular expression is not valid." and disables **Done**; a sequence that cannot be typed shows its message without blocking. Lines without a pattern are dropped; patterns are trimmed; an empty sequence means the entry's. They are kept in the history and merged with the entry. An association without a sequence, as KeePass writes it, is read and kept. The search panel uses them (14.6).

### 12.4 SSH keys

KeeStore is a client of the system's SSH agent: it gives keys and takes them back, the agent holds them and signs. On macOS and Linux, the agent of the socket in `SSH_AUTH_SOCK`. On Windows, as chosen in Settings (16): Windows OpenSSH (the pipe `\\.\pipe\openssh-ssh-agent`, the default), Pageant 0.75 or later (the user's pipe `pageant.<user>.<hash>`, found by listing the pipes; another user's is never chosen), or both; `SSH_AUTH_SOCK` is not used there. KeeStore never starts an agent. The SSH tab is shown when SSH Agent is on.

- The settings of an entry are the attachment `KeeAgent.settings` (6.2). The key is one of its attachments: Ed25519, ECDSA (P-256, P-384, P-521) or RSA, in the OpenSSH format or a PEM one (PKCS#1 `RSA PRIVATE KEY`, also with the old OpenSSL encryption; PKCS#8 `PRIVATE KEY` and `ENCRYPTED PRIVATE KEY`; SEC1 `EC PRIVATE KEY`). A PEM key is converted in memory, in buffers erased after use; the attachment is never changed. The passphrase is the entry's password. An encrypted PEM key hides its public key too: to show it and to remove it from the agent, the entry's password is used. A PEM key has no comment. A key with the old OpenSSL encryption shows "This key is encrypted the old OpenSSL way, which is weak. ssh-keygen -p -f key converts it to the OpenSSH format, with the same passphrase or a new one."
- Reading: type, comment, fingerprint, state (in the agent or not), when it is added and removed, limits; **Copy Public Key**, **Add to Agent**, and **Remove from Agent** for any key of an entry that is in the agent.
- Editing: whether the key is used, which attachment, add when the database is unlocked, remove when it is locked or closed, ask for confirmation at each use, remove after a time. Changes don't affect a key already in the agent.
- Unlocking adds the keys set to be added, without waiting for the agent; not those of entries in the bin, expired or in the templates group. Locking, closing and quitting remove those set to be removed, only if KeeStore added them in this session. Keys in the agent from elsewhere are left alone. With two agents, each key remembers those it was given to and leaves only them, even after the setting changed; changing the setting takes KeeStore's keys out of the old agent. An agent that can't be reached says why ("The OpenSSH Authentication Agent service is not running. Start it in Services, or choose Pageant.", "Pageant is not running. Start Pageant 0.75 or later, or choose Windows OpenSSH."); with both, the other still gets the key and the message names the one missed. A key whose limits an agent refuses is not added without them: "*agent* refused the key with its limits (lifetime or confirmation). It was not added without them." A key that can't be added gives a message with the entry and the reason.
- Refused with a message ("This key’s format is not supported. Use an OpenSSH key, or a PEM key (PKCS#1, PKCS#8 or SEC1)." for an unknown format): PuTTY keys, DSA keys, chacha20-poly1305 encryption, more than 2000 bcrypt rounds, keys limited to given hosts, keys in a file on disk.

### 12.5 Templates

With a templates group (6.2, 6.8), **Add from Template** is a submenu of the Entry menu and of the context menus of a group and of the empty part of the list. It is absent without a templates group, and disabled with no template, with several groups selected, or if the selected group is in the bin.

- It lists subgroups that contain templates, as submenus, then templates, each sorted by title. Deeper subgroups are listed in the last level. Titles are shortened to 60 characters. Beyond 40 items, the first 39 are followed by "More (*n* not shown)", disabled. All the entries of the group are offered, even without `_etm_template`.
- Choosing one makes a copy (6.6, within a database) for the selected group, or the root, and opens it in edit mode with its title selected, as a draft (12.2): Cancel leaves nothing. The browser permissions and "hide from the browser" are not copied, and a copy whose expiry date has passed does not expire.
- The copy of a template has no `_etm_` field but `_etm_template_uuid`. The custom fields described are created in their order, hidden if their type is protected, with the template's value or empty; the others follow. Standard fields and names starting with `@` are not custom fields. A copy made inside the templates group keeps the `_etm_` fields and is a template. A copy of an entry without `_etm_template` is a plain copy.
- **Custom tab of a linked entry:** the fields in the template's order, with its labels and dividers, then the others. A divider with nothing after it is not shown. The `_etm_` fields are neither shown nor counted. When editing, a field of the template shows its label, which cannot be changed; it can be removed. Without its template, the fields are in the order of the file. Fields keep their place in the file. In a template, the `_etm_` fields are ordinary fields.
- An empty protected field is read from a file as not protected: when the entry is edited, the fields that the template hides are protected again.
- **Copy as Template** and **Convert to Template**, in the context menu of an entry if there is a templates group; disabled in the bin and for a template already in the group. A dialog asks first: "Copy “*title*” as a template?" or "Convert “*title*” to a template?", and says that new entries get all the template's values. The first adds a copy to the templates group. The second pushes the current version to the history and moves the entry there, unless it is already inside. Both select the template, and describe its custom fields in their order, as `Inline` or `Protected Inline`, except additional URLs and one-time password fields. An entry linked to a template takes its layout, and its other fields are added at the end.
- Templates are left out of the browser (18.7), of the SSH keys added at opening (12.4) and of the predefined searches with their counts and warning (14.5). Other searches find them, without the names and values of `_etm_` fields.
- The window sends the main process the titles and identifiers of the templates of the active tab, for the Entry menu. They are removed when no database is shown and follow the tab.

### 12.6 One-time password while editing

Editing an entry, General shows the one-time code, not its secret, so that a site asking for a first code can be answered before **Done**, without a new version in the history.

- With a one-time password: the code and its countdown, as when reading; a click on the code, or its copy button, copies it. A gear button ("One-time password settings") opens the settings.
- Without one: **Set Up One-Time Password…** opens the settings. With a secret that is not valid: "This is not a valid secret key or otpauth:// address." and the gear; **Done** is disabled.
- **One-Time Password** dialog: the secret (hidden, show/hide, focused when setting up; a Base32 secret or an `otpauth://` address, which is replaced by its secret), with type (SHA-1, SHA-256, SHA-512, Steam), digits and period once it is valid, and the code it gives at once, copied by a click. **OK** (disabled while the secret is not valid) puts the settings in the draft; **Cancel** leaves the draft as it was; **Remove**, when the entry had a one-time password, takes it out of the draft. Nothing reaches the database before **Done**.
- If the edit is applied another way, the last valid secret is kept and a message says so. Typing another secret keeps the settings.
- **QR code:** an image pasted in the dialog (⌘/Ctrl+V), an image file dropped on its secret and settings (outlined while it is over them), or the clipboard's image taken with **Paste QR Code** (enabled only while the clipboard holds an image, checked every second; tooltip "Read the QR code of an image copied to the clipboard. You can also paste the image with ⌘V or drop an image file here.") is searched for a QR code, first in a copy 1600 px at most on its longest side, then up to 4096 px. An `otpauth://totp` (or `steam`) address with a readable secret fills the secret and its settings in the dialog, as typing the address does, with "Read from the QR code: *8 digits, every 60 seconds, SHA-256*" (the algorithm only when not SHA-1); changing anything in the dialog clears the message. Refused, with a message: no QR code; a counter code (`otpauth://hotp`); an authenticator app export (`otpauth-migration`); anything else; a dropped file that is not an image. Text pasted in the secret field is left to it. The image is read in the window, in memory, and dropped; for the button, the main process says only whether the clipboard holds a PNG image, and gives it when the button is clicked (20.1).

## 13. Item operations and context menus

- **Delete** asks for confirmation: "Move “*name*” to the Recycle Bin?" ("You can restore it from the Recycle Bin later.") or "Delete “*name*” permanently?" ("This cannot be undone once the database is saved."). For a group: "All entries and subgroups inside it are included." Cancel is the default. For several items, one confirmation: "Move *items* to the Recycle Bin?" ("You can restore them from the Recycle Bin later."), "Delete *items* permanently?", or, when only some are in the bin, "Delete *items*?" ("*x* will move to the Recycle Bin, and *y* already in it will be deleted permanently."). For groups: "All entries and subgroups inside them are included." *Items* is "2 entries" or "2 groups". Deleting the bin itself empties it; the root cannot be deleted. With "Ask before moving to the Recycle Bin" off (16), a move to the bin is not confirmed: a toast says what went there, and Undo (17.1) brings it back. Deleting for good is always confirmed.
- **Empty Recycle Bin** states the number of entries and groups and asks for confirmation.
- **Copy Entry or Group** takes a snapshot in an internal clipboard. **Paste** inserts it in the selected group, or in the root if the selection is in the bin, and selects it. It can be pasted several times and into other open databases. The root and the bin cannot be copied or duplicated. Several entries can be copied at once; the copies are selected when pasted. Several groups cannot.

Native context menus, with shortcuts shown as hints only, at the pointer, or under the toolbar's **Actions** button (9.1). A right-click selects the item first (after the guard), unless it is part of a multiple selection, which is kept.

| On | Items |
|---|---|
| Entry | (Remove Tag “*tag*”, while a tag's search is shown —) Copy Username · Copy Password · Copy One-Time Code · Copy URL · Open URL — Auto-Type · Auto-Type Variants ▸ — Edit · Duplicate — Tags ▸ — Copy Entry · Paste — Copy as Template · Convert to Template (12.5) — Move to Recycle Bin… *or* Delete… |
| Empty part of the list | Add Entry · Add from Template ▸ (12.5) · Paste |
| Group | Add Entry · Add from Template ▸ (12.5) · Add Group — Edit · Duplicate — Move Up · Move Down — Expand *or* Collapse (if it has subgroups) — Copy Group · Paste — Export to New Database… — Move to Recycle Bin… *or* Delete… |
| Recycle bin | same, with Empty Recycle Bin… instead of deletion |
| Several entries | (Remove Tag “*tag*” —) Tags ▸ — Copy *n* entries · Paste — Move to Recycle Bin… *or* Delete… |
| Several groups | Move to Recycle Bin… *or* Delete… |

Items that do not apply are disabled: copying an empty field or the code of an entry without one, opening a URL that is not http(s), adding in or exporting from the bin, duplicating or copying the root or the bin, deleting the root, pasting with nothing copied, emptying an empty bin.

The main process builds context menus from window data under limits: 40 items per menu, three levels (the menu and two levels of submenus), labels of 80 characters.

### 13.1 Tags on several entries

Tags can be added and removed without editing each entry, for one entry or the selection:

- **Tags ▸** in the entry menus and the toolbar's **Actions**: up to 36 tags of the database, those of the selected entries first, each checked when all of them have it; choosing an unchecked tag adds it to all of them, a checked one removes it from all of them. **New Tag…** opens **New Tag** ("The tag is added to *n entries*.", a text box with the database's tags as suggestions, **Cancel**, **Add Tag**).
- **Remove Tag “*tag*”**, at the top of the entry menus while the list shows a tag's search (`tag:…`), for the selected entries; disabled when none of them has it.
- **Remove from All Entries…**, on a tag in the sidebar (10.1), asks first: "Remove the tag “*tag*” from *n entries*? The list keeps showing them, so you can give them another tag." **Cancel**, **Remove**.
- **Dropping** entries on a tag (10.1) adds it.

The tag's spelling follows the tags field (12.1): trimmed, without commas, an existing tag matched whatever its case keeps its spelling. Each changed entry's version goes to its history first and the database is edited, as with **Done**; one action is one undo step, "Add Tag" or "Remove Tag" (17.1). Entries in the recycle bin are skipped; entries that already have, or don't have, the tag are left alone ("Nothing to change: the entries already have these tags."). Refused while one of the entries is being edited ("One of these entries is being edited: click Done or Cancel first.") and in a read-only database. Messages: "Tag *tag* added to *n entries*", "Tag *tag* removed from *n entries*".

After such a change the list keeps showing the same entries, and the tag stays selected in the sidebar with its new count, even 0, until another search, group or database is chosen. So **Remove from All Entries…** followed by **Select All** and **Tags ▸ New Tag…** renames a tag.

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
- **Website** and `url:` cover the URL and the additional URLs, even those another app protected. Additional URLs are not part of "Custom fields".
- `tag:` matches the whole tag; tags as plain words match partially.
- `prefix:=value` matches a field that is exactly the value (`title:="My Bank"`), following "Case-sensitive"; spaces at the ends count. `prefix:=""` finds empty fields: for `url:`, when the additional URLs are empty too; a custom field the entry lacks is not found. `url:=` compares texts, with the URL or one additional URL. With regular expressions, `=` changes nothing. A value that starts with `=` is quoted: `title:"=x"`.
- `is:expired`, `is:weak`, `has:totp`, `has:ssh`, `has:passkey`, `has:share` are the predefined searches (14.5). They are read before custom field names; `"is":value` is a custom field.
- Regular expressions apply per term, with the `u` flag, plus `i` unless case-sensitive. An invalid expression gives no result.
- Protected fields match only with their option on.
- With History, an entry matches if one of its versions matches all terms.
- Entries in the recycle bin are excluded, unless searching "Selected group only" within the bin.
- With "Selected group only", the scope is the selected group and its descendants, and selecting another group keeps the search.

### 14.4 Recent and pinned searches

A search becomes recent when the user presses Enter or opens a result. Recent searches are per database file, unique, newest first, 20 stored and 10 shown, on this computer only.

Pinned searches are stored in the database under `KeeStore.PinnedSearches`, as a JSON array of `{ "query", "options", "name"? }`, with a modification date. `name` (10.1) is left out when empty; older versions ignore it, but drop it if they pin or unpin a search. Options have the shape `{ fields: { title, username, url, notes, custom, tags }, caseSensitive, regex, protectedFields, history, groupOnly }`. Malformed items are ignored and missing options take the defaults. The key is removed when the list is empty. Pinning marks the database as edited.

A clicked tag runs `tag:name`, quoted if it contains spaces or quotes (quotes inside are removed).

### 14.5 Predefined searches

Six searches in the sidebar, named in the interface language, each with its number of entries. They combine with other terms, as typed, in any language.

| Term | Name | Finds |
|---|---|---|
| `is:expired` | Expired | entries whose own expiry date has passed |
| `is:weak` | Weak passwords | entries with a password under 50 bits (12.1); not an empty password or a field reference |
| `has:totp` | With one-time code | entries whose one-time code can be read (6.2) |
| `has:ssh` | With SSH key | entries whose KeeAgent settings allow the key to be used, whether SSH Agent is on or not |
| `has:passkey` | With passkey | entries with a passkey (18.10) |
| `has:share` | Shared | entries in a live share, on their own or in a shared group (23.3) |

In a share opened as a tab (23.4), Shared, With passkey and With SSH key are not shown: a share has none.

They follow the rules of other searches (bin, groups left out, selected group only), and leave templates out (12.5), also when combined with other terms, unless "Selected group only" is used in the templates group. Options for case, regular expressions and fields don't change them, `is:weak` does not need the protected fields option, and with History only the current version counts. "Selected group only" stays as the user set it. Counts are calculated once per change. They are not repeated among the recent searches while they are shown.

### 14.6 Search panel

A small window to find an entry and use it without the main window. It holds no database: it asks the main process, which asks the vault engine (2.1); the answers hold what the panel shows (title, username, group, database name, icon, the actions possible) and never with a secret.

- **Opening:** the global shortcut, which also hides the panel when it is in front; Window > Search Panel, which shows the shortcut; the Dock menu (macOS); the taskbar task **Search Panel** (Windows, installed builds); a start with `--search-panel` (4). KeeStore must be running with a window: if the window's page has not loaded yet, the panel comes up once it has.
- **Shortcut:** Settings > General (16), by default ⌥⌘K on macOS and Ctrl+Alt+K elsewhere. If it cannot be registered: "This shortcut could not be set: another application may use it. Choose another one." Under Wayland: "This desktop does not let applications set a global shortcut. In its keyboard settings, add a shortcut that runs: keestore --search-panel".
- **Window:** 640 px wide, no frame, rounded corners, above other windows, out of the taskbar, centred on the screen with the pointer with its top at 20% of the work area. Its height follows the content, 64 to 560 px. On macOS it is a panel shown on every Space, also over full-screen applications, and the application in front stays active. Each time it opens, the search is empty (or, with "Keep the last search when the search panel opens", `panelKeepSearch`, the last one, selected) and the field has the focus; the previous results are never shown while the new ones come.
- It hides on Esc, when it loses the focus (not while its context menu or Touch ID is up), after a copy, an opened URL or an auto-type, and when Edit or Show bring up the main window.
- **Search box:** "Search KeeStore", 20 px, the query language of 14.3 with the main window's options, never "Selected group only". Results update 60 ms after typing. The field is disabled while no database is unlocked.
- **Chips**, in two rows under the box, 20 px high with 11 px text. First row: the pinned searches of every unlocked database, once each, then the predefined searches that find entries, with their counts, unless the sidebar hides them (10.1). Second row: the tags, with their counts across databases, tags that differ only by case merged, in alphabetical order. A chip replaces the query and the chip of the current query is filled with the accent. A pinned search runs with its own options. Each row scrolls sideways with the mouse wheel and by dragging; a drag starts after 4 px and the click that ends it picks nothing.
- **Results** from every unlocked database, best first: titles starting with the first word, then titles holding every word, then the others, each group in tree order; with a prefix or a quote in the query, tree order only. 50 at most, in a list 300 px high at most, rows of 42 px: icon, title (with the passkey mark), username and group, the group preceded by "*file* ›" when several databases are unlocked. The first is selected; ↑ ↓ move by one, Page Up and Page Down by 8. A click selects, a double click auto-types, a right click opens the context menu. "No entries found", or the error of an invalid query.
- **One-time codes:** a result whose entry has one shows its code and the seconds left at the right of its row, before the Enter key of the selected row: the code in monospace, 15 px, in two groups (a Steam code in one), the seconds in red for the last 5 (bold on the selected row). A click on a code copies that result's code, as ⌘/Ctrl+T does, without selecting it. The vault engine computes the codes and sends only the code, its end time and whether it is a Steam code, never the secret; the main process answers only while the panel is shown and "Show one-time codes in the search panel" is on, and keeps only those three values. The panel asks again when a code ends, and drops it when its result leaves the list, the panel hides or the database locks. One clock, every 250 ms, drives the countdowns while codes can be shown.
- **Action bar** under the results, for the selected entry: only the actions it can do, 22 px high with 11 px text, each with its key. **Auto-Type** Enter (accent; not when auto-type is off for the entry), **Username** ⌘/Ctrl+B, **Password** ⌘/Ctrl+Shift+C, **One-time code** ⌘/Ctrl+T, **URL** ⌘/Ctrl+U, **Open URL** ⌘/Ctrl+O (http and https only), **Edit** ⌘/Ctrl+E, **Show in KeeStore** ⌘/Ctrl+Enter. The copies follow 3.3, with the toast and countdown of the main window. Edit and Show bring up the window holding the entry's database, switch to its tab and select it in its group, Edit in edit mode. If that window has something open: "Finish what is open in the KeeStore window first."
- **Keyboard:** the panel has zones from top to bottom, each shown only when it has something: the search field, the searches, the tags, the results and the action bar. Tab and Shift+Tab go to the next or previous zone, wrapping around. In the searches, the tags and the action bar, ← → move one item (no wrap-around), Home and End go to the ends, Enter and Space use the item; ↑ ↓ keep moving in the results. Each row zone comes back to the item last used, and the action bar to its first item when another entry is selected. A key that types a character, outside the field, goes back to the field with it (⌥ on macOS and AltGr elsewhere type too). The current item has a focus ring; the results list is one stop, its selected row read out to screen readers, and the ↩ hint is hidden while Enter would act on another zone.
- **Context menu** on a result: the same actions with the names of the main window's menu, and **Auto-Type Variants** (12.3).
- **For this window:** when the panel comes up, the main process reads the title of the window in front (macOS: the focused window of the front application, through Accessibility, only if already allowed; Windows: the foreground window; X11: `_NET_WM_NAME`, else `WM_NAME`, of the active window; Wayland: none; never KeeStore's own windows; 1024 characters at most). With an empty query, the panel lists under the caption "For this window" the entries of every unlocked database with a window association that matches it, then, with "Match window titles with entry titles" on (16), the entries whose title (3 characters or more) or URL host (with a dot, without `www.`) the window title holds. Entries with autotype off (theirs or a group's), in the recycle bin or the templates, or expired are left out; 50 at most. Enter types the sequence of the entry's first matching association, else the entry's. Typing a query shows the usual results. The title stays out of the panel (3.7).
- **Auto-type** (12.3, 3.7) types into the application that was in front when the panel opened. The panel hides first, and KeeStore's windows never receive the typing. On failure the panel comes back with the message and, on macOS without the permission, **Open System Settings**.
- **Locked:** with databases in tabs and none unlocked, the panel shows the file name (a list when several are locked), the master password, Touch ID where it is ready (7.5) and **Unlock**, with "If the database needs a key file, the one remembered for it is used. To choose another one, unlock it in the KeeStore window." Unlocking switches the main window to that tab. When the browser extension needs a locked database (18.9), the panel comes up at the pointer with this view, titled "Unlock a database for the browser", and goes away once unlocked. With no tab: "No database is open.", **Open *name*** for the most recent file, and **Show KeeStore**.
- Opening, closing, locking and unlocking a database refresh the panel: locking clears its results.
- The panel's page has the Content Security Policy and window rules of 3.1. The main process answers its channels only for the panel's page. Unlocking from the panel switches the window holding that database to its tab. A code shown in the panel follows "Hide one-time codes until clicked" (12.1). An unlock may take 120 s, other questions 15 s, then: "The KeeStore window did not answer. Try again, or use the window."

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
- **Where they are kept:** in the database custom data (`KeeStore.GeneratorPresets`, JSON `{ start, presets }`, same checks), so they follow the database to every computer; with no database unlocked, in the settings of this computer (5.1). The generator takes, when it opens, the presets of the active database, or of the first unlocked one when the active tab is locked (the one the browser uses), else this computer's. A database without presets shows this computer's and stores the whole list at the first change; opening never writes anything. A change to a database's presets marks it as edited (9.5, 8.5). Merging: 8.3.
- **Default** (id `default`): length 20, all four sets, no look-alike filter, no additional characters. It is always first, can be edited but not renamed or removed, and is recreated if missing.
- Invalid values take Default's; duplicate ids and presets without an id are dropped.

### 15.3 Dialog

A 620 px dialog. Left: the list of presets with **+** and **−** below, then whose presets they are, in 11 px dimmed text: "Presets of *file*" or "Presets of this computer". Right: the password with a "Generate another" button, the strength meter, Name, Length (slider), the four sets, "Avoid look-alike characters (I l 1 O 0 o |)", "Additional characters to include", and "Select when the generator opens".

- **+** copies the selected preset as "New Preset" ("New Preset 2"…) and focuses its name. **−** removes it and selects its neighbor; it is disabled for Default.
- Changes are saved immediately. Any change but the name generates a new password.
- A check in the list marks the preset selected on opening. Unchecking it, or removing that preset, gives the role back to Default, which cannot be unchecked.
- **Copy** (as a secret) and **Close**. Opened from a password field or by the browser: **Cancel** and **Use Password**.

### 15.4 Passwords not saved yet

A password the generator gives to the browser extension (18.8) is remembered in memory, as a protected value, until a login saved by the browser holds it, for 24 hours at most, 10 at most (the oldest go first). The browser's request has no address: the entry only comes when the extension saves the login, and until then the password the site holds exists nowhere else. The list is emptied when the last unlocked database locks or closes, and is never written anywhere.

Opened from the toolbar or the menu (not from a password field or by the browser), the generator shows a **Not Saved Yet** section under its options: "Passwords given to the browser that no entry holds yet. Kept until the databases lock." Each row has the time it was given, the password masked, show/hide, copy (as a secret), **Save as Entry** and × ("Remove from the list"). **Save as Entry** closes the generator and opens a new entry with that password in the selected group, as a draft (12.2), with the title selected; the password stays in the list until **Done**. It is disabled, with "Open and unlock a database you can change, and finish any edit first", without an unlocked database that can be written or during an edit. The toolbar's button shows a dot while the list is not empty (9.1).

## 16. Dialogs

Dialogs are modal, inside the window, 400 px wide (wide: 520), 70 px from the top, at most the window's height less 100 px. The title row stays at the top, with a close button × ("Close") at its right that does what Esc does; the buttons row stays at the bottom, outside the scrolling area; only the content between them scrolls. Esc closes or cancels. A dialog can be dragged by its title row (not by its ×), stays inside the window, and returns to its place with a double click on the title; the backdrop is lighter once it has moved. Menu commands are ignored while a dialog is open, except Settings.

**New Database:** Name ("Passwords"), Master password with strength meter, Repeat password, Key file (**Choose…**, **Create…**, **Remove**), and "The database uses KDBX 4 with Argon2id. If you forget the master password, nobody can recover your data." **Create…** asks where to save, writes the file and opens it in a tab. Errors: "Set a password, a key file, or both.", "The passwords do not match."

**Export to New Database** (a group's context menu, or File → Export → **Group to a New Database…**): same master key fields, a description with the number of entries, and "Open the new database in a tab" (checked). The source does not change. Writing over a file open in a tab shows the new database there.

**Import** (File → Import, 6.10): the file is chosen in a system dialog (64 MB at most: "*name* is too big to import (more than *size*)."), read by the main process and handed to the vault engine, which parses it; the window gets counts, names and a preview, never a password. Every import goes into a new group, "Imported from *file name*", made under a group chosen in the dialog: **Import into database** lists the unlocked databases of this window, the active one first and chosen, and **Under group** its groups ("A new group “Imported from *name*” is made there. Nothing already in the database changes, and one Undo moves the whole import to the Recycle Bin."). Nothing that already exists changes. **Import** adds it as one undo step, "Import" (17.1), and marks the database as edited. **Import Done** then says "*n entries* imported into “*group*”.", the groups made, the empty rows left out, and the entries that look like ones already in the database (same title, user name, URL and password); they are imported anyway. For a file in clear (CSV, XML, .1pux, plain JSON) it adds "*name* holds its passwords in clear. Delete it now, and empty the Trash." With no unlocked database: "Open or unlock a database to import into."

- **CSV** (wide dialog, "Import “*name*”"): Encoding ("Automatic: *value*", detected from the byte order mark, else UTF-8 when valid, else Windows-1252; or UTF-8, UTF-16 LE/BE, Windows-1252, ISO-8859-1, ISO-8859-15, Mac Roman); Field separator (detected among comma, semicolon, tab and vertical bar, or Other…); Text qualifier (" or '); Qualifier inside a value (doubled, or after a backslash); Dates (day/month/year, month/day/year, year/month/day; detected from the values); Group path separator (/, \ or .); "The first row names the columns", "Trim spaces around values", "Skip empty rows". Values may span lines inside quotes. The preview updates at once.
  A known header is recognised ("Recognised: *format*. Check the columns below.": KeePass 1.x, KeePass 2.x, KeePassXC, Chrome and other Chromium browsers, Firefox, Safari, Bitwarden, 1Password, Proton Pass); another is matched by column names ("Columns matched by their names."); without a header, columns are taken in KeePass order. Each column can become: Ignore, Title, User name, Email (user name if none), Password, URL, Notes, Group, Tags, One-time password, Created, Modified, Expires, Icon number, Fields (name: value lines), Custom field or Custom field (protected). Several Notes columns are joined, each with its header; several URL columns give the URL and additional URLs. A table shows the first 50 rows as they will be imported, passwords and protected fields as dots. A row without a title takes the URL's host, else the user name, else "(no title)".
- **Other formats**: the dialog asks, when needed, the export's password ("Wrong password."), or for a KeePass database its master password and key file ("Wrong master password or key file."; the window names the key file, the main process reads it, 3.2). It then says what the file holds ("*n entries* found:", by kind, or "Found: *n entries* in *n groups*."), what is left out (archived or deleted items, attachments and passkeys that can't come along), and the same database and group choice. Refused with a message: a file of another kind or damaged, a Bitwarden export encrypted with the account's key, a Proton Pass export encrypted with PGP, a Twofish `.kdb` (6.10).

**Export** (File → Export → **CSV File…**, **KeePass 2.x XML File…**, **KeePass 1.x XML File…**, 6.11), wide, "Export to CSV" and so on:

- **What to export:** the whole database, the selected group and its subgroups, or the selected entries; "Include the Recycle Bin" (off). "To export: *n entries*." follows the choice.
- **Columns** (CSV): KeePass 2.x / KeePassXC, KeePass 1.x, or Browser (Chrome, Edge, Firefox); for the first, "Custom fields, a column each", Tags, Expiry date, Additional URLs.
- **Encrypt the export (ZIP file, AES-256)**, ticked by default: "Password of the ZIP file" with show/hide and **Generate…** (the generator, 15.3, titled "Password of the ZIP File"), and a repeat field for a typed one; "Open it with 7-Zip, Keka, The Unarchiver or WinRAR: the Finder’s Archive Utility can’t open encrypted ZIP files." **Keep this password in a new entry of the database**, ticked when the password is generated: an entry "Export password — *file* — *date*", at the root, with the path in its notes, added as one undo step ("Keep Export Password").
- **Unticked:** "The file will hold these passwords in clear: anyone who can read it can read them. Type the master key again to go on.", in the warning color, with the master password, the key file when the database uses one (the remembered one proposed), and **Use Touch ID** where it is ready (7.5). A wrong key: "Wrong password or key file."
- **Export** opens the system's save dialog (a `.zip`, `.csv` or `.xml` name after the database, with "export"), then **Export Done**: "*n entries* exported to “*file*”.", and "The file is encrypted with AES-256." (with "Its password is kept in a new entry at the top of the database." when kept) or "The file holds the passwords in clear. Delete it as soon as you no longer need it, and empty the Trash."
- The engine makes the file's content for the main process only, which encrypts it if asked and writes it with mode 600 (3.3); the window learns only the path. A group or entry gone meanwhile: the export is refused.

**Settings**, 720 px wide and 620 high (less on a smaller window), the same size in every category: the five categories in a sidebar on the left, each an icon with its name under it (icons only below 640 px of width, the names as tooltips), and the page on the right, scrolling on its own and opened at its top; applied immediately, **Done**:

- *General:* *Startup*: Open KeeStore when you log in (4); Start minimized (on macOS "Start hidden, in the Dock"); Reopen the last database on launch; Minimize the window after unlocking (7.4); Hide the window after copying (after a copy from the window, it minimizes, or hides on macOS, so the application behind comes back). *User Interface*: Language (System, English, Français); Theme (System, Light, Dark), as dropdown lists (the toolbar's position and buttons are in the View menu and the toolbar's context menu, 9.1); Show the inspector, and Inspector (Right of the list, Under the list; 9); Text size (Small, Normal, Large, Custom with a field in percent; "The size windows open with, from 50 to 300 %. Zoom In and Zoom Out change it for the moment; Reset Zoom comes back to it."). *New Entries*: Ask before moving to the Recycle Bin (on; "Deleting for good is always asked. Undo brings back what went to the Recycle Bin.", 13); Generate a password for new entries; Use the group’s icon for new entries (12.2). Save automatically (Off, After each change; 8.5), a dropdown list; *Search panel* (14.6): "Shortcut, from any application", a button showing the shortcut that records the next one pressed ("Type the shortcut…"; Esc or Tab stop), **Default** and **None**. The key is read from its place on the keyboard, so that ⌥ does not change it. Refused: a key without ⌘/Ctrl or Alt ("Use a key with ⌘, ⌃ or Alt.", Ctrl on Windows and Linux) and shortcuts the systems keep, such as ⌘Space, Alt+Space, Alt+Tab or Alt+F4 ("The system uses this shortcut. Choose another one."); Show one-time codes in the search panel (on by default); Match window titles with entry titles (off by default; 14.6); Ask before opening an attachment in another application (on by default; 12.1); Check for updates once a day (off by default, tooltip "Asks GitHub for the latest version. Nothing about your databases is sent."; 3.9, 9.6).
- *Security:* Hide one-time codes until clicked (on by default; 12.1, 14.6); Clear copied passwords after (10, 20, 30, 60, 120 seconds, Never); Clear the clipboard on quit; on macOS, Keep copied passwords on this Mac, and Unlock with Touch ID where available; Lock after the computer is idle for (1, 5, 10, 15, 30, 60 minutes, Never); Lock when the computer sleeps or the screen locks; Remember the key file of each database; **Forget All Key File Locations** with the number stored.
- *Browser:* Fill logins in the browser with the KeePassXC-Browser extension; when on, a checkbox per installed browser, with a note if KeePassXC, or another copy of KeeStore with another data folder (18.1), is registered for it; **Forget All Decisions** with the number remembered, and "Your answers are remembered on this computer only. They are never written to the database."; Return expired logins too (off, 18.7); Search all unlocked databases (on; "Off, the extension only gets logins from the active database."); Allow access to logins without asking (off, 18.9), with its warning, and when on, Use system notifications.
- *SSH Agent:* Give the SSH keys of entries to the SSH agent; on Windows, Agent (Windows OpenSSH, Pageant (PuTTY), Both; 12.4); when on, the state of the connection, each agent named when there are two.
- *Account* (23.5): signing in to share.keestore.app, the account, this computer and the others, the browsers signed in, Shared with me.

**Database Settings**, wide, 600 px high (less on a smaller window), four tabs with icons fixed under the title (General, Security, Groups & History, Browser), the page below scrolling on its own, **Cancel** and **OK** (nothing changes before OK, which marks the database as edited):

- *General:* Database name, Description, Default username for new entries.
- *Security:* **Change Master Key…**, File format with **Upgrade to KDBX 4**, Encryption, Key derivation and its parameters, **Test Unlock Time**.
- *Groups & History:* Move deleted items to a recycle bin; Recycle bin group ("Create one when needed", or any group as a "Parent / Child" path); Templates group ("None", or any group outside the bin, in the same way); the two history limits with **Unlimited**. Unchecking Unlimited proposes 10 versions and 6 MiB.
- *Browser:* connected browsers with their date, **Remove** or **Keep**.

**Choose Icon**, 720 px wide, one page: the 69 standard icons (Appendix A), then a **Custom Icons** heading with their count and the custom icons, scrolling inside a limited height when there are many. The icon under the mouse is marked; a click chooses one, marked as selected, and **OK** applies it (a double click chooses and applies); **Cancel** or Esc changes nothing. Below them, **Add Image…** and, for entries, **Load from URL** (3.5): it uses the URL being edited, read as https without a scheme, and is disabled without a web address. Its tooltip is "Downloads the icon from *host*". While loading, "Loading…"; closing the dialog cancels. The icon found is added and chosen, or reused if the database already has the image. Right-clicking a custom icon offers **Delete Icon…**, confirmed in place with the number of items using it. Choosing a standard icon clears the custom one.

**Save the database?** on closing or locking: **Cancel**, **Discard Changes**, **Save**. If saving fails the action is abandoned.

**What's New** (update check, 3.9), wide, titled "KeeStore *x.y.z*": the release notes as text, at most half the window's height and scrolling on their own, with headings, list items, paragraphs, bold and code; links, images and HTML stay as written text. "This release has no notes." when empty. **Close** and **Download…** (default), which opens the release page and closes the dialog.

**Check for Updates…** always answers: a newer version opens What's New, even if it was skipped; otherwise a dialog titled "Check for Updates" says "KeeStore *x.y.z* is the latest version." or "KeeStore could not check for updates: *reason*" (Appendix C), with **Close**.

## 17. Menus and keyboard

`⌘/Ctrl` means ⌘ on macOS and Ctrl elsewhere.

| Menu | Items |
|---|---|
| KeeStore (macOS) | About KeeStore · Check for Updates… — Settings… ⌘, — Hide, Hide Others, Show All — Quit |
| File | New Window (Windows, Linux: Alt+Shift+N) — New Database… ⌘/Ctrl+Shift+N · Open Database… ⌘/Ctrl+O · Open Shared Link… (23.4) · Open Recent ▸ — Save ⌘/Ctrl+S · Save As… ⌘/Ctrl+Shift+S — Import ▸ (CSV File… · Browser Passwords (CSV)… — KeePass XML (1.x, 2.x)… · KeePass 1.x Database (.kdb)… · KeePass Database (.kdbx)… — 1Password (.1pux)… · 1Password Vault (.opvault)… · Bitwarden (.json)… · Proton Pass (.zip, .json)… — Passkeys (.passkey)…) · Export ▸ (CSV File… · KeePass 2.x XML File… · KeePass 1.x XML File… — Group to a New Database…) — Database Settings… ⌘/Ctrl+Shift+, — Lock Database ⌘/Ctrl+L · Close Database ⌘/Ctrl+W — (Windows, Linux: Settings… Ctrl+, · Quit) |
| Edit | Undo ⌘/Ctrl+Z, Redo (macOS: ⇧⌘Z; else Ctrl+Y) (17.1) — Cut, Copy, Paste, Select All — Find ⌘/Ctrl+F |
| Entry | Add Entry ⌘/Ctrl+N · Add from Template ▸ (12.5) · Add Group ⌘/Ctrl+Alt+N · Edit ⌘/Ctrl+E · Duplicate ⌘/Ctrl+D · Move Up ⌘/Ctrl+Alt+↑ · Move Down ⌘/Ctrl+Alt+↓ (groups, 10.2) · Delete (⌘Backspace, or Delete) — Copy Entry or Group ⌘/Ctrl+Alt+C · Paste Entry or Group — Copy Username ⌘/Ctrl+B · Copy Password ⌘/Ctrl+Shift+C · Copy One-Time Code ⌘/Ctrl+T · Copy URL ⌘/Ctrl+U · Auto-Type ⌘/Ctrl+Shift+V — Share… (23.2) · Import Passkey… (6.10) · Password Generator… ⌘/Ctrl+G |
| View | Toggle Inspector ⌘/Ctrl+I · Inspector on the Right · Inspector at the Bottom (radio items, 9) — Toolbar ▸ (Customize Toolbar…, 9.1 — styles, positions, as radio items) · Always Show Tab Bar (7.1) — Reset Zoom (back to the text size, 4), Zoom In, Zoom Out — Toggle Full Screen (macOS: ⌃⌘F) (development: Reload, Developer Tools) |
| Window | Minimize, Zoom — Show Next Database Ctrl+Tab · Show Previous Database Ctrl+Shift+Tab · Move Tab to New Window · Merge All Windows (7.6) — Search Panel (its global shortcut, shown only) — the open databases of every window (7.6) — (macOS: Bring All to Front) |
| Help (Windows, Linux) | Check for Updates… — About KeeStore |

**About KeeStore** opens a wide dialog on every system, not Electron's panel: the icon (48 px), "KeeStore", "Version *n*" (the app's version), "A cross-platform KeePass-compatible password manager, runs on macOS, Windows and Linux.", "Free software under the MIT license.", a **keestore.app** link (https://keestore.app) that opens in the browser, a **Credits** section, and **Close**. Credits list, each name a link followed by what it brings: Font Awesome Free, kdbxweb, hash-wasm, koffi, bcrypt-pbkdf, TweetNaCl.js, jsQR (QR codes, 12.6), KeePassXC-Browser and MacPass (which inspired the layout; KeeStore shares no code with it). The list is at most 92 px high and scrolls on its own, so the dialog fits a 620 px window.

On macOS, Toggle Full Screen is an ordinary item, not Electron's role: macOS adds a second item to the role's and does not always hide one of them.

**Open Recent** lists the recent files by name, adding " — *folder*" when two share a name, with the path as tooltip, then **Clear Menu**. It is disabled when empty. `&` in names is doubled. On macOS, with no window, it opens one.

**In the list or tree**, outside text fields and dialogs:

- ⌘/Ctrl+C with no text selected: the password in the entry list; the group in the tree. With several selected: see 10.3.
- ⌘/Ctrl+A, Shift+Up and Shift+Down: multiple selection (10.3).
- ⌘/Ctrl+V: pastes the copied entry or group.
- Enter: edit. Esc: cancels the edit, from anywhere.

The menu item Paste Entry or Group has no accelerator, so ⌘/Ctrl+V keeps pasting text in fields.

### 17.1 Undo and redo

In a text field, Undo and Redo act on its text, as the system does. Elsewhere they undo and redo changes to the database of the active tab, one step at a time, and the menu names the next one: "Undo *step*", "Redo *step*", with the steps Edit (**Done** on an entry or a group), Add Entry, Add Group, Duplicate, Paste, Delete, Move (dragging to a group, Move Up and Move Down), Restore Version, Delete Version, Attach Files (12.1), Make Template (12.5), Add Tag and Remove Tag (13.1), Import and Keep Export Password (16). Without a step, the item is plain "Undo" or "Redo" and disabled.

- An edit is undone by a new edit back to the values before it: the history keeps every version, nothing is taken out of it.
- An added item (an import's group included) is undone by moving it to the recycle bin (deleted for good if there is none); redo puts it back. A deletion is undone by putting the items back in their groups and places, with the order of the groups, the recycle bin included; an item deleted for good loses its deletion record.
- The selection moves to the item changed, with its group expanded.
- Not undone: emptying the recycle bin, custom icons, pinned searches and their names, database settings, and every change made by the browser extension (a login or passkey a site now relies on must not be undone).
- A new change forgets the steps to redo. 100 steps at most per tab, in memory only. They are forgotten when the database locks or closes, after a merge of changes made elsewhere ("Changes made elsewhere were merged: earlier changes can no longer be undone.", only if there were steps), and after a change by the browser.
- Nothing is undone during an edit (Cancel gives it up), with a dialog open, or in a read-only database.

## 19. Visual design

System fonts, 13 px. Monospace for passwords and UUIDs. Text is not selectable except values. Font smoothing is left to the system. Light and dark follow `prefers-color-scheme`, which the theme setting drives through `nativeTheme`; menus, dialogs and title bar follow too.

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
| stripe-bg / stripe-text / stripe-border (9.5) | `#fff3d6` / `#6b4100` / `#ecc770` | `#3d2f12` / `#f5d38c` / `#6b521c` |
| update-bg / update-text / update-border (9.6) | `#dcecfd` / `#0b3d73` / `#9cc3ef` | `#13304f` / `#a9cdf5` / `#24527f` |
| badge | `#8e8e93` | `#6e6e73` |
| hover / pressed | black 7% / 12% | white 9% / 16% |
| shadow | `0 10px 40px` black 25% | `0 10px 40px` black 60% |

Strength colors: danger, warning, `#7cb342`, `#2e9d4b`.

Scrollbars, 10 px, show only their handle: the track and the corner are transparent. The handle is gray at 45% (70% under the mouse), with radius 5 and 2 px of space around it. The search panel hides its scrollbar.

Sizes: buttons 24 px high (large 30) with radius 6; fields at least 24 px with radius 5 and a 3 px accent focus ring at 30%; dialogs radius 12, with button rows that wrap (Password Generator, Settings, About and Database Settings show a 24 px icon before their title: dice, gear, info, database); tree rows 24 px with radius 5; tabs 26 px, 260 wide at most; toolbar buttons at least 56 wide with a 36 × 24 icon area. The backdrop is black at 25%. Segmented controls fill the chosen segment with the accent. Editing tints the inspector with 5% accent.

Entry and group icons are drawn in the text color at 75% opacity, so they work in both themes. Interface glyphs are line icons on a 24 × 24 grid, stroke 1.6, round caps and joins: add entry (key and plus), delete (bin), add group (folder and plus), save (disk), lock, inspector (circled i), search, eye, eye off, copy, dice, link, plus, minus, check, chevron, close, globe, sliders, gear, warning, pin, tag, recent (clock), download, the inspector's tabs (identity card, custom fields, keyboard, terminal) and QR code.

**App icon:** source artwork in `scripts/icon/keestore-3.png`; `build/icon.png`, `icon.icns` and `icon.ico` for packaging, and a 256 px copy for the welcome view. These are project assets to keep: they cannot be rebuilt from this document.

## 23. Sharing

Sending entries to someone through a link to share.keestore.app (security: 3.10). Every share is made, listed and revoked from the database it comes from; nothing is sent until the user acts.

### 23.1 What is shared

- One entry, several entries, or a group with its subgroups. The share is a new KDBX 4 database holding copies with new UUIDs, under a root group named after the share: fields, custom fields, tags, icons (custom ones too), one-time password settings and monospace notes, and attachments only when "Include attachments" is ticked. Never the history, auto-type settings, browser decisions and options, or passkeys. A copy made when the link is created: later changes are not sent.
- **Exclude from share** (12.1, `KeeStore_ShareExclude`, 6): an entry's excluded fields and attachments, and the field names excluded by any group above it, root included, are left out. A group's exclusions win: nothing below brings a field back, except a share of that group itself, which may let in its own rules for that link. The title is always shared.
- Items in the recycle bin are left out. **Share…** is disabled in a read-only database (6.1), on the recycle bin and on what is in it.

### 23.2 Share dialog

**Share…** (Entry menu, context menus of entries and groups, the Actions menu, the inspector's header, the toolbar's Share item) opens "Share", wide, with three tabs drawn as the inspector's under the list (an icon and its name in one row): **New Share**, **Security** and, for one item, **Active Links** with the count of its active links as a badge. It needs an account: signed out, "Sharing needs a KeeStore account: sign in on this computer first. Links already made still work and can be revoked." and **Sign In…** (Settings → Account). The first share shows a notice of what is sent (`shareNoticeSeen`).

- **New Share:** what is shared ("Shares a copy of 1 entry, without history, auto-type settings, browser decisions or passkeys."); **Subject** (optional, kept by the service for the account's history; "Only your account sees it."); **Recipients** (plans with recipients: addresses separated by commas, 10 at most; "Optional. The service emails each one the link, never the key. They see your name and address. Those with a KeeStore account open it from there."); **Expires after** (1 hour, 1 day, 7 days, then 30 and 90 days and **Never** when the plan allows them, and **Specific date…**, a date and time picker, 23:59 by default, capped by the plan); **Can be opened** (once, 5, 10 times, without limit when the plan allows it; Never forces "without limit"); **Re-open without a view** (Off, 5 min, 10 min, 30 min, 1 hour, 1 day, Custom… 1–1440 minutes; only Off, 5 and 10 min for a link that opens once, with its warning; hidden without a view limit); **Excluded from this link**, for one entry: its exclusions as chips with **Exclude…**, changed for this link only ("For this link only: the entry isn't changed."); for a group, its own rules, the groups above' shown locked; **Include attachments**.
- **Security:** **Key**: **Send separately (recommended)** — the link goes without its key — or **In the link**, confirmed the first time ("Anyone who gets the link (a forwarded mail, a chat history, a screenshot) can open the share. Put the key in the link anyway?", **Put It in the Link**), then remembered (`shareKeyInLink`). "Protect the link with a share password" with the password, show/hide and the generator; the password is sent another way too.
- **Create Link** encrypts (vault engine), uploads (main process), records the share in the database (`KeeStore.Shares`, 5.3: a change to save), then names the recipients. **Link Created**: "The link opens *n entries* until *date*. Can be opened: *n times*." (or "…and never expires."), the link and, sent separately, the **key** in 8 groups of 4 characters, each with **Copy** (the key copied as a secret, 3.3), a QR code that shows the link or the key ("Link", "Key"), "Send the key another way than the link: a message in another app, a call, or in person.", and with recipients **Sent to**: each address with "Emailed" or why not, **Copy Their Link** for one not emailed, and **Email the Key…**, which opens the user's own mail app with the key only. **Done**.
- **Active Links:** each active share of the item: its subject or title, expiry, views left (from the service, 23.3), the link (bare, with **Copy Key**, when the key is separate), **Copy**, **QR code**, **Revoke**; its recipients, each with their views left and their own **Revoke**. "No active link for this item. The links you make show here, to copy or revoke them." Revoking is recorded in the database.
- The context menus of an entry or group in a live share also have **Copy Share Link**: the newest link of the item, or of the nearest group above it that was shared.

### 23.3 Share state

- On unlocking a database with shares, once per session, the main process asks the service (signed) for their state. Shares the service says are gone (revoked, burned, expired, or removed from the account's list on the website) are dropped from `KeeStore.Shares`, and a stripe says "A shared link is gone:" ("*n* shared links are gone:") with a **Show *title*** button for each, once per share (`goneSharesSeen`). Views left are shown in Active Links. Opening the Share dialog asks again for the shares listed.
- Entries and groups with active shares show a share mark in the list and the tree, and are found by `has:share` (14.3) and the predefined search **Shared** (14.5).

### 23.4 Opening a shared link

**File → Open Shared Link…**, the welcome view's link, or a share link pasted in the window: "Open Shared Link", a field for the link, then, for a link without its key, the key ("The link came without its key: type or paste the key you were given. A wrong key uses no view."; case, spaces and dashes ignored, O read as 0, I and L as 1; "This isn't a share key: 8 groups of 4 characters."). **Continue** shows what the link is without using a view: "Expires *date*. *n views left*.", "The sender set a share password: you will be asked for it.", and "Opening it uses one view. It then stays open in KeeStore until you quit.", or for a share made from the database open in the window, opened with its owner token, "You made this share from the database open in this window: opening it uses no view. …". **Open** asks the share password when there is one ("Shared with you, read only. …"), then opens the share as a read-only tab named after its root group, whose entries can be copied into another database. A wrong key says so, with no view used. Problems: "This link has expired, was opened as many times as allowed, or was revoked.", "This isn't a KeeStore share link.", "This share doesn't exist.", "The share service could not be reached (*detail*)."

### 23.5 Account

**Settings → Account**:
- Signed out: "Signing in lets your shares use your plan's limits. There is no password: the service emails you a code, and this computer gets its own key, kept by the system's secret store." Email address, this computer's name (the computer's by default), **Send Code**: "Checking…" while the proof of work runs, then a tick; "A 6-digit code was sent to *email*. It is valid for 10 minutes.", **Code**, **Sign In**, **Send Again**, **Use Another Address**. Without a real secret store (Linux): a warning and **Sign in anyway**.
- Signed in: the address and the name ("Change on share.keestore.app"), the **Plan** and its limits ("Shares up to *size*, kept up to *days*, opened at most *n* times."), "Subscriptions are managed on share.keestore.app.", **Devices** (each with its name, "Added *date*", "Last used *date*", **Rename**, **Remove** asked first; this one marked "This computer"), "Browsers signed in on share.keestore.app" (each named by browser and system, with **Remove**), **Shared with me**, and **Sign Out** ("Signing out deletes this computer's key. Shares already made stay as they are and can still be revoked.").
- **Shared with me:** the shares sent to the account's address: subject, sender (name and address), sent and expiry dates, views left, gone with its reason; "opens here without the key" when a copy of its key was encrypted to this computer, otherwise "needs its key" (asked once, then a copy is kept for this computer). **Open** opens it as in 23.4. **Make Readable on My Other Devices** encrypts the keys this computer can open to the account's other devices.
- The service answering that it no longer knows this device: the account shows signed out for the session, with **Try Again** and **Sign In Again**; the device key is forgotten only when the service says the device was removed.

## Appendix A: standard icons

The file stores only the index. Names are Font Awesome Free solid icons; (b) marks brands.

| | | | |
|---|---|---|---|
| 0 key | 1 globe | 2 triangle-exclamation | 3 server |
| 4 thumbtack | 5 comments | 6 puzzle-piece | 7 file-lines |
| 8 plug | 9 id-card | 10 file-circle-check | 11 camera |
| 12 wifi | 13 vault | 14 atom | 15 barcode |
| 16 certificate | 17 compact-disc | 18 desktop | 19 envelope |
| 20 gear | 21 clipboard-check | 22 file-circle-plus | 23 tv |
| 24 leaf | 25 inbox | 26 floppy-disk | 27 hard-drive |
| 28 file-circle-question | 29 user-lock | 30 terminal | 31 print |
| 32 table-cells-large | 33 rocket | 34 sliders | 35 laptop |
| 36 box-archive | 37 building-columns | 38 windows (b) | 39 clock |
| 40 magnifying-glass | 41 flag | 42 memory | 43 trash-can |
| 44 note-sticky | 45 circle-xmark | 46 circle-info | 47 box |
| 48 folder | 49 folder-open | 50 file-zipper | 51 lock-open |
| 52 lock | 53 circle-check | 54 pen | 55 image |
| 56 book | 57 list | 58 user-secret | 59 wrench |
| 60 house | 61 star | 62 linux (b) | 63 android (b) |
| 64 apple (b) | 65 wikipedia-w (b) | 66 money-bill | 67 signature |
| 68 mobile-screen-button | | | |

An unknown index shows icon 0. The icons follow the meaning of the KeePass icon at the same index, as other KeePass apps show them.

## Appendix C: messages

| Situation | Text |
|---|---|
| Saved | Saved |
| Merged while saving | Merged changes made elsewhere into *file* |
| Merged from disk | *file* was updated with changes made elsewhere · *file* on disk lacks changes you have here. Save to keep them. (nothing was unsaved, 8.4) |
| Cannot merge | *file* changed elsewhere and can’t be merged: *reason* |
| Master key differs | The file on disk now uses a different master key. |
| Save failed | *file* was not saved: *reason* (+ " Use Save As to keep your changes." for a master key). Not shown for an auto-save (8.5) |
| Auto-lock failed | Auto-lock skipped for *file*: it could not be saved. |
| Copied | Password copied — clears in *n*s · Password copied · One-time code copied — clears in *n*s · One-time code copied · Username copied · URL copied · *label* copied |
| Empty field | Nothing to copy |
| Clipboard | Clipboard cleared · The secret was not copied: KeeStore could not keep it on this Mac. |
| Auto-type, refused | Autotype is off for this entry · This entry has nothing to type · KeeStore is already typing · Nothing was typed: *reason* |
| Auto-type, stopped | Typing stopped: another application or window came to the front. · Typing stopped: a modifier key was pressed, or the keyboard layout changed. · Typing failed. Check what was typed before you try again. |
| Touch ID | Touch ID did not recognize your finger. Try again, or type the master key. · Touch ID can no longer unlock this database: type the master key. · The master key was changed elsewhere: type the new one. |
| Icon from the URL | No icon found at *host*. · *host* did not answer in time. · *host* leads to an address of the local network. The icon was not loaded. |
| SSH | Public key copied · The SSH key of *title* was not added: *reason* · The SSH keys were not added. *reason* |
| Items | Entry copied · Group copied · Entry pasted · Group pasted · *n* entries copied · *n* entries pasted |
| Several selected | Select a single entry · Select a single group |
| One-time password | The one-time password secret is not valid: it was not changed |
| Root or bin | This group can’t be copied · This group can’t be duplicated |
| Bin | The recycle bin is empty · *n* items deleted for good |
| History | Version restored |
| Export | “*name*” exported |
| Attachment | Attachment saved |
| Image | The image is larger than 2 MB. · This file is not an image KeeStore can read. |
| Key file | Only a key file chosen in KeeStore can be remembered. · No key file is remembered for this database. |
| Argon2 | Argon2 version 1.0 databases are not supported. |
| Read only | *file* is read only: it can’t be changed or saved there. Use Save As to keep a copy you can change. · This database is read only. |
| Saving | The database keeps changing elsewhere. Try again in a moment. |
| Storage | KeeStore can’t open *location*. |
| Undo | Changes made elsewhere were merged: earlier changes can no longer be undone. |
| Update check | KeeStore *x.y.z* is the latest version. · KeeStore could not check for updates: *reason*, where *reason* is GitHub did not answer in time. · GitHub answered with error *n*. · No connection to GitHub (*error*). · GitHub’s answer could not be read. |
| Tags (13.1) | Tag *tag* added to *n entries* · Tag *tag* removed from *n entries* · Nothing to change: the entries already have these tags. · One of these entries is being edited: click Done or Cancel first. |
| QR code (12.6) | Read from the QR code: *settings* · No QR code was found in the image. · Drop an image of the QR code. · This image can’t be read. · This QR code doesn’t set up a one-time password (otpauth://totp address). · This QR code is for counter-based codes (HOTP), which KeeStore doesn’t support. · This QR code is an authenticator app export, which KeeStore can’t read. Use the QR code shown by the site. |
| Dropped files | *n* files attached to *title* · Folders can’t be attached: drop files. · Folders were left out. · Another entry is being edited: click Done or Cancel first. |
