const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const fs = require("node:fs");
const vm = require("node:vm");
const { contentScripts } = require("./scripts.js");

function loadScripts(window, files) {
  const context = vm.createContext(window);
  for (const file of files) {
    vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  }
  return window;
}

const DIFF = [
  "diff --git a/app/pricing.ts b/app/pricing.ts",
  "index 1111111..2222222 100644",
  "--- a/app/pricing.ts",
  "+++ b/app/pricing.ts",
  "@@ -1,4 +1,5 @@ export const x",
  " const a = 1;",
  "-const fee = 500;",
  "+const fee = 550;",
  " const b = 2;",
  " const c = 3;",
  "+const extra = 9;",
  "diff --git a/app/old.ts b/app/old.ts",
  "deleted file mode 100644",
  "--- a/app/old.ts",
  "+++ /dev/null",
  "@@ -1,2 +0,0 @@",
  "-gone();",
  "-gone2();",
  "",
].join("\n");

const CONVERSATION_REACT = `<!doctype html><html><body>
<div class="prc-PageLayout-PageLayoutWrapper">
  <header class="prc-PageLayout-Header-0of-R"><div><nav aria-label="Pull request navigation"><div class="TabNavList">
    <a class="TabNavLink selected__abc" aria-current="page" data-telemetry-action="pull_requests.navigation.conversation" href="/o/r/pull/7">Conversation <span class="prc-CounterLabel-x">1</span></a>
    <a class="TabNavLink" data-telemetry-action="pull_requests.navigation.files" href="/o/r/pull/7/changes">Files changed</a>
  </div></nav></div></header>
  <div class="prc-PageLayout-PageLayoutContent-BneH9"><div id="timeline">timeline</div></div>
</div>
</body></html>`;

function makeWindow(html, url) {
  const dom = new JSDOM(html, { url });
  return loadScripts(dom.window, contentScripts(["agent.js", "main.js"]));
}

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
  const nav = w.GuidedPRGitHub.findTabNav(w.document);
  assert.ok(nav);
  assert.match(nav.innerHTML, /navigation\.files/);
  assert.ok(!nav.innerHTML.includes("Write"));
  assert.equal(w.GuidedPRGitHub.parsePrUrl(new URL("https://github.com/o/r/pull/7/changes")).page, "files");
  assert.equal(w.GuidedPRGitHub.parsePrUrl(new URL("https://github.com/o/r/pull/7/files")).page, "files");
});

test("the GitHub adapter claims github.com PRs only", () => {
  const w = makeWindow("<!doctype html><html><body></body></html>", "https://github.com/o/r/pull/7");
  assert.equal(w.GuidedPRGitHub.parsePrUrl(new URL("https://github.com/o/r/pull/7")).project, "o/r");
  assert.equal(w.GuidedPRGitHub.parsePrUrl(new URL("https://git.example.com/o/r/pull/7")), null);
  assert.equal(w.GuidedPRExt.platformFor(new URL("https://git.example.com/o/r/pull/7")), null);
});

test("parses a unified diff with line numbers, hunks and file status", () => {
  const w = makeWindow("<!doctype html><html><body></body></html>", "https://github.com/o/r/pull/7");
  const files = w.GuidedPRCore.parseUnifiedDiff(DIFF);
  assert.equal(files.length, 2);
  assert.equal(files[0].path, "app/pricing.ts");
  assert.equal(files[0].additions, 2);
  assert.equal(files[0].deletions, 1);
  const fee = files[0].lines.find((l) => l.text === "const fee = 550;");
  assert.equal(fee.newLine, 2);
  assert.equal(files[0].lines.find((l) => l.text === "const fee = 500;").oldLine, 2);
  assert.equal(files[1].status, "removed");
  assert.equal(files[1].path, "app/old.ts");
});

