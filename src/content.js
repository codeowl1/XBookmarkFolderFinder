/*
 * X Bookmark Folder Finder - content script.
 *
 * Works on X's current web app (x-web, Dec 2026):
 *  - "Add to Folder" modal (/i/bookmarks/add/<tweetId>):
 *      [role=dialog] > ... ul[role=list] > li > button      (folder rows have aria-pressed)
 *      first row "All Bookmarks", last row "Create a new Bookmark Folder",
 *      next page shows as <li class="flex justify-center py-3"> spinner.
 *  - History > Bookmarks tab folder menu (/i/history...):
 *      div.overflow-y-auto > div[role=group] > div > [role=menuitemradio]
 *      first radio "All Bookmarks"; "Create Folder", "Edit", "Delete",
 *      "Clear all Bookmarks" sit outside the scroll area.
 *  - Legacy React-Native-Web UI (data-testid, cellInnerDiv, folder links) is
 *    still detected as a fallback.
 *
 * React safety: folder rows are never moved, removed or re-parented. Sorting is
 * done with CSS flex "order" on the row's wrapper, filtering with a CSS class
 * that sets display:none. Our toolbar is inserted as a sibling of X's own
 * elements and re-inserted if X removes it. Cached-only folder rows are our
 * own nodes (data-xbff-ui) and are removed as soon as X mounts the real row.
 *
 * v1.1.0 caches the folder list in localStorage so later opens skip the
 * automatic slow-scroll. Reload re-scans every folder and replaces the cache.
 * v1.1.1 matches cached-only rows to X's native folder row layout.
 * v1.1.2 hides unmatched rows before paint while searching, and shows a
 * loading animation instead of flashing rows during a scan.
 * v1.1.3 keeps the search box focused while typing: the toolbar is not
 * re-inserted just because the scan banner sits between it and the list.
 * v1.2.0 injects a 1-click "Bookmark to Folder" button beside Bookmark on
 * every post. The button is our own node; X's React-managed action buttons
 * are never moved or rewritten. A click opens Share, then immediately
 * activates X's "Bookmark to Folder" menu item.
 */
