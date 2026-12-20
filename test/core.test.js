const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");

const dom = new JSDOM("<!doctype html><html><body></body></html>");
global.DOMParser = dom.window.DOMParser;
const core = require("../extension/src/core.js");

function body(html) {
  const el = dom.window.document.createElement("div");
  el.innerHTML = html;
  return el;
}

const GUIDE_HTML = `
  <h2>Guide</h2>
  <h3>Define cancellation fees</h3>
  <h4>Cancellation fee amount</h4>
  <p>The standard fee rises.</p>
  <p>Changes:</p>
  <ul><li><a href="https://github.com/o/r/pull/1/files">pricing.ts</a></li></ul>
  <h4>Fee scenarios in fixtures</h4>
  <p>Cancelled trips appear more often.</p>
  <ul><li><a href="https://github.com/o/r/pull/1/files">history.ts · lines 16–28</a></li></ul>
  <details><summary>Plugin metadata — Guide</summary>
  <pre><code>&lt;semantic-analysis version="1" commit="abc123"&gt;
    &lt;block title="Cancellation fee amount"&gt;
      &lt;diff file="sample/app/pricing.ts" start="8" end="14"/&gt;
    &lt;/block&gt;
    &lt;block title="Fee scenarios in fixtures"&gt;
      &lt;diff file="sample/app/history.ts" start="16" end="28"/&gt;
    &lt;/block&gt;
  &lt;/semantic-analysis&gt;</code></pre></details>`;

const ASSETS_HTML = `
  <h2>Assets</h2>
  <h3>Checkout flow</h3>
  <p><img src="https://example.com/after.png" alt="Checkout after"></p>
  <p>After: the fee appears.</p>
  <p><a href="https://example.com/flow.mp4">https://example.com/flow.mp4</a></p>
  <p>See <a href="https://example.com/docs">the docs</a> for background.</p>
  <p><a href="https://example.com/report.html">Coverage report</a> ·
     <a href="https://example.com/bundle.zip">Bundle</a></p>
  <details><summary>Plugin metadata — Assets</summary>
  <pre><code>&lt;assets version="1"&gt;
    &lt;asset src="https://example.com/flow.mp4" type="video" title="Cancellation flow" loop="true"/&gt;
  &lt;/assets&gt;</code></pre></details>`;

test("parses a Markdown-first Guide with metadata ranges", () => {
  const guide = core.parseGuideBody(body(GUIDE_HTML));
  assert.equal(guide.valid, true);
  assert.equal(guide.commit, "abc123");
  assert.equal(guide.blocks.length, 2);
  assert.equal(guide.blocks[0].chapter, "Define cancellation fees");
  assert.match(guide.blocks[0].description, /standard fee rises/);
  assert.deepEqual(guide.blocks[0].refs, [
    { file: "sample/app/pricing.ts", start: 8, end: 14 },
  ]);
  assert.deepEqual(guide.blocks[1].refs, [
    { file: "sample/app/history.ts", start: 16, end: 28 },
  ]);
});

test("parses a Guide from Markdown links alone", () => {
  const html = GUIDE_HTML.replace(/<details>[\s\S]*<\/details>/, "");
  const guide = core.parseGuideBody(body(html));
  assert.equal(guide.valid, true);
  assert.equal(guide.blocks[1].refs[0].start, 16);
  assert.equal(guide.blocks[1].refs[0].fromLink, true);
});

test("malformed Guide metadata is invalid, not fatal", () => {
  const html = GUIDE_HTML.replace('commit="abc123"', 'commit="abc123"><oops');
  const guide = core.parseGuideBody(body(html));
  assert.equal(guide.present, true);
  assert.equal(guide.valid, false);
  assert.ok(guide.errors.length >= 1);
});