test("a range claims the replaced line's deletion and nothing outside it", () => {
  const w = makeWindow("<!doctype html><html><body></body></html>", "https://github.com/o/r/pull/7");
  const [file] = w.GuidedPRCore.parseUnifiedDiff(DIFF);
  const texts = Array.from(w.GuidedPRCore.claimRange(file, 2, 2), (i) => file.lines[i].text);
  assert.deepEqual(texts, ["const fee = 500;", "const fee = 550;"]);
  const tail = Array.from(w.GuidedPRCore.claimRange(file, 5, 5), (i) => file.lines[i].text);
  assert.deepEqual(tail, ["const extra = 9;"]);
});

test("guide view renders blocks from the diff, coverage and remaining changes", () => {
  const w = makeWindow("<!doctype html><html><body></body></html>", "https://github.com/o/r/pull/7");
  const files = w.GuidedPRCore.parseUnifiedDiff(DIFF);
  const post = {
    author: "octocat",
    guide: {
      commit: "0123456789abcdef0123456789abcdef01234567",
      blocks: [{ title: "Fee amount", chapter: "Fees", description: "Fee rises.", refs: [{ file: "pricing.ts", start: 1, end: 3 }] }],
    },
  };
  const view = w.GuidedPRGuide.buildGuideView(
    w.document, { active: post, warning: null }, files,
    { headSha: post.guide.commit, prKey: "o/r/7", filesHref: "/o/r/pull/7/changes" }
  );
  assert.match(view.textContent, /Fee amount/);
  assert.match(view.textContent, /Remaining changes/);
  // 2 of 5 changed lines are claimed: the fee deletion and addition.
  assert.match(view.querySelector(".gpr-coverage").textContent, /40%.*\(2\/5\)/);
  const blockRows = view.querySelectorAll("#" + view.querySelector(".gpr-block").id + " .gpr-line");
  // a, -fee, +fee, b, then c as context (unchanged lines around a change,
  // as in Files changed) up to the next change, which is not this block's.
  assert.deepEqual(Array.from(blockRows, (r) => r.querySelector(".gpr-code").textContent.trim()),
    ["const a = 1;", "-const fee = 500;", "+const fee = 550;", "const b = 2;", "const c = 3;"]);
  assert.equal(view.querySelectorAll(".gpr-remaining .gpr-file").length, 2);
  assert.equal(view.querySelectorAll(".gpr-outline-item").length, 2);
});

test("a stale Guide commit shows a warning", () => {
  const w = makeWindow("<!doctype html><html><body></body></html>", "https://github.com/o/r/pull/7");
  const files = w.GuidedPRCore.parseUnifiedDiff(DIFF);
  const post = { author: "a", guide: { commit: "abc1234", blocks: [{ title: "T", chapter: "", description: "", refs: [{ file: "app/pricing.ts", start: 1, end: 9 }] }] } };
  const view = w.GuidedPRGuide.buildGuideView(w.document, { active: post, warning: null }, files, { headSha: "ffffffffffffffffffffffffffffffffffffffff", prKey: "k" });
  assert.match(view.textContent, /written for commit abc1234/);
});

test("views mount in the React content area, below the PR header", () => {
  const w = makeWindow(CONVERSATION_REACT, "https://github.com/o/r/pull/7");
  const nav = w.GuidedPRGitHub.findTabNav(w.document);
  const spot = w.GuidedPRGitHub.contentMount(nav);
  assert.match(spot.parent.className, /PageLayoutContent/);
  assert.equal(spot.before.id, "timeline");
  assert.equal(w.GuidedPRGitHub.selectedClass(nav), "selected__abc");
  assert.equal(w.GuidedPRGitHub.nativeTabs(nav).length, 2);
});

