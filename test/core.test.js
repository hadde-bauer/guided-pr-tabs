const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const core = require("../extension/src/core.js");

const PR = "https://github.com/o/r/pull/1/files";
const anchor = (p) => crypto.createHash("sha256").update(p).digest("hex");

const GUIDE_MD = `## Guide

### Define cancellation fees

#### Cancellation fee amount

The standard fee rises.

Changes:

- [pricing.ts](${PR})

#### Fee scenarios in fixtures

Cancelled trips appear *more* often.

* [history.ts · lines 16–28](${PR})

<sub>Guide for commit abc1234</sub>
`;

const ASSETS_MD = `## Assets

### Checkout flow

![Checkout after](https://example.com/after.png)

After: the fee appears.

[https://example.com/flow.mp4](https://example.com/flow.mp4)

See [the docs](https://example.com/docs) for background.

[Coverage report](https://example.com/report.html) ·
[Bundle](https://example.com/bundle.zip)
`;

test("parses a Guide: chapters, blocks, descriptions, link references, commit", () => {
  const { guide } = core.parsePost(GUIDE_MD);
  assert.equal(guide.valid, true);
  assert.equal(guide.commit, "abc1234");
  assert.equal(guide.blocks.length, 2);
  assert.equal(guide.blocks[0].chapter, "Define cancellation fees");
  assert.equal(guide.blocks[0].description, "The standard fee rises.");
  assert.equal(guide.blocks[1].description, "Cancelled trips appear *more* often.", "inline Markdown is kept for display");
  assert.deepEqual(guide.blocks[0].refs.map((r) => [r.file, r.start, r.end, !!r.wholeFile]), [["pricing.ts", 1, Infinity, true]]);
  assert.deepEqual(guide.blocks[1].refs.map((r) => [r.file, r.start, r.end, r.side]), [["history.ts", 16, 28, "new"]]);
});

test("a link's diff anchor names its file and range exactly", () => {
  const a = anchor("src/a/index.ts");
  const md = "## Guide\n\n#### X\n\n- [index.ts · lines 1–2](" + PR + "#diff-" + a + "R8-R14)\n- [old.ts](" + PR + "#diff-" + anchor("old.ts") + "L3-L5)\n";
  const refs = core.parsePost(md).guide.blocks[0].refs;
  assert.deepEqual(refs.map((r) => [r.anchor, r.start, r.end, r.side]), [[a, 8, 14, "new"], [anchor("old.ts"), 3, 5, "old"]]);
  // Resolving: the anchor wins over an ambiguous file name.
  const files = [{ path: "src/b/index.ts", index: 0 }, { path: "src/a/index.ts", index: 1 }];
  files.forEach((f) => { f.anchor = anchor(f.path); });
  assert.equal(core.resolveRefFile(files, refs[0]).path, "src/a/index.ts");
  assert.equal(core.resolveRefFile(files, { file: "index.ts" }), null, "a name two files share resolves to neither");
});

test("anchorFiles hashes each path like GitHub's Files changed anchors", async () => {
  const files = [{ path: "sample/app/pricing.ts" }];
  await core.anchorFiles(files, crypto.webcrypto.subtle);
  assert.equal(files[0].anchor.slice(0, 16), "365924b4d7bb83e8");
});

test("code, details and HTML comments are never part of a Guide", () => {
  const md = GUIDE_MD + "\n<details>\n<summary>Old metadata</summary>\n\n```xml\n<semantic-analysis commit=\"zzz\">\n#### Not a block\n</semantic-analysis>\n```\n\n</details>\n\n```\n#### Not a block either\n```\n<!-- #### hidden -->\n";
  const { guide } = core.parsePost(md);
  assert.deepEqual(guide.blocks.map((b) => b.title), ["Cancellation fee amount", "Fee scenarios in fixtures"]);
  assert.equal(guide.commit, "abc1234");
});

test("a Guide without any usable reference is invalid, not fatal", () => {
  const guide = core.parsePost("## Guide\n\n#### Broken\n\nNo links here.\n").guide;
  assert.equal(guide.present, true);
  assert.equal(guide.valid, false);
  assert.ok(guide.errors.length >= 1);
});

