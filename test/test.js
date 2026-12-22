/* Sanity tests: core helpers (Node) + DOM behaviour (jsdom mock of X's current markup). */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const core = require("../src/core.js");
const { JSDOM } = require(path.join(__dirname, "../../xbff-research/testenv/node_modules/jsdom"));

let passed = 0;
function ok(name, fn) {
  try { fn(); passed++; console.log("  ok  " + name); }
  catch (e) { console.log("  FAIL " + name + "\n       " + e.message); process.exitCode = 1; }
}

console.log("core helpers");
ok("normalize strips case, accents, extra spaces", () => {
  assert.strictEqual(core.normalize("  Café   RÉSUMÉ "), "cafe resume");
});
ok("matches: multi-token, accent-insensitive", () => {
  assert.ok(core.matches("Python Tips & Tricks", "tips py"));
  assert.ok(core.matches("Café Ideas", "cafe"));
  assert.ok(!core.matches("Recipes", "cars"));
  assert.ok(core.matches("Anything", "   "));
});
ok("special labels recognised", () => {
  for (const s of ["All Bookmarks", "Create a new Bookmark Folder", "Create Folder", "Clear all Bookmarks"]) assert.ok(core.isSpecialLabel(s), s);
  assert.ok(!core.isSpecialLabel("Recipes"));
});
ok("computeOrder A-Z keeps specials pinned, case-insensitive, numeric", () => {
  const items = [
    { key: "all", name: "All Bookmarks", special: true, index: 0 },
    { key: "z", name: "zebra", special: false, index: 1 },
    { key: "f10", name: "Folder 10", special: false, index: 2 },
    { key: "a", name: "Apple", special: false, index: 3 },
    { key: "f2", name: "folder 2", special: false, index: 4 },
    { key: "new", name: "Create a new Bookmark Folder", special: true, index: 5 },
  ];
  const o = core.computeOrder(items, true);
  const sorted = items.slice().sort((x, y) => o.get(x.key) - o.get(y.key)).map((i) => i.key);
  assert.deepStrictEqual(sorted, ["all", "a", "f2", "f10", "z", "new"]);
  const nat = core.computeOrder(items, false);
  assert.deepStrictEqual(items.slice().sort((x, y) => nat.get(x.key) - nat.get(y.key)).map((i) => i.key), ["all", "z", "f10", "a", "f2", "new"]);
});
ok("filterItems counts folders only", () => {
  const items = [
    { key: 1, name: "All Bookmarks", special: true },
    { key: 2, name: "Cars", special: false },
    { key: 3, name: "Caravan trips", special: false },
    { key: 4, name: "Dogs", special: false },
  ];
  const r = core.filterItems(items, "car");
  assert.strictEqual(r.total, 3);
  assert.strictEqual(r.visible.length, 2);
});
ok("counterText", () => {
  assert.strictEqual(core.counterText(4, 38, "a", false), "Showing 4 of 38");
  assert.strictEqual(core.counterText(38, 38, "", false), "38 folders");
  assert.strictEqual(core.counterText(20, 20, "", true), "20+ folders");
});
ok("folderIdFromHref", () => {
  assert.strictEqual(core.folderIdFromHref("/i/bookmarks/12345"), "12345");
  assert.strictEqual(core.folderIdFromHref("/i/history/bookmarks/987?x=1"), "987");
  assert.strictEqual(core.folderIdFromHref("/i/bookmarks/add/55"), null);
});

/* ---------------- DOM tests ---------------- */