test("assets viewer sandboxes HTML and gates external media", () => {
  const w = makeWindow("<!doctype html><html><body></body></html>", "https://github.com/o/r/pull/7/files");
  const post = {
    author: "octocat",
    assets: { assets: [
      { src: "https://cdn.example.org/report.html", title: "Report", kind: "html", caption: "", group: "", loop: false },
      { src: "https://raw.githubusercontent.com/o/r/main/x.png", title: "Shot", kind: "image", caption: "", group: "", loop: false },
    ] },
  };
  const panel = w.GuidedPRAssets.buildAssetsPanel(w.document, { active: post, warning: null });
  assert.match(panel.textContent, /cdn\.example\.org/);
  assert.match(panel.textContent, /has not been loaded/);
  const markdown = w.GuidedPRAssets.renderMarkdown("# Hi\n\n<script>alert(1)</script>");
  assert.ok(!markdown.includes("<script>"));
});

test("diff comes from the same-origin compare endpoint, built from the PR's data", () => {
  const w = makeWindow("<!doctype html><html><body></body></html>", "https://github.com/o/r/pull/7");
  const { refs } = w.GuidedPRGitHub.prData({ pullRequest: { baseBranch: "release/1.x",
    baseSha: "1111111111111111111111111111111111111111", headSha: "2222222222222222222222222222222222222222" } });
  const pr = w.GuidedPRGitHub.parsePrUrl(w.location);
  assert.deepEqual(Array.from(w.GuidedPRGitHub.diffUrls(pr, refs)), [
    "/o/r/compare/release/1.x...2222222222222222222222222222222222222222.diff",
    "/o/r/compare/1111111111111111111111111111111111111111...2222222222222222222222222222222222222222.diff",
  ]);
});

// Two hunks in one file, with unchanged lines before, between and after.
const DIFF_TWO_HUNKS = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1..2 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -3,3 +3,3 @@",
  " three",
  "-four",
  "+FOUR",
  " five",
  "@@ -40,2 +40,3 @@ function tail()",
  " forty",
  "+inserted",
  " fortyone",
  "diff --git a/img/logo.png b/img/logo.png",
  "index 3..4 100644",
  "Binary files a/img/logo.png and b/img/logo.png differ",
  "",
].join("\n");

function twoHunkView(w, refs, extra) {
  const files = w.GuidedPRCore.parseUnifiedDiff(DIFF_TWO_HUNKS);
  const post = { author: "a", guide: { commit: "h".repeat(40), blocks: [{ title: "Both", chapter: "", description: "", refs }] } };
  return w.GuidedPRGuide.buildGuideView(w.document, { active: post, warning: null }, files,
    Object.assign({ headSha: "h".repeat(40), baseSha: "b".repeat(40), pr: w.GuidedPRGitHub.parsePrUrl(w.location), platform: w.GuidedPRGitHub, prKey: "k" }, extra || {}));
}

test("fileGaps finds the unchanged stretches around and between hunks", () => {
  const w = makeWindow("<!doctype html><html><body></body></html>", "https://github.com/o/r/pull/7");
  const [file, image] = w.GuidedPRCore.parseUnifiedDiff(DIFF_TWO_HUNKS);
  const gaps = Array.from(w.GuidedPRCore.fileGaps(file), (g) => [g.before, g.newStart, g.oldStart, g.count]);
  assert.deepEqual(gaps, [[0, 1, 1, 2], [4, 6, 6, 34], [null, 43, 42, null]]);
  assert.equal(w.GuidedPRCore.fileGaps(image).length, 0);
});

test("one block naming a file twice shows one card with an expand row between", () => {
  const w = makeWindow("<!doctype html><html><body></body></html>", "https://github.com/o/r/pull/7");
  const view = twoHunkView(w, [{ file: "src/a.ts", start: 4, end: 4 }, { file: "src/a.ts", start: 41, end: 41 }]);
  const block = view.querySelector(".gpr-block");
  assert.equal(block.querySelectorAll(".gpr-file").length, 1);
  assert.equal(block.querySelector(".gpr-range").textContent, "Line 4, 41");
  // top (expand up), between the hunks (down + up), bottom (expand down)
  const expanders = block.querySelectorAll(".gpr-expander");
  assert.equal(expanders.length, 3);
  assert.deepEqual(Array.from(expanders[1].querySelectorAll(".gpr-expand"), (b) => b.title.split(" (")[0]), ["Expand down", "Expand up"]);
  assert.equal(expanders[1].querySelector(".gpr-expander-text").textContent, "@@ -40,2 +40,3 @@ function tail()");
  // the binary image is named by no block: it shows under Remaining with Before/After previews
  const images = view.querySelectorAll(".gpr-remaining .gpr-binary img");
  assert.deepEqual(Array.from(images, (i) => i.src), [
    "https://github.com/o/r/raw/" + "b".repeat(40) + "/img/logo.png",
    "https://github.com/o/r/raw/" + "h".repeat(40) + "/img/logo.png",
  ]);
});

