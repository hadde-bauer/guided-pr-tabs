/* Keyboard navigation in the Guide: j / k between blocks, x reviewed. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { loadScripts } = require("./scripts.js");
const fs = require("node:fs");
const path = require("node:path");

test("j / k move between blocks, x marks reviewed and moves on, inputs are left alone", () => {
  const dom = new JSDOM("<!doctype html><body></body>", { url: "https://github.com/o/r/pull/7", runScripts: "outside-only" });
  const w = dom.window;
  loadScripts(w, ["main.js"]);
  const body = "## Guide\n\n" + ["One", "Two", "Three"].map((t, i) =>
    `#### ${t}\n\nx\n\n- [a.ts · line ${i + 1}](https://github.com/o/r/pull/7/files)\n\n`).join("");
  const parsed = w.GuidedPRCore.parsePost(body);
  const selection = w.GuidedPRCore.selectVersion([{ id: "p", order: 0, author: "o", trusted: true, guide: parsed.guide, assets: parsed.assets }], "guide");
  const files = w.GuidedPRCore.parseUnifiedDiff("diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,3 @@\n-a\n+A\n-b\n+B\n-c\n+C\n");
  const view = w.GuidedPRGuide.buildGuideView(w.document, selection, files, { prKey: "o/r/7-keys" + Date.now() });
  w.document.body.appendChild(view);
  const sections = Array.from(view.querySelectorAll("section.gpr-block:not(.gpr-leftover)"));
  assert.equal(sections.length, 3);
  // Fake layout: the window is scrolled so that block `at` is at the top.
  let at = 0;
  const scrolled = [];
  sections.forEach((s, i) => {
    s.getBoundingClientRect = () => ({ top: (i - at) * 600 });
    s.scrollIntoView = () => { at = i; scrolled.push(i); };
  });
  const key = (k, target) => (target || w.document.body).dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  key("j");
  assert.deepEqual(scrolled, [1]);
  key("k");
  assert.deepEqual(scrolled, [1, 0]);
  const boxes = sections.map((s) => s.querySelector("input[type=checkbox]"));
  key("x");
  assert.equal(boxes[0].checked, true);
  assert.equal(at, 1, "moved on to the next block");
  assert.match(view.querySelector(".gpr-reviewed-count").textContent, /^1 \/ 3/);
  assert.ok(view.querySelectorAll(".gpr-outline-item")[1].classList.contains("gpr-outline-current"));
  // Typing in a text field is not a shortcut.
  const input = w.document.createElement("textarea");
  w.document.body.appendChild(input);
  key("j", input);
  assert.equal(at, 1);
  // With a modifier, GitHub keeps the key.
  w.document.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true }));
  assert.equal(at, 1);
  // A closed Guide stops listening.
  view.remove();
  key("j");
  assert.equal(at, 1);
  key("x");
  assert.equal(boxes[1].checked, false);
  w.close();
});

test("scrolling marks the block at the top in the outline", async () => {
  const dom = new JSDOM("<!doctype html><body></body>", { url: "https://github.com/o/r/pull/7", runScripts: "outside-only" });
  const w = dom.window;
  // Like Firefox in a content script: only callable on the window.
  w.requestAnimationFrame = function (fn) {
    if (this !== w) throw new TypeError("'requestAnimationFrame' called on an object that does not implement interface Window.");
    return setTimeout(fn, 0);
  };
  loadScripts(w, ["main.js"]);
  const body = "## Guide\n\n" + ["One", "Two", "Three"].map((t, i) =>
    `#### ${t}\n\nx\n\n- [a.ts · line ${i + 1}](https://github.com/o/r/pull/7/files)\n\n`).join("");
  const parsed = w.GuidedPRCore.parsePost(body);
  const selection = w.GuidedPRCore.selectVersion([{ id: "p", order: 0, author: "o", trusted: true, guide: parsed.guide, assets: parsed.assets }], "guide");
  const files = w.GuidedPRCore.parseUnifiedDiff("diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,3 @@\n-a\n+A\n-b\n+B\n-c\n+C\n");
  const view = w.GuidedPRGuide.buildGuideView(w.document, selection, files, { prKey: "o/r/7-scroll" + Date.now() });
  w.document.body.appendChild(view);
  const sections = Array.from(view.querySelectorAll("section.gpr-block:not(.gpr-leftover)"));
  let at = 0;
  sections.forEach((s, i) => { s.getBoundingClientRect = () => ({ top: 5 + (i - at) * 600 }); });
  const current = () => Array.from(view.querySelectorAll(".gpr-outline-item")).findIndex((i) => i.classList.contains("gpr-outline-current"));
  const scrollTo = async (i, target) => {
    at = i;
    (target || w.document).dispatchEvent(new w.Event("scroll"));
    await new Promise((r) => setTimeout(r, 20));
  };
  await scrollTo(2);
  assert.equal(current(), 2);
  await scrollTo(1);
  assert.equal(current(), 1, "every scroll, not only the first");
  const panel = w.document.createElement("div");
  w.document.body.appendChild(panel);
  await scrollTo(0, panel);
  assert.equal(current(), 0, "a scrolling panel (GitLab) too");
  view.remove();
  w.close();
});

test("block descriptions: inline code, bold and http(s) links render; tags are dropped", () => {
  const dom = new JSDOM("<!doctype html><body></body>", { url: "https://github.com/o/r/pull/7", runScripts: "outside-only" });
  const w = dom.window;
  loadScripts(w, ["main.js"]);
  const md = "## Guide\n\n#### One\n\nUses `fees.json` and **tiers**, see [docs](https://example.com/d) or [x](javascript:alert(1)). <img src=x onerror=alert(1)>\n\n- [a.ts · line 1](https://github.com/o/r/pull/7/files)\n";
  const selection = w.GuidedPRCore.selectVersion([{ id: "p", order: 0, author: "o", trusted: true, ...w.GuidedPRCore.parsePost(md) }], "guide");
  const files = w.GuidedPRCore.parseUnifiedDiff("diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+A\n");
  const view = w.GuidedPRGuide.buildGuideView(w.document, selection, files, { prKey: "o/r/7-desc" + Date.now() });
  const desc = view.querySelector(".gpr-block-desc");
  assert.equal(desc.querySelector("code").textContent, "fees.json");
  assert.equal(desc.querySelector("strong").textContent, "tiers");
  assert.deepEqual(Array.from(desc.querySelectorAll("a"), (a) => a.getAttribute("href")), ["https://example.com/d"]);
  assert.equal(desc.querySelector("img"), null);
  assert.match(desc.textContent, /^Uses fees\.json and tiers, see docs or x/);
});
