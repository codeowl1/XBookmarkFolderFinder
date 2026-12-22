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

  return {
    SPECIAL_LABELS,
    normalize,
    isSpecialLabel,
    matches,
    compareNames,
    computeOrder,
    filterItems,
    counterText,
    folderIdFromHref,
  };
});