test("expanding loads unchanged lines from the file with both line numbers", async () => {
  const w = makeWindow("<!doctype html><html><body></body></html>", "https://github.com/o/r/pull/7");
  const lines = Array.from({ length: 45 }, (_, i) => "line " + (i + 1));
  let fetched = null;
  w.fetch = (url) => { fetched = url; return Promise.resolve({ ok: true, text: () => Promise.resolve(lines.join("\n") + "\n") }); };
  const view = twoHunkView(w, [{ file: "src/a.ts", start: 4, end: 4 }]);
  const card = view.querySelector(".gpr-block .gpr-file");
  card.querySelector(".gpr-expand").click(); // top of the card: expand up (whole gap is small)
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fetched, "https://github.com/o/r/raw/" + "h".repeat(40) + "/src/a.ts");
  const expanded = Array.from(card.querySelectorAll(".gpr-line.gpr-expanded"), (tr) => Array.from(tr.children, (td) => td.textContent.trim()));
  assert.deepEqual(expanded.slice(0, 2), [["1", "1", "line 1"], ["2", "2", "line 2"]]);
});

test("split layout pairs deletions with additions side by side", () => {
  const w = makeWindow("<!doctype html><html><body></body></html>", "https://github.com/o/r/pull/7");
  w.localStorage.setItem("gpr:diff-layout", "split");
  const view = twoHunkView(w, [{ file: "src/a.ts", start: 3, end: 5 }]);
  assert.ok(view.classList.contains("gpr-layout-split"));
  const rows = Array.from(view.querySelectorAll(".gpr-block:not(.gpr-leftover) .gpr-diff-split .gpr-line"), (tr) => Array.from(tr.children, (td) => td.textContent.trim()));
  assert.deepEqual(rows, [
    ["3", "three", "3", "three"],
    ["4", "-four", "4", "+FOUR"],
    ["5", "five", "5", "five"],
  ]);
  w.localStorage.removeItem("gpr:diff-layout");
});

test("ignored changes in no block get their own section and don't count", () => {
  const w = makeWindow("<!doctype html><html><body></body></html>", "https://github.com/o/r/pull/7");
  const files = w.GuidedPRCore.parseUnifiedDiff([
    "diff --git a/app/a.ts b/app/a.ts",
    "--- a/app/a.ts",
    "+++ b/app/a.ts",
    "@@ -1,3 +1,6 @@",
    "+import { fee } from \"./fee\";",
    " const a = 1;",
    "-const b = 2;",
    "+const b = fee();",
    "+",
    " const c = 3;",
    "-  return a;",
    "+    return a;",
  ].join("\n") + "\n");
  const post = { author: "octocat", guide: { commit: "0123456789abcdef0123456789abcdef01234567",
    blocks: [{ title: "Fee", chapter: "Fees", description: "Uses fee().", refs: [{ file: "a.ts", start: 3, end: 3 }] }] } };
  const view = w.GuidedPRGuide.buildGuideView(w.document, { active: post, warning: null }, files,
    { headSha: post.guide.commit, prKey: "o/r/7", filesHref: "/o/r/pull/7/changes" });
  // Only -b/+b count, and both are in the block.
  assert.match(view.querySelector(".gpr-coverage").textContent, /100%.*\(2\/2\)/);
  assert.equal(view.querySelector("#gpr-remaining"), null);
  const ignored = view.querySelector("#gpr-ignored");
  assert.match(ignored.textContent, /Ignored changes/);
  assert.match(ignored.textContent, /4 changed lines in no block/);
  const changed = Array.from(ignored.querySelectorAll(".gpr-addition .gpr-code, .gpr-deletion .gpr-code"), (td) => td.textContent.trim());
  assert.deepEqual(changed, ["+import { fee } from \"./fee\";", "+", "-  return a;", "+    return a;"]);
  assert.match(view.querySelector(".gpr-outline").textContent, /4 ignored lines/);
});