test("parses Assets: images, videos, files; prose links are not assets", () => {
  const { assets } = core.parsePost(ASSETS_MD);
  assert.equal(assets.valid, true);
  assert.deepEqual(assets.assets.map((a) => a.kind), ["image", "video", "html", "other"]);
  assert.equal(assets.assets[0].caption, "After: the fee appears.");
  assert.equal(assets.assets[0].group, "Checkout flow");
  assert.equal(assets.assets[2].title, "Coverage report");
});

test("uploads: <img> tags and bare upload URLs (videos)", () => {
  const md = '## Assets\n\n<img width="600" alt="Shot &amp; more" src="https://github.com/user-attachments/assets/1234-abcd" />\n\nhttps://github.com/user-attachments/assets/5678-ef01\n\nThe recording.\n';
  const list = core.parsePost(md).assets.assets;
  assert.deepEqual(list.map((a) => [a.kind, a.title, a.caption]), [
    ["image", "Shot & more", ""], ["video", "5678-ef01", "The recording."]]);
});

test("a stray image in a normal comment is not an Assets post", () => {
  assert.equal(core.parsePost("Look:\n\n![x](https://example.com/x.png)\n").assets, null);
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

test("a version names one post; a missing or broken one falls back to the latest", () => {
  const posts = [
    { id: "pr-description", isDescription: true, guide: { present: true, valid: true }, trusted: true, order: 0 },
    { id: "issuecomment-11", guide: { present: true, valid: true }, trusted: true, order: 1 },
    { id: "note_12", guide: { present: true, valid: true }, trusted: true, order: 2 },
    { id: "issuecomment-13", guide: { present: true, valid: false, errors: ["no blocks"] }, trusted: true, order: 3 },
    { id: "issuecomment-14", guide: { present: true, valid: true }, trusted: false, order: 4 },
  ];
  assert.deepEqual(posts.map(core.postSlug), ["description", "11", "12", "13", "14"]);
  const latest = core.selectVersion(posts, "guide");
  assert.equal(latest.active.id, "note_12");
  assert.equal(latest.latest.id, "note_12");
  assert.equal(latest.warning.id, "issuecomment-13");
  assert.equal(latest.missing, null);
  assert.deepEqual(latest.versions.map((v) => v.version + ":" + v.valid), ["description:true", "11:true", "12:true", "13:false"]);
  const older = core.selectVersion(posts, "guide", "11");
  assert.equal(older.active.id, "issuecomment-11");
  assert.equal(older.latest.id, "note_12");
  assert.equal(older.warning, null, "the newer broken one only warns over the latest");
  assert.equal(core.selectVersion(posts, "guide", "description").active.id, "pr-description");
  assert.equal(older.requested, "11");
  assert.equal(latest.requested, null);
  const broken = core.selectVersion(posts, "guide", "13");
  assert.equal(broken.active.id, "note_12");
  assert.equal(broken.missing.post.id, "issuecomment-13");
  // Untrusted or unknown: not a version.
  for (const v of ["14", "99"]) {
    const missing = core.selectVersion(posts, "guide", v);
    assert.equal(missing.active.id, "note_12");
    assert.deepEqual(missing.missing, { version: v, post: null });
  }
  // No valid post at all: the named broken one is still reported.
  const none = core.selectVersion(posts.slice(3), "guide", "13");
  assert.equal(none.active, null);
  assert.equal(none.missing.post.id, "issuecomment-13");
});

test("tab hashes: #guide, #guide-123, #guide-description, and the old #gpr-/#gpt- forms", () => {
  assert.deepEqual(core.parseTabHash("#guide"), { tab: "guide", version: null, legacy: false });
  assert.deepEqual(core.parseTabHash("#assets-4567"), { tab: "assets", version: "4567", legacy: false });
  assert.deepEqual(core.parseTabHash("#guide-description"), { tab: "guide", version: "description", legacy: false });
  assert.deepEqual(core.parseTabHash("#gpr-guide"), { tab: "guide", version: null, legacy: true });
  assert.deepEqual(core.parseTabHash("#gpt-assets"), { tab: "assets", version: null, legacy: true });
  assert.deepEqual(core.parseTabHash("#gpr-guide-12"), { tab: "guide", version: "12", legacy: true });
  // Other hashes on PR pages: the caller checks the tab name.
  assert.equal(core.parseTabHash("#issuecomment-123").tab, "issuecomment");
  for (const other of ["", "#", "#diff-0a1b2c", "#discussion_r12", "#guide-for-reviewers", "#user-content-guide"]) {
    assert.equal(core.parseTabHash(other), null, other);
  }
  assert.equal(core.tabHash("guide"), "#guide");
  assert.equal(core.tabHash("guide", "123"), "#guide-123");
});

test("reposting an Assets set replaces it wholesale", () => {
  const v1 = core.parsePost(ASSETS_MD).assets;
  const v2 = core.parsePost(ASSETS_MD.replace("after.png", "after-v2.png")).assets;
  const picked = core.selectVersion([{ assets: v1, trusted: true, order: 0 }, { assets: v2, trusted: true, order: 1 }], "assets");
  assert.equal(picked.active.assets.assets[0].src, "https://example.com/after-v2.png");
  assert.equal(picked.active.assets.assets.length, 4);
});

test("link ranges come from the anchor or the link text, never the PR number", () => {
  const range = (text, href) => { const r = core.refFromLink(text, href); return r && [r.start, r.end]; };
  assert.deepEqual(range("history.ts · lines 16–28", "https://github.com/o/r/pull/7/files"), [16, 28]);
  assert.deepEqual(range("history.ts · line 5", "https://github.com/o/r/pull/7/files"), [5, 5]);
  assert.deepEqual(range("pricing.ts", "https://github.com/o/r/pull/7/files#diff-" + anchor("x") + "R8-R14"), [8, 14]);
  assert.deepEqual(range("pricing.ts", "https://github.com/o/r/pull/7/files"), [1, Infinity]);
  assert.equal(core.refFromLink("the docs", "https://example.com/docs"), null);
});

test("Guide and Assets sections of one post do not bleed into each other", () => {
  const md = `## Guide

#### Confirm button colour

The colour changes.

Changes:

- [checkout.css · lines 20–30](https://github.com/o/r/pull/9/files)

---

## Assets

[![Checkout after](https://camo.githubusercontent.com/abc)](https://camo.githubusercontent.com/abc)

Notes — [Test notes](https://example.com/notes.md).
`;
  const parsed = core.parsePost(md);
  assert.equal(parsed.guide.blocks.length, 1);
  assert.equal(parsed.guide.blocks[0].description, "The colour changes.");
  assert.deepEqual(parsed.guide.blocks[0].refs.map((r) => [r.file, r.start, r.end]), [["checkout.css", 20, 30]]);
  assert.equal(parsed.assets.assets.length, 2);
  assert.equal(parsed.assets.assets[0].kind, "image");
  assert.equal(parsed.assets.assets[0].title, "Checkout after");
  assert.equal(parsed.assets.assets[0].group, "");
});

test("<details> and comments mentioned in text or code are text, not sections", () => {
  // PR 14's generated Guide: a description mentioning `<details>` hid
  // every block after it.
  const md = "## Guide\n\n### A\n\n#### First\n\nIt skips fenced code, HTML comments and `<details>` sections, and `<!--` too.\n\nChanges:\n\n" +
    "- [a.ts · line 1](" + PR + "#diff-" + anchor("a.ts") + "R1)\n\n#### Second\n\nMore.\n\nChanges:\n\n" +
    "- [b.ts · line 2](" + PR + "#diff-" + anchor("b.ts") + "R2)\n\n" +
    "<details>\n<summary>Extra</summary>\n\n#### Hidden\n\n</details>\n\n<!--\n#### Also hidden\n-->\n\n<sub>Guide for commit abcdef1</sub>\n";
  const guide = core.parsePost(md).guide;
  assert.deepEqual(guide.blocks.map((b) => b.title), ["First", "Second"]);
  assert.match(guide.blocks[0].description, /`<details>` sections/);
  assert.equal(guide.blocks[1].refs.length, 1);
  assert.equal(guide.commit, "abcdef1");
});
