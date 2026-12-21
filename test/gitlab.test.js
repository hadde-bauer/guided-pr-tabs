/* The GitLab adapter, and the whole content script on merge request !3
   captured from the local GitLab (tools/capture-gitlab-fixtures.js), with
   the REST API mocked from the captured JSON. */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { JSDOM } = require("jsdom");
const fs = require("node:fs");
const path = require("node:path");
const { loadScripts } = require("./scripts.js");

const FIXTURES = path.join(__dirname, "fixtures");
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), "utf8");
const json = (name) => JSON.parse(fixture(name));
const MR = json("gitlab-mr-mr3.json");
const DISCUSSIONS = json("gitlab-discussions-mr3.json");
const DIFF = fixture("gitlab-mr3.diff");
const URL_MR = "http://127.0.0.1:8929/root/guided-pr-tabs/-/merge_requests/3";
const API = "/api/v4/projects/root%2Fguided-pr-tabs";

/* Objects from the jsdom window, comparable with deepEqual. */
const plain = (x) => JSON.parse(JSON.stringify(x));

const open = [];
test.afterEach(() => { while (open.length) open.pop().close(); });

function load(page, url, options = {}) {
  const dom = new JSDOM(page ? fixture(page) : "<!doctype html><html><body></body></html>",
    { url: url || URL_MR, pretendToBeVisual: true, runScripts: "outside-only" });
  const w = dom.window;
  open.push(w);
  const calls = [];
  w.fetch = async (input) => {
    const url = new URL(String(input), w.location.href);
    calls.push(url.pathname + url.search);
    const reply = (body, type) => ({
      ok: true, status: 200,
      text: async () => body,
      json: async () => JSON.parse(body),
      headers: { get: (h) => (/content-type/i.test(h) ? type : null) },
    });
    const p = url.pathname.replace(/^\/api\/v4\/projects\/root%2Fguided-pr-tabs/, "API");
    if (p === "API/merge_requests/3") return reply(JSON.stringify(MR), "application/json");
    if (url.pathname === "/root/guided-pr-tabs/-/merge_requests/3/discussions.json") {
      assert.equal(url.searchParams.get("notes_filter"), "0", "every note, whatever the user's filter");
      assert.equal(url.searchParams.get("persist_filter"), "false");
      return reply(JSON.stringify(DISCUSSIONS), "application/json");
    }
    if (url.pathname === "/root/guided-pr-tabs/-/merge_requests/3.diff") return reply(DIFF, "text/plain");
    if (url.pathname === "/root/guided-pr-tabs/-/merge_requests/3/diffs_batch.json" && options.batch) return reply(JSON.stringify(options.batch(url)), "application/json");
    return { ok: false, status: 404, text: async () => "", json: async () => null, headers: { get: () => null } };
  };
  w.HTMLElement.prototype.scrollIntoView = function () {};
  Object.defineProperty(w, "crypto", { value: crypto.webcrypto });
  loadScripts(w, options.main ? ["agent.js"] : ["agent.js", "main.js"]);
  return { w, doc: w.document, calls, G: w.GuidedPRGitLab };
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

/* ---------- URLs and links ---------- */

test("parsePrUrl: merge request pages in nested groups, other pages not", () => {
  const { G } = load();
  const at = (p) => G.parsePrUrl({ pathname: p, host: "gitlab.com" });
  const pr = at("/group/sub/project/-/merge_requests/42/diffs");
  assert.deepEqual({ project: pr.project, number: pr.number, page: pr.page, base: pr.base, platform: pr.platform },
    { project: "group/sub/project", number: "42", page: "files", base: "/group/sub/project/-/merge_requests/42", platform: "gitlab" });
  assert.equal(at("/a/b/-/merge_requests/7").page, "conversation");
  assert.equal(at("/a/b/-/merge_requests/7/commits").page, "commits");
  assert.equal(at("/a/b/-/merge_requests/7/pipelines").page, "pipelines");
  assert.notEqual(at("/a/b/-/merge_requests/7").key, at("/a/c/-/merge_requests/7").key);
  assert.equal(at("/a/b/-/merge_requests"), null);
  assert.equal(at("/a/b/-/issues/7"), null);
  assert.equal(at("/a/b/pull/7"), null);
});

test("anchors: Rapid Diffs and older links name the file, the link text the lines", () => {
  const { w, G } = load();
  const ref = (text, href) => w.GuidedPRCore.refFromLink(text, href, G.anchors);
  const rapid = ref("pricing.ts · lines 10–16", URL_MR + "/diffs?file_path=sample%2Fapp%2Fpricing.ts#line_c9d40aed6_A13");
  assert.deepEqual([rapid.file, rapid.anchor, rapid.start, rapid.end, rapid.side], ["sample/app/pricing.ts", "c9d40aed6", 10, 16, "new"]);
  const one = ref("pricing.ts", URL_MR + "/diffs?file_path=sample%2Fapp%2Fpricing.ts#line_c9d40aed6_13");
  assert.deepEqual([one.start, one.end, one.side], [13, 13, "old"]);
  const sha = crypto.createHash("sha1").update("sample/app/pricing.ts").digest("hex");
  // The older view's ids name both counters, also for deletions: no side,
  // so the link text gives the range.
  const classic = ref("pricing.ts", URL_MR + "/diffs#" + sha + "_13_13");
  assert.deepEqual([classic.anchor, classic.wholeFile], [sha, true]);
  const classicText = ref("pricing.ts · line 13", URL_MR + "/diffs#" + sha + "_13_14");
  assert.deepEqual([classicText.anchor, classicText.start, classicText.side], [sha, 13, "new"]);
  const deleted = ref("pricing.ts", URL_MR + "/diffs#" + sha + "_13_");
  assert.deepEqual([deleted.start, deleted.side], [13, "old"]);
  const whole = ref("pricing.ts", URL_MR + "/diffs?file_path=sample%2Fapp%2Fpricing.ts");
  assert.equal(whole.wholeFile, true);
  // Text only, like on GitHub; prose links are no refs.
  assert.equal(ref("pricing.ts · lines 3–4", "https://example.com/x").start, 3);
  assert.equal(ref("the docs", "https://example.com/docs"), null);
  // GitHub's anchors are not GitLab's.
  assert.equal(G.anchors.parse("https://github.com/o/r/pull/1/files#diff-" + "a".repeat(64) + "R3"), null);
});

test("fileLink writes the line ids of the Changes view the page uses", async () => {
  const { w, doc, G } = load();
  const files = await w.GuidedPRCore.anchorFiles(w.GuidedPRCore.parseUnifiedDiff(DIFF), crypto.webcrypto.subtle, "SHA-1");
  const pricing = files.find((f) => f.path === "sample/app/pricing.ts");
  const href = "/root/guided-pr-tabs/-/merge_requests/3/diffs";
  // Rapid Diffs: added lines by their new number, others by the old one.
  doc.body.innerHTML = '<article class="rd-app" data-rapid-diffs="true"></article>';
  assert.equal(G.fileLink(href, pricing, "RIGHT", 13), href + "?file_path=sample%2Fapp%2Fpricing.ts#line_c9d40aed6_A13");
  assert.equal(G.fileLink(href, pricing, "RIGHT", 12), href + "?file_path=sample%2Fapp%2Fpricing.ts#line_c9d40aed6_12");
  assert.equal(G.fileLink(href, pricing, "LEFT", 13), href + "?file_path=sample%2Fapp%2Fpricing.ts#line_c9d40aed6_13");
  // The older view: #<sha1>_<old>_<new>.
  doc.body.innerHTML = '<div id="js-diffs-app"></div>';
  assert.equal(G.fileLink(href, pricing, "RIGHT", 13), href + "#" + pricing.anchor + "_14_13");
  assert.equal(G.fileLink(href, pricing, "LEFT", 13), href + "#" + pricing.anchor + "_13_13");
  assert.equal(G.fileLink(href, pricing, "RIGHT", null), href + "#" + pricing.anchor);
  // What a link writes, the anchors read back.
  doc.body.innerHTML = '<article class="rd-app"></article>';
  const back = w.GuidedPRCore.refFromLink("pricing.ts", G.fileLink(href, pricing, "RIGHT", 13), G.anchors);
  assert.equal(w.GuidedPRCore.resolveRefFile(files, back), pricing);
  assert.equal(G.rawUrl({ project: "a/b" }, "abc", "x y/z.png"), "http://127.0.0.1:8929/a/b/-/raw/abc/x%20y/z.png");
  assert.equal(G.blobUrl({ project: "a/b" }, "abc", "z.md"), "http://127.0.0.1:8929/a/b/-/blob/abc/z.md");
});

/* ---------- data ---------- */

test("posts: the Overview notes only (no description); trusted are the author and Developer and up", () => {
  const { G } = load();
  const info = G.prData(MR);
  assert.deepEqual(plain(info.refs), { baseBranch: "main", baseSha: MR.diff_refs.base_sha, headSha: MR.diff_refs.head_sha, startSha: MR.diff_refs.start_sha });
  assert.equal(info.author, "reviewer");
  const note = (id, username, access, body, extra) => ({ id: String(id), type: null, note: body, author: { id, username },
    human_access: access, created_at: "2026-12-20T13:0" + id + ":00Z", system: false, ...extra });
  const guide = DISCUSSIONS[0].notes[0].note;
  const one = (n) => ({ individual_note: true, notes: [n] });
  const discussions = [
    one(note(1, "outsider", null, guide)),
    one(note(2, "reporter", "Reporter", guide)),
    // A thread on the Overview: its replies are comments too.
    { individual_note: false, notes: [note(3, "dev", "Developer", guide), note(7, "outsider", "Guest", guide)] },
    one(note(4, "reviewer", "Maintainer", "## Assets\n\n![shot](/uploads/abc123/shot.png)\n")),
    one(note(5, "root", "Owner", "assigned to @reviewer", { system: true })),
    { individual_note: false, notes: [note(6, "dev", "Developer", guide, { type: "DiffNote", position: { new_line: 3 } })] },
  ];
  const posts = G.collectPosts(info, { pr: G.parsePrUrl({ pathname: "/root/guided-pr-tabs/-/merge_requests/3", host: "x" }), discussions });
  assert.deepEqual(plain(posts.map((p) => [p.id, p.author, p.trusted, p.association])), [
    ["note_1", "outsider", false, null],
    ["note_2", "reporter", false, "REPORTER"],
    ["note_3", "dev", true, "DEVELOPER"],
    ["note_4", "reviewer", true, "AUTHOR"],
    ["note_7", "outsider", false, "GUEST"],
  ]);
  assert.deepEqual(plain(posts.map((p) => p.order)), [0, 1, 2, 3, 4]);
  assert.equal(posts[2].guide.valid, true);
  // Uploads are the project's: /-/project/<id>/uploads/…
  assert.equal(posts[3].assets.assets[0].src, "http://127.0.0.1:8929/-/project/1/uploads/abc123/shot.png");
});

test("the captured Guide covers MR !3's diff line by line", async () => {
  const { w, G } = load();
  const posts = G.collectPosts(G.prData(MR), { discussions: DISCUSSIONS });
  const sel = w.GuidedPRCore.selectVersion(posts, "guide");
  assert.equal(sel.active.id, "note_2");
  const files = await w.GuidedPRCore.anchorFiles(w.GuidedPRCore.parseUnifiedDiff(DIFF), crypto.webcrypto.subtle, "SHA-1");
  const plan = w.GuidedPRCore.planGuide(sel.active.guide, files);
  assert.equal(plan.covered, plan.total);
  assert.deepEqual(plain(plan.blocks.map((b) => b.refs.map((r) => r.file.path))), [["sample/app/pricing.ts"], ["sample/app/history.ts"]]);
});

test("the changes API gives the same diff as the .diff URL", () => {
  const { w, G } = load();
  const changes = w.GuidedPRCore.parseUnifiedDiff(DIFF).map((f) => ({
    old_path: f.oldPath || f.path, new_path: f.path, new_file: false, deleted_file: false, renamed_file: false,
    diff: DIFF.split(/^diff --git .*$/m).filter(Boolean)[f.index].split("\n").filter((l) => /^[ +\-@\\]/.test(l) && !/^(\+\+\+|---) /.test(l)).join("\n") + "\n",
  }));
  const rebuilt = w.GuidedPRCore.parseUnifiedDiff(G.diffFromChanges(changes));
  const shape = (files) => files.map((f) => [f.path, f.status, f.lines.map((l) => l.kind + l.oldLine + "/" + l.newLine).join(",")]);
  assert.deepEqual(shape(rebuilt), shape(w.GuidedPRCore.parseUnifiedDiff(DIFF)));
  const added = w.GuidedPRCore.parseUnifiedDiff(G.diffFromChanges([{ old_path: "n.txt", new_path: "n.txt", new_file: true, diff: "@@ -0,0 +1 @@\n+hi\n" }]));
  assert.equal(added[0].status, "added");
});

test("review threads: diff notes in the Guide's shape, replies under their first note", async () => {
  const { G } = load();
  const pr = G.parsePrUrl({ pathname: "/root/guided-pr-tabs/-/merge_requests/3", host: "x" });
  const items = (await G.reviewComments(pr)).map(G.reviewComment);
  assert.equal(items.length, 2);
  assert.deepEqual(plain(items.map((c) => [c.path, c.line, c.side, c.inReplyTo === items[0].id])),
    [["sample/app/pricing.ts", 13, "RIGHT", false], ["sample/app/pricing.ts", 13, "RIGHT", true]]);
  assert.match(items[0].url, /\/-\/merge_requests\/3#note_\d+$/);
  assert.equal(items[0].author, "reviewer");
  // As GitLab shows a note: name, Author and role badges.
  assert.equal(items[0].authorName, "Test Reviewer");
  assert.deepEqual(plain(items[0].badges), ["Author", "Maintainer"]);
});

test("a note's avatar: https or same-origin paths only", () => {
  const { G } = load();
  const avatar = (url) => G.reviewComment({ id: 1, author: { username: "a", name: "A", avatar_url: url } }).avatarUrl;
  assert.equal(avatar("/uploads/-/system/user/avatar/2/a.png"), "http://127.0.0.1:8929/uploads/-/system/user/avatar/2/a.png");
  assert.equal(avatar("https://www.gravatar.com/avatar/x"), "https://www.gravatar.com/avatar/x");
  assert.equal(avatar("http://127.0.0.1:8929/uploads/a.png"), "http://127.0.0.1:8929/uploads/a.png", "self-managed over http: its own origin");
  for (const bad of ["javascript:alert(1)", "http://evil.example/a.png", "//evil.example/a.png", "data:image/png;base64,x", ""]) assert.equal(avatar(bad), null, bad);
});

test("GitLab's highlighted diff lines: spans and classes only, sign and wrapper dropped", () => {
  const { w } = load();
  const frag = (html) => {
    const box = w.document.createElement("div");
    box.appendChild(w.GuidedPRExt.highlightedLine(w.document, html));
    return box.innerHTML;
  };
  assert.equal(frag('+<span class="line" data-lang="ts">  <span class="na">fee</span> <span class="mi">1<span class="idiff left right addition">4</span>00</span></span>\n'),
    '  <span class="na">fee</span> <span class="mi">1<span class="idiff left right addition">4</span>00</span>');
  assert.equal(frag(' <span class="line"><img src=x onerror=alert(1)><a href="javascript:x">t</a><span class="k" onclick="x" style="color:red">if</span><script>x()</script></span>'),
    't<span class="k">if</span>x()');
  assert.equal(frag("-plain text\n"), "plain text");
  // A sign only when the HTML has one character more than the line.
  const line = (html, text) => {
    const box = w.document.createElement("div");
    box.appendChild(w.GuidedPRExt.highlightedLine(w.document, html, text));
    return box.textContent;
  };
  assert.equal(line("+ x = 1", " x = 1"), " x = 1");
  assert.equal(line("- x", "- x"), "- x", "a line that starts with - and has no sign");
  assert.equal(frag('<span class="a&quot;b ok">x</span>'), '<span class="ok">x</span>');
});

test("highlighted lines are asked for inline, also for users of the side-by-side view", async () => {
  const batch = (url) => url.searchParams.get("view") === "inline"
    ? { diff_files: [{ new_path: "a.ts", highlighted_diff_lines: [{ type: "new", new_line: 3, rich_text: "<span class=\"k\">x</span>" }] }], pagination: { total_pages: 1 } }
    : { diff_files: [{ new_path: "a.ts", parallel_diff_lines: [] }], pagination: { total_pages: 1 } };
  const { G } = load(null, null, { main: true, batch });
  const lines = await G.highlightedLines({ key: "root/guided-pr-tabs!3", base: "/root/guided-pr-tabs/-/merge_requests/3" }, "abc");
  assert.equal(lines["a.ts"].new[3], "<span class=\"k\">x</span>");
});

test("outdated threads (their line gone from the diff) show under no line", async () => {
  const { w, G } = load();
  const outdated = JSON.parse(JSON.stringify(DISCUSSIONS)).map((d) => (d.notes[0].type === "DiffNote" ? Object.assign(d, { active: false }) : d));
  w.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => outdated });
  const pr = G.parsePrUrl({ pathname: "/root/guided-pr-tabs/-/merge_requests/3", host: "x" });
  assert.equal((await G.reviewComments(pr)).length, 0);
});

