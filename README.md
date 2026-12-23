# X Bookmark Folder Finder

Version 1.2.0

A small, zero-dependency Manifest V3 extension for Chrome, Edge and Brave on Windows. It makes X's bookmark folder lists easier to use:

- **Search box** at the top of the folder list. It filters as you type (case- and accent-insensitive; several words all have to match).
  - Shows a live count, such as `Showing 6 of 57` or `57 folders`.
  - Only matching folders are shown. Unmatched rows, including "All Bookmarks" and "Create a new Bookmark Folder", stay hidden so newly mounted rows cannot flash in at the bottom.
  - **Esc** or the **×** button clears the search. If the box is already empty, Esc closes X's dialog or menu as usual.
  - **Enter** picks the folder when exactly one match is left. That match is outlined in blue.
  - The box gets focus automatically when the **Add to Folder** dialog opens, so you can start typing straight away. Typing a full query keeps the cursor in the box, including when the search hides "All Bookmarks" or narrows to one match or none.
- **A–Z sorting**, on by default. The **A–Z** button switches back to X's own order. "All Bookmarks" stays at the top. "Create a new Bookmark Folder" stays at the bottom.
- **Folder cache**: after the first complete scan, folder names, each folder's circular badge colour, and a folder URL when X exposes one, are saved in the browser's `localStorage` for x.com / twitter.com. The next time you open Add to Folder or the Bookmarks folder menu, the full cached list appears immediately, still sorted A–Z and filterable. Folders that X has not mounted yet are shown as our own rows that match X's native row height, badge and type, without duplicating any folder that is already on screen.
  - If you pick a cached folder that is not mounted yet, the extension gently scrolls until that row appears and then clicks it. A loading animation below the toolbar shows `Finding "Recipes"…` while that happens. On a Bookmarks page or menu, a cached folder URL is opened directly.
  - Newly seen folders (for example a folder you just created) are added to the cache as soon as they show up in X's list.
- **First load**: on the first visit, when the cache is empty, the extension gently scrolls the list down in small steps (about 140 px every 200 ms). It waits while X shows a loading spinner, and stops once nothing new appears after several checks at the bottom. Then it scrolls smoothly back to the top and saves the complete folder list. While the scan runs, a loading animation below the toolbar shows `Loading folders… (18)` and the scrolling rows stay hidden so they do not flash in and out. When the scan finishes, the animation goes away and the clean list is shown.
  - If you scroll, click or use the arrow/Page keys yourself, the automatic scrolling stops straight away.
  - Later opens skip this automatic scroll when a cache already exists.
- **Reload**: re-scans every folder from X with the same gentle scroll, then replaces the cache with the fresh list. Use this after creating, renaming or deleting folders so stale names disappear. The counter shows the cached state, for example `42 folders · cached`.
- **1-click Bookmark to Folder**: every post gets a bookmark-with-plus button immediately after Bookmark (between Bookmark and Share). One click opens X's **Add to Folder** dialog, the same action as Share → **Bookmark to Folder**. The Share menu is hidden for that automatic click so it does not flash on screen. Manual Share clicks are unchanged.

## Where it works

X currently serves two different web layouts, and the extension handles both:

| Place | How to get there | X's markup the extension looks for |
| --- | --- | --- |
| **Add to Folder** dialog, newer layout | Bookmark a post, then choose *Add to folder* (the address becomes `/i/bookmarks/add/<post id>`) | `[role="dialog"]` → `ul[role="list"]` → `li > button`, with folder rows marked `aria-pressed` |
| **Add to Folder** dialog, classic layout | Same, on accounts that still get X's classic React-Native-Web design | `[role="dialog"]` / `[aria-modal="true"]` / `[data-testid="sheetDialog"]` containing "Add to Folder", with nested `div` rows (`div[role="button"]`, `div[role="checkbox"]`, `div[tabindex="0"]`, or `cellInnerDiv` wrappers). The list is found by walking up from the "All Bookmarks" row. |
| **Bookmarks folder menu** | History → **Bookmarks** tab → click the tab title to open the folder menu | `[role="menu"]` → `div.overflow-y-auto` → `[role="group"]` → `[role="menuitemradio"]` |
| **Bookmarks page**, classic layout | `/i/bookmarks` when X shows the older design | Folder links to `/i/bookmarks/<id>`, or `div` rows next to an "All Bookmarks" row |
| **Post action bar** | Timeline, post detail, search, profiles, bookmarks | `[role="group"]` with Bookmark (`[data-testid="bookmark"]` / `[data-testid="removeBookmark"]`) and Share |

