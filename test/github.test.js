const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const fs = require("node:fs");
const vm = require("node:vm");

function loadScripts(window, files) {
  const context = vm.createContext(window);
  for (const file of files) {
    vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  }
  return window;
}

const CONVERSATION = `<!doctype html><html><body>
<nav class="tabnav-tabs" aria-label="Pull request tabs">
  <a class="tabnav-tab" href="/o/r/pull/7">Conversation</a>
  <a class="tabnav-tab" href="/o/r/pull/7/files">Files changed</a>
</nav>
<div class="timeline-comment" id="issue-1">
  <a data-hovercard-type="user" href="/octocat">octocat</a>
  <span class="Label">Author</span>
  <relative-time datetime="2026-01-01T10:00:00Z"></relative-time>
  <div class="comment-body">
    <h2>Guide</h2><h3>Fees</h3><h4>Fee amount</h4><p>Fee rises.</p>
    <ul><li><a href="https://github.com/o/r/pull/7/files">pricing.ts</a></li></ul>
    <details><summary>Plugin metadata — Guide</summary>
    <pre><code>&lt;semantic-analysis version="1" commit="abc"&gt;&lt;block title="Fee amount"&gt;&lt;diff file="app/pricing.ts" start="1" end="3"/&gt;&lt;/block&gt;&lt;/semantic-analysis&gt;</code></pre></details>
  </div>
</div>
<div class="timeline-comment" id="issuecomment-2">
  <a data-hovercard-type="user" href="/stranger">stranger</a>
  <span class="Label">Contributor</span>
  <div class="comment-body"><h2>Guide</h2><h4>Hijack</h4><p>x</p>
  <ul><li><a href="https://github.com/o/r/pull/7/files">pricing.ts · lines 1–2</a></li></ul></div>
</div>
</body></html>`;

const FILES = `<!doctype html><html><body>
<nav class="tabnav-tabs" aria-label="Pull request tabs">
  <a class="tabnav-tab" href="/o/r/pull/7">Conversation</a>
  <a class="tabnav-tab" href="/o/r/pull/7/files">Files changed</a>
  <a href="/o/r/pull/7/commits/0123456789abcdef0123456789abcdef01234567">1 commit</a>
</nav>
<div id="diff-comparison-viewer-container">
 <div data-path="app/pricing.ts">
  <div class="file-header" data-anchor="diff-abc123"></div>
  <table class="diff-table"><tbody>
   <tr><td class="blob-code blob-code-hunk">@@ -0,0 +1,4 @@</td></tr>
   <tr><td data-line-number="0"></td><td data-line-number="1" class="js-blob-rnum"></td><td class="blob-code blob-code-context">const a = 1;</td></tr>
   <tr><td data-line-number="1"></td><td data-line-number="2" class="js-blob-rnum"></td><td class="blob-code blob-code-addition">const fee = 550;</td></tr>
   <tr><td data-line-number="2"></td><td data-line-number="3" class="js-blob-rnum"></td><td class="blob-code blob-code-context">const b = 2;</td></tr>
   <tr><td data-line-number="3"></td><td data-line-number="4" class="js-blob-rnum"></td><td class="blob-code blob-code-addition">const extra = 9;</td></tr>
  </tbody></table>
 </div>
</div>
</body></html>`;

function makeWindow(html, url) {
  const dom = new JSDOM(html, { url });
  return loadScripts(dom.window, [
    "extension/src/core.js",
    "extension/src/github.js",
    "extension/src/guide.js",
    "extension/src/assets.js",
  ]);
}

test("extracts posts, trust, and head SHA from a conversation page", () => {
  const w = makeWindow(CONVERSATION, "https://github.com/o/r/pull/7");
  const posts = w.GPTGitHub.extractPosts(w.document);
  assert.equal(posts.length, 2);
  assert.equal(posts[0].author, "octocat");
  assert.equal(posts[0].trusted, true);
  assert.equal(posts[1].trusted, false);
  const picked = w.GPTCore.selectVersion(posts, "guide");
  assert.equal(picked.active.author, "octocat");
});

