/* Sanity tests: core helpers (Node) + DOM behaviour (jsdom mock of X's current markup). */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const core = require("../src/core.js");
function loadJsdom() {
  const tries = [
    path.join(__dirname, "../../xbff-research/testenv/node_modules/jsdom"),
    "jsdom",
  ];
  for (const id of tries) {
    try { return require(id); } catch (e) {}
  }
  throw new Error("jsdom is required to run DOM tests");
}
const { JSDOM } = loadJsdom();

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
ok("cache parse/merge/replace/missing", () => {
  const parsed = core.parseCache(JSON.stringify({
    updatedAt: 10,
    complete: true,
    folders: [{ name: "Cars", href: "/i/bookmarks/1" }, { name: "All Bookmarks" }, { name: "cars" }, { name: "Recipes" }],
  }));
  assert.strictEqual(parsed.complete, true);
  assert.deepStrictEqual(parsed.folders.map((f) => f.name), ["Cars", "Recipes"]);
  assert.ok(core.cacheIsReady(parsed));
  const merged = core.mergeFolders(parsed, [{ name: "Recipes" }, { name: "Travel", href: "/i/bookmarks/2", color: "rgb(249, 24, 128)" }]);
  assert.ok(merged.changed);
  assert.deepStrictEqual(merged.cache.folders.map((f) => f.name), ["Cars", "Recipes", "Travel"]);
  assert.strictEqual(merged.cache.folders.find((f) => f.name === "Travel").color, "rgb(249, 24, 128)");
  const replaced = core.replaceFolders([{ name: "Travel" }, { name: "Cars" }]);
  assert.deepStrictEqual(replaced.folders.map((f) => f.name), ["Travel", "Cars"]);
  assert.ok(replaced.complete);
  assert.deepStrictEqual(core.cachedMissing(replaced, ["Cars"]).map((f) => f.name), ["Travel"]);
  assert.strictEqual(core.counterTextCached(7, 7, "", false, true), "7 folders · cached");
  assert.strictEqual(core.counterTextCached(2, 7, "a", false, true), "Showing 2 of 7 · cached");
});

/* ---------------- DOM tests ---------------- */

