# X Bookmark Folder Finder

A small, zero-dependency Manifest V3 extension for Chrome, Edge and Brave on Windows. It makes X's bookmark folder lists easier to use:

- **Search box** at the top of the folder list. It filters as you type (case- and accent-insensitive; several words all have to match).
  - Shows a live count, such as `Showing 6 of 57` or `57 folders`.
  - **Esc** or the **×** button clears the search. If the box is already empty, Esc closes X's dialog or menu as usual.
  - **Enter** picks the folder when exactly one match is left. That match is outlined in blue.
  - The box gets focus automatically when the **Add to Folder** dialog opens, so you can start typing straight away.
- **A–Z sorting**, on by default. The **A–Z** button switches back to X's own order. "All Bookmarks" stays at the top. "Create a new Bookmark Folder" stays at the bottom.
- **Load all**: when a list opens, the extension gently scrolls it down in small steps (about 140 px every 200 ms). It waits while X shows a loading spinner, and stops once nothing new appears after several checks at the bottom. Then it scrolls smoothly back to the top. A small status pill shows `Loading folders… (18)` and then `57 folders loaded`.
  - If you scroll, click or use the arrow/Page keys yourself, the automatic scrolling stops straight away.
  - Click **Load all** to run it again at any time.

## Where it works

X redesigned its web app in 2026, and the extension targets that current design:

| Place | How to get there | X's markup the extension looks for |
| --- | --- | --- |
| **Add to Folder** dialog | Bookmark a post, then choose *Add to folder* (the address becomes `/i/bookmarks/add/<post id>`) | `[role="dialog"]` → `ul[role="list"]` → `li > button`, with folder rows marked `aria-pressed` |
| **Bookmarks folder menu** | History → **Bookmarks** tab → click the tab title to open the folder menu | `[role="menu"]` → `div.overflow-y-auto` → `[role="group"]` → `[role="menuitemradio"]` |

The old `/i/bookmarks`, `/i/bookmarks/all` and `/i/bookmarks/<id>` addresses now redirect to History (`/i/history`, `/i/history/bookmarks/<id>`). If X ever shows the older layout again (folder links, `data-testid="cellInnerDiv"`), the extension still detects it as a fallback.

## Why it's safe for X's page (React)

- It **never moves, removes or re-parents** X's folder rows. Sorting uses the CSS `order` property on each row, with the list turned into a vertical flex column. Filtering uses a CSS class that hides rows. React still sees its rows in their original DOM order.
- The toolbar is added as a **sibling next to** X's list, not inside it. If X redraws and removes it, the extension puts it back.
- If a list turns out to be virtualized (rows positioned absolutely, as in the old `cellInnerDiv` lists), A–Z sorting switches itself off instead of breaking the layout. Search still works on the rows that are loaded.
- It asks for **no permissions**: no background script, no storage, no network access. It only runs on `https://x.com/*` and `https://twitter.com/*`.
- Colours come from X's own theme variables, so the toolbar follows Light, Dim and Lights Out.

## Install (Windows)

1. Unzip `x-bookmark-folder-finder.zip`. You will get a folder named `x-bookmark-folder-finder`. Put it somewhere permanent, such as `Documents`, because the browser loads it from there.
2. Open the extensions page:
   - **Chrome:** `chrome://extensions`
   - **Edge:** `edge://extensions`
   - **Brave:** `brave://extensions`
3. Turn on **Developer mode** (top right in Chrome and Brave, left side in Edge).
4. Click **Load unpacked** and select the `x-bookmark-folder-finder` folder (the one that contains `manifest.json`).
5. Open x.com and reload the tab. Bookmark a post and choose **Add to folder**, or open **History → Bookmarks** and open the folder menu.

To update, replace the folder contents and click the reload (↻) icon on the extension's card. To remove it, click **Remove**.

## Notes

- The selectors come from X's current public web bundle (December 2026). If X changes its markup, the toolbar simply won't appear, and X's own list keeps working as before.
- Folder names are matched in the language X shows them in. The pinned rows are recognised by their English labels ("All Bookmarks", "Create a new Bookmark Folder", "Create Folder").
- Bookmark folders need X Premium.

## Files

- `manifest.json`: Manifest V3, content scripts only
- `src/core.js`: sorting, filtering and matching helpers
- `src/content.js`: finds the lists, adds the toolbar, runs the gentle loader
- `src/styles.css`: toolbar styling that follows X's themes
- `icons/`: 16, 48 and 128 px icons
- `test/test.js`: sanity tests (`node test/test.js`, needs the `jsdom` package)
