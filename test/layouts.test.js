/* The whole content script (main.js included) on pages captured from
   GitHub's three PR layouts, with the network mocked: tabs, placeholders,
   views and switching, without a browser or GitHub. The fixtures come from
   tools/capture-fixtures.js; tools/e2e.js covers the same in real Firefox. */
const test = require("node:test");
const { loadScripts } = require("./scripts.js");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const fs = require("node:fs");
const path = require("node:path");

const FIXTURES = path.join(__dirname, "fixtures");
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), "utf8");
const COMMENTS = JSON.parse(fixture("issue-comments-pr9.json"));
const HEADER = JSON.parse(fixture("header-pr9.json"));
const PR = "https://github.com/hadde-bauer/guided-pr-tabs/pull/9";

// PR 9's Guide links "checkout.css · lines 20–30".
const DIFF = [
  "diff --git a/sample/app/checkout.css b/sample/app/checkout.css",
  "index 1111111..2222222 100644",
  "--- a/sample/app/checkout.css",
  "+++ b/sample/app/checkout.css",
  "@@ -18,6 +18,8 @@ .checkout {",
  " .confirm {",
  "-  background: #2da44e;",
  "+  background: #1f6feb;",
  "+  border-color: #1f6feb;",
  "   color: #fff;",
  " }",
  "+.confirm:hover { opacity: .9; }",
  " .cancel {",
  "",
].join("\n");

const LAYOUTS = {
  overview: { page: "overview-pr9.html", url: PR, conversationTab: "Overview", listItems: true },
  react: { page: "react-pr9.html", url: PR, conversationTab: "Conversation", listItems: false },
  loggedout: { page: "loggedout-pr9.html", url: PR, conversationTab: "Conversation", listItems: false },
  "classic files": { page: "classic-files-pr9.html", url: PR + "/files", conversationTab: "Files changed", listItems: false },
};

// Each test's windows close afterwards: their timers (retry backoff) would
// keep the test process alive.
const open = [];
test.afterEach(() => { while (open.length) open.pop().close(); });

function load(layout, options) {
  const L = LAYOUTS[layout];
  const dom = new JSDOM(fixture(L.page), { url: L.url, pretendToBeVisual: true, runScripts: "outside-only" });
  const w = dom.window;
  open.push(w);
  const calls = [];
  w.fetch = async (input, init) => {
    const url = new URL(String(input), w.location.href);
    calls.push(url.pathname);
    const text = (body, type) => ({
      ok: true, status: 200,
      text: async () => body,
      json: async () => JSON.parse(body),
      headers: { get: () => type },
    });
    const data = /\/pull\/9\/page_data\/(header|issue_comments)$/.exec(url.pathname);
    if (data) {
      if (options && options.fails === data[1]) return { ok: false, status: 503, text: async () => "", json: async () => null };
      assert.equal(init.headers["X-Requested-With"], "XMLHttpRequest");
      const body = data[1] === "header" ? HEADER
        : options && options.comments ? options.comments() : COMMENTS;
      return text(JSON.stringify(body), "application/json");
    }
    // Merged PRs: the head is already in the base branch, so the
    // branch compare is empty.
    if (options && options.emptyBranchCompare && /\/compare\/main\.\.\./.test(url.pathname)) return text("", "text/plain");
    if (/\.diff$|\/compare\//.test(url.pathname)) return text(DIFF, "text/plain");
    return { ok: false, status: 404, text: async () => "", json: async () => null };
  };
  w.HTMLElement.prototype.scrollIntoView = function () {};
  // With a port: the extension's background script (for the agent button).
  if (options && options.port) w.browser = { runtime: { connect: () => options.port, getURL: (p) => "moz-extension://x/" + p } };
  if (options && options.before) options.before(w);
  loadScripts(w, options && options.port ? [] : ["agent.js"]);
  return { w, doc: w.document, calls, L };
}

async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > end) throw new Error("timed out waiting for " + fn.toString());
    await new Promise((r) => setTimeout(r, 25));
  }
}