const EXT = path.join(__dirname, "..");
const coreSrc = fs.readFileSync(path.join(EXT, "src/core.js"), "utf8");
const contentSrc = fs.readFileSync(path.join(EXT, "src/content.js"), "utf8");
const cssSrc = fs.readFileSync(path.join(EXT, "src/styles.css"), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeDom(html, url, opts = {}) {
  const dom = new JSDOM("<!doctype html><html><body>" + html + "</body></html>", { url, pretendToBeVisual: true, runScripts: "outside-only" });
  const w = dom.window;
  // jsdom has no layout: pretend everything is rendered.
  w.HTMLElement.prototype.getClientRects = function () { return [{ width: 100, height: 40 }]; };
  if (opts.cache) w.localStorage.setItem(core.CACHE_STORAGE_KEY, core.serializeCache(opts.cache));
  const style = w.document.createElement("style");
  style.textContent = cssSrc;
  w.document.head.appendChild(style);
  w.eval(coreSrc);
  w.eval(contentSrc);
  return dom;
}

function cacheOf(win) {
  return core.parseCache(win.localStorage.getItem(core.CACHE_STORAGE_KEY));
}

function visibleListNames(container) {
  return Array.from(container.children)
    .filter((c) => !c.classList.contains("xbff-hidden"))
    .filter((c) => c.hasAttribute("data-xbff-cached") || !c.hasAttribute("data-xbff-ui"))
    .map((c, i) => ({ c, i, o: c.style.order === "" ? i : Number(c.style.order) }))
    .sort((a, b) => a.o - b.o || a.i - b.i)
    .map((x) => (x.c.getAttribute("data-xbff-cached") || x.c.textContent || "").trim());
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


/* ---------------- v1.0.1: React-Native-Web layouts ---------------- */

function rnwRow(label, opts = {}) {
  const role = opts.role || "button";
  return (
    '<div role="' + role + '" tabindex="0" style="cursor:pointer"><div style="display:flex;flex-direction:row;padding:12px 16px">' +
    '<div style="width:40px"><svg></svg></div><div style="flex:1"><div dir="ltr" style="color:rgb(15,20,25)">' + label + "</div></div>" +
    (label === "All Bookmarks" ? '<div><svg></svg></div>' : "") +
    "</div></div>"
  );
}

function rnwModalHtml(names, opts = {}) {
  const rows = ["All Bookmarks", ...names];
  let list;
  if (opts.virtual) {
    const h = 52;
    list =
      '<div style="position:relative;height:' + (rows.length + 1) * h + 'px" id="virt">' +
      rows.map((n, i) => '<div data-testid="cellInnerDiv" style="position:absolute;width:100%;transform:translateY(' + i * h + 'px)">' + rnwRow(n, { role: "checkbox" }) + "</div>").join("") +
      "</div>";
  } else {
    list = '<div id="rnwlist" style="display:flex;flex-direction:column">' + rows.map((n) => rnwRow(n)).join("") + "</div>";
  }
  return (
    '<div id="layers"><div role="dialog" aria-modal="true" data-testid="sheetDialog" style="display:flex;flex-direction:column">' +
    '<div><div role="button" aria-label="Close">×</div><div role="heading"><span>Add to Folder</span></div></div>' +
    '<div><div role="button" tabindex="0" id="create"><span>Create a new Bookmark Folder</span></div></div>' +
    '<div id="scroll" style="overflow-y:auto;max-height:400px">' + list + "</div>" +
    "</div></div>"
  );
}

function rnwVisual(container, virt) {
  const kids = Array.from(container.children).filter((c) => !c.hasAttribute("data-xbff-ui"));
  return kids
    .filter((c) => !c.classList.contains("xbff-hidden"))
    .map((c, i) => ({ c, i, o: c.style.order === "" ? i : Number(c.style.order) }))
    .sort((a, b) => a.o - b.o || a.i - b.i)
    .map((x) => x.c.textContent.trim());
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
    assert.ok(list.classList.contains("xbff-filtering"));
    // "book" matches Books * and also the special labels that contain "Bookmark".
    assert.deepStrictEqual(visualOrder(list, "button"), ["All Bookmarks", "Books 2", "Books 10", "Create a new Bookmark Folder"]);
    assert.strictEqual(bar.querySelector(".xbff-counter").textContent, "Showing 2 of 6");
  });
  type("car");
  ok("filter hides special rows that do not match the query", () => {
    assert.deepStrictEqual(visualOrder(list, "button"), ["Cars"]);
    assert.strictEqual(w.getComputedStyle(list.children[0]).display, "none");
  });
  type("book");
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
    assert.ok(!list.classList.contains("xbff-filtering"));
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
    assert.ok(mbar.nextElementSibling === d.getElementById("scroll") || (mbar.nextElementSibling && mbar.nextElementSibling.classList.contains("xbff-scan") && mbar.nextElementSibling.nextElementSibling === d.getElementById("scroll")));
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


  await (async () => {
  const rnwNames = ["Wisdom", "To Read", "Health", "Funny", "Recipes", "Nick Shirly", "Skills / Interesting..."];
  const azExpected = ["All Bookmarks", "Funny", "Health", "Nick Shirly", "Recipes", "Skills / Interesting...", "To Read", "Wisdom"];

  console.log("RNW div-based Add to Folder modal (jsdom)");
  rdom = makeDom(rnwModalHtml(rnwNames), "https://x.com/i/bookmarks");
  w = rdom.window; d = w.document;
  await sleep(350);
  rbar = d.querySelector(".xbff-bar");
  const scroll = d.getElementById("scroll");
  ok("RNW: toolbar injected inside the dialog, above the scroll area holding the list", () => {
    assert.ok(rbar, "no toolbar");
    assert.ok(d.querySelector('[role="dialog"]').contains(rbar));
    assert.ok(rbar.nextElementSibling === scroll || (rbar.nextElementSibling && rbar.nextElementSibling.classList.contains("xbff-scan") && rbar.nextElementSibling.nextElementSibling === scroll));
    const create = d.getElementById("create");
    assert.ok(create.compareDocumentPosition(rbar) & w.Node.DOCUMENT_POSITION_FOLLOWING, "rbar should be below Create");
  });
  ok("RNW: search box auto-focused", () => assert.strictEqual(d.activeElement, rbar.querySelector(".xbff-input")));
  const rlist = d.getElementById("rnwlist");
  ok("RNW: folders sorted A-Z with All Bookmarks pinned", () => {
    assert.deepStrictEqual(rnwVisual(rlist), azExpected);
  });
  ok("RNW: DOM nodes not moved", () => {
    assert.deepStrictEqual(Array.from(rlist.children).map((c) => c.textContent.trim()), ["All Bookmarks", ...rnwNames]);
  });
  rinput = rbar.querySelector(".xbff-input");
  rinput.value = "s"; rinput.dispatchEvent(new w.Event("input", { bubbles: true }));
  ok("RNW: filter + counter", () => {
    // "s" also matches the special "All Bookmarks" label.
    assert.deepStrictEqual(rnwVisual(rlist), ["All Bookmarks", "Nick Shirly", "Recipes", "Skills / Interesting...", "Wisdom"]);
    assert.strictEqual(rbar.querySelector(".xbff-counter").textContent, "Showing 4 of 7");
  });
  rinput.value = "wisd"; rinput.dispatchEvent(new w.Event("input", { bubbles: true }));
  rclicked = null;
  rlist.querySelectorAll('[role="button"]').forEach((b) => b.addEventListener("click", () => { rclicked = b.textContent.trim(); }));
  rinput.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  ok("RNW: Enter clicks the single matching div row", () => assert.strictEqual(rclicked, "Wisdom"));

  console.log("RNW cellInnerDiv (absolute + translateY) Add to Folder modal (jsdom)");
  rdom = makeDom(rnwModalHtml(rnwNames, { virtual: true }), "https://x.com/i/bookmarks");
  w = rdom.window; d = w.document;
  await sleep(350);
  rbar = d.querySelector(".xbff-bar");
  const virt = d.getElementById("virt");
  ok("virtual: toolbar injected", () => assert.ok(rbar));
  ok("virtual: flow override applied, rows static, A-Z via CSS order", () => {
    assert.ok(virt.classList.contains("xbff-flow-override"));
    assert.ok(Array.from(virt.children).every((c) => c.classList.contains("xbff-flow-item")));
    assert.strictEqual(rbar.querySelector(".xbff-az").disabled, false);
    assert.deepStrictEqual(rnwVisual(virt), azExpected);
  });
  rinput = rbar.querySelector(".xbff-input");
  rinput.value = "heal"; rinput.dispatchEvent(new w.Event("input", { bubbles: true }));
  ok("virtual: filtering hides rows (display:none, in-flow so no gaps)", () => {
    assert.deepStrictEqual(rnwVisual(virt), ["Health"]);
    assert.strictEqual(virt.querySelectorAll(".xbff-hidden").length, 7);
  });
  rinput.value = ""; rinput.dispatchEvent(new w.Event("input", { bubbles: true }));
  rbar.querySelector(".xbff-az").click();
  ok("virtual: A-Z off and no filter removes flow override (native layout)", () => {
    assert.ok(!virt.classList.contains("xbff-flow-override"));
    assert.ok(Array.from(virt.children).every((c) => !c.classList.contains("xbff-flow-item") && c.style.order === ""));
  });
  rbar.querySelector(".xbff-az").click();
  const ui = Array.from(w.__xbff.uis.values())[0];
  ui.loader = { running: true };
  ui.apply();
  ok("virtual: flow override suspended while the gentle loader runs", () => {
    assert.ok(!virt.classList.contains("xbff-flow-override"));
    assert.strictEqual(virt.querySelectorAll(".xbff-flow-item").length, 0);
  });
  ui.loader = { running: false };
  ui.apply();
  ok("virtual: flow override re-applied after loading", () => {
    assert.ok(virt.classList.contains("xbff-flow-override"));
    assert.deepStrictEqual(rnwVisual(virt), azExpected);
  });
  d.querySelector('[role="dialog"]').remove();
  await sleep(250);
  ok("virtual: toolbar removed when dialog closes", () => assert.strictEqual(d.querySelectorAll(".xbff-bar").length, 0));

  console.log("RNW Add to Folder modal with a text checkmark inside the All Bookmarks row (jsdom)");
  rdom = makeDom(rnwModalHtml(rnwNames).replace('<div><svg></svg></div>', '<div><div dir="ltr">&#10003;</div></div>'), "https://x.com/i/bookmarks");
  w = rdom.window; d = w.document;
  await sleep(350);
  ok("RNW checkmark row: list (not the inside of the row) detected, all folders sorted", () => {
    assert.ok(d.querySelector(".xbff-bar"), "no toolbar");
    assert.deepStrictEqual(rnwVisual(d.getElementById("rnwlist")), azExpected.map((n) => (n === "All Bookmarks" ? "All Bookmarks✓" : n)));
  });

  console.log("RNW Add to Folder modal, All Bookmarks scrolled out of the virtualized list (jsdom)");
  {
    const rest = rnwNames;
    const h = 52;
    const virtHtml =
      '<div id="layers"><div role="dialog" aria-modal="true" data-testid="sheetDialog"><div><div role="heading"><span>Add to Folder</span></div></div>' +
      '<div id="scroll" style="overflow-y:auto"><div id="virt" style="position:relative;height:600px">' +
      rest.map((n, i) => '<div data-testid="cellInnerDiv" style="position:absolute;width:100%;transform:translateY(' + (i + 3) * h + 'px)">' + rnwRow(n, { role: "checkbox" }) + "</div>").join("") +
      "</div></div></div></div>";
    rdom = makeDom(virtHtml, "https://x.com/i/bookmarks");
    w = rdom.window; d = w.document;
    await sleep(350);
    ok("RNW fallback: folder rows found without All Bookmarks and sorted A-Z", () => {
      assert.ok(d.querySelector(".xbff-bar"), "no toolbar");
      assert.deepStrictEqual(rnwVisual(d.getElementById("virt")), azExpected.slice(1));
    });
  }

  console.log("RNW Bookmarks page folder rlist with div rows (jsdom)");
  rdom = makeDom(
    '<main><div id="side"><div><span>All Bookmarks</span></div>' + rnwNames.map((n) => '<div role="link" tabindex="0"><div dir="auto">' + n + "</div></div>").join("") + "</div></main>",
    "https://x.com/i/bookmarks"
  );
  w = rdom.window; d = w.document;
  await sleep(350);
  ok("RNW bookmarks page: div rows detected and sorted", () => {
    assert.ok(d.querySelector(".xbff-bar"), "no toolbar");
    assert.deepStrictEqual(rnwVisual(d.getElementById("side")), azExpected);
  });

  })();

  console.log("v1.1.0 folder cache, skip auto-scroll, Reload (jsdom)");
  const cachedNames = ["zebra", "Recipes", "apple", "Cars", "Books 10", "Books 2", "Hidden Gem"];
  const seed = { updatedAt: Date.now(), complete: true, folders: cachedNames.map((name) => ({ name })) };
  dom = makeDom(addFolderHtml(["zebra", "Recipes", "apple"]), "https://x.com/i/bookmarks/add/321", { cache: seed });
  w = dom.window; d = w.document;
  await sleep(350);
  const clist = d.getElementById("list");
  const cbar = d.querySelector(".xbff-bar");
  const cui = Array.from(w.__xbff.uis.values())[0];
  ok("cached open shows Reload and cached counter", () => {
    assert.ok(cbar.querySelector(".xbff-reload"), "no Reload button");
    assert.strictEqual(cbar.querySelector(".xbff-load"), null);
    assert.strictEqual(cbar.querySelector(".xbff-counter").textContent, "7 folders · cached");
  });
  ok("cached folders render with mounted rows, A-Z, no duplicates", () => {
    assert.deepStrictEqual(visibleListNames(clist), [
      "All Bookmarks", "apple", "Books 2", "Books 10", "Cars", "Hidden Gem", "Recipes", "zebra", "Create a new Bookmark Folder",
    ]);
    const labels = visibleListNames(clist);
    assert.strictEqual(labels.filter((n) => n === "apple").length, 1);
    assert.strictEqual(clist.querySelectorAll("[data-xbff-cached]").length, 4);
    const cachedRow = clist.querySelector('[data-xbff-cached="Cars"]');
    assert.ok(cachedRow.querySelector(".xbff-cached-icon"), "cached row missing badge");
    assert.ok(cachedRow.querySelector(".xbff-cached-icon svg"), "cached badge missing bookmark icon");
    assert.strictEqual(cachedRow.querySelector(".xbff-cached-name").textContent, "Cars");
  });
  const cinput = cbar.querySelector(".xbff-input");
  cinput.value = "book"; cinput.dispatchEvent(new w.Event("input", { bubbles: true }));
  ok("filter works across mounted and cached-only folders", () => {
    assert.deepStrictEqual(visibleListNames(clist), ["All Bookmarks", "Books 2", "Books 10", "Create a new Bookmark Folder"]);
    assert.strictEqual(cbar.querySelector(".xbff-counter").textContent, "Showing 2 of 7 · cached");
  });
  cinput.value = ""; cinput.dispatchEvent(new w.Event("input", { bubbles: true }));
  await sleep(700);
  ok("cached open skips automatic slow-scroll", () => {
    assert.ok(!cui.loader || !cui.loader.running);
    assert.strictEqual(cui.autoLoaded, true);
  });

  const extra = d.createElement("li");
  extra.innerHTML = '<button type="button" aria-pressed="false"><span data-slot="xds-list-label">Fresh Folder</span></button>';
  clist.insertBefore(extra, clist.children[clist.children.length - 1]);
  await sleep(250);
  ok("newly seen folder is added to the cache", () => {
    assert.ok(cacheOf(w).folders.some((f) => f.name === "Fresh Folder"));
    assert.ok(visibleListNames(clist).includes("Fresh Folder"));
  });

  // Real row for a cached folder mounts -> placeholder disappears.
  const gem = d.createElement("li");
  gem.innerHTML = '<button type="button" aria-pressed="false"><span data-slot="xds-list-label">Hidden Gem</span></button>';
  clist.insertBefore(gem, clist.children[clist.children.length - 1]);
  await sleep(250);
  ok("mounted real row replaces the cached placeholder", () => {
    assert.strictEqual(clist.querySelectorAll('[data-xbff-cached="Hidden Gem"]').length, 0);
    assert.strictEqual(visibleListNames(clist).filter((n) => n === "Hidden Gem").length, 1);
  });

  console.log("v1.1.0 click cached-only folder scrolls to find and clicks the real row");
  const findSeed = { updatedAt: Date.now(), complete: true, folders: ["Alpha", "Target Folder", "Zulu"].map((name) => ({ name })) };
  const findDialog =
    '<div role="dialog" aria-modal="true"><div><h2>Add to Folder</h2></div>' +
    '<div id="scroll" style="overflow-y:auto;max-height:200px">' +
    '<ul role="list"><li data-list-group=""><ul role="list" id="list">' +
    '<li><button type="button"><span data-slot="xds-list-label">All Bookmarks</span></button></li>' +
    '<li><button type="button" aria-pressed="false"><span data-slot="xds-list-label">Alpha</span></button></li>' +
    '<li><button type="button"><span data-slot="xds-list-label">Create a new Bookmark Folder</span></button></li>' +
    "</ul></li></ul></div></div>";
  dom = makeDom(findDialog, "https://x.com/i/bookmarks/add/999", { cache: findSeed });
  w = dom.window; d = w.document;
  await sleep(350);
  const flist = d.getElementById("list");
  const fscroll = d.getElementById("scroll");
  let revealed = false;
  Object.defineProperty(fscroll, "clientHeight", { value: 200 });
  Object.defineProperty(fscroll, "scrollHeight", { get: () => (revealed ? 240 : 400) });
  let fst = 0;
  Object.defineProperty(fscroll, "scrollTop", {
    get: () => fst,
    set: (v) => {
      fst = Math.max(0, v);
      if (!revealed && fst > 0) {
        revealed = true;
        const li = d.createElement("li");
        li.innerHTML = '<button type="button" aria-pressed="false"><span data-slot="xds-list-label">Target Folder</span></button>';
        flist.insertBefore(li, flist.children[flist.children.length - 1]);
      }
    },
  });
  fscroll.scrollTo = (o) => { fst = o.top; };
  let foundClick = null;
  flist.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) foundClick = b.textContent.trim();
  }, true);
  const placeholder = flist.querySelector('[data-xbff-cached="Target Folder"]');
  ok("cached-only Target Folder is shown before it is mounted", () => {
    assert.ok(placeholder, "no cached placeholder");
    assert.ok(!Array.from(flist.querySelectorAll("button")).some((b) => b.textContent.trim() === "Target Folder"));
  });
  (placeholder.matches("[role='button']") ? placeholder : placeholder.querySelector("[role='button']") || placeholder).click();
  const waitFind = Date.now();
  while (Date.now() - waitFind < 4000 && foundClick !== "Target Folder") await sleep(50);
  await sleep(200);
  ok("clicking a cached-only folder finds and clicks the mounted row", () => {
    assert.strictEqual(foundClick, "Target Folder");
    assert.strictEqual(flist.querySelectorAll('[data-xbff-cached="Target Folder"]').length, 0);
  });

  console.log("v1.1.0 Reload replaces stale cached folders");
  const stale = { updatedAt: Date.now(), complete: true, folders: ["Keep Me", "Deleted Folder", "Renamed Old"].map((name) => ({ name })) };
  dom = makeDom(addFolderHtml(["Keep Me", "Brand New"]), "https://x.com/i/bookmarks/add/654", { cache: stale });
  w = dom.window; d = w.document;
  await sleep(350);
  const reloadList = d.getElementById("list");
  const reloadBar = d.querySelector(".xbff-bar");
  ok("stale cache still shows deleted/renamed names until Reload", () => {
    assert.ok(visibleListNames(reloadList).includes("Deleted Folder"));
    assert.ok(visibleListNames(reloadList).includes("Brand New"));
  });
  reloadBar.querySelector(".xbff-reload").click();
  await sleep(5000);
  ok("Reload replaces the cache and drops deleted/renamed folders", () => {
    const namesNow = cacheOf(w).folders.map((f) => f.name).sort();
    assert.deepStrictEqual(namesNow, ["Brand New", "Keep Me"]);
    assert.ok(!visibleListNames(reloadList).includes("Deleted Folder"));
    assert.ok(!visibleListNames(reloadList).includes("Renamed Old"));
    assert.ok(cacheOf(w).complete);
  });

  console.log("v1.1.0 first complete load writes the cache");
  dom = makeDom(addFolderHtml(["Solo", "Pair"]), "https://x.com/i/bookmarks/add/111");
  w = dom.window; d = w.document;
  await sleep(300);
  const fui = Array.from(w.__xbff.uis.values())[0];
  fui.startLoading(true);
  await sleep(5000);
  ok("first complete load persists folders in localStorage", () => {
    const c = cacheOf(w);
    assert.ok(c.complete);
    assert.deepStrictEqual(c.folders.map((f) => f.name).sort(), ["Pair", "Solo"]);
  });

  console.log("v1.1.1 cached badge colour and native row chrome");
  const colorHtml =
    '<div role="dialog" aria-modal="true"><div role="heading">Add to Folder</div>' +
    '<ul role="list" id="list">' +
    '<li><button type="button"><span data-slot="xds-list-label">All Bookmarks</span></button></li>' +
    '<li><button type="button" aria-pressed="false"><div class="badge" style="width:40px;height:40px;border-radius:50%;background-color:rgb(249, 24, 128)"></div><span data-slot="xds-list-label">Hacks</span></button></li>' +
    '<li><button type="button"><span data-slot="xds-list-label">Create a new Bookmark Folder</span></button></li>' +
    "</ul></div>";
  const colorSeed = {
    updatedAt: Date.now(),
    complete: true,
    folders: [
      { name: "Hacks" },
      { name: "Grok", color: "rgb(120, 86, 255)" },
    ],
  };
  dom = makeDom(colorHtml, "https://x.com/i/bookmarks/add/222", { cache: colorSeed });
  w = dom.window; d = w.document;
  await sleep(350);
  ok("cached-only row uses the stored badge colour and native name styling hooks", () => {
    const grok = d.querySelector('[data-xbff-cached="Grok"]');
    assert.ok(grok, "no Grok placeholder");
    assert.strictEqual(grok.querySelector(".xbff-cached-icon").style.background, "rgb(120, 86, 255)");
    assert.ok(grok.querySelector(".xbff-cached-name"));
    assert.strictEqual(d.querySelector(".xbff-bar .xbff-load"), null);
  });
  const colorUi = Array.from(w.__xbff.uis.values())[0];
  colorUi.rememberMounted();
  ok("live row badge colour is written into the cache", () => {
    const hacks = cacheOf(w).folders.find((f) => f.name === "Hacks");
    assert.ok(hacks);
    assert.strictEqual(hacks.color, "rgb(249, 24, 128)");
  });

  console.log("v1.1.2 opt-in filtering and scan animation");
  dom = makeDom(addFolderHtml(["zebra", "Recipes", "apple", "Cars"]), "https://x.com/i/bookmarks/add/333", {
    cache: { updatedAt: Date.now(), complete: true, folders: ["zebra", "Recipes", "apple", "Cars"].map((name) => ({ name })) },
  });
  w = dom.window; d = w.document;
  await sleep(350);
  const flist2 = d.getElementById("list");
  const fbar2 = d.querySelector(".xbff-bar");
  const finput2 = fbar2.querySelector(".xbff-input");
  finput2.value = "car"; finput2.dispatchEvent(new w.Event("input", { bubbles: true }));
  const flash = d.createElement("li");
  flash.innerHTML = '<button type="button" aria-pressed="false"><span data-slot="xds-list-label">Flash Row</span></button>';
  flist2.appendChild(flash);
  ok("newly appended unmatched row stays hidden before any observer tick", () => {
    assert.ok(flist2.classList.contains("xbff-filtering"));
    assert.ok(!flash.classList.contains("xbff-match"));
    assert.strictEqual(w.getComputedStyle(flash).display, "none");
    assert.strictEqual(w.getComputedStyle(flist2.querySelector("li")).display, "none");
  });
  await sleep(250);
  ok("after the observer tick the unmatched row is still hidden and Cars stays matched", () => {
    assert.ok(flash.classList.contains("xbff-hidden") || !flash.classList.contains("xbff-match"));
    assert.strictEqual(w.getComputedStyle(flash).display, "none");
    const cars = Array.from(flist2.children).find((c) => (c.textContent || "").trim() === "Cars");
    assert.ok(cars.classList.contains("xbff-match"));
    assert.notStrictEqual(w.getComputedStyle(cars).display, "none");
  });

  console.log("v1.1.2 loading animation during scan and find");
  dom = makeDom(addFolderHtml(["Solo", "Pair"]), "https://x.com/i/bookmarks/add/444");
  w = dom.window; d = w.document;
  await sleep(300);
  const scanUi = Array.from(w.__xbff.uis.values())[0];
  scanUi.startLoading(true);
  ok("scan animation appears while loading and native rows are suppressed", () => {
    const scan = d.querySelector(".xbff-scan");
    assert.ok(scan && !scan.hidden, "scan animation missing");
    assert.ok(/Loading folders/.test(scan.textContent));
    assert.ok(d.getElementById("list").classList.contains("xbff-scanning"));
    const row = d.querySelector("#list > li");
    assert.strictEqual(w.getComputedStyle(row).opacity, "0");
  });
  await sleep(5000);
  ok("scan animation hides when loading finishes", () => {
    const scan = d.querySelector(".xbff-scan");
    assert.ok(!scan || scan.hidden);
    assert.ok(!d.getElementById("list").classList.contains("xbff-scanning"));
  });

  const findSeed2 = { updatedAt: Date.now(), complete: true, folders: ["Alpha", "Target Folder"].map((name) => ({ name })) };
  const findDialog2 =
    '<div role="dialog" aria-modal="true"><div><h2>Add to Folder</h2></div>' +
    '<div id="scroll" style="overflow-y:auto;max-height:200px">' +
    '<ul role="list"><li data-list-group=""><ul role="list" id="list">' +
    '<li><button type="button"><span data-slot="xds-list-label">All Bookmarks</span></button></li>' +
    '<li><button type="button" aria-pressed="false"><span data-slot="xds-list-label">Alpha</span></button></li>' +
    '<li><button type="button"><span data-slot="xds-list-label">Create a new Bookmark Folder</span></button></li>' +
    "</ul></li></ul></div></div>";
  dom = makeDom(findDialog2, "https://x.com/i/bookmarks/add/555", { cache: findSeed2 });
  w = dom.window; d = w.document;
  await sleep(350);
  const findList = d.getElementById("list");
  const findScroll = d.getElementById("scroll");
  Object.defineProperty(findScroll, "clientHeight", { value: 200 });
  Object.defineProperty(findScroll, "scrollHeight", { get: () => 400 });
  let findSt = 0;
  Object.defineProperty(findScroll, "scrollTop", {
    get: () => findSt,
    set: (v) => {
      findSt = Math.max(0, v);
      if (findSt > 0 && !findList.querySelector('[data-slot="xds-list-label"]') === false) {
        if (![...findList.querySelectorAll("[data-slot]")].some((n) => n.textContent === "Target Folder")) {
          const li = d.createElement("li");
          li.innerHTML = '<button type="button" aria-pressed="false"><span data-slot="xds-list-label">Target Folder</span></button>';
          findList.insertBefore(li, findList.children[findList.children.length - 1]);
        }
      }
    },
  });
  const targetPh = findList.querySelector('[data-xbff-cached="Target Folder"]');
  (targetPh.matches("[role='button']") ? targetPh : targetPh.querySelector("[role='button']") || targetPh).click();
  await sleep(80);
  ok("finding a cached-only folder shows the scan animation and suppresses flashing rows", () => {
    const scan = d.querySelector(".xbff-scan");
    assert.ok(scan && !scan.hidden, "find animation missing");
    assert.ok(/Finding "Target Folder"/.test(scan.textContent));
    assert.ok(findList.classList.contains("xbff-scanning"));
  });
  const findWait = Date.now();
  while (Date.now() - findWait < 4000) {
    const scan = d.querySelector(".xbff-scan");
    if (scan && scan.hidden) break;
    await sleep(50);
  }
  ok("find animation hides after the target row is clicked", () => {
    const scan = d.querySelector(".xbff-scan");
    assert.ok(!scan || scan.hidden);
  });

  console.log("v1.1.3 search input keeps focus while typing");
  const focusCache = {
    updatedAt: Date.now(),
    complete: true,
    folders: ["Hacks", "Health", "History", "Israel", "Grok", "Recipes"].map((name) => ({ name })),
  };
  dom = makeDom(addFolderHtml(["Hacks", "Health", "History", "Israel"]), "https://x.com/i/bookmarks/add/777", { cache: focusCache });
  w = dom.window; d = w.document;
  // Chromium blurs a focused field when an ancestor is moved with insertBefore.
  const origInsert = w.Node.prototype.insertBefore;
  w.Node.prototype.insertBefore = function (node, ref) {
    const active = d.activeElement;
    const movingFocused = active && node.contains && node.contains(active) && node.isConnected;
    const ret = origInsert.call(this, node, ref);
    if (movingFocused && active.blur) active.blur();
    return ret;
  };
  await sleep(350);
  const focusBar = d.querySelector(".xbff-bar");
  const focusInput = focusBar.querySelector(".xbff-input");
  const focusUi = Array.from(w.__xbff.uis.values())[0];
  focusInput.focus();
  const typed = ["h", "ha", "hac", "hack", "zzzz", "i"];
  for (const value of typed) {
    focusInput.value = value;
    focusInput.dispatchEvent(new w.Event("input", { bubbles: true }));
    // Force the refresh path scan() uses when X remounts rows after the filter
    // changes the list height, then wait for the MutationObserver tick.
    focusUi.refresh(focusUi.desc);
    w.__xbff.scan();
    await sleep(120);
    ok("typing " + JSON.stringify(value) + " keeps the same focused search box", () => {
      const barNow = d.querySelector(".xbff-bar");
      const inputNow = d.querySelector(".xbff-input");
      assert.strictEqual(d.querySelectorAll(".xbff-bar").length, 1);
      assert.strictEqual(barNow, focusBar);
      assert.strictEqual(inputNow, focusInput);
      assert.ok(inputNow.isConnected);
      assert.strictEqual(inputNow.value, value);
      assert.strictEqual(d.activeElement, inputNow);
      assert.strictEqual(Array.from(w.__xbff.uis.values())[0], focusUi);
    });
  }
  ok("queries that hide All Bookmarks or match nothing still keep one toolbar", () => {
    assert.ok(d.getElementById("list").classList.contains("xbff-filtering"));
    assert.strictEqual(d.querySelectorAll(".xbff-bar").length, 1);
    assert.strictEqual(focusInput.value, "i");
  });

  console.log("v1.2.0 1-click Bookmark to Folder post button (jsdom)");

  function postHtml(opts = {}) {
    const bookmarkTestId = opts.bookmarked ? "removeBookmark" : "bookmark";
    const bookmarkLabel = opts.bookmarked ? "Remove Bookmark" : "Bookmark";
    const wrap = !!opts.wrapped;
    const bookmarkBtn =
      '<button type="button" data-testid="' + bookmarkTestId + '" aria-label="' + bookmarkLabel + '"><svg></svg></button>';
    const shareBtn = '<button type="button" data-testid="share" aria-label="Share post"><svg></svg></button>';
    const bookmarkSlot = wrap ? "<div class=\"slot\">" + bookmarkBtn + "</div>" : bookmarkBtn;
    const shareSlot = wrap ? "<div class=\"slot\">" + shareBtn + "</div>" : shareBtn;
    return (
      '<article data-testid="tweet" id="' + (opts.id || "post") + '">' +
      '<div role="group" class="actions" id="' + (opts.barId || "bar") + '">' +
      '<button type="button" data-testid="reply" aria-label="Reply"></button>' +
      '<button type="button" data-testid="retweet" aria-label="Repost"></button>' +
      '<button type="button" data-testid="like" aria-label="Like"></button>' +
      bookmarkSlot + shareSlot +
      "</div></article>"
    );
  }

  function attachShareMenu(doc, shareBtn, opts = {}) {
    shareBtn.addEventListener("click", () => {
      const existing = doc.querySelector('[data-testid="Dropdown"]');
      if (existing) {
        existing.remove();
        return;
      }
      const mount = () => {
        const menu = doc.createElement("div");
        menu.setAttribute("role", "menu");
        menu.setAttribute("data-testid", "Dropdown");
        const items = opts.items || ["Send via Chat", "Copy link", "Bookmark to Folder", "Post Video"];
        menu.innerHTML = items.map((label) => '<div role="menuitem" tabindex="0">' + label + "</div>").join("");
        doc.body.appendChild(menu);
        if (opts.onMount) opts.onMount(menu);
      };
      if (opts.delay) setTimeout(mount, opts.delay);
      else mount();
    });
  }

  function folderButtons(root) {
    return Array.from((root || d).querySelectorAll("[data-xbff-folder-btn]"));
  }

  dom = makeDom(postHtml() + postHtml({ id: "post2", barId: "bar2", bookmarked: true }), "https://x.com/home");
  w = dom.window; d = w.document;
  await sleep(250);
  const postBar = d.getElementById("bar");
  const postBar2 = d.getElementById("bar2");
  ok("injects Bookmark to Folder right after bookmark", () => {
    const btn = postBar.querySelector("[data-xbff-folder-btn]");
    assert.ok(btn, "missing folder button");
    assert.strictEqual(btn.getAttribute("aria-label"), "Bookmark to Folder");
    assert.ok(btn.hasAttribute("data-xbff-ui"));
    assert.strictEqual(btn.previousElementSibling.getAttribute("data-testid"), "bookmark");
    assert.strictEqual(btn.nextElementSibling.getAttribute("data-testid"), "share");
    assert.ok(btn.querySelector("svg path"), "missing bookmark-plus icon");
  });
  ok("injects beside removeBookmark without duplicating", () => {
    const btns = folderButtons(postBar2);
    assert.strictEqual(btns.length, 1);
    assert.strictEqual(btns[0].previousElementSibling.getAttribute("data-testid"), "removeBookmark");
    assert.strictEqual(btns[0].nextElementSibling.getAttribute("aria-label"), "Share post");
  });
  w.__xbff.scan();
  w.__xbff.injectPostButtons();
  await sleep(120);
  ok("re-scan does not duplicate the post button", () => {
    assert.strictEqual(folderButtons(postBar).length, 1);
    assert.strictEqual(folderButtons(postBar2).length, 1);
    assert.strictEqual(d.querySelectorAll("[data-xbff-folder-btn]").length, 2);
  });

  const reactBookmark = postBar.querySelector('[data-testid="bookmark"]');
  const reactShare = postBar.querySelector('[data-testid="share"]');
  const originalOrder = Array.from(postBar.children).filter((c) => !c.hasAttribute("data-xbff-ui")).map((c) => c.getAttribute("data-testid"));
  ok("does not move X's React-managed action buttons", () => {
    assert.deepStrictEqual(originalOrder, ["reply", "retweet", "like", "bookmark", "share"]);
    assert.strictEqual(postBar.querySelector('[data-testid="bookmark"]'), reactBookmark);
    assert.strictEqual(postBar.querySelector('[data-testid="share"]'), reactShare);
  });

  d.getElementById("post2").remove();
  await sleep(200);
  w.__xbff.scan();
  ok("cleans up the button when its post unmounts", () => {
    assert.strictEqual(d.querySelectorAll("[data-xbff-folder-btn]").length, 1);
    assert.ok(postBar.querySelector("[data-xbff-folder-btn]"));
  });

  console.log("v1.2.0 wrapped Bookmark/Share slots (jsdom)");
  dom = makeDom(postHtml({ wrapped: true }), "https://x.com/search");
  w = dom.window; d = w.document;
  await sleep(250);
  ok("places the button after a wrapped Bookmark slot", () => {
    const wrappedBar = d.getElementById("bar");
    const btn = wrappedBar.querySelector("[data-xbff-folder-btn]");
    assert.ok(btn);
    const prev = btn.previousElementSibling;
    assert.ok(prev.querySelector('[data-testid="bookmark"]') || prev.getAttribute("data-testid") === "bookmark");
    const next = btn.nextElementSibling;
    assert.ok(next.querySelector('[data-testid="share"]') || next.getAttribute("data-testid") === "share");
    assert.strictEqual(folderButtons(wrappedBar).length, 1);
  });

  console.log("v1.2.0 click opens Add to Folder through Share (jsdom)");
  dom = makeDom(postHtml(), "https://x.com/home");
  w = dom.window; d = w.document;
  await sleep(250);
  const clickBar = d.getElementById("bar");
  const folderBtn = clickBar.querySelector("[data-xbff-folder-btn]");
  const share = clickBar.querySelector('[aria-label="Share post"]');
  let postOpened = 0;
  let shareClicks = 0;
  let folderClicks = 0;
  let sawHideClass = false;
  d.getElementById("post").addEventListener("click", (e) => {
    if (e.target === folderBtn || folderBtn.contains(e.target)) postOpened++;
  });
  share.addEventListener("click", () => { shareClicks++; });
  attachShareMenu(d, share, {
    delay: 30,
    onMount: (menu) => {
      sawHideClass = d.body.classList.contains("xbff-hide-share-menu");
      const item = Array.from(menu.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent === "Bookmark to Folder");
      item.addEventListener("click", () => { folderClicks++; menu.remove(); });
    },
  });
  folderBtn.click();
  await sleep(20);
  ok("clicking the post button stops the post from opening and hides the Share menu", () => {
    assert.strictEqual(postOpened, 0);
    assert.strictEqual(shareClicks, 1);
    assert.ok(d.body.classList.contains("xbff-hide-share-menu"));
  });
  await sleep(80);
  ok("clicks Bookmark to Folder when the menu item mounts and clears the hide class", () => {
    assert.ok(sawHideClass, "Share menu was not suppressed while intercepting");
    assert.strictEqual(folderClicks, 1);
    assert.ok(!d.body.classList.contains("xbff-hide-share-menu"));
    assert.strictEqual(d.querySelector('[data-testid="Dropdown"]'), null);
  });

  share.click();
  await sleep(50);
  ok("manual Share clicks still open the menu normally", () => {
    assert.ok(!d.body.classList.contains("xbff-hide-share-menu"));
    assert.ok(d.querySelector('[data-testid="Dropdown"]'));
  });
  const leftoverMenu = d.querySelector('[data-testid="Dropdown"]');
  if (leftoverMenu) leftoverMenu.remove();

  console.log("v1.2.0 Share menu timeout fallback (jsdom)");
  dom = makeDom(postHtml({ id: "restricted" }), "https://x.com/home");
  w = dom.window; d = w.document;
  await sleep(250);
  const timeoutBar = d.getElementById("bar");
  const timeoutBtn = timeoutBar.querySelector("[data-xbff-folder-btn]");
  const timeoutShare = timeoutBar.querySelector('[data-testid="share"]');
  attachShareMenu(d, timeoutShare, { items: ["Send via Chat", "Copy link"] });
  timeoutBtn.click();
  ok("timeout path starts with the Share menu suppressed", () => {
    assert.ok(d.body.classList.contains("xbff-hide-share-menu"));
    assert.ok(d.querySelector('[data-testid="Dropdown"]'));
  });
  await sleep(1400);
  ok("cleans up and closes the Share menu if Bookmark to Folder never appears", () => {
    assert.ok(!d.body.classList.contains("xbff-hide-share-menu"));
    assert.strictEqual(d.querySelector('[data-testid="Dropdown"]'), null);
  });

  console.log("\n" + passed + " checks passed" + (process.exitCode ? " (with failures)" : ""));
  process.exit(process.exitCode || 0);
})();