test("parses Assets, ignores prose links, applies metadata overrides", () => {
  const assets = core.parseAssetsBody(body(ASSETS_HTML));
  assert.equal(assets.valid, true);
  const kinds = assets.assets.map((a) => a.kind);
  assert.deepEqual(kinds, ["image", "video", "html", "other"]);
  const video = assets.assets[1];
  assert.equal(video.title, "Cancellation flow");
  assert.equal(video.loop, true);
  assert.equal(assets.assets[0].caption, "After: the fee appears.");
  assert.equal(assets.assets[0].group, "Checkout flow");
});

test("a stray image in a normal comment is not an Assets post", () => {
  const assets = core.parseAssetsBody(
    body(`<p>Look:</p><p><img src="https://example.com/x.png" alt="x"></p>`)
  );
  assert.equal(assets, null);
});

test("trust check only accepts the agreed associations", () => {
  for (const ok of ["Author", "Owner", "Member", "Collaborator"]) {
    assert.equal(core.isTrusted(ok), true, ok);
  }
  for (const no of ["Contributor", "First-time contributor", "", null]) {
    assert.equal(core.isTrusted(no), false, String(no));
  }
});

test("latest valid wins, broken newer keeps last good with warning", () => {
  const posts = [
    { guide: { present: true, valid: true }, trusted: true, order: 0, author: "a" },
    { guide: { present: true, valid: true }, trusted: true, order: 1, author: "b" },
    { guide: { present: true, valid: false }, trusted: true, order: 2, author: "c" },
    { guide: { present: true, valid: true }, trusted: false, order: 3, author: "d" },
  ];
  const picked = core.selectVersion(posts, "guide");
  assert.equal(picked.active.author, "b");
  assert.equal(picked.superseded.length, 1);
  assert.equal(picked.warning.author, "c");
});

test("reposting an Assets set replaces it wholesale", () => {
  const v1 = core.parseAssetsBody(body(ASSETS_HTML));
  const v2 = core.parseAssetsBody(
    body(ASSETS_HTML.replace("after.png", "after-v2.png"))
  );
  const posts = [
    { assets: v1, trusted: true, order: 0 },
    { assets: v2, trusted: true, order: 1 },
  ];
  const picked = core.selectVersion(posts, "assets");
  assert.equal(picked.active.assets.assets[0].src, "https://example.com/after-v2.png");
  assert.equal(picked.active.assets.assets.length, 4);
});

test("link ranges come from link text or diff anchors, never the PR number", () => {
  assert.deepEqual(core.parseRangeFromLink("history.ts · lines 16–28", "https://github.com/o/r/pull/7/files"), { start: 16, end: 28 });
  assert.deepEqual(core.parseRangeFromLink("pricing.ts", "https://github.com/o/r/pull/7/files#diff-abcR8-R14"), { start: 8, end: 14 });
  const whole = core.parseRangeFromLink("pricing.ts", "https://github.com/o/r/pull/7/files");
  assert.equal(whole.wholeFile, true);
  assert.equal(whole.end, Infinity);
});

test("Guide and Assets sections of one post do not bleed into each other", () => {
  const post = body(`
    <h2>Guide</h2><h4>Confirm button colour</h4><p>The colour changes.</p>
    <p>Changes:</p><ul><li><a href="https://github.com/o/r/pull/9/files">checkout.css · lines 20–30</a></li></ul>
    <hr><h2>Assets</h2>
    <p><a href="https://camo.githubusercontent.com/abc"><img src="https://camo.githubusercontent.com/abc" alt="Checkout after"></a></p>
    <p>Notes — <a href="https://example.com/notes.md">Test notes</a>.</p>`);
  const parsed = core.parsePost(post);
  assert.equal(parsed.guide.blocks.length, 1);
  assert.equal(parsed.guide.blocks[0].description, "The colour changes.");
  assert.deepEqual(parsed.guide.blocks[0].refs[0], { file: "checkout.css", start: 20, end: 30, fromLink: true });
  assert.equal(parsed.assets.assets.length, 2);
  assert.equal(parsed.assets.assets[0].kind, "image");
  assert.equal(parsed.assets.assets[0].group, "");
});