const label = (a) => {
  const textEl = a.querySelector('[data-component="text"]');
  return (textEl ? textEl.textContent : Array.from(a.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ")).trim();
};
const current = (doc) => Array.from(doc.querySelectorAll('a[aria-current="page"]')).map((a) => a.getAttribute("data-gpr") || label(a));

for (const layout of Object.keys(LAYOUTS)) {
  test(layout + ": Guide and Assets tabs follow the native tabs and look like them", async () => {
    const { w, doc, L } = load(layout);
    const tabs = await until(() => doc.querySelectorAll(".gpr-tab").length === 2 && doc.querySelectorAll(".gpr-tab"));
    const nav = w.GuidedPRGitHub.findTabNav(doc);
    const natives = w.GuidedPRGitHub.nativeTabs(nav);
    assert.equal(natives.length, 4);
    assert.deepEqual(Array.from(tabs).map((t) => t.getAttribute("data-gpr")), ["guide", "assets"]);
    assert.deepEqual(Array.from(tabs).map(label), ["Review Guide", "Review Assets"]);
    assert.deepEqual(Array.from(tabs).map((t) => t.querySelector(".gpr-counter").textContent), ["1", "2"]);
    const last = natives[natives.length - 1];
    for (const tab of tabs) {
      assert.ok(last.compareDocumentPosition(tab) & w.Node.DOCUMENT_POSITION_FOLLOWING, "after the native tabs");
      assert.ok(tab.querySelector("svg.gpr-icon"), "has an icon");
      assert.equal(tab.hasAttribute("data-telemetry-action"), false);
      assert.equal(tab.getAttribute("aria-current"), null);
      assert.equal(tab.querySelectorAll("[id]").length, 0, "no duplicated ids");
      assert.equal(tab.parentElement.tagName === "LI", L.listItems);
      assert.ok(!/(^|\s)selected/.test(tab.getAttribute("class")));
    }
    if (L.listItems) {
      // Overview: the label lives in data-content too (it sizes the bold
      // selected text), and the screen-reader count follows the counter.
      assert.equal(tabs[0].querySelector('[data-component="text"]').getAttribute("data-content"), "Review Guide");
      const hidden = tabs[0].querySelector('[class*="VisuallyHidden"]');
      if (hidden) assert.equal(hidden.textContent, "\u00a0(1)");
      assert.equal(tabs[0].parentElement.classList.contains("gpr-tab-item"), true);
    }
    assert.deepEqual(current(doc), [L.conversationTab]);
  });

  test(layout + ": Guide and Assets open in place and close via the native tab", async () => {
    const { w, doc, L } = load(layout);
    const guideTab = await until(() => doc.querySelector('[data-gpr="guide"]'));
    guideTab.click();
    const view = await until(() => doc.querySelector("#gpr-guide-panel .gpr-block"));
    assert.equal(w.location.hash, "#guide");
    assert.deepEqual(current(doc), ["guide"]);
    assert.ok(doc.querySelector(".gpr-view").closest('[class*="PageLayoutContent"], main'), "mounted in the content area");
    assert.ok(view.querySelectorAll(".gpr-line").length > 0, "diff lines");
    doc.querySelector('[data-gpr="assets"]').click();
    await until(() => doc.querySelector("#gpr-assets-panel"));
    assert.equal(doc.querySelectorAll(".gpr-view").length, 1);
    assert.deepEqual(current(doc), ["assets"]);
    assert.equal(doc.querySelectorAll(".gpr-rail-item").length, 2);
    // The native tab of the page that is showing: close, stay, restore.
    const native = Array.from(doc.querySelectorAll("a[href]:not(.gpr-tab)")).find((a) => label(a).startsWith(L.conversationTab));
    native.click();
    assert.equal(doc.querySelector(".gpr-view"), null);
    assert.equal(w.location.hash, "");
    assert.deepEqual(current(doc), [L.conversationTab]);
    assert.equal(doc.documentElement.classList.contains("gpr-view-open"), false);
  });

  test(layout + ": posts come from the comments data, the page only places them", async () => {
    const { w, doc, calls } = load(layout);
    await until(() => doc.querySelectorAll(".gpr-tab").length === 2);
    assert.ok(calls.includes("/hadde-bauer/guided-pr-tabs/pull/9/page_data/issue_comments"));
    if (layout === "classic files") {
      assert.equal(doc.querySelectorAll(".gpr-placeholder").length, 0, "no placeholders outside the conversation");
      return;
    }
    const holder = await until(() => doc.querySelector(".gpr-placeholder"));
    assert.equal(doc.querySelectorAll(".gpr-placeholder").length, 1);
    assert.equal(holder.id, "gpr-ph-issuecomment-7876638099");
    assert.match(holder.textContent, /hadde-bauer posted a Guide \(1 block\) and Assets \(2 files\)/);
    const source = holder.nextElementSibling;
    assert.equal(source.id, "issuecomment-7876638099");
    assert.ok(source.classList.contains("gpr-source-hidden"));
    Array.from(holder.querySelectorAll("button")).find((b) => b.textContent === "Show source").click();
    assert.ok(!source.classList.contains("gpr-source-hidden"));
    Array.from(holder.querySelectorAll("button")).find((b) => b.textContent === "Open Review Guide").click();
    await until(() => doc.querySelector("#gpr-guide-panel"));
    assert.equal(w.location.hash, "#guide-7876638099", "the placeholder opens its own version");
  });
}

test("a #guide link opens the Guide on load, and Back closes it again", async () => {
  const { w, doc } = load("overview");
  await until(() => doc.querySelector('[data-gpr="guide"]'));
  w.history.pushState(null, "", w.location.pathname + "#guide");
  w.dispatchEvent(new w.HashChangeEvent("hashchange"));
  await until(() => doc.querySelector("#gpr-guide-panel .gpr-block"));
  assert.deepEqual(current(doc), ["guide"]);
  w.history.pushState(null, "", w.location.pathname);
  w.dispatchEvent(new w.PopStateEvent("popstate"));
  await until(() => !doc.querySelector(".gpr-view"));
  assert.deepEqual(current(doc), ["Overview"]);
});

test("React re-rendering the nav brings the tabs back, once", async () => {
  const { w, doc } = load("overview");
  await until(() => doc.querySelectorAll(".gpr-tab").length === 2);
  const list = w.GuidedPRGitHub.findTabNav(doc).querySelector("ul") || w.GuidedPRGitHub.findTabNav(doc);
  list.querySelectorAll(".gpr-tab-item").forEach((li) => li.remove());
  await until(() => doc.querySelectorAll(".gpr-tab").length === 2);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(doc.querySelectorAll(".gpr-tab").length, 2);
  assert.equal(doc.querySelectorAll(".gpr-tab-item").length, 2);
});

test("comments data: hidden comments are skipped, the PR author is trusted", () => {
  const { w, doc } = load("overview");
  const items = COMMENTS.concat([
    Object.assign({}, COMMENTS[0], { id: "1", isHidden: true }),
    Object.assign({}, COMMENTS[0], { id: "2", authorLogin: "stranger", authorAssociation: "NONE", createdAt: "2030-01-01T00:00:00Z" }),
    Object.assign({}, COMMENTS[0], { id: "3", authorLogin: "hadde-bauer", authorAssociation: "CONTRIBUTOR", createdAt: "2029-01-01T00:00:00Z" }),
  ]);
  const posts = w.GuidedPRGitHub.collectPosts(w.GuidedPRGitHub.prData(HEADER), items);
  assert.deepEqual(Array.from(posts, (p) => p.id), ["issuecomment-7876638099", "issuecomment-3", "issuecomment-2"]);
  assert.deepEqual(Array.from(posts, (p) => p.order), [0, 1, 2]);
  assert.deepEqual(Array.from(posts, (p) => p.trusted), [true, true, false]);
  // A stranger's newer Guide does not replace the trusted one.
  assert.equal(w.GuidedPRCore.selectVersion(posts, "guide").active.id, "issuecomment-3");
  assert.deepEqual(JSON.parse(JSON.stringify(w.GuidedPRGitHub.prData(HEADER).refs)), {
    baseBranch: "main", baseSha: "f9da306c4d72d55e78edecc2780971caf1c1a213", headSha: "36a68291b30551e91db6e5117c2070f6bdccffe5" });
  assert.throws(() => w.GuidedPRGitHub.prData({}), /unexpected PR data/);
});

for (const layout of ["overview", "loggedout"]) {
  test(layout + ": the PR description is no post: not even fetched, no placeholder at it", async () => {
    const { doc, calls } = load(layout, { comments: () => [] });
    const tab = await until(() => doc.querySelector('[data-gpr="guide"]'));
    await until(() => calls.some((p) => p.endsWith("/page_data/issue_comments")));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(tab.querySelector(".gpr-counter").textContent, "0");
    assert.equal(doc.querySelectorAll(".gpr-placeholder").length, 0);
    assert.ok(!calls.some((p) => p.endsWith("/page_data/description")));
  });
}

test("a PR without posts: both tabs counting 0, empty states with a way to get one", async () => {
  const listeners = [];
  const port = { postMessage() {}, onMessage: { addListener: (fn) => listeners.push(fn) }, disconnect() {} };
  const broken = Object.assign({}, COMMENTS[0], { id: "5", body: "## Guide\n\n#### Broken\n\nNo links.\n" });
  const { w, doc } = load("overview", { port, comments: () => [broken] });
  const tabs = await until(() => doc.querySelectorAll(".gpr-tab").length === 2 && doc.querySelectorAll(".gpr-tab"));
  assert.deepEqual(Array.from(tabs).map(label), ["Review Guide", "Review Assets"]);
  assert.deepEqual(Array.from(tabs, (t) => t.querySelector(".gpr-counter").textContent), ["0", "0"]);
  assert.deepEqual(Array.from(tabs, (t) => t.querySelector(".gpr-counter").hidden), [false, false]);
  tabs[0].click();
  const guide = await until(() => doc.querySelector("#gpr-guide-panel.gpr-view .gpr-empty-state"));
  assert.match(guide.textContent, /No Review Guide yet/);
  assert.match(guide.querySelector(".gpr-flash-warn").textContent, /latest Guide post by @hadde-bauer could not be used/);
  assert.equal(guide.querySelector(".gpr-regenerate").textContent, "Generate Guide locally");
  assert.equal(w.location.hash, "#guide");
  tabs[1].click();
  const assets = await until(() => doc.querySelector("#gpr-assets-panel .gpr-empty-state"));
  assert.match(assets.textContent, /No Review Assets yet/);
  assert.equal(assets.querySelector("button"), null);
});

test("an empty branch compare (merged PR) falls through to the commit compare", async () => {
  const { doc, calls } = load("overview", { emptyBranchCompare: true });
  (await until(() => doc.querySelector('[data-gpr="guide"]'))).click();
  const view = await until(() => doc.querySelector("#gpr-guide-panel .gpr-block") && doc.querySelector("#gpr-guide-panel"));
  assert.ok(view.querySelectorAll(".gpr-line").length > 0);
  assert.ok(calls.some((p) => /compare\/main\.\.\./.test(p)));
  assert.ok(calls.some((p) => /compare\/f9da306c4d72d55e78edecc2780971caf1c1a213\.\.\./.test(p)));
  assert.equal(view.querySelectorAll(".gpr-flash-warn").length, 0);
});

test("while GitHub fails, its data is not fetched on every DOM change", async () => {
  const { doc, calls } = load("overview", { fails: "header" });
  const main = doc.querySelector("main") || doc.body;
  for (let i = 0; i < 20; i++) {
    main.appendChild(doc.createElement("span"));
    await new Promise((r) => setTimeout(r, 60));
  }
  const pageLoads = calls.filter((p) => p.endsWith("/page_data/header")).length;
  assert.ok(pageLoads >= 1 && pageLoads <= 2, "page loads: " + pageLoads);
  assert.equal(doc.querySelectorAll(".gpr-tab").length, 0);
});

test("a regenerated Guide replaces the open one in place, also when GitHub's data lags", async () => {
  const listeners = [];
  const port = { postMessage() {}, onMessage: { addListener: (fn) => listeners.push(fn) }, disconnect() {} };
  const fresh = {
    id: "7999999999", authorAssociation: "OWNER", authorLogin: "hadde-bauer", isHidden: false, createdAt: "2026-12-21T09:00:00+01:00",
    url: PR + "#issuecomment-7999999999",
    body: "## Guide\n\n#### Regenerated block\n\nNew text.\n\nChanges:\n\n- [sample/app/checkout.css \u00b7 lines 20\u201330](" + PR + "/files)\n",
  };
  let posted = false;
  let lag = 1; // the first answer after posting still lacks the comment
  const { w, doc, calls } = load("overview", { port, comments: () => (posted && lag-- <= 0 ? COMMENTS.concat([fresh]) : COMMENTS) });
  await until(() => doc.querySelector('[data-gpr="guide"]'));
  w.history.pushState(null, "", w.location.pathname + "#guide");
  w.dispatchEvent(new w.HashChangeEvent("hashchange"));
  await until(() => doc.querySelector("#gpr-guide-panel .gpr-block"));
  const before = Array.from(doc.querySelectorAll("#gpr-guide-panel .gpr-outline-item"), (n) => n.textContent.trim());
  assert.ok(!before.some((t) => /Regenerated block/.test(t)));
  await until(() => listeners.length);

  posted = true;
  const requests = calls.filter((p) => p.endsWith("/issue_comments")).length;
  listeners.forEach((fn) => fn({ type: "state", state: { status: "done", finishedAt: 1, commentUrl: fresh.url, warnings: [], blocks: 1 } }));
  await until(() => /Regenerated block/.test((doc.querySelector("#gpr-guide-panel .gpr-outline") || {}).textContent || ""), 8000);
  assert.ok(calls.filter((p) => p.endsWith("/issue_comments")).length >= requests + 2, "asked again after the lagging answer");
  assert.equal(w.location.hash, "#guide", "still on the Guide");
  assert.deepEqual(current(doc), ["guide"]);
});

// PR 9 with a second, newer Guide: comment 7876638099 becomes the older version.
const NEWER = Object.assign({}, COMMENTS[0], {
  id: "7900000001", createdAt: "2026-12-21T09:00:00+01:00", url: PR + "#issuecomment-7900000001",
  body: "## Guide\n\n#### Newer block\n\nNew text.\n\n#### Another block\n\nMore.\n\n- [sample/app/checkout.css \u00b7 lines 20\u201330](" + PR + "/files)\n",
});
const BROKEN = Object.assign({}, COMMENTS[0], { id: "7900000002", createdAt: "2026-12-22T09:00:00+01:00", body: "## Guide\n\n#### Broken\n\nNo links.\n" });
const PLAIN = Object.assign({}, COMMENTS[0], { id: "7900000003", createdAt: "2026-12-20T09:00:00+01:00", body: "Looks good to me." });

const outline = (doc) => (doc.querySelector("#gpr-guide-panel .gpr-outline") || {}).textContent || "";
const notice = (doc) => { const n = doc.querySelector("#gpr-guide-panel .gpr-version-notice"); return n ? n.textContent : null; };

test("versions: #guide is the latest, #guide-<comment> an older one with a notice; the menu and the tab switch back", async () => {
  const { w, doc } = load("overview", { comments: () => COMMENTS.concat([NEWER]) });
  const tab = await until(() => doc.querySelector('[data-gpr="guide"]'));
  assert.equal(tab.getAttribute("href"), "/hadde-bauer/guided-pr-tabs/pull/9#guide");
  assert.equal(tab.querySelector(".gpr-counter").textContent, "2", "the latest Guide's blocks");
  w.history.pushState(null, "", w.location.pathname + "#guide-7876638099");
  w.dispatchEvent(new w.HashChangeEvent("hashchange"));
  await until(() => /Confirm button colour/.test(outline(doc)));
  assert.match(notice(doc), /viewing an older Guide post \(version 1 of 2, by @hadde-bauer/);
  assert.deepEqual(current(doc), ["guide"]);
  assert.equal(tab.querySelector(".gpr-counter").textContent, "2", "the counter stays on the latest");
  const picker = doc.querySelector("#gpr-guide-panel .gpr-toolbar-title .gpr-version-button");
  assert.equal(picker.textContent, "Version 1 of 2");
  picker.click();
  const items = Array.from(doc.querySelectorAll(".gpr-version-item"));
  assert.deepEqual(items.map((i) => i.getAttribute("data-gpr-version")), ["7900000001", "7876638099"], "newest first");
  assert.deepEqual(items.map((i) => i.getAttribute("aria-checked")), ["false", "true"]);
  assert.match(items[0].textContent, /Version 2Latest/);
  assert.equal(items[0].getAttribute("href"), "/hadde-bauer/guided-pr-tabs/pull/9#guide");
  assert.equal(items[1].getAttribute("href"), "/hadde-bauer/guided-pr-tabs/pull/9#guide-7876638099");
  // In the open menu, keys belong to the menu: x does not mark the block, Up moves.
  assert.equal(doc.activeElement, items[1], "the open version has focus");
  const press = (key) => doc.activeElement.dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  press("x");
  assert.match(doc.querySelector(".gpr-reviewed-count").textContent, /^0 \//);
  press("ArrowUp");
  assert.equal(doc.activeElement, items[0]);
  items[0].click();
  await until(() => /Newer block/.test(outline(doc)));
  assert.equal(w.location.hash, "#guide");
  assert.equal(notice(doc), null);
  assert.equal(doc.querySelector(".gpr-version-button").textContent, "Version 2 of 2 (latest)");
  // Back: the older version again; the tab: the latest again.
  w.history.back();
  await until(() => /Confirm button colour/.test(outline(doc)));
  assert.equal(w.location.hash, "#guide-7876638099");
  tab.click();
  await until(() => /Newer block/.test(outline(doc)));
  assert.equal(w.location.hash, "#guide");
  // The notice's Show latest does the same.
  w.history.pushState(null, "", w.location.pathname + "#guide-7876638099");
  w.dispatchEvent(new w.HashChangeEvent("hashchange"));
  await until(() => notice(doc));
  Array.from(doc.querySelectorAll(".gpr-version-notice button")).find((b) => b.textContent === "Show latest").click();
  await until(() => /Newer block/.test(outline(doc)) && !notice(doc));
  assert.equal(w.location.hash, "#guide");
});

test("versions: each placeholder opens its own version", async () => {
  const { w, doc } = load("overview", { comments: () => COMMENTS.concat([NEWER]) });
  await until(() => doc.querySelector('[data-gpr="guide"]'));
  // Only comments the page shows get placeholders: the fixture page has the older one.
  const holder = await until(() => doc.querySelector("#gpr-ph-issuecomment-7876638099"));
  holder.querySelector('[data-gpr-open="guide"]').click();
  await until(() => /Confirm button colour/.test(outline(doc)));
  assert.equal(w.location.hash, "#guide-7876638099");
  assert.match(notice(doc), /older Guide post/);
  holder.querySelector('[data-gpr-open="assets"]').click();
  await until(() => doc.querySelector("#gpr-assets-panel"));
  assert.equal(w.location.hash, "#assets-7876638099");
  assert.equal(doc.querySelector("#gpr-assets-panel .gpr-version-notice"), null, "the only Assets post is the latest");
  assert.equal(doc.querySelector("#gpr-assets-panel .gpr-version-button"), null, "no menu for a single version");
});

test("versions: a missing or broken comment shows the latest with a notice", async () => {
  const { w, doc } = load("overview", { comments: () => COMMENTS.concat([NEWER, BROKEN, PLAIN]) });
  await until(() => doc.querySelector('[data-gpr="guide"]'));
  w.history.pushState(null, "", w.location.pathname + "#guide-123");
  w.dispatchEvent(new w.HashChangeEvent("hashchange"));
  await until(() => notice(doc));
  assert.match(notice(doc), /^There is no comment 123 on this pull request, so the latest version is shown\.$/);
  assert.match(outline(doc), /Newer block/);
  // Latest in the menu: the plain #guide, without the notice (the same post).
  doc.querySelector(".gpr-version-button").click();
  doc.querySelector(".gpr-version-item[aria-checked=true]").click();
  await until(() => !notice(doc));
  assert.equal(w.location.hash, "#guide");
  w.history.pushState(null, "", w.location.pathname + "#guide-7900000002");
  w.dispatchEvent(new w.HashChangeEvent("hashchange"));
  await until(() => /could not be read/.test(notice(doc) || ""));
  assert.match(notice(doc), /The Guide post in comment 7900000002 could not be read/);
  assert.equal(doc.querySelectorAll("#gpr-guide-panel .gpr-flash-warn").length, 1, "the newer broken one is that same post");
  assert.equal(doc.querySelector("#gpr-guide-panel .gpr-version-notice button"), null, "the latest shows: no Show latest");
  w.history.pushState(null, "", w.location.pathname + "#guide-7900000003");
  w.dispatchEvent(new w.HashChangeEvent("hashchange"));
  await until(() => /7900000003/.test(notice(doc) || ""));
  assert.match(notice(doc), /^Comment 7900000003 is not a Guide post, so the latest version is shown\.$/);
  // The broken one is listed, greyed out and not a link.
  doc.querySelector(".gpr-version-button").click();
  const broken = doc.querySelector('.gpr-version-item[data-gpr-version="7900000002"]');
  assert.equal(broken.tagName, "SPAN");
  assert.equal(broken.getAttribute("aria-disabled"), "true");
  // On the latest, the newer broken one is the usual warning.
  w.history.pushState(null, "", w.location.pathname + "#guide-7876638099");
  w.dispatchEvent(new w.HashChangeEvent("hashchange"));
  await until(() => /Confirm button colour/.test(outline(doc)));
  assert.equal(w.location.hash, "#guide-7876638099");
  assert.equal(doc.querySelectorAll("#gpr-guide-panel .gpr-flash-warn").length, 1, "only the older-version notice");
  w.history.pushState(null, "", w.location.pathname + "#guide");
  w.dispatchEvent(new w.HashChangeEvent("hashchange"));
  await until(() => /Newer block/.test(outline(doc)));
  assert.match(doc.querySelector("#gpr-guide-panel .gpr-flash-warn").textContent, /A newer Guide post by @hadde-bauer could not be read/);
});

for (const layout of ["overview", "react"]) {
  test(layout + ": View in Files changed closes the view and hands the selection to Files changed", async () => {
    const { w, doc } = load(layout);
    (await until(() => doc.querySelector('[data-gpr="guide"]'))).click();
    const link = await until(() => doc.querySelector("#gpr-guide-panel .gpr-file-link"));
    let defaultPrevented = null;
    doc.addEventListener("click", (event) => { defaultPrevented = event.defaultPrevented; event.preventDefault(); });
    link.click();
    assert.equal(defaultPrevented, false, "the page's router gets the click");
    assert.ok(doc.querySelector(".gpr-view"), "still attached while the click is handled");
    await until(() => !doc.querySelector(".gpr-view"));
    assert.deepEqual(current(doc), ["Files changed"]);
    assert.equal(w.location.hash, "#guide", "Back returns to the Guide");
  });
}

test("Ctrl/Cmd+click on a tab leaves it to the browser; on a native tab the view stays", async () => {
  const { doc } = load("react");
  const guideTab = await until(() => doc.querySelector('[data-gpr="guide"]'));
  const ctrl = new doc.defaultView.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true });
  guideTab.dispatchEvent(ctrl);
  assert.equal(ctrl.defaultPrevented, false);
  assert.equal(doc.querySelector(".gpr-view"), null);
  guideTab.click();
  await until(() => doc.querySelector("#gpr-guide-panel"));
  const commits = Array.from(doc.querySelectorAll("a[href]:not(.gpr-tab)")).find((a) => label(a).startsWith("Commits"));
  const meta = new doc.defaultView.MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
  doc.addEventListener("click", (event) => event.preventDefault(), { once: true });
  commits.dispatchEvent(meta);
  assert.ok(doc.querySelector(".gpr-view"));
  assert.deepEqual(current(doc), ["guide"]);
});

test("a narrow tab bar: short labels, then no icons; the long labels come back with room", async () => {
  const { w, doc } = load("react");
  await until(() => doc.querySelectorAll(".gpr-tab").length === 2);
  const nav = w.GuidedPRGitHub.findTabNav(doc);
  const width = () => Array.from(nav.querySelectorAll("a")).reduce((sum, a) => {
    const icon = a.classList.contains("gpr-tab") && Number(a.getAttribute("data-gpr-fit") || 0) >= 2 ? 0 : 24;
    return sum + label(a).length * 8 + icon + 40;
  }, 0);
  const full = width();
  let room = full;
  Object.defineProperty(nav, "clientWidth", { get: () => room });
  Object.defineProperty(nav, "scrollWidth", { get: () => Math.max(room, width()) });
  w.document.createRange = () => ({ selectNodeContents() {}, getBoundingClientRect: () => ({ width: width() }) });
  const labels = () => Array.from(doc.querySelectorAll(".gpr-tab"), label);
  const resize = async (to) => {
    room = to;
    w.dispatchEvent(new w.Event("resize"));
    await new Promise((r) => setTimeout(r, 400));
  };
  await resize(full - 60);
  assert.deepEqual(labels(), ["Guide", "Assets"]);
  assert.equal(doc.querySelector(".gpr-tab").getAttribute("data-gpr-fit"), "1");
  assert.equal(doc.querySelector(".gpr-tab").title, "Review Guide");
  await resize(full - 140);
  assert.equal(doc.querySelector(".gpr-tab").getAttribute("data-gpr-fit"), "2");
  await resize(full);
  assert.deepEqual(labels(), ["Review Guide", "Review Assets"]);
  assert.equal(doc.querySelector(".gpr-tab").hasAttribute("data-gpr-fit"), false);
});

test("placeholders tell versions apart; a post that could not be read stays in sight", async () => {
  const { doc } = load("overview", { comments: () => COMMENTS.concat([NEWER, BROKEN]) });
  await until(() => doc.querySelector(".gpr-placeholder"));
  const first = doc.getElementById("issuecomment-7876638099");
  for (const id of ["7900000001", "7900000002"]) {
    const comment = doc.createElement("div");
    comment.id = "issuecomment-" + id;
    first.parentElement.appendChild(comment);
  }
  await until(() => doc.querySelectorAll(".gpr-placeholder").length === 3);
  const line = (id) => doc.querySelector("#gpr-ph-issuecomment-" + id + " .gpr-placeholder-line").textContent;
  assert.equal(line("7876638099"), " posted a Guide (1 block; version 1 of 2) and Assets (2 files)");
  assert.equal(line("7900000001"), " posted a Guide (2 blocks; latest of 2)");
  assert.match(line("7900000002"), /^ posted a Guide that could not be read \(.+\)$/);
  assert.equal(doc.querySelector("#gpr-ph-issuecomment-7900000002 button"), null);
  assert.ok(!doc.getElementById("issuecomment-7900000002").classList.contains("gpr-source-hidden"));
});

test("a permalink to a post behind its placeholder scrolls to the placeholder", async () => {
  const { w, doc } = load("overview");
  const holder = await until(() => doc.querySelector(".gpr-placeholder"));
  const scrolled = [];
  w.HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this.id); };
  w.history.pushState(null, "", w.location.pathname + "#issuecomment-7876638099");
  w.dispatchEvent(new w.HashChangeEvent("hashchange"));
  await until(() => scrolled.length);
  assert.deepEqual(scrolled, [holder.id]);
  w.dispatchEvent(new w.HashChangeEvent("hashchange"));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(scrolled.length, 1, "once per address");
});

