/*
 * X Bookmark Folder Finder - pure helpers (no DOM access).
 * Shared by the content script (window.XBFFCore) and the Node tests (module.exports).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.XBFFCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Labels X uses for rows that are not user folders. Matched case-insensitively
  // against the row text. English UI strings from X's current web bundle, plus
  // a few legacy ones.
  const SPECIAL_LABELS = new Set([
    "all bookmarks",
    "create a new bookmark folder",
    "create folder",
    "create a folder",
    "new folder",
    "edit",
    "delete",
    "clear all bookmarks",
  ]);

  function normalize(text) {
    return String(text == null ? "" : text)
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  function isSpecialLabel(text) {
    return SPECIAL_LABELS.has(normalize(text));
  }

  // Every whitespace-separated token of the query must appear in the name.
  function matches(name, query) {
    const q = normalize(query);
    if (!q) return true;
    const n = normalize(name);
    return q.split(" ").every((tok) => n.includes(tok));
  }

  const collator =
    typeof Intl !== "undefined" && Intl.Collator
      ? new Intl.Collator(undefined, { sensitivity: "base", numeric: true })
      : null;

  function compareNames(a, b) {
    if (collator) return collator.compare(String(a), String(b));
    return String(a).localeCompare(String(b), undefined, { sensitivity: "base", numeric: true });
  }

  /*
   * items: [{ key, name, special, index }] in DOM order.
   * Returns a Map key -> order number. Special rows keep their natural place:
   * special rows that come before the first folder stay on top, the rest go
   * to the bottom. Folders get A-Z order numbers in between.
   */
  function computeOrder(items, azEnabled) {
    const out = new Map();
    if (!azEnabled) {
      items.forEach((it, i) => out.set(it.key, i));
      return out;
    }
    const firstFolder = items.findIndex((it) => !it.special);
    const top = [];
    const folders = [];
    const bottom = [];
    items.forEach((it, i) => {
      if (!it.special) folders.push(it);
      else if (firstFolder === -1 || i < firstFolder) top.push(it);
      else bottom.push(it);
    });
    folders.sort((a, b) => compareNames(a.name, b.name) || a.index - b.index);
    let n = 0;
    for (const it of top) out.set(it.key, n++);
    for (const it of folders) out.set(it.key, n++);
    for (const it of bottom) out.set(it.key, n++);
    return out;
  }

  function filterItems(items, query) {
    const folders = items.filter((it) => !it.special);
    const visible = folders.filter((it) => matches(it.name, query));
    return { total: folders.length, visible };
  }

  function counterText(visible, total, query, stillLoading) {
    const plus = stillLoading ? "+" : "";
    if (normalize(query)) return "Showing " + visible + " of " + total + plus;
    return total + plus + (total === 1 && !stillLoading ? " folder" : " folders");
  }

  // Folder id from legacy links such as /i/bookmarks/123 or /i/history/bookmarks/123
  function folderIdFromHref(href) {
    if (!href) return null;
    const m = String(href).match(/\/i\/(?:history\/)?bookmarks\/(\d+)(?:[/?#]|$)/);
    return m ? m[1] : null;
  }

  const CACHE_STORAGE_KEY = "xbff.folders.v1";

  function emptyCache() {
    return { updatedAt: 0, complete: false, folders: [] };
  }

  function folderRecord(entry) {
    const name = String(entry && entry.name != null ? entry.name : entry || "").trim();
    if (!name || isSpecialLabel(name)) return null;
    const rec = { name };
    if (entry && entry.href) rec.href = String(entry.href);
    if (entry && entry.color) rec.color = String(entry.color);
    return rec;
  }

  function serializeFolder(f) {
    const rec = { name: f.name };
    if (f.href) rec.href = f.href;
    if (f.color) rec.color = f.color;
    return rec;
  }

  function parseCache(raw) {
    try {
      const data = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!data || !Array.isArray(data.folders)) return emptyCache();
      const folders = [];
      const seen = new Set();
      for (const f of data.folders) {
        const rec = folderRecord(f);
        if (!rec) continue;
        const key = normalize(rec.name);
        if (seen.has(key)) continue;
        seen.add(key);
        folders.push(rec);
      }
      return {
        updatedAt: Number(data.updatedAt) || 0,
        complete: !!data.complete && folders.length > 0,
        folders,
      };
    } catch (e) {
      return emptyCache();
    }
  }

  function serializeCache(cache) {
    const c = parseCache(cache);
    return JSON.stringify({ updatedAt: c.updatedAt || 0, complete: !!c.complete, folders: c.folders });
  }

  function cacheIsReady(cache) {
    const c = parseCache(cache);
    return c.complete && c.folders.length > 0;
  }

  function seenRecords(seen) {
    const out = [];
    const keys = new Set();
    for (const s of seen || []) {
      const rec = folderRecord(s);
      if (!rec) continue;
      const key = normalize(rec.name);
      if (keys.has(key)) continue;
      keys.add(key);
      out.push(rec);
    }
    return out;
  }

  // Add newly seen folders. Existing names stay; href is filled in when found.
  function mergeFolders(cache, seen, now) {
    const c = parseCache(cache);
    const byKey = new Map(c.folders.map((f) => [normalize(f.name), { name: f.name, href: f.href, color: f.color }]));
    let changed = false;
    for (const rec of seenRecords(seen)) {
      const key = normalize(rec.name);
      const prev = byKey.get(key);
      if (!prev) {
        byKey.set(key, rec);
        changed = true;
      } else {
        if (rec.href && prev.href !== rec.href) {
          prev.href = rec.href;
          changed = true;
        }
        if (rec.color && prev.color !== rec.color) {
          prev.color = rec.color;
          changed = true;
        }
      }
    }
    return {
      changed,
      cache: {
        updatedAt: changed ? now || Date.now() : c.updatedAt,
        complete: c.complete,
        folders: Array.from(byKey.values()).map(serializeFolder),
      },
    };
  }

  // Replace the cache with a full scan (Reload / first complete load).
  function replaceFolders(seen, now) {
    return { updatedAt: now || Date.now(), complete: true, folders: seenRecords(seen) };
  }

  function cachedMissing(cache, mountedNames) {
    const mounted = new Set((mountedNames || []).map((n) => normalize(n)));
    return parseCache(cache).folders.filter((f) => !mounted.has(normalize(f.name)));
  }

  function counterTextCached(visible, total, query, stillLoading, cached) {
    const base = counterText(visible, total, query, stillLoading);
    return cached && !stillLoading ? base + " · cached" : base;
  }

  return {
    SPECIAL_LABELS,
    CACHE_STORAGE_KEY,
    normalize,
    isSpecialLabel,
    matches,
    compareNames,
    computeOrder,
    filterItems,
    counterText,
    counterTextCached,
    folderIdFromHref,
    emptyCache,
    parseCache,
    serializeCache,
    cacheIsReady,
    mergeFolders,
    replaceFolders,
    cachedMissing,
  };
});