(function () {
  "use strict";
  if (window.__xbffLoaded) return;
  window.__xbffLoaded = true;

  const core = window.XBFFCore;
  if (!core) return;

  const UI_ATTR = "data-xbff-ui";
  const VERSION = "1.2.0";
  const FOLDER_BTN_ATTR = "data-xbff-folder-btn";
  const HIDE_SHARE_MENU_CLASS = "xbff-hide-share-menu";
  const SHARE_MENU_TIMEOUT_MS = 1200;

  /* ------------------------------------------------------------------ */
  /* Small DOM utilities                                                 */
  /* ------------------------------------------------------------------ */

  function isOurs(el) {
    return !!(el && el.closest && el.closest("[" + UI_ATTR + "]"));
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.getClientRects && el.getClientRects().length === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  }

  function textOf(el) {
    return (el && (el.textContent || "")).replace(/\s+/g, " ").trim();
  }

  function labelOf(row) {
    if (!row) return "";
    const slot = row.querySelector('[data-slot="xds-list-label"]');
    if (slot && textOf(slot)) return textOf(slot);
    const dir = row.querySelector("span[dir], div[dir]");
    if (dir && textOf(dir)) return textOf(dir);
    const aria = row.getAttribute && row.getAttribute("aria-label");
    if (aria && aria.trim()) return aria.trim();
    return textOf(row);
  }

  function overflowScrolls(el) {
    const oy = getComputedStyle(el).overflowY;
    return oy === "auto" || oy === "scroll" || oy === "overlay";
  }

  function isScrollable(el) {
    if (!el || el === document.body || el === document.documentElement) return false;
    return overflowScrolls(el) && el.scrollHeight > el.clientHeight + 4;
  }

  // Nearest scrollable ancestor, starting at el itself. Falls back to the
  // nearest overflow:auto/scroll ancestor even if it does not overflow yet.
  function findScrollable(el, stopAt) {
    let fallback = null;
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      if (isScrollable(n)) return n;
      if (!fallback && overflowScrolls(n)) fallback = n;
      if (stopAt && n === stopAt) break;
    }
    return fallback;
  }

  function hasSpinner(scope) {
    if (!scope) return false;
    const spinners = scope.querySelectorAll('[role="progressbar"], [aria-busy="true"]');
    for (const s of spinners) if (!isOurs(s) && isVisible(s)) return true;
    return false;
  }

  function hrefOf(row) {
    if (!row) return null;
    const a = row.matches && row.matches("a[href]") ? row : row.querySelector && row.querySelector("a[href]");
    const href = a && a.getAttribute("href");
    return href && core.folderIdFromHref(href) ? href : null;
  }

  function parseRgb(color) {
    const m = String(color || "").match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const parts = m[1].split(",").map((x) => parseFloat(x));
    if (parts.length >= 4 && parts[3] === 0) return null;
    return "rgb(" + Math.round(parts[0]) + ", " + Math.round(parts[1]) + ", " + Math.round(parts[2]) + ")";
  }

  function isTransparent(color) {
    return !parseRgb(color);
  }

  // X paints each folder with a ~40px circular badge. Capture that colour so
  // cached-only rows can redraw the same badge after the real row unmounts.
  function colorOf(row) {
    if (!row || !row.querySelectorAll) return null;
    const nodes = [row, ...row.querySelectorAll("*")];
    let fallback = null;
    for (const el of nodes) {
      if (isOurs(el)) continue;
      const cs = getComputedStyle(el);
      const bg = parseRgb(cs.backgroundColor) || parseRgb(el.style && el.style.backgroundColor);
      if (!bg) continue;
      const w = parseFloat(cs.width) || (el.getBoundingClientRect && el.getBoundingClientRect().width) || 0;
      const h = parseFloat(cs.height) || (el.getBoundingClientRect && el.getBoundingClientRect().height) || 0;
      const radius = String(cs.borderRadius || "");
      const round = radius.includes("%") || parseFloat(radius) >= Math.min(w, h) / 2 - 1;
      if (w >= 28 && w <= 56 && Math.abs(w - h) <= 8 && (round || w === h)) return bg;
      if (!fallback && w >= 20 && h >= 20) fallback = bg;
    }
    return fallback;
  }

  const ICON_BOOKMARK =
    "M6 3.5A1.5 1.5 0 0 1 7.5 2h9A1.5 1.5 0 0 1 18 3.5V21l-6-3.5L6 21V3.5z";

  function readCache() {
    try {
      return core.parseCache(window.localStorage.getItem(core.CACHE_STORAGE_KEY));
    } catch (e) {
      return core.emptyCache();
    }
  }

  function writeCache(cache) {
    try {
      window.localStorage.setItem(core.CACHE_STORAGE_KEY, core.serializeCache(cache));
    } catch (e) {}
  }

  function mountedFolderRecords(items) {
    return (items || [])
      .filter((it) => !it.special)
      .map((it) => {
        const rec = { name: it.name };
        if (it.href) rec.href = it.href;
        const color = it.color || colorOf(it.wrapper) || colorOf(it.el);
        if (color) rec.color = color;
        return rec;
      });
  }

  /* ------------------------------------------------------------------ */
  /* List detection                                                      */
  /* ------------------------------------------------------------------ */

  function wrapperWithin(el, container) {
    let n = el;
    while (n && n.parentElement && n.parentElement !== container) n = n.parentElement;
    return n && n.parentElement === container ? n : el;
  }

  /* ----- React-Native-Web / DOM-agnostic helpers ----- */

  const DIALOG_SEL = '[role="dialog"], [aria-modal="true"], [data-testid="sheetDialog"]';
  const CLICKABLE_SEL =
    '[role="button"], [role="checkbox"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], button, a[href], [tabindex="0"]';

  function dialogsIn(doc) {
    const set = new Set();
    for (const d of doc.querySelectorAll(DIALOG_SEL)) if (!isOurs(d)) set.add(d);
    return Array.from(set);
  }

  // RNW concatenates adjacent text without spaces ("×Add to FolderCreate a new
  // Bookmark FolderAll Bookmarks"), so join text nodes with spaces before matching.
  function spacedText(root) {
    const parts = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      if (n.parentElement && isOurs(n.parentElement)) continue;
      const t = (n.nodeValue || "").trim();
      if (t) parts.push(t);
    }
    return parts.join(" ").replace(/\s+/g, " ");
  }

  function dialogTextHas(dlg, re) {
    return re.test(spacedText(dlg)) || re.test(textOf(dlg));
  }

  // Deepest elements whose own trimmed text equals the label (case-insensitive).
  function findLeavesByText(scope, label) {
    const want = core.normalize(label);
    const out = [];
    for (const el of scope.querySelectorAll("*")) {
      if (isOurs(el)) continue;
      if (core.normalize(el.textContent) !== want) continue;
      let childSame = false;
      for (const c of el.children) {
        if (core.normalize(c.textContent) === want) { childSame = true; break; }
      }
      if (!childSame) out.push(el);
    }
    return out;
  }

  function isSpinnerEl(el) {
    if (textOf(el)) return false;
    return el.matches('[role="progressbar"], [aria-busy="true"]') || !!el.querySelector('[role="progressbar"]');
  }

  function isIgnorableChild(el) {
    if (isOurs(el)) return true;
    if (el.matches('style, script, link, hr, [role="separator"]')) return true;
    if (isSpinnerEl(el)) return true;
    return false;
  }

  function clickableIn(row) {
    if (row.matches(CLICKABLE_SEL)) return row;
    const c = row.querySelector(CLICKABLE_SEL);
    return c || row;
  }

  function isClickableRow(row) {
    if (row.matches(CLICKABLE_SEL) || row.querySelector(CLICKABLE_SEL)) return true;
    if (row.matches('[data-testid="cellInnerDiv"]')) return true;
    if (getComputedStyle(row).cursor === "pointer") return true;
    return !!row.querySelector('[style*="cursor: pointer"], [style*="cursor:pointer"]');
  }

  function rowName(row) {
    return labelOf(row);
  }

  function isBadRowName(name) {
    const n = core.normalize(name);
    return !n || n === "add to folder" || n.startsWith("create a new bookmark folder") || n.length > 80;
  }

  // Walk up from the "All Bookmarks" leaf to the first ancestor whose direct
  // children include that row plus sibling rows of the same tag.
  // Structural (not inherited-cursor) row marker.
  function isRowUnit(el) {
    return el.matches(CLICKABLE_SEL) || el.matches('[data-testid="cellInnerDiv"]');
  }

  function findRepeatingContainer(leaf, root) {
    let row = leaf;
    // Start at the row itself (nearest clickable ancestor / cellInnerDiv), so the
    // label and a checkmark inside one row are never mistaken for sibling rows.
    for (let a = leaf; a && a !== root; a = a.parentElement) {
      if (isRowUnit(a)) { row = a; break; }
    }
    while (row && row.parentElement && row !== root) {
      const container = row.parentElement;
      const kids = Array.from(container.children).filter((k) => !isIgnorableChild(k));
      const sameTag = kids.filter((k) => k.tagName === row.tagName);
      // The row itself must look like a row (clickable div/button/link or a
      // cellInnerDiv wrapper); otherwise we are still inside one row, where the
      // label and the checkmark are same-tag siblings.
      if (sameTag.length >= 2 && sameTag.includes(row) && (isRowUnit(row) || isClickableRow(row) || sameTag.some(isRowUnit))) {
        const named = sameTag.filter((k) => !isBadRowName(rowName(k)));
        if (named.includes(row) && named.length >= 2) return { container, rows: sameTag };
      }
      row = container;
      if (container === root) break;
    }
    return null;
  }

  // Fallback when "All Bookmarks" is not rendered (scrolled out of a virtualized list):
  // the element inside root with the most same-tag clickable direct children.
  function findBusiestClickableContainer(root) {
    let best = null;
    const candidates = [root, ...root.querySelectorAll("*")];
    for (const c of candidates) {
      if (isOurs(c)) continue;
      const kids = Array.from(c.children).filter((k) => !isIgnorableChild(k));
      if (kids.length < 2) continue;
      const byTag = new Map();
      for (const k of kids) {
        if (!isClickableRow(k)) continue;
        const name = rowName(k);
        if (isBadRowName(name) && !k.matches('[data-testid="cellInnerDiv"]')) continue;
        if (!byTag.has(k.tagName)) byTag.set(k.tagName, []);
        byTag.get(k.tagName).push(k);
      }
      for (const rows of byTag.values()) {
        if (rows.length < 2) continue;
        const tag = rows[0].tagName;
        if (!best || rows.length > best.rows.length || (rows.length === best.rows.length && best.container.contains(c))) {
          best = { container: c, rows: Array.from(c.children).filter((k) => !isOurs(k) && k.tagName === tag) };
        }
      }
    }
    return best;
  }

  function buildItems(container, rows) {
    const items = [];
    for (const row of rows) {
      if (isOurs(row) || isIgnorableChild(row)) continue;
      const name = rowName(row);
      if (!name) continue;
      items.push({
        el: clickableIn(row),
        wrapper: row,
        name,
        href: hrefOf(row),
        color: colorOf(row),
        special: core.isSpecialLabel(name),
        key: row,
        index: items.length,
      });
    }
    return items;
  }

  // X's classic React-Native-Web "Add to Folder" modal: nested divs; rows are
  // clickable divs (role=button / role=checkbox / tabindex=0), sometimes inside
  // absolutely positioned cellInnerDiv wrappers. Also catches any dialog that
  // the x-web ul>li detector did not pick up.
  function detectRnwAddToFolder(skipDialogs) {
    const out = [];
    for (const dlg of dialogsIn(document)) {
      if (skipDialogs && skipDialogs.has(dlg)) continue;
      if (!isVisible(dlg)) continue;
      const isAdd = dialogTextHas(dlg, /\badd to folder\b/i);
      const hasCreate = dialogTextHas(dlg, /create a new bookmark folder/i);
      const hasAll = dialogTextHas(dlg, /\ball bookmarks\b/i);
      if (!isAdd && !(hasCreate && hasAll)) continue;

      let found = null;
      for (const leaf of findLeavesByText(dlg, "All Bookmarks")) {
        found = findRepeatingContainer(leaf, dlg);
        if (found) break;
      }
      if (!found && isAdd) found = findBusiestClickableContainer(dlg);
      if (!found) continue;
      const items = buildItems(found.container, found.rows);
      if (items.length < 2) continue;
      out.push({ kind: "add", container: found.container, root: dlg, items, scrollHint: found.container, rnw: true });
    }
    return out;
  }

  function detectAddToFolder() {
    const out = [];
    const matchedDialogs = new Set();
    const dialogs = dialogsIn(document);
    for (const dlg of dialogs) {
      if (!isVisible(dlg)) continue;
      const lists = dlg.querySelectorAll('ul[role="list"], ul, [role="list"]');
      for (const ul of lists) {
        if (isOurs(ul)) continue;
        const rows = [];
        for (const li of Array.from(ul.children)) {
          if (li.tagName !== "LI" || isOurs(li)) continue;
          const btn = li.querySelector(':scope > button, :scope > a, :scope > [role="button"]');
          if (!btn) continue; // spinner / loader rows
          rows.push({ li, btn });
        }
        if (rows.length === 0) continue;
        const labels = rows.map((r) => core.normalize(labelOf(r.btn)));
        const hasPressed = rows.some((r) => r.btn.hasAttribute("aria-pressed"));
        const looksLikeFolderList =
          labels.includes("all bookmarks") ||
          labels.some((l) => l.startsWith("create a new bookmark folder")) ||
          (hasPressed && /^\/i\/bookmarks\/add\//.test(location.pathname));
        if (!looksLikeFolderList) continue;
        const items = rows.map((r, i) => {
          const name = labelOf(r.btn);
          return { el: r.btn, wrapper: r.li, name, href: hrefOf(r.btn) || hrefOf(r.li), color: colorOf(r.btn) || colorOf(r.li), special: core.isSpecialLabel(name), key: r.li, index: i };
        });
        out.push({ kind: "add", container: ul, root: dlg, items, scrollHint: ul });
        matchedDialogs.add(dlg);
        break;
      }
    }
    try {
      out.push(...detectRnwAddToFolder(matchedDialogs));
    } catch (e) {
      warn(e);
    }
    return out;
  }

  function detectHistoryMenu() {
    const out = [];
    const radios = document.querySelectorAll('[role="menuitemradio"]');
    const groups = new Set();
    for (const r of radios) {
      if (isOurs(r)) continue;
      const g = r.closest('[role="group"], [role="menu"]');
      if (g) groups.add(g);
    }
    for (const group of groups) {
      if (!isVisible(group)) continue;
      const items = [];
      const seen = new Set();
      for (const r of group.querySelectorAll('[role="menuitemradio"]')) {
        if (isOurs(r)) continue;
        const wrapper = wrapperWithin(r, group);
        if (seen.has(wrapper)) continue;
        seen.add(wrapper);
        const name = labelOf(r);
        items.push({ el: r, wrapper, name, href: hrefOf(r) || hrefOf(wrapper), color: colorOf(r) || colorOf(wrapper), special: core.isSpecialLabel(name), key: wrapper, index: items.length });
      }
      if (!items.length) continue;
      const inHistory = /^\/i\/(history|bookmarks)/.test(location.pathname);
      const hasAll = items.some((it) => core.normalize(it.name) === "all bookmarks");
      if (!hasAll && !inHistory) continue;
      const menu = group.closest('[role="menu"]') || group.parentElement;
      out.push({ kind: "menu", container: group, root: menu || group, items, scrollHint: group });
    }
    return out;
  }

  // Older React-Native-Web UI on the Bookmarks page: folder rows are links to
  // /i/bookmarks/<id> or clickable divs, sometimes inside virtualized
  // cellInnerDiv wrappers.
  function detectLegacy() {
    const out = [];
    const onBookmarks = /^\/i\/(bookmarks|history)/.test(location.pathname);
    const containers = new Map(); // container -> rows

    const links = Array.from(document.querySelectorAll('a[href*="/i/bookmarks/"], [data-testid="bookmarkFolder"]')).filter(
      (a) => !isOurs(a) && !a.closest(DIALOG_SEL) && (a.matches('[data-testid="bookmarkFolder"]') || core.folderIdFromHref(a.getAttribute("href")))
    );
    for (const a of links) {
      const cell = a.closest('[data-testid="cellInnerDiv"]') || a;
      const p = cell.parentElement;
      if (p && !containers.has(p)) containers.set(p, null);
    }
    for (const p of Array.from(containers.keys())) {
      const rows = p.querySelector(':scope > [data-testid="cellInnerDiv"]')
        ? Array.from(p.children).filter((c) => c.matches('[data-testid="cellInnerDiv"]'))
        : Array.from(p.children).filter(
            (c) =>
              c.matches('a[href*="/i/bookmarks/"], [data-testid="bookmarkFolder"]') ||
              c.querySelector('a[href*="/i/bookmarks/"], [data-testid="bookmarkFolder"]')
          );
      containers.set(p, rows);
    }

    // Div rows without links: use "All Bookmarks" as the anchor on bookmarks pages.
    if (onBookmarks) {
      const scope = document.querySelector("main") || document.body;
      for (const leaf of findLeavesByText(scope, "All Bookmarks")) {
        if (leaf.closest(DIALOG_SEL) || leaf.closest('[role="menu"]')) continue;
        const found = findRepeatingContainer(leaf, scope);
        if (found && !containers.has(found.container)) containers.set(found.container, found.rows);
      }
    }

    for (const [container, rows] of containers) {
      if (!rows) continue;
      const items = buildItems(container, rows);
      if (items.filter((i) => !i.special).length < 2) continue;
      const root = container.closest("main") || container.parentElement;
      out.push({ kind: "legacy", container, root, items, scrollHint: container });
    }
    return out;
  }

  function warn(e) {
    if (window.__xbffDebug) console.warn("[XBFF]", e);
  }

  function detectLists() {
    const found = [];
    try { found.push(...detectAddToFolder()); } catch (e) { warn(e); }
    try { found.push(...detectHistoryMenu()); } catch (e) { warn(e); }
    if (!found.length) {
      try { found.push(...detectLegacy()); } catch (e) { warn(e); }
    }
    return found;
  }

  /* ------------------------------------------------------------------ */
  /* Toolbar                                                             */
  /* ------------------------------------------------------------------ */

  function svgIcon(path) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", path);
    svg.appendChild(p);
    return svg;
  }
  const ICON_SEARCH = "M10.5 3a7.5 7.5 0 1 0 4.55 13.46l4.74 4.75 1.42-1.42-4.75-4.74A7.5 7.5 0 0 0 10.5 3zm0 2a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11z";
  const ICON_CLEAR = "M6.4 5 5 6.4l5.6 5.6L5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4 17.6 5 12 10.6 6.4 5z";

  function makeButton(cls, label, title) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = label;
    if (title) b.title = title;
    return b;
  }

  class FolderListUI {
    constructor(desc) {
      this.kind = desc.kind;
      this.container = desc.container;
      this.root = desc.root;
      this.desc = desc;
      this.query = "";
      this.az = true;
      this.touched = new Set();
      this.userTookOver = false;
      this.loader = null;
      this.finder = null;
      this.autoLoaded = false;
      this.reloading = false;
      this.seenDuringLoad = new Map();
      this.placeholders = new Map();
      this.lastSignature = "";
      this.singleMatch = null;
      this.build();
      this.place();
      this.updateTheme();
    }

    build() {
      const bar = document.createElement("div");
      bar.className = "xbff-bar xbff-bar--" + this.kind;
      bar.setAttribute(UI_ATTR, "");
      bar.setAttribute("data-xbff-version", VERSION);

      const row = document.createElement("div");
      row.className = "xbff-row";

      const box = document.createElement("div");
      box.className = "xbff-search";
      const icon = svgIcon(ICON_SEARCH);
      icon.classList.add("xbff-search-icon");
      this.input = document.createElement("input");
      this.input.type = "text";
      this.input.className = "xbff-input";
      this.input.placeholder = "Find a folder…";
      this.input.setAttribute("aria-label", "Find a bookmark folder");
      this.input.autocomplete = "off";
      this.input.spellcheck = false;
      this.clearBtn = document.createElement("button");
      this.clearBtn.type = "button";
      this.clearBtn.className = "xbff-clear";
      this.clearBtn.title = "Clear (Esc)";
      this.clearBtn.setAttribute("aria-label", "Clear folder search");
      this.clearBtn.appendChild(svgIcon(ICON_CLEAR));
      this.clearBtn.hidden = true;
      box.append(icon, this.input, this.clearBtn);

      this.azBtn = makeButton("xbff-btn xbff-az", "A–Z", "Sorted A–Z (click for X's order)");
      this.azBtn.setAttribute("aria-pressed", "true");
      this.reloadBtn = makeButton(
        "xbff-btn xbff-reload",
        "Reload",
        "Re-scan every folder from X and replace the cached list (use after creating, renaming or deleting folders)"
      );
      row.append(box, this.azBtn, this.reloadBtn);

      const meta = document.createElement("div");
      meta.className = "xbff-meta";
      this.counter = document.createElement("span");
      this.counter.className = "xbff-counter";
      this.counter.setAttribute("aria-live", "polite");
      this.status = document.createElement("span");
      this.status.className = "xbff-status";
      this.status.hidden = true;
      meta.append(this.counter, this.status);

      bar.append(row, meta);
      this.bar = bar;

      const scan = document.createElement("div");
      scan.className = "xbff-scan";
      scan.setAttribute(UI_ATTR, "");
      scan.hidden = true;
      const spin = document.createElement("span");
      spin.className = "xbff-scan-spinner";
      spin.setAttribute("aria-hidden", "true");
      this.scanLabel = document.createElement("span");
      this.scanLabel.className = "xbff-scan-label";
      scan.append(spin, this.scanLabel);
      this.scanEl = scan;

      // Stop propagation so X's own menu/dialog keyboard handling (typeahead,
      // arrow navigation, focus traps) does not swallow typing in our box.
      const stop = (e) => {
        // Escape with an empty box is left to X, so it still closes the dialog/menu.
        if (e.type === "keydown" && e.key === "Escape" && !this.input.value) return;
        e.stopPropagation();
      };
      for (const t of ["keydown", "keyup", "keypress", "input", "mousedown", "pointerdown", "click", "focusin"]) {
        bar.addEventListener(t, stop);
      }
      this.input.addEventListener("input", () => {
        this.query = this.input.value;
        this.clearBtn.hidden = !this.query;
        this.apply();
      });
      this.input.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          if (this.input.value) {
            e.preventDefault();
            this.setQuery("");
            e.stopPropagation();
          }
          return; // empty: let X close the dialog/menu
        }
        if (e.key === "Enter") {
          e.preventDefault();
          this.activateSingleMatch();
        }
      });
      this.clearBtn.addEventListener("click", () => {
        this.setQuery("");
        this.input.focus();
      });
      this.azBtn.addEventListener("click", () => {
        this.az = !this.az;
        this.azBtn.setAttribute("aria-pressed", String(this.az));
        this.azBtn.classList.toggle("xbff-off", !this.az);
        this.azBtn.title = this.az ? "Sorted A–Z (click for X's order)" : "X's order (click to sort A–Z)";
        this.apply();
      });
      this.reloadBtn.addEventListener("click", () => {
        this.userTookOver = false;
        this.startReload();
      });
    }

    setQuery(q) {
      this.input.value = q;
      this.query = q;
      this.clearBtn.hidden = !q;
      this.apply();
    }

    // Insert the toolbar directly before the list, or before the scroll area
    // that wraps it (History menu), so it stays visible while the list scrolls.
    place() {
      const c = this.container;
      if (!c || !c.isConnected || !c.parentElement) return;
      let anchor = c;
      for (let n = c.parentElement; n && n !== this.root && n !== document.body; n = n.parentElement) {
        if (overflowScrolls(n)) { anchor = n; break; }
      }
      if (this.root && anchor !== c && !this.root.contains(anchor)) anchor = c;
      // Never park the toolbar above the dialog title / close button. Walking up
      // to a scroll wrapper that also holds the modal chrome would cover the top
      // of X's dialog.
      if (this.kind === "add" && anchor !== c && this.anchorWouldCoverChrome(anchor, c)) anchor = c;
      // If a "Create a new Bookmark Folder" control is rendered between the
      // anchor and the list, or the anchor itself starts with it, drop down to
      // the list so the bar appears below that control.
      if (this.kind === "add" && anchor !== c) {
        const createBefore = this.createControlBefore(anchor, c);
        if (createBefore) anchor = c;
      } else if (this.kind === "add") {
        const kids = Array.from(c.children).filter((k) => !isOurs(k));
        if (kids.length && /^create a new bookmark folder/i.test(textOf(kids[0]))) {
          // "Create" is the first row inside the list: put the bar right after it.
          this.anchor = kids[0];
          let before = kids[0].nextSibling;
          while (before && isOurs(before)) before = before.nextSibling;
          this.placeBlock(c, before);
          return;
        }
      }
      this.anchor = anchor;
      if (!anchor.parentElement) return;
      this.placeBlock(anchor.parentElement, anchor);
    }

    // The scan banner sits between the toolbar and the list. Treat bar+scan as
    // one block so a later place() does not re-insert the focused search box.
    // Moving a focused ancestor blurs the input in Chromium.
    placeBlock(parent, before) {
      if (!parent) return;
      const scan = this.scanEl;
      const barPlaced = this.bar.parentElement === parent && (scan ? this.bar.nextSibling === scan : this.bar.nextSibling === before);
      const scanPlaced = !scan || (scan.parentElement === parent && scan.previousSibling === this.bar && scan.nextSibling === before);
      if (barPlaced && scanPlaced) return;
      const refocus = document.activeElement === this.input;
      const start = this.input.selectionStart;
      const end = this.input.selectionEnd;
      if (scan && scan.parentElement !== parent) parent.insertBefore(scan, before);
      if (this.bar.parentElement !== parent || this.bar.nextSibling !== (scan || before)) {
        parent.insertBefore(this.bar, scan && scan.parentElement === parent ? scan : before);
      }
      if (scan && (scan.previousSibling !== this.bar || scan.nextSibling !== before)) {
        parent.insertBefore(scan, before);
      }
      if (refocus && document.activeElement !== this.input) {
        try {
          this.input.focus({ preventScroll: true });
          if (start != null && end != null) this.input.setSelectionRange(start, end);
        } catch (e) {
          this.input.focus();
        }
      }
    }

    placeScan() {
      if (!this.bar.parentElement) return;
      const before = this.bar.nextSibling === this.scanEl ? this.scanEl.nextSibling : this.bar.nextSibling;
      this.placeBlock(this.bar.parentElement, before);
    }

    anchorWouldCoverChrome(anchor, list) {
      if (!anchor || !list) return false;
      const chrome = anchor.querySelector('[role="heading"], h1, h2, [aria-label="Close"], [data-testid="app-bar-close"]');
      return !!(chrome && !list.contains(chrome));
    }

    createControlBefore(anchor, list) {
      const leaves = findLeavesByText(this.root || document, "Create a new Bookmark Folder");
      for (const leaf of leaves) {
        if (anchor.contains(leaf) && !list.contains(leaf)) return true;
        // Create control is a preceding sibling of the anchor (fine) -> ignore.
      }
      return false;
    }

    // Theme: X marks dark themes with data-theme="dark". As a fallback, read the
    // background behind the list and treat a dark background as a dark theme.
    updateTheme() {
      let dark = null;
      const themed = (this.root && this.root.closest("[data-theme]")) || document.querySelector("[data-theme]");
      const t = themed && themed.getAttribute("data-theme");
      if (t === "dark") dark = true;
      else if (t === "light") dark = false;
      if (dark === null || !document.documentElement.hasAttribute("data-theme")) {
        for (let n = this.container; n; n = n.parentElement) {
          const m = getComputedStyle(n).backgroundColor.match(/rgba?\(([^)]+)\)/);
          if (!m) continue;
          const parts = m[1].split(",").map((x) => parseFloat(x));
          if (parts.length >= 4 && parts[3] === 0) continue;
          const lum = (0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2]) / 255;
          dark = lum < 0.5;
          break;
        }
      }
      this.bar.classList.toggle("xbff-dark", !!dark);
    }

    focusInput() {
      try {
        this.input.focus({ preventScroll: true });
      } catch (e) {
        this.input.focus();
      }
    }

    refresh(desc) {
      this.desc = desc;
      this.container = desc.container;
      this.root = desc.root;
      this.place();
      this.updateTheme();
      this.apply();
    }

    cacheReady() {
      return core.cacheIsReady(readCache());
    }

    rememberMounted() {
      if (this.loader && this.loader.running) {
        for (const rec of mountedFolderRecords(this.desc.items)) {
          this.seenDuringLoad.set(core.normalize(rec.name), rec);
        }
      }
      if (!this.cacheReady()) return;
      const merged = core.mergeFolders(readCache(), mountedFolderRecords(this.desc.items));
      if (merged.changed) writeCache(merged.cache);
    }

    saveCompleteCache(records) {
      writeCache(core.replaceFolders(records));
    }

    displayItems() {
      const mounted = this.desc.items || [];
      const loading = !!((this.loader && this.loader.running) || (this.finder && this.finder.running));
      if (loading || !this.cacheReady()) return mounted.slice();
      const missing = core.cachedMissing(
        readCache(),
        mounted.filter((it) => !it.special).map((it) => it.name)
      );
      const extras = missing.map((f, i) => {
        const ph = this.ensurePlaceholder(f);
        return {
          el: ph.el,
          wrapper: ph.wrapper,
          name: f.name,
          href: f.href || null,
          color: f.color || null,
          special: false,
          cached: true,
          key: ph.wrapper,
          index: 10000 + i,
        };
      });
      const top = [];
      const folders = [];
      const bottom = [];
      const firstFolder = mounted.findIndex((it) => !it.special);
      mounted.forEach((it, i) => {
        if (!it.special) folders.push(it);
        else if (firstFolder === -1 || i < firstFolder) top.push(it);
        else bottom.push(it);
      });
      return top.concat(folders, extras, bottom);
    }

    ensurePlaceholder(folder) {
      const key = core.normalize(folder.name);
      let ph = this.placeholders.get(key);
      if (ph && ph.wrapper.isConnected) {
        this.paintPlaceholder(ph, folder);
        return ph;
      }
      const wrapTag = this.container && this.container.tagName === "UL" ? "li" : "div";
      const wrapper = document.createElement(wrapTag);
      wrapper.setAttribute(UI_ATTR, "");
      wrapper.className = wrapTag === "li" ? "xbff-cached-wrap xbff-cached-row" : "xbff-cached-row";
      wrapper.setAttribute("data-xbff-cached", folder.name);
      const el = document.createElement("div");
      el.className = "xbff-cached-hit";
      el.setAttribute("role", "button");
      el.tabIndex = 0;
      const icon = document.createElement("span");
      icon.className = "xbff-cached-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.appendChild(svgIcon(ICON_BOOKMARK));
      const label = document.createElement("span");
      label.className = "xbff-cached-name";
      label.textContent = folder.name;
      el.append(icon, label);
      if (wrapTag === "li") wrapper.appendChild(el);
      else {
        wrapper.setAttribute("role", "button");
        wrapper.tabIndex = 0;
        wrapper.append(icon, label);
      }
      const clickTarget = wrapTag === "li" ? el : wrapper;
      const activate = (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.activateFolder({ name: folder.name, href: folder.href, cached: true, el: clickTarget, wrapper });
      };
      clickTarget.addEventListener("click", activate);
      clickTarget.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activate(e);
        }
      });
      this.container.appendChild(wrapper);
      ph = { wrapper, el: clickTarget };
      this.placeholders.set(key, ph);
      this.paintPlaceholder(ph, folder);
      return ph;
    }

    paintPlaceholder(ph, folder) {
      const nameEl = ph.wrapper.querySelector(".xbff-cached-name");
      if (nameEl) nameEl.textContent = folder.name;
      const icon = ph.wrapper.querySelector(".xbff-cached-icon");
      if (icon) icon.style.background = folder.color || "";
      ph.wrapper.classList.toggle("xbff-dark", this.bar.classList.contains("xbff-dark"));
    }

    prunePlaceholders(keepKeys) {
      for (const [key, ph] of Array.from(this.placeholders)) {
        if (keepKeys && keepKeys.has(key) && ph.wrapper.isConnected) continue;
        ph.wrapper.remove();
        this.placeholders.delete(key);
      }
    }

    apply() {
      const desc = this.desc;
      if (!desc || !this.container.isConnected) return;
      this.updateTheme();
      this.rememberMounted();
      const container = this.container;
      const mounted = desc.items;
      const loading = !!((this.loader && this.loader.running) || (this.finder && this.finder.running));
      const items = this.displayItems();
      const keep = new Set(items.filter((it) => it.cached).map((it) => core.normalize(it.name)));
      this.prunePlaceholders(keep);

      // Once a list has been seen virtualized it stays virtualized: while the
      // flow override is active the rows compute to position: static, so a later
      // apply() must not mistake them for normal rows (this happened right after
      // the gentle loader finished and undid the override).
      const seenVirtual = mounted.some((it) => {
        if (it.wrapper.classList.contains("xbff-flow-item")) return true;
        const ip = it.wrapper.style && it.wrapper.style.position;
        if (ip === "absolute" || ip === "fixed") return true;
        const p = getComputedStyle(it.wrapper).position;
        return p === "absolute" || p === "fixed";
      });
      if (seenVirtual) this.wasVirtualized = true;
      const virtualized = seenVirtual || !!this.wasVirtualized;
      this.virtualized = virtualized;
      const filtering = !!core.normalize(this.query);
      const showingCached = items.some((it) => it.cached);
      // Absolutely positioned (RNW cellInnerDiv) rows: switch them to normal
      // flow so CSS order sorts them and hidden rows leave no blank gaps.
      // Suspended while the gentle loader scrolls, so X's native layout and
      // pagination keep working.
      const flow = virtualized && !loading && (this.az || filtering || showingCached);
      container.classList.toggle("xbff-flow-override", flow);
      container.classList.toggle("xbff-flex-col", !virtualized || showingCached);
      // Opt-in visibility: while a query is active, CSS hides every child that
      // is not marked .xbff-match, so a newly mounted X row cannot flash in
      // before the observer runs. During a scan, keep layout/scrollHeight and
      // hide rows with opacity instead of display:none.
      container.classList.toggle("xbff-scanning", loading);
      container.classList.toggle("xbff-filtering", filtering && !loading);
      container.classList.toggle("xbff-filtering-scan", filtering && loading);
      const canSort = !virtualized || flow;
      for (const it of mounted) it.wrapper.classList.toggle("xbff-flow-item", flow);

      const orders = core.computeOrder(items, this.az && canSort);
      const live = new Set();
      for (const it of items) {
        const w = it.wrapper;
        live.add(w);
        this.touched.add(w);
        if (this.az && canSort) w.style.setProperty("order", String(orders.get(it.key)));
        else w.style.removeProperty("order");
        const match = !filtering || core.matches(it.name, this.query);
        w.classList.toggle("xbff-match", match);
        w.classList.toggle("xbff-hidden", filtering && !match);
        w.classList.remove("xbff-single");
      }
      // Non-item children (next-page spinner rows, separators) go to the end when sorting.
      for (const child of Array.from(container.children)) {
        if (isOurs(child) || live.has(child)) continue;
        this.touched.add(child);
        if (this.az && canSort) child.style.setProperty("order", "99999");
        else child.style.removeProperty("order");
      }
      for (const w of Array.from(this.touched)) {
        if (!w.isConnected) {
          w.classList.remove("xbff-hidden", "xbff-single", "xbff-match");
          w.style.removeProperty("order");
          this.touched.delete(w);
        }
      }

      const { total, visible } = core.filterItems(items, this.query);
      const cached = this.cacheReady() && !loading;
      this.counter.textContent = core.counterTextCached(visible.length, total, this.query, loading, cached);
      this.singleMatch = filtering && visible.length === 1 ? visible[0] : null;
      if (this.singleMatch) this.singleMatch.wrapper.classList.add("xbff-single");
      this.azBtn.disabled = false;
    }

    findMounted(name) {
      const want = core.normalize(name);
      return (this.desc.items || []).find((it) => !it.special && core.normalize(it.name) === want) || null;
    }

    activateFolder(item) {
      if (!item) return;
      const mounted = this.findMounted(item.name);
      if (mounted) {
        try {
          mounted.wrapper.scrollIntoView({ block: "nearest" });
        } catch (e) {}
        mounted.el.click();
        return;
      }
      const href = item.href;
      if (href && this.kind !== "add" && core.folderIdFromHref(href)) {
        window.location.assign(href);
        return;
      }
      this.startFind(item.name);
    }

    activateSingleMatch() {
      this.apply();
      const m = this.singleMatch;
      if (!m) return;
      this.activateFolder(m);
    }

    /* ---------------- gentle loader ---------------- */

    startLoading(manual) {
      if (this.finder && this.finder.running) this.finder.stop("loader");
      if (this.loader && this.loader.running) return;
      if (!manual && (this.autoLoaded || this.userTookOver || this.cacheReady())) return;
      const hint = this.desc.scrollHint || this.container;
      const scroller = findScrollable(hint, this.root);
      this.seenDuringLoad = new Map();
      this.loader = new GentleLoader(this, scroller);
      this.loader.start();
    }

    startReload() {
      if (this.finder && this.finder.running) this.finder.stop("reload");
      if (this.loader && this.loader.running) this.loader.stop("reload");
      this.reloading = true;
      this.autoLoaded = false;
      this.userTookOver = false;
      this.startLoading(true);
    }

    startFind(name) {
      if (this.loader && this.loader.running) this.loader.stop("find");
      if (this.finder && this.finder.running) this.finder.stop("restart");
      const hint = this.desc.scrollHint || this.container;
      const scroller = findScrollable(hint, this.root);
      this.finder = new FolderFinder(this, scroller, name);
      this.finder.start();
    }

    folderCount() {
      return this.desc.items.filter((it) => !it.special).length;
    }

    setStatus(text, busy) {
      if (!text) {
        this.status.hidden = true;
        if (this.scanEl) this.scanEl.hidden = true;
        return;
      }
      this.status.hidden = false;
      this.status.textContent = text;
      this.status.classList.toggle("xbff-busy", !!busy);
      if (this.scanEl) {
        this.placeScan();
        this.scanEl.hidden = !busy;
        this.scanLabel.textContent = text;
        this.scanEl.classList.toggle("xbff-dark", this.bar.classList.contains("xbff-dark"));
      }
    }

    destroy() {
      if (this.loader && typeof this.loader.stop === "function") this.loader.stop("destroy");
      if (this.finder && typeof this.finder.stop === "function") this.finder.stop("destroy");
      this.bar.remove();
      if (this.scanEl) this.scanEl.remove();
      this.prunePlaceholders(null);
      for (const w of this.touched) {
        w.classList.remove("xbff-hidden", "xbff-single", "xbff-flow-item", "xbff-match");
        w.style.removeProperty("order");
      }
      this.container.classList.remove("xbff-flex-col", "xbff-flow-override", "xbff-filtering", "xbff-filtering-scan", "xbff-scanning");
      this.touched.clear();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Gentle slow-scroll loader                                           */
  /* ------------------------------------------------------------------ */

  const STEP_PX = 140;
  const STEP_MS = 200;
  const MAX_MS = 90000;

  class GentleLoader {
    constructor(ui, scroller) {
      this.ui = ui;
      this.scroller = scroller;
      this.running = false;
      this.timer = null;
      this.started = 0;
      this.stableBottom = 0;
      this.lastCount = -1;
      this.lastHeight = -1;
      this.onUser = this.onUser.bind(this);
    }

    start() {
      this.running = true;
      this.started = Date.now();
      window.addEventListener("wheel", this.onUser, { capture: true, passive: true });
      window.addEventListener("touchmove", this.onUser, { capture: true, passive: true });
      window.addEventListener("keydown", this.onUser, true);
      window.addEventListener("pointerdown", this.onUser, true);
      this.ui.setStatus(
        (this.ui.reloading ? "Reloading folders… (" : "Loading folders… (") + this.ui.folderCount() + ")",
        true
      );
      this.ui.apply();
      this.timer = setTimeout(() => this.tick(), STEP_MS);
    }

    onUser(e) {
      if (!this.running || !e.isTrusted) return;
      if (e.type === "pointerdown" && isOurs(e.target)) return;
      if (e.type === "keydown") {
        if (isOurs(e.target)) return;
        if (!["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " ", "Spacebar"].includes(e.key)) return;
      }
      this.ui.userTookOver = true;
      this.stop("user");
    }

    scope() {
      return this.ui.root && this.ui.root.isConnected ? this.ui.root : this.ui.container;
    }

    metrics() {
      const sc = this.scroller && this.scroller.isConnected ? this.scroller : null;
      if (sc) return { sc, top: sc.scrollTop, view: sc.clientHeight, height: sc.scrollHeight };
      const d = document.documentElement;
      return { sc: null, top: window.scrollY, view: window.innerHeight, height: d.scrollHeight };
    }

    tick() {
      if (!this.running) return;
      const ui = this.ui;
      if (!ui.container.isConnected) return this.stop("gone");
      const m = this.metrics();
      const count = ui.folderCount();
      const grew = count !== this.lastCount || m.height !== this.lastHeight;
      this.lastCount = count;
      this.lastHeight = m.height;
      ui.setStatus((ui.reloading ? "Reloading folders… (" : "Loading folders… (") + count + ")", true);

      if (Date.now() - this.started > MAX_MS) return this.finish();

      const spinner = hasSpinner(this.scope());
      const atBottom = m.top + m.view >= m.height - 4;

      if (spinner) {
        this.stableBottom = 0; // wait for X to finish the page it is fetching
      } else if (atBottom) {
        this.stableBottom = grew ? 0 : this.stableBottom + 1;
        // Several consecutive checks at the bottom with nothing new => done.
        if (this.stableBottom >= 6) return this.finish();
        // Nudge: some lists only fetch when a scroll event fires at the bottom.
        (m.sc || window).dispatchEvent(new Event("scroll"));
      } else {
        const next = Math.min(m.top + STEP_PX, Math.max(0, m.height - m.view));
        if (m.sc) m.sc.scrollTop = next;
        else window.scrollTo(window.scrollX, next);
      }
      this.timer = setTimeout(() => this.tick(), spinner || grew ? STEP_MS + 150 : STEP_MS);
    }

    collected() {
      const map = this.ui.seenDuringLoad || new Map();
      for (const rec of mountedFolderRecords(this.ui.desc.items)) {
        map.set(core.normalize(rec.name), rec);
      }
      return Array.from(map.values());
    }

    finish() {
      const sc = this.scroller && this.scroller.isConnected ? this.scroller : null;
      const records = this.collected();
      const replace = this.ui.reloading || !this.ui.cacheReady();
      this.stop("done");
      this.ui.autoLoaded = true;
      this.ui.reloading = false;
      if (records.length) {
        if (replace) this.ui.saveCompleteCache(records);
        else {
          const merged = core.mergeFolders(readCache(), records);
          if (merged.changed) writeCache(merged.cache);
        }
      }
      try {
        if (sc && typeof sc.scrollTo === "function") sc.scrollTo({ top: 0, behavior: "smooth" });
        else if (sc) sc.scrollTop = 0;
        else window.scrollTo(window.scrollX, 0);
      } catch (e) {
        try {
          if (sc) sc.scrollTop = 0;
          else window.scrollTo(window.scrollX, 0);
        } catch (e2) {}
      }
      const n = replace ? records.length : this.ui.displayItems().filter((it) => !it.special).length;
      this.ui.setStatus(n + (n === 1 ? " folder" : " folders") + " loaded", false);
      setTimeout(() => {
        if (!this.running) this.ui.setStatus("");
      }, 2500);
      this.ui.apply();
    }

    stop(reason) {
      if (!this.running) return;
      this.running = false;
      clearTimeout(this.timer);
      window.removeEventListener("wheel", this.onUser, true);
      window.removeEventListener("touchmove", this.onUser, true);
      window.removeEventListener("keydown", this.onUser, true);
      window.removeEventListener("pointerdown", this.onUser, true);
      if (reason === "user") {
        const records = this.collected();
        if (records.length && this.ui.cacheReady() && !this.ui.reloading) {
          const merged = core.mergeFolders(readCache(), records);
          if (merged.changed) writeCache(merged.cache);
        }
        this.ui.reloading = false;
        this.ui.setStatus("");
      }
      if (reason !== "done") this.ui.reloading = false;
      this.ui.apply();
    }
  }

  class FolderFinder {
    constructor(ui, scroller, name) {
      this.ui = ui;
      this.scroller = scroller;
      this.name = name;
      this.running = false;
      this.timer = null;
      this.started = 0;
      this.stableBottom = 0;
      this.lastCount = -1;
      this.lastHeight = -1;
      this.onUser = this.onUser.bind(this);
    }

    start() {
      this.running = true;
      this.started = Date.now();
      window.addEventListener("wheel", this.onUser, { capture: true, passive: true });
      window.addEventListener("touchmove", this.onUser, { capture: true, passive: true });
      window.addEventListener("keydown", this.onUser, true);
      window.addEventListener("pointerdown", this.onUser, true);
      this.ui.setStatus('Finding "' + this.name + '"…', true);
      this.ui.apply();
      this.timer = setTimeout(() => this.tick(), 40);
    }

    onUser(e) {
      if (!this.running || !e.isTrusted) return;
      if (e.type === "pointerdown" && isOurs(e.target)) return;
      if (e.type === "keydown") {
        if (isOurs(e.target)) return;
        if (!["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " ", "Spacebar"].includes(e.key)) return;
      }
      this.ui.userTookOver = true;
      this.stop("user");
    }

    scope() {
      return this.ui.root && this.ui.root.isConnected ? this.ui.root : this.ui.container;
    }

    metrics() {
      const sc = this.scroller && this.scroller.isConnected ? this.scroller : null;
      if (sc) return { sc, top: sc.scrollTop, view: sc.clientHeight, height: sc.scrollHeight };
      const d = document.documentElement;
      return { sc: null, top: window.scrollY, view: window.innerHeight, height: d.scrollHeight };
    }

    tick() {
      if (!this.running) return;
      const ui = this.ui;
      if (!ui.container.isConnected) return this.stop("gone");
      scan();
      const hit = ui.findMounted(this.name);
      if (hit) {
        this.stop("found");
        try {
          hit.wrapper.scrollIntoView({ block: "nearest" });
        } catch (e) {}
        hit.el.click();
        ui.setStatus("");
        ui.apply();
        return;
      }
      if (Date.now() - this.started > MAX_MS) return this.fail();

      const m = this.metrics();
      const count = ui.folderCount();
      const grew = count !== this.lastCount || m.height !== this.lastHeight;
      this.lastCount = count;
      this.lastHeight = m.height;
      const spinner = hasSpinner(this.scope());
      const atBottom = m.top + m.view >= m.height - 4;

      if (spinner) {
        this.stableBottom = 0;
      } else if (atBottom) {
        this.stableBottom = grew ? 0 : this.stableBottom + 1;
        if (this.stableBottom >= 6) return this.fail();
        (m.sc || window).dispatchEvent(new Event("scroll"));
      } else {
        const next = Math.min(m.top + STEP_PX, Math.max(0, m.height - m.view));
        if (m.sc) m.sc.scrollTop = next;
        else window.scrollTo(window.scrollX, next);
      }
      this.timer = setTimeout(() => this.tick(), spinner || grew ? STEP_MS + 150 : STEP_MS);
    }

    fail() {
      this.stop("missing");
      this.ui.setStatus('Couldn\'t find "' + this.name + '". Try Reload.', false);
      setTimeout(() => {
        if (!this.running) this.ui.setStatus("");
      }, 2500);
    }

    stop(reason) {
      if (!this.running) return;
      this.running = false;
      clearTimeout(this.timer);
      window.removeEventListener("wheel", this.onUser, true);
      window.removeEventListener("touchmove", this.onUser, true);
      window.removeEventListener("keydown", this.onUser, true);
      window.removeEventListener("pointerdown", this.onUser, true);
      if (reason === "user") this.ui.setStatus("");
      this.ui.apply();
    }
  }

  /* ------------------------------------------------------------------ */
  /* 1-click Bookmark to Folder on post action bars                      */
  /* ------------------------------------------------------------------ */

  const BOOKMARK_SEL = [
    'button[data-testid="bookmark"]',
    'button[data-testid="removeBookmark"]',
    '[data-testid="bookmark"]',
    '[data-testid="removeBookmark"]',
    '[data-engagement-action="bookmark"]',
    'button[aria-label="Bookmark"]',
    'button[aria-label="Remove Bookmark"]',
    'button[aria-label*="Bookmark"]',
    '[role="button"][aria-label*="Bookmark"]',
  ].join(",");

  const SHARE_SEL = [
    'button[data-testid="share"]',
    '[data-testid="share"]',
    '[data-engagement-action="share"]',
    'button[aria-label="Share post"]',
    'button[aria-label="Share Post"]',
    'button[aria-label*="Share"]',
    '[role="button"][aria-label*="Share"]',
  ].join(",");

  const ACTION_HINT_SEL = [
    '[data-testid="reply"]',
    '[data-testid="like"]',
    '[data-testid="unlike"]',
    '[data-testid="retweet"]',
    '[data-testid="unretweet"]',
    '[data-testid="share"]',
    '[data-engagement-action]',
    'button[aria-label*="Share"]',
    'button[aria-label*="Reply"]',
    'a[href*="/analytics"]',
  ].join(",");

  // X's BookmarkPlusStroke icon (bookmark outline with a plus), matching the
  // Share menu's "Bookmark to Folder" glyph.
  const ICON_BOOKMARK_PLUS =
    "M17 3V0h2v3h3v2h-3v3h-2V5h-3V3h3zM6.5 4c-.276 0-.5.22-.5.5v14.56l6-4.29 6 4.29V11h2v11.94l-8-5.71-8 5.71V4.5C4 3.12 5.119 2 6.5 2h4.502v2H6.5z";

  let shareIntercept = null;

  function clickableControl(el) {
    if (!el) return null;
    if (el.matches && el.matches('button, [role="button"], a[href]')) return el;
    return (el.closest && el.closest('button, [role="button"], a[href]')) || el;
  }

  function isBookmarkControl(el) {
    if (!el || isOurs(el)) return false;
    const node = clickableControl(el);
    if (!node || isOurs(node)) return false;
    const testid = (node.getAttribute("data-testid") || el.getAttribute("data-testid") || "").toLowerCase();
    if (testid === "bookmark" || testid === "removebookmark") return true;
    const engagement = (node.getAttribute("data-engagement-action") || el.getAttribute("data-engagement-action") || "").toLowerCase();
    if (engagement === "bookmark") return true;
    const aria = core.normalize(node.getAttribute("aria-label") || el.getAttribute("aria-label") || "");
    if (!aria) return false;
    if (aria === "bookmark" || aria === "remove bookmark") return true;
    if (aria.includes("bookmark to folder") || aria.includes("add to folder")) return false;
    return aria.includes("bookmark") && !aria.includes("folder");
  }

  function findBookmarkControls(root) {
    const scope = root || document;
    const out = [];
    const seen = new Set();
    for (const el of scope.querySelectorAll(BOOKMARK_SEL)) {
      const btn = clickableControl(el);
      if (!btn || seen.has(btn) || !isBookmarkControl(btn)) continue;
      if (btn.closest('[role="menu"], [role="dialog"], [data-testid="Dropdown"]')) continue;
      seen.add(btn);
      out.push(btn);
    }
    return out;
  }

  function findShareButton(root) {
    if (!root || !root.querySelector) return null;
    for (const sel of SHARE_SEL.split(",")) {
      const el = root.querySelector(sel.trim());
      if (!el || isOurs(el)) continue;
      const btn = clickableControl(el);
      if (btn && !isOurs(btn)) return btn;
    }
    return null;
  }

  function looksLikeActionBar(el) {
    if (!el || isOurs(el)) return false;
    if (el.querySelector(ACTION_HINT_SEL) || findShareButton(el) || findBookmarkControls(el).length) return true;
    return false;
  }

  function findActionBar(bookmarkBtn) {
    if (!bookmarkBtn) return null;
    let group = bookmarkBtn.closest('[role="group"]');
    while (group) {
      if (looksLikeActionBar(group) && group.contains(bookmarkBtn)) {
        const inner = Array.from(group.querySelectorAll('[role="group"]')).find(
          (g) => g !== group && g.contains(bookmarkBtn) && looksLikeActionBar(g)
        );
        return inner || group;
      }
      const parent = group.parentElement;
      group = parent && parent.closest ? parent.closest('[role="group"]') : null;
    }
    let n = bookmarkBtn.parentElement;
    for (let i = 0; n && i < 6; i++, n = n.parentElement) {
      if (looksLikeActionBar(n) && findShareButton(n)) return n;
    }
    return bookmarkBtn.parentElement;
  }

  function slotWithin(el, container) {
    let n = el;
    while (n && n.parentElement && n.parentElement !== container) n = n.parentElement;
    return n && n.parentElement === container ? n : el;
  }

  function insertionPoint(bookmarkBtn, actionBar) {
    const share = findShareButton(actionBar);
    // Newer x-web keeps Bookmark and Share in a trailing flex cluster.
    let cluster = bookmarkBtn.parentElement;
    while (cluster && cluster !== actionBar) {
      if (share && cluster.contains(share) && cluster.parentElement === actionBar) {
        return { parent: cluster, after: slotWithin(bookmarkBtn, cluster) };
      }
      cluster = cluster.parentElement;
    }
    if (share && bookmarkBtn.parentElement && bookmarkBtn.parentElement.contains(share) && bookmarkBtn.parentElement !== actionBar) {
      return { parent: bookmarkBtn.parentElement, after: bookmarkBtn };
    }
    if (bookmarkBtn.parentElement === actionBar) return { parent: actionBar, after: bookmarkBtn };
    return { parent: actionBar, after: slotWithin(bookmarkBtn, actionBar) };
  }

  function makeFolderButton(bookmarkBtn) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "xbff-folder-btn";
    btn.setAttribute(UI_ATTR, "");
    btn.setAttribute(FOLDER_BTN_ATTR, "");
    btn.setAttribute("data-xbff-version", VERSION);
    btn.setAttribute("aria-label", "Bookmark to Folder");
    btn.title = "Bookmark to Folder";
    const icon = svgIcon(ICON_BOOKMARK_PLUS);
    icon.classList.add("xbff-folder-icon");
    btn.appendChild(icon);
    try {
      const color = getComputedStyle(bookmarkBtn).color;
      if (color) btn.style.color = color;
    } catch (e) {}
    const stop = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    };
    for (const type of ["pointerdown", "mousedown", "mouseup"]) {
      btn.addEventListener(type, stop, true);
    }
    btn.addEventListener(
      "click",
      (e) => {
        stop(e);
        const bar = btn.closest('[role="group"]') || btn.parentElement;
        openBookmarkToFolder(bar, btn);
      },
      true
    );
    return btn;
  }

  function placeFolderButton(btn, bookmarkBtn, actionBar) {
    const spot = insertionPoint(bookmarkBtn, actionBar);
    if (!spot.parent) return;
    if (btn.parentElement === spot.parent && btn.previousElementSibling === spot.after) return;
    if (spot.after && spot.after.parentElement === spot.parent) spot.parent.insertBefore(btn, spot.after.nextSibling);
    else spot.parent.appendChild(btn);
  }

  function injectPostButtons() {
    const liveBars = new Set();
    for (const bookmarkBtn of findBookmarkControls(document)) {
      if (!bookmarkBtn.isConnected) continue;
      const actionBar = findActionBar(bookmarkBtn);
      if (!actionBar) continue;
      liveBars.add(actionBar);
      let btn = actionBar.querySelector("[" + FOLDER_BTN_ATTR + "]");
      if (!btn) btn = makeFolderButton(bookmarkBtn);
      placeFolderButton(btn, bookmarkBtn, actionBar);
    }
    for (const btn of Array.from(document.querySelectorAll("[" + FOLDER_BTN_ATTR + "]"))) {
      const bar = btn.closest('[role="group"]') || btn.parentElement;
      const stillLive = bar && (liveBars.has(bar) || findBookmarkControls(bar).length || (btn.parentElement && findBookmarkControls(btn.parentElement).length));
      if (!btn.isConnected || !stillLive) btn.remove();
    }
  }

  function folderMenuItemText(el) {
    return core.normalize((el && (el.getAttribute("aria-label") || textOf(el))) || "");
  }

  function isFolderMenuItem(el) {
    if (!el || isOurs(el)) return false;
    const t = folderMenuItemText(el);
    return t === "bookmark to folder" || t === "add to folder" || t.includes("bookmark to folder") || t.includes("add to folder");
  }

  function findFolderMenuItem() {
    const sels = [
      '[role="menuitem"]',
      '[data-slot="xds-menu-item"]',
      '[data-testid="Dropdown"] [role="menuitem"]',
      '[role="menu"] [role="menuitem"]',
      '[role="menu"] button',
      '[data-testid="Dropdown"] button',
    ];
    const seen = new Set();
    for (const sel of sels) {
      for (const el of document.querySelectorAll(sel)) {
        if (seen.has(el) || isOurs(el)) continue;
        seen.add(el);
        if (!isFolderMenuItem(el)) continue;
        return el.closest('[role="menuitem"]') || el;
      }
    }
    return null;
  }

  function shareMenuNodes() {
    return Array.from(document.querySelectorAll('[role="menu"], [data-testid="Dropdown"]')).filter((el) => !isOurs(el));
  }

  function closeShareMenu(shareBtn) {
    if (!shareMenuNodes().length) return;
    try {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
    } catch (e) {}
    if (shareMenuNodes().length && shareBtn && shareBtn.isConnected) {
      try { shareBtn.click(); } catch (e) {}
    }
  }

  function endShareIntercept(clickedItem) {
    const state = shareIntercept;
    if (!state) return;
    shareIntercept = null;
    if (state.observer) state.observer.disconnect();
    clearTimeout(state.timer);
    document.body.classList.remove(HIDE_SHARE_MENU_CLASS);
    if (!clickedItem) closeShareMenu(state.shareBtn);
  }

  function tryActivateFolderMenuItem() {
    if (!shareIntercept) return false;
    const item = findFolderMenuItem();
    if (!item) return false;
    try { item.click(); } catch (e) {}
    endShareIntercept(true);
    return true;
  }

  function openBookmarkToFolder(actionBar, folderBtn) {
    if (shareIntercept) return;
    const bar = actionBar || (folderBtn && folderBtn.parentElement);
    const shareBtn = findShareButton(bar) || (bar && bar.parentElement && findShareButton(bar.parentElement));
    if (!shareBtn) return;
    document.body.classList.add(HIDE_SHARE_MENU_CLASS);
    const observer = new MutationObserver(() => {
      tryActivateFolderMenuItem();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    shareIntercept = {
      shareBtn,
      observer,
      timer: setTimeout(() => endShareIntercept(false), SHARE_MENU_TIMEOUT_MS),
    };
    try {
      shareBtn.click();
    } catch (e) {
      endShareIntercept(false);
      return;
    }
    tryActivateFolderMenuItem();
  }

  /* ------------------------------------------------------------------ */
  /* Controller                                                          */
  /* ------------------------------------------------------------------ */

  const uis = new Map(); // container -> FolderListUI
  let scheduled = false;

  function signature(desc) {
    return desc.items.map((it) => it.name).join("\u0001");
  }

  function listStillMounted(ui) {
    const c = ui && ui.container;
    if (!c || !c.isConnected) return false;
    for (const child of Array.from(c.children)) {
      if (!isOurs(child)) return true;
    }
    return false;
  }

  function scan() {
    scheduled = false;
    try { injectPostButtons(); } catch (e) { warn(e); }
    const lists = detectLists();
    const liveContainers = new Set();
    for (const desc of lists) {
      liveContainers.add(desc.container);
      let ui = uis.get(desc.container);
      const sig = signature(desc);
      if (!ui) {
        ui = new FolderListUI(desc);
        uis.set(desc.container, ui);
        ui.lastSignature = sig;
        ui.apply();
        if (desc.kind === "add") setTimeout(() => ui.bar.isConnected && ui.focusInput(), 60);
        if (ui.cacheReady()) ui.autoLoaded = true;
        else setTimeout(() => ui.bar.isConnected && ui.startLoading(false), 500);
      } else if (sig !== ui.lastSignature || !ui.bar.isConnected) {
        ui.lastSignature = sig;
        ui.refresh(desc);
      }
    }
    for (const [container, ui] of Array.from(uis)) {
      if (liveContainers.has(container) && container.isConnected) continue;
      // Filtering hides rows with display:none. Keep the existing toolbar if the
      // list node is still in the dialog, so typing cannot destroy the input.
      if (container.isConnected && ui.root && ui.root.isConnected && listStillMounted(ui)) continue;
      ui.destroy();
      uis.delete(container);
    }
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(scan, 80);
  }

  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (isOurs(r.target)) continue;
      schedule();
      return;
    }
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-pressed", "aria-checked", "hidden", "data-theme", "style"],
  });

  // X is a single-page app: watch URL changes too.
  let lastHref = location.href;
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      schedule();
    }
  }, 500);

  // If X moves focus into a freshly opened Add-to-Folder dialog, take it back
  // to the search box once, so the user can type straight away.
  document.addEventListener(
    "focusin",
    (e) => {
      for (const ui of uis.values()) {
        if (ui.kind !== "add" || ui.focusDone || !ui.bar.isConnected) continue;
        if (isOurs(e.target)) { ui.focusDone = true; continue; }
        if (ui.root.contains(e.target) && !ui.input.value) {
          ui.focusDone = true;
          setTimeout(() => ui.focusInput(), 0);
        }
      }
    },
    true
  );

  schedule();

  // Exposed for tests.
  window.__xbff = {
    scan,
    detectLists,
    uis,
    version: VERSION,
    readCache,
    writeCache,
    injectPostButtons,
    openBookmarkToFolder,
    findShareButton,
    findFolderMenuItem,
  };
})();