test("the picked asset comes back with its history entry; expanded lines come back with the Guide", async () => {
  const { w, doc } = load("overview");
  (await until(() => doc.querySelector('[data-gpr="assets"]'))).click();
  const items = await until(() => doc.querySelectorAll(".gpr-rail-item").length === 2 && doc.querySelectorAll(".gpr-rail-item"));
  items[1].click();
  assert.ok(w.history.state.gprAsset);
  doc.querySelector('[data-gpr="guide"]').click();
  await until(() => doc.querySelector("#gpr-guide-panel .gpr-block"));
  assert.equal(w.history.state && w.history.state.gprAsset, undefined, "not carried to the Guide's entry");
  const rows = () => doc.querySelectorAll("#gpr-guide-panel .gpr-block:not(.gpr-leftover) .gpr-line").length;
  const before = rows();
  const expand = doc.querySelector("#gpr-guide-panel .gpr-block:not(.gpr-leftover) .gpr-expand");
  if (expand) {
    expand.click();
    await until(() => rows() > before);
  }
  const expanded = rows();
  w.history.back();
  await until(() => doc.querySelector("#gpr-assets-panel"));
  assert.equal(doc.querySelectorAll(".gpr-rail-item")[1].getAttribute("aria-current"), "true");
  w.history.forward();
  await until(() => doc.querySelector("#gpr-guide-panel .gpr-block"));
  assert.equal(rows(), expanded);
});

