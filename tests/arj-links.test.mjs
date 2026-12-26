/* A.R.J links by A.R.J: menu-only (user law 2026-12-26). The
   sidebar is always open on desktop (drawer on narrow), so no
   footer bar under the composer in any state; the one icon set
   + © A.R.J live in the drawer footer. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = f => fs.readFileSync(path.join(root, f), "utf8");
const URLS = ["https://github.com/ARJ-CODEX", "https://arj-apps.pages.dev",
              "https://arj-donate.pages.dev"];
test("one menu link row, exact URLs/order, copy under it, no footer bar", () => {
  const html = read("index.html");
  const navs = [...html.matchAll(/<nav class="arj-links"[^>]*>(.*?)<\/nav>/g)];
  assert.equal(navs.length, 1, "exactly one A.R.J icon set (menu-only)");
  assert.deepEqual([...navs[0][1].matchAll(/href="([^"]+)"/g)].map(m => m[1]), URLS);
  assert.ok(html.indexOf('class="arj-links"') < html.indexOf('id="main"'),
    "icon set inside the drawer, before main");
  assert.match(html, /<\/nav>\s*<p class="arj-copy">© A\.R\.J<\/p>/);
  assert.doesNotMatch(html, /arj-footer/, "no footer bar under composer");
  assert.doesNotMatch(html, /© A\.R\.J \d/, "no year");
});
test("46px circular icons, no footer-bar CSS", () => {
  const css = read("style.css");
  assert.match(css, /\.arj-links a\{width:46px;height:46px;[^}]*border-radius:50%/);
  assert.doesNotMatch(css, /arj-footer/, "footer bar removed in all states");
});
test("messages + composer reclaim strip; toast clears composer; desktop sheet clears sidebar", () => {
  const css = read("style.css");
  assert.match(css, /#messages\{flex:1;overflow-y:auto;/);
  assert.match(css, /#topbar,#pendingBar,#composer,#composerHint\{flex:none\}/);
  assert.match(css, /#composerHint\{margin-bottom:calc\(6px \+ env\(safe-area-inset-bottom\)\)\}/);
  assert.match(css, /#toast\{bottom:calc\(132px \+ env\(safe-area-inset-bottom\)\)\}/,
    "toast clears composer + hint (and sidebar footer on desktop)");
  assert.match(css, /@media\(min-width:900px\)\{\.sheet\{left:calc\(50% \+ 160px\);/,
    "sheet clears the always-open sidebar icons");
  assert.match(css, /#chatList\{flex:1;overflow-y:auto;[^}]*min-height:0/);
});