function selectedTabs(w) {
  return Array.from(w.document.querySelectorAll("nav a[aria-current=page]"), (a) => a.textContent.trim().split(/\s+/)[0]);
}

test("closing the view gives the selection to the tab of the page now showing", () => {
  const w = makeWindow(CONVERSATION_REACT, "https://github.com/o/r/pull/7");
  const gh = w.GuidedPRGitHub;
  const nav = gh.findTabNav(w.document);
  const ours = gh.addTab(nav, "guide", "Review Guide", "book");
  gh.select(nav, ours);
  assert.deepEqual(selectedTabs(w), ["Review"]);
  w.history.pushState(null, "", "/o/r/pull/7/changes");
  const files = nav.querySelector('a[href$="/changes"]');
  files.classList.add("selected__abc");
  files.setAttribute("aria-current", "page");
  gh.unselect(w.document);
  assert.deepEqual(selectedTabs(w), ["Files"]);
  assert.ok(!nav.querySelector('a[href="/o/r/pull/7"]').classList.contains("selected__abc"));
});

test("closing the view before the page has moved on still picks the page's tab", () => {
  const w = makeWindow(CONVERSATION_REACT, "https://github.com/o/r/pull/7");
  const gh = w.GuidedPRGitHub;
  const nav = gh.findTabNav(w.document);
  gh.select(nav, gh.addTab(nav, "guide", "Review Guide", "book"));
  w.history.pushState(null, "", "/o/r/pull/7/changes/abc123");
  gh.unselect(w.document);
  assert.deepEqual(selectedTabs(w), ["Files"]);
});

test("a tab made before GitHub rendered its counters gets their markup once they exist", () => {
  const html = `<!doctype html><html><body><nav aria-label="Pull request navigation"><ul>
    <li><a data-telemetry-action="pull_requests.navigation.conversation" aria-current="page" href="/o/r/pull/7"><span data-component="text" data-content="Overview">Overview</span></a></li>
    <li><a data-telemetry-action="pull_requests.navigation.files" href="/o/r/pull/7/changes"><span data-component="text" data-content="Files changed">Files changed</span></a></li>
  </ul></nav></body></html>`;
  const w = makeWindow(html, "https://github.com/o/r/pull/7");
  const gh = w.GuidedPRGitHub;
  const nav = gh.findTabNav(w.document);
  const tab = gh.addTab(nav, "guide", "Review Guide", "book");
  gh.setTabCount(tab, 4);
  assert.equal(tab.querySelector(".gpr-counter").className, "Counter gpr-counter");
  nav.querySelector('a[href$="/changes"]').insertAdjacentHTML("beforeend",
    '<span data-component="counter"><span aria-hidden="true" data-component="CounterLabel" class="prc-CounterLabel-x">3</span><span class="prc-VisuallyHidden-y">&nbsp;(3)</span></span>');
  gh.setTabCount(tab, 4);
  const wrapper = tab.querySelector('[data-component="counter"]');
  assert.ok(wrapper);
  assert.equal(wrapper.querySelector(".gpr-counter").textContent, "4");
  assert.equal(wrapper.querySelector('[class*="VisuallyHidden"]').textContent, " (4)");
  assert.equal(tab.querySelectorAll(".gpr-counter").length, 1);
});