test("Back finds the picked asset though GitHub replaced the entry's state after the pick", async () => {
  const { w, doc } = load("overview");
  (await until(() => doc.querySelector('[data-gpr="assets"]'))).click();
  const items = await until(() => doc.querySelectorAll(".gpr-rail-item").length === 2 && doc.querySelectorAll(".gpr-rail-item"));
  items[1].click();
  w.history.replaceState({ turbo: {} }, "");
  doc.querySelector('[data-gpr="guide"]').click();
  await until(() => doc.querySelector("#gpr-guide-panel .gpr-block"));
  w.history.back();
  await until(() => doc.querySelector("#gpr-assets-panel .gpr-rail-item"));
  assert.equal(doc.querySelectorAll(".gpr-rail-item")[1].getAttribute("aria-current"), "true");
});

test("a reload shows the same asset again, though GitHub dropped our history state; a new visit starts at the first", async () => {
  const first = load("overview");
  (await until(() => first.doc.querySelector('[data-gpr="assets"]'))).click();
  const items = await until(() => first.doc.querySelectorAll(".gpr-rail-item").length === 2 && first.doc.querySelectorAll(".gpr-rail-item"));
  items[1].click();
  const shown = first.w.sessionStorage.getItem("gpr:asset-shown");
  const visit = async (type, hash) => {
    const { w, doc } = load("overview", { before: (w) => {
      w.sessionStorage.setItem("gpr:asset-shown", shown);
      w.history.replaceState({ turbo: {} }, "", w.location.pathname + hash);
      w.performance.getEntriesByType = () => [{ type }];
    } });
    if (hash !== "#assets") (await until(() => doc.querySelector('[data-gpr="assets"]'))).click();
    const rail = await until(() => doc.querySelectorAll(".gpr-rail-item").length === 2 && doc.querySelectorAll(".gpr-rail-item"));
    return { selected: Array.from(rail).findIndex((b) => b.getAttribute("aria-current") === "true"), state: w.history.state };
  };
  const reloaded = await visit("reload", "#assets");
  assert.equal(reloaded.selected, 1);
  assert.equal(reloaded.state.gprAsset, JSON.parse(shown).src);
  assert.equal((await visit("navigate", "#assets")).selected, 0);
  assert.equal((await visit("reload", "#guide")).selected, 0);
});