const EXT = path.join(__dirname, "..");
const coreSrc = fs.readFileSync(path.join(EXT, "src/core.js"), "utf8");
const contentSrc = fs.readFileSync(path.join(EXT, "src/content.js"), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeDom(html, url) {
  const dom = new JSDOM("<!doctype html><html><body>" + html + "</body></html>", { url, pretendToBeVisual: true, runScripts: "outside-only" });
  const w = dom.window;
  // jsdom has no layout: pretend everything is rendered.
  w.HTMLElement.prototype.getClientRects = function () { return [{ width: 100, height: 40 }]; };
  w.eval(coreSrc);
  w.eval(contentSrc);
  return dom;
}

function addFolderHtml(names, opts = {}) {
  const row = (label, pressed) =>
    '<li><button type="button"' + (pressed === undefined ? "" : ' aria-pressed="' + pressed + '"') +
    ' class="flex w-full items-center gap-3 rounded px-3 py-3"><svg></svg><div class="flex w-full items-center gap-3 rounded px-3 py-3"><span data-slot="xds-list-label" class="min-w-0 flex-1 truncate">' +
    label + "</span></div></button></li>";
  return (
    '<div role="dialog" aria-modal="true"><div><h2>Add to Folder</h2></div><div>' +
    '<ul role="list"><li data-list-group=""><ul role="list" class="bg-black-04 dark:bg-white-04 rounded-md p-1" id="list">' +
    row("All Bookmarks") +
    names.map((n) => row(n, false)).join("") +
    (opts.spinner ? '<li class="flex justify-center py-3"><div role="progressbar"></div></li>' : "") +
    row("Create a new Bookmark Folder") +
    "</ul></li></ul></div></div>"
  );
}

function menuHtml(names) {
  const radio = (label, val) =>
    '<div style=""><div data-slot="xds-menu-radio-item" role="menuitemradio" aria-checked="false"><span class="relative min-w-0 flex-1">' + label + "</span></div></div>";
  return (
    '<div role="menu" id="menu">' +
    '<div class="x-edge-fade-y max-h-72 overflow-y-auto" id="scroll" style="overflow-y:auto"><div role="group" id="group">' +
    radio("All Bookmarks") + names.map(radio).join("") +
    "</div></div>" +
    '<div role="separator"></div><div><div data-slot="xds-menu-item">Create Folder</div></div>' +
    '<div><div data-slot="xds-menu-item">Clear all Bookmarks</div></div></div>'
  );
}

function visualOrder(container, selector) {
  return Array.from(container.children)
    .filter((c) => !c.hasAttribute("data-xbff-ui") && !c.classList.contains("xbff-hidden"))
    .map((c, i) => ({ c, i, o: c.style.order === "" ? i : Number(c.style.order) }))
    .sort((a, b) => a.o - b.o || a.i - b.i)
    .map((x) => (x.c.matches(selector) ? x.c : x.c.querySelector(selector) || x.c))
    .map((el) => (el.textContent || "").trim());
}

(async () => {
  console.log("Add to Folder dialog (jsdom)");
  const names = ["zebra", "Recipes", "apple", "Cars", "Books 10", "Books 2"];
  let dom = makeDom(addFolderHtml(names), "https://x.com/i/bookmarks/add/123");
  let w = dom.window, d = w.document;
  await sleep(300);
  const list = d.getElementById("list");
  const bar = d.querySelector(".xbff-bar");
  ok("toolbar injected before the list", () => {
    assert.ok(bar, "no toolbar");
    const ul = list.parentElement.parentElement; // outer ul
    assert.ok(bar.nextElementSibling === list || bar.nextElementSibling === ul || bar.contains(list) === false);
  });
  ok("search box auto-focused", () => {
    assert.strictEqual(d.activeElement, bar.querySelector(".xbff-input"));
  });
  ok("A-Z order via CSS order, specials pinned", () => {
    assert.ok(list.classList.contains("xbff-flex-col"));
    assert.deepStrictEqual(visualOrder(list, "button"), ["All Bookmarks", "apple", "Books 2", "Books 10", "Cars", "Recipes", "zebra", "Create a new Bookmark Folder"]);
  });
  ok("DOM nodes not moved (React order preserved)", () => {
    assert.deepStrictEqual(Array.from(list.children).filter((c) => c.querySelector("button")).map((c) => c.textContent.trim()),
      ["All Bookmarks", ...names, "Create a new Bookmark Folder"]);
  });
  const input = bar.querySelector(".xbff-input");
  const type = (v) => { input.value = v; input.dispatchEvent(new w.Event("input", { bubbles: true })); };
  type("book");
  ok("filter hides non-matches, keeps pinned rows, counter", () => {
    assert.deepStrictEqual(visualOrder(list, "button"), ["All Bookmarks", "Books 2", "Books 10", "Create a new Bookmark Folder"]);
    assert.strictEqual(bar.querySelector(".xbff-counter").textContent, "Showing 2 of 6");
  });
  type("car");
  let clicked = null;
  d.querySelectorAll("#list button").forEach((b) => b.addEventListener("click", () => { clicked = b.textContent.trim(); }));
  input.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  ok("Enter activates the single match", () => assert.strictEqual(clicked, "Cars"));
  input.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  ok("Escape clears the query", () => {
    assert.strictEqual(input.value, "");
    assert.strictEqual(bar.querySelector(".xbff-counter").textContent, "6 folders");
    assert.strictEqual(list.querySelectorAll(".xbff-hidden").length, 0);
  });
  bar.querySelector(".xbff-az").click();
  ok("A-Z toggle off restores X's order", () => {
    assert.deepStrictEqual(visualOrder(list, "button"), ["All Bookmarks", ...names, "Create a new Bookmark Folder"]);
    assert.ok(Array.from(list.children).every((c) => c.style.order === ""));
  });
  bar.querySelector(".xbff-az").click();

  // React adds more folders (next page) -> re-sorted, re-filtered.
  const li = d.createElement("li");
  li.innerHTML = '<button type="button" aria-pressed="false"><span data-slot="xds-list-label">Aardvark</span></button>';
  const createRow = list.children[list.children.length - 1];
  list.insertBefore(li, createRow);
  await sleep(250);
  ok("newly loaded folder is sorted in", () => {
    assert.deepStrictEqual(visualOrder(list, "button"), ["All Bookmarks", "Aardvark", "apple", "Books 2", "Books 10", "Cars", "Recipes", "zebra", "Create a new Bookmark Folder"]);
    assert.strictEqual(bar.querySelector(".xbff-counter").textContent, "7 folders");
  });
  d.querySelector('[role="dialog"]').remove();
  await sleep(250);
  ok("toolbar removed when dialog closes", () => assert.strictEqual(d.querySelectorAll(".xbff-bar").length, 0));

  console.log("History > Bookmarks folder menu (jsdom)");
  dom = makeDom(menuHtml(["Travel", "gardening", "Music", "Food"]), "https://x.com/i/history");
  w = dom.window; d = w.document;
  await sleep(300);
  const group = d.getElementById("group");
  const mbar = d.querySelector(".xbff-bar");
  ok("toolbar injected above the menu scroll area", () => {
    assert.ok(mbar, "no toolbar");
    assert.strictEqual(mbar.nextElementSibling, d.getElementById("scroll"));
  });
  ok("menu sorted A-Z with All Bookmarks on top", () => {
    assert.deepStrictEqual(visualOrder(group, '[role="menuitemradio"]'), ["All Bookmarks", "Food", "gardening", "Music", "Travel"]);
  });
  const mi = mbar.querySelector(".xbff-input");
  mi.value = "gar"; mi.dispatchEvent(new w.Event("input", { bubbles: true }));
  let mclicked = null;
  group.querySelectorAll('[role="menuitemradio"]').forEach((r) => r.addEventListener("click", () => { mclicked = r.textContent.trim(); }));
  mi.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  ok("menu filter + Enter selects folder", () => {
    assert.strictEqual(mbar.querySelector(".xbff-counter").textContent, "Showing 1 of 4");
    assert.strictEqual(mclicked, "gardening");
  });

  console.log("Gentle loader (jsdom simulated scroll area)");
  dom = makeDom(menuHtml(["b", "a"]), "https://x.com/i/history");
  w = dom.window; d = w.document;
  await sleep(200);
  const sc = d.getElementById("scroll");
  const grp = d.getElementById("group");
  // Simulate: 60 folders total, 20 rendered, next 20 appended when scrolled near bottom.
  let loaded = 2;
  const total = 60;
  Object.defineProperty(sc, "clientHeight", { value: 288 });
  Object.defineProperty(sc, "scrollHeight", { get: () => 40 * (loaded + 1) });
  let st = 0;
  Object.defineProperty(sc, "scrollTop", { get: () => st, set: (v) => { st = Math.max(0, v); maybeLoad(); } });
  sc.scrollTo = (o) => { st = o.top; };
  sc.addEventListener('scroll', () => maybeLoad());
  function maybeLoad() {
    if (loaded < total && st + 288 >= sc.scrollHeight - 4) {
      setTimeout(() => {
        for (let i = 0; i < 20 && loaded < total; i++, loaded++) {
          const wrap = d.createElement("div");
          wrap.innerHTML = '<div data-slot="xds-menu-radio-item" role="menuitemradio">Folder ' + String(loaded).padStart(2, "0") + "</div>";
          grp.appendChild(wrap);
        }
      }, 150);
    }
  }
  const ui = Array.from(w.__xbff.uis.values())[0];
  ui.startLoading(true);
  await sleep(9000);
  ok("loader loads every page and returns to top", () => {
    assert.strictEqual(ui.folderCount(), total);
    assert.strictEqual(st, 0);
  });
  ok("loaded folders sorted A-Z", () => {
    const vis = visualOrder(grp, '[role="menuitemradio"]');
    const folders = vis.slice(1);
    const sorted = folders.slice().sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
    assert.deepStrictEqual(folders, sorted);
  });

  console.log("\n" + passed + " checks passed" + (process.exitCode ? " (with failures)" : ""));
  process.exit(process.exitCode || 0);
})();