The toolbar is placed inside the dialog, below "Create a new Bookmark Folder" and directly above the folder list.

The Bookmark to Folder post button is inserted as a sibling of X's Bookmark control. X's own React-managed buttons are never moved or rewritten. If a post unmounts while you scroll, the extra button goes with it and is added again when the post remounts.

Version 1.0.0 only recognised the newer `ul > li` layout, so on the classic layout no toolbar appeared. Version 1.0.1 fixes that. Version 1.1.0 adds the folder cache and Reload button. Version 1.1.1 matches cached rows to X's native folder rows and leaves Reload as the only scan button. Version 1.1.2 hides unmatched rows before they can flash in during search, and shows a loading animation while folders are scanned. Version 1.1.3 keeps the search box focused while you type. Version 1.2.0 adds the 1-click Bookmark to Folder button on every post.

## Why it's safe for X's page (React)

- It **never moves, removes or re-parents** X's folder rows. Sorting uses the CSS `order` property on each row, with the list turned into a vertical flex column. Filtering uses a CSS class that hides rows. React still sees its rows in their original DOM order.
- The toolbar is added as a **sibling next to** X's list, not inside it. If X redraws and removes it, the extension puts it back.
- The post **Bookmark to Folder** button is also our own sibling node, marked `data-xbff-ui`. It is re-inserted after Bookmark if X redraws the action bar, and removed when that post unmounts.
- Cached-only rows are our own elements, marked so they are never treated as X's React rows. As soon as X mounts the real row for that folder, the placeholder is removed.
- Some classic lists are virtualized: each row is `position: absolute` and placed with `transform: translateY(...)`. On those lists, while A–Z sorting or a search is active, the extension switches the rows to normal vertical flow with CSS only. The rows then sort with CSS `order`, and hidden rows leave no blank gaps. While the gentle loader is scrolling, it switches back to X's native layout so X's scroll height and loading keep working, and it restores the sorted layout when loading finishes. With A–Z off and no search, X's native layout is left alone.
- It asks for **no permissions**: no background script and no network access. The folder cache is kept in the page's own `localStorage` on `https://x.com/*` and `https://twitter.com/*`.
- Colours come from X's own theme variables, so the toolbar follows Light, Dim and Lights Out.

## Install (Windows)

1. Unzip `x-bookmark-folder-finder.zip`. You will get a folder named `x-bookmark-folder-finder`. Put it somewhere permanent, such as `Documents`, because the browser loads it from there.
2. Open the extensions page:
   - **Chrome:** `chrome://extensions`
   - **Edge:** `edge://extensions`
   - **Brave:** `brave://extensions`
3. Turn on **Developer mode** (top right in Chrome and Brave, left side in Edge).
4. If an older version is already loaded, click **Remove** on its card first (or replace the folder contents and click the reload ↻ icon).
5. Click **Load unpacked** and select the `x-bookmark-folder-finder` folder (the one that contains `manifest.json`). Check that the card says 1.2.0.
6. Open x.com and reload the tab. Each post should show a bookmark-with-plus button beside Bookmark. Click it to open Add to Folder. You can also bookmark a post and choose **Add to folder**, or open **History → Bookmarks** and open the folder menu.

To update, replace the folder contents and click the reload (↻) icon on the extension's card. To remove it, click **Remove**.

## Notes

- If X changes its markup, the toolbar simply won't appear, and X's own list keeps working as before.
- Folder names are matched in the language X shows them in. The pinned rows are recognised by their English labels ("All Bookmarks", "Create a new Bookmark Folder", "Create Folder").
- Bookmark folders need X Premium.

## Files

- `manifest.json`: Manifest V3, content scripts only
- `src/core.js`: sorting, filtering and matching helpers
- `src/content.js`: finds the lists, adds the toolbar, caches folders, runs Reload, and injects the 1-click Bookmark to Folder post button
- `src/styles.css`: toolbar and post-button styling that follows X's themes
- `icons/`: 16, 48 and 128 px icons
- `test/test.js`: sanity tests (`node test/test.js`, needs the `jsdom` package)