test("lists longer than the page limit fail instead of coming back cut", async () => {
  const { w, G } = load();
  let pages = 0;
  w.fetch = async (url) => {
    pages++;
    const discussions = /discussions\.json/.test(String(url));
    return { ok: true, status: 200, json: async () => (discussions ? [] : [{ old_path: "a", new_path: "a", diff: "" }]),
      text: async () => "[]", headers: { get: (h) => (/next/i.test(h) ? (discussions ? "c" + pages : String(pages + 1)) : /type/i.test(h) ? "application/json" : null) } };
  };
  const pr = G.parsePrUrl({ pathname: "/root/guided-pr-tabs/-/merge_requests/3", host: "x" });
  await assert.rejects(G.reviewComments(pr), /more than 5000 discussions/);
  assert.equal(pages, 50);
  pages = 0;
  await assert.rejects(G.fetchDiff(pr, {}), /more than 3000 changed files/);
});

/* ---------- the page ---------- */

for (const page of ["gitlab-overview-mr3.html", "gitlab-loggedout-mr3.html"]) {
  test(page + ": tabs beside GitLab's, in the sticky copy too; views open in place", async () => {
    const { w, doc, G } = load(page, URL_MR, { main: true });
    const tabs = await until(() => doc.querySelectorAll(".merge-request-tabs-container .gpr-tab").length === 2 &&
      doc.querySelectorAll(".merge-request-tabs-container .gpr-tab"));
    assert.deepEqual(Array.from(tabs).map((t) => t.textContent.trim().replace(/\s+/g, " ")), ["Review Guide 2", "Review Assets 1"]);
    const nav = G.findTabNav(doc);
    const natives = G.nativeTabs(nav);
    assert.equal(natives.length, 5);
    for (const tab of tabs) {
      assert.equal(tab.parentElement.tagName, "LI");
      assert.equal(tab.hasAttribute("data-toggle") || tab.hasAttribute("data-action") || tab.hasAttribute("data-target"), false);
    }
    const mirrors = await until(() => doc.querySelectorAll(".issue-sticky-header .gpr-tab-mirror").length === 2 &&
      doc.querySelectorAll(".issue-sticky-header .gpr-tab-mirror"));
    assert.equal(doc.documentElement.classList.contains("gpr-on-gitlab"), true);

    // Placeholders before the Guide and Assets comments.
    const holders = await until(() => doc.querySelectorAll(".gpr-placeholder").length === 2 && doc.querySelectorAll(".gpr-placeholder"));
    assert.deepEqual(Array.from(holders).map((h) => h.nextElementSibling.id), ["note_2", "note_3"]);
    assert.match(holders[0].textContent, /reviewer posted a Guide \(2 blocks\)/);

    // The sticky copy opens a view like the real tab.
    mirrors[0].click();
    const view = await until(() => doc.querySelector("#gpr-guide-panel .gpr-block"));
    assert.equal(w.location.hash, "#guide");
    assert.equal(doc.querySelector(".gpr-view").parentElement.id, "diff-notes-app");
    assert.ok(view.closest(".gpr-view").querySelectorAll(".gpr-line").length > 0);
    assert.ok(tabs[0].parentElement.classList.contains("active"));
    assert.ok(mirrors[0].parentElement.classList.contains("active"));
    assert.equal(natives[0].parentElement.classList.contains("active"), false);
    const link = await until(() => doc.querySelector(".gpr-file-link"));
    assert.match(link.getAttribute("href"), /\/diffs\?file_path=sample%2Fapp%2Fpricing\.ts#line_c9d40aed6_10$/);
    assert.match(doc.querySelector(".gpr-view").textContent, /View in Changes/);

    tabs[1].click();
    await until(() => doc.querySelector("#gpr-assets-panel"));
    // Overview (the page showing): close and stay.
    natives[0].click();
    assert.equal(doc.querySelector(".gpr-view"), null);
    assert.equal(w.location.hash, "");
    assert.ok(natives[0].parentElement.classList.contains("active"));
    assert.equal(tabs[1].parentElement.classList.contains("active"), false);
  });
}

test("a tab click elsewhere drops the #guide hash GitLab carries to the new tab", async () => {
  const { w, doc, G } = load("gitlab-overview-mr3.html", URL_MR + "#guide", { main: true });
  await until(() => doc.querySelector("#gpr-guide-panel"));
  const commits = G.nativeTabs(G.findTabNav(doc)).find((a) => /\/commits$/.test(a.getAttribute("href")));
  // GitLab's own tab script: switch the tab, keep the hash.
  commits.addEventListener("click", (e) => { e.preventDefault(); w.history.pushState(null, "", commits.getAttribute("href") + w.location.hash); });
  commits.click();
  await until(() => w.location.pathname.endsWith("/commits") && w.location.hash === "");
  assert.equal(doc.querySelector(".gpr-view"), null);
  assert.ok(commits.parentElement.classList.contains("active"));
});

test("re-rendered tab lists get the tabs back, once (the sticky copy too)", async () => {
  const { doc } = load("gitlab-overview-mr3.html", URL_MR, { main: true });
  await until(() => doc.querySelectorAll(".gpr-tab").length === 2 && doc.querySelectorAll(".gpr-tab-mirror").length === 2);
  doc.querySelectorAll(".gpr-tab-item").forEach((li) => li.remove());
  await until(() => doc.querySelectorAll(".gpr-tab").length === 2 && doc.querySelectorAll(".gpr-tab-mirror").length === 2);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(doc.querySelectorAll(".merge-request-tabs-container .gpr-tab-item").length, 2);
  assert.equal(doc.querySelectorAll(".issue-sticky-header .gpr-tab-item").length, 2);
  // The mirror made before still opens the view, through the new tab.
  doc.querySelector('.gpr-tab-mirror[data-gpr-mirror="guide"]').click();
  await until(() => doc.querySelector("#gpr-guide-panel"));
  assert.ok(doc.querySelector('.merge-request-tabs-container .gpr-tab[data-gpr="guide"]').parentElement.classList.contains("active"));
});

test("only notes that are posts count as live comments: diff and system notes never trigger a reload", async () => {
  const { doc, G, calls } = load("gitlab-overview-mr3.html", URL_MR, { main: true });
  await until(() => doc.querySelectorAll(".gpr-placeholder").length === 2);
  assert.deepEqual(plain(G.liveCommentIds(doc)), ["note_2", "note_3"]);
  const fetches = () => calls.filter((c) => c.includes("discussions.json")).length;
  const before = fetches();
  doc.querySelector("#note_4").parentElement.appendChild(doc.createElement("div"));
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(fetches(), before);
});

test("uploads load from /-/project/<id>/uploads", () => {
  const { w, G } = load();
  const post = G.collectPosts(G.prData(MR), { pr: G.parsePrUrl(w.location), discussions: DISCUSSIONS })
    .find((p) => p.assets && p.assets.assets.length);
  assert.match(post.assets.assets[0].src, /^http:\/\/127\.0\.0\.1:8929\/-\/project\/1\/uploads\//);
  const spaced = G.collectPosts(G.prData(MR), { pr: G.parsePrUrl(w.location), discussions: [{ notes: [{ id: "9", type: null, system: false,
    note: "## Assets\n\n### G\n\n![Shot](/uploads/0123abcd/schöne.png)\n\nA shot.\n", author: { username: "reviewer" }, human_access: "Owner", created_at: "2026-12-20T14:00:00Z" }] }] })
    .find((p) => p.assets && p.assets.assets.length).assets.assets[0].src;
  assert.equal(spaced, "http://127.0.0.1:8929/-/project/1/uploads/0123abcd/schöne.png");
});

test("a text range takes the anchor's old side only when that side holds the anchored row", async () => {
  const { w, G } = load();
  const Core = w.GuidedPRCore;
  const diff = ["diff --git a/a.ts b/a.ts", "--- a/a.ts", "+++ b/a.ts",
    "@@ -10,6 +10,6 @@", " ten", "-eleven", "-twelve", "+ELEVEN", " thirteen", "+fourteen", " fifteen", ""].join("\n");
  const files = await Core.anchorFiles(Core.parseUnifiedDiff(diff), crypto.webcrypto.subtle, "SHA-1");
  const hash = files[0].anchor.slice(0, 9);
  const claim = (text, id) => {
    const ref = Core.refFromLink(text, URL_MR + "/diffs?file_path=a.ts#line_" + hash + "_" + id, G.anchors);
    return Core.claimRange(files[0], ref.start, ref.end, Core.sideOf(files[0], ref)).map((i) => files[0].lines[i].text);
  };
  // "line 12" linking the deleted old line 12: that line, not new line 12.
  assert.deepEqual(plain(claim("a.ts · line 12", "12")), ["twelve"]);
  // A Guide's new-side range that starts on an unchanged row (linked by
  // its old number) stays on the new side, deletions counting with it.
  assert.deepEqual(plain(claim("a.ts · lines 11–13", "11")), ["eleven", "twelve", "ELEVEN", "thirteen", "fourteen"]);
  assert.deepEqual(plain(claim("a.ts · line 11", "A11")), ["eleven", "twelve", "ELEVEN"]);
});

test("the page's user: from GitLab's page data, none when signed out", async () => {
  const { w, G } = load();
  const gon = (text) => {
    w.document.querySelectorAll("script.gon").forEach((s) => s.remove());
    const s = w.document.createElement("script");
    s.className = "gon";
    s.type = "text/plain"; // jsdom runs no scripts here anyway
    s.textContent = text;
    w.document.head.appendChild(s);
  };
  gon('window.gon={};gon.api_version="v4";gon.current_user_id=2;gon.current_username="reviewer";');
  assert.equal(await G.pageUser(), "reviewer");
  gon('window.gon={};gon.api_version="v4";gon.current_organization={"id":1};');
  assert.equal(await G.pageUser(), null);
  assert.equal(G.signInUrl(), "http://127.0.0.1:8929/users/sign_in?redirect_to_referer=yes");
});