test("tab nav is the PR navigation, never the comment editor tabs", () => {
  const html = `<!doctype html><html><body>
  <nav aria-label="Pull request navigation"><div class="TabNavList">
    <a data-telemetry-action="pull_requests.navigation.conversation" href="/o/r/pull/7">Conversation</a>
    <a data-telemetry-action="pull_requests.navigation.files" href="/o/r/pull/7/changes">Files changed</a>
  </div></nav>
  <tab-container><div class="tabnav-tabs" role="tablist" aria-label="Add a comment">
    <button class="tabnav-tab">Write</button><button class="tabnav-tab">Preview</button>
  </div></tab-container>
  </body></html>`;
  const w = makeWindow(html, "https://github.com/o/r/pull/7");
  const nav = w.GPTGitHub.findTabNav(w.document);
  assert.ok(nav);
  assert.match(nav.innerHTML, /navigation\.files/);
  assert.ok(!nav.innerHTML.includes("Write"));
  assert.equal(w.GPTGitHub.parsePrUrl(new URL("https://github.com/o/r/pull/7/changes")).page, "files");
  assert.equal(w.GPTGitHub.parsePrUrl(new URL("https://github.com/o/r/pull/7/files")).page, "files");
});

test("indexes diff rows by new line number", () => {
  const w = makeWindow(FILES, "https://github.com/o/r/pull/7/files");
  const files = w.GPTGitHub.findDiffFiles(w.document);
  assert.equal(files.length, 1);
  assert.equal(files[0].changedRows.length, 2);
  assert.equal(w.GPTGitHub.headSha(w.document), "0123456789abcdef0123456789abcdef01234567");
  const rows = w.GPTGuide.rowsForRange(files[0], 1, 3);
  assert.equal(rows.length, 3);
});

test("guide panel clones only the claimed range and keeps the rest", () => {
  const w = makeWindow(FILES, "https://github.com/o/r/pull/7/files");
  const files = w.GPTGitHub.findDiffFiles(w.document);
  const post = {
    author: "octocat",
    guide: {
      commit: "0123456789abcdef0123456789abcdef01234567",
      blocks: [{ title: "Fee amount", chapter: "Fees", description: "Fee rises.", refs: [{ file: "app/pricing.ts", start: 1, end: 3 }] }],
    },
  };
  const panel = w.GPTGuide.buildGuidePanel(
    w.document, { active: post, warning: null }, files,
    { headSha: post.guide.commit, prKey: "o/r/7" }
  );
  const tables = panel.querySelectorAll("table");
  assert.equal(tables.length, 2); // claimed excerpt + remaining excerpt
  assert.match(panel.textContent, /Fee amount/);
  assert.match(panel.textContent, /Remaining changes/);
  assert.match(panel.textContent, /50% of changed lines/);
  // Original diff is untouched.
  assert.equal(w.document.querySelectorAll("tbody tr").length, 5);
});

test("assets viewer sandboxes HTML and gates external media", () => {
  const w = makeWindow(FILES, "https://github.com/o/r/pull/7/files");
  const post = {
    author: "octocat",
    assets: { assets: [
      { src: "https://cdn.example.org/report.html", title: "Report", kind: "html", caption: "", group: "", loop: false },
      { src: "https://raw.githubusercontent.com/o/r/main/x.png", title: "Shot", kind: "image", caption: "", group: "", loop: false },
    ] },
  };
  const panel = w.GPTAssets.buildAssetsPanel(w.document, { active: post, warning: null });
  assert.match(panel.textContent, /cdn\.example\.org/);
  assert.match(panel.textContent, /has not been loaded/);
  const markdown = w.GPTAssets.renderMarkdown("# Hi\n\n<script>alert(1)</script>");
  assert.ok(!markdown.includes("<script>"));
});
