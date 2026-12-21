/* Guide excerpts: file headers, short hidden stretches, very long files. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { loadScripts } = require("./scripts.js");

function guide(blocks, diff) {
  const dom = new JSDOM("<!doctype html><body></body>", { url: "https://github.com/o/r/pull/7", runScripts: "outside-only" });
  const w = dom.window;
  loadScripts(w, ["main.js"]);
  const body = "## Guide\n\n" + blocks.map((b) => `#### ${b.title}\n\nx\n\n` + b.links.map((l) => `- [${l}](https://github.com/o/r/pull/7/files)\n`).join("") + "\n").join("");
  const parsed = w.GuidedPRCore.parsePost(body);
  const selection = w.GuidedPRCore.selectVersion([{ id: "p", order: 0, author: "o", trusted: true, guide: parsed.guide, assets: parsed.assets }], "guide");
  const view = w.GuidedPRGuide.buildGuideView(w.document, selection, w.GuidedPRCore.parseUnifiedDiff(diff), { prKey: "o/r/7-excerpts" + Math.random() });
  w.document.body.appendChild(view);
  return { w, view };
}

test("headers name renames, deletions and additions; a pure rename says so", () => {
  const diff = [
    "diff --git a/old/page.html b/new/page.html", "similarity index 100%", "rename from old/page.html", "rename to new/page.html",
    "diff --git a/gone.css b/gone.css", "deleted file mode 100644", "--- a/gone.css", "+++ /dev/null", "@@ -1,2 +0,0 @@", "-a {", "-}",
    "diff --git a/fresh.ts b/fresh.ts", "new file mode 100644", "--- /dev/null", "+++ b/fresh.ts", "@@ -0,0 +1 @@", "+x", "",
  ].join("\n");
  const { w, view } = guide([{ title: "Files", links: ["new/page.html · all changes", "gone.css · all changes", "fresh.ts · all changes"] }], diff);
  try {
    const headers = Array.from(view.querySelectorAll(".gpr-block:not(.gpr-leftover) .gpr-file-header"), (h) => h.textContent);
    assert.match(headers[0], /^old\/page\.html→new\/page\.htmlRenamed/);
    assert.match(headers[1], /^gone\.cssDeleted/);
    assert.match(headers[2], /^fresh\.tsAdded/);
    assert.match(view.querySelector(".gpr-file-note").textContent, /Renamed without changes/);
    const wbr = view.querySelector(".gpr-file-path").querySelectorAll("wbr").length;
    assert.equal(wbr, 1, "a path breaks after its slashes");
  } finally { w.close(); }
});

test("a single hidden diff line is shown instead of an expand row", () => {
  const diff = ["diff --git a/a.ts b/a.ts", "new file mode 100644", "--- /dev/null", "+++ b/a.ts", "@@ -0,0 +1,3 @@", "+one", "+", "+three", ""].join("\n");
  const { w, view } = guide([{ title: "A", links: ["a.ts · line 1", "a.ts · line 3"] }], diff);
  try {
    const block = view.querySelector(".gpr-block:not(.gpr-leftover)");
    assert.equal(block.querySelectorAll(".gpr-expander").length, 0);
    assert.equal(block.querySelectorAll(".gpr-line").length, 3);
  } finally { w.close(); }
});

test("a very long excerpt shows its start and a button for the rest", () => {
  const lines = Array.from({ length: 802 }, (_, i) => "+row " + i);
  const diff = ["diff --git a/t.ts b/t.ts", "new file mode 100644", "--- /dev/null", "+++ b/t.ts", "@@ -0,0 +1,802 @@", ...lines, ""].join("\n");
  const { w, view } = guide([{ title: "Table", links: ["t.ts · lines 1–802"] }], diff);
  try {
    const block = view.querySelector(".gpr-block:not(.gpr-leftover)");
    assert.equal(block.querySelectorAll(".gpr-line").length, 100);
    const more = block.querySelector(".gpr-collapsed button");
    assert.equal(more.textContent, "Show 702 more lines");
    more.click();
    assert.equal(view.querySelector(".gpr-block:not(.gpr-leftover)").querySelectorAll(".gpr-line").length, 802);
  } finally { w.close(); }
});
