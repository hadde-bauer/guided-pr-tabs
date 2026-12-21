#!/usr/bin/env node
/* End-to-end check in real Firefox (or Chrome: GPR_BROWSER=chrome) against the local GitLab
   (tools/gitlab-local: up, seed), like tools/e2e.js for GitHub. The
   extension is loaded as a temporary add-on, and the local host is added
   in its settings (tools/dev-hosts.js). Merge requests are found by
   their source branch:

     posts     test/inline-comments  (the seed's Guide, Assets and a review
                                      thread with a reply)
     versions  test/full-review      (three Guide versions, a plain comment)
     empty     feat/markdown-guides  (no posts)

   Layouts: loggedout (a fresh profile), signedin (the seed's test user
   from tools/gitlab-local/.env; a local test account). GPR_LAYOUTS picks
   layouts, GPR_ONLY=regex picks scenarios by name.
   Usage: node tools/e2e-gitlab.js */
"use strict";
const path = require("path");
const fs = require("fs");
const os = require("os");
const browsers = require("./browser.js");
const { LAUNCH, UUID, addHosts } = require("./dev-hosts.js");
const { loadEnv, mrNotes, versionsFixture } = require("./gitlab-local/lib.js");

const SOURCE = process.env.GPR_EXT || path.resolve(__dirname, "..", "extension");
const env = loadEnv();
const BASE = env.GITLAB_URL;
const PROJECT = "root/guided-pr-tabs";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- page state, evaluated in the page ---------- */

function snapshot() {
  const nav = document.querySelector(".merge-request-tabs-container ul.merge-request-tabs");
  const sticky = document.querySelector(".issue-sticky-header ul.merge-request-tabs");
  const view = document.querySelector(".gpr-view");
  const links = nav ? Array.from(nav.querySelectorAll("a[href]")) : [];
  const natives = links.filter((a) => !a.classList.contains("gpr-tab"));
  const ours = links.filter((a) => a.classList.contains("gpr-tab"));
  const label = (a) => Array.from(a.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ").replace(/\s+/g, " ").trim() ||
    a.textContent.replace(/\s+/g, " ").trim();
  const lastNative = natives[natives.length - 1];
  const reviewed = document.querySelector(".gpr-reviewed-count");
  const fileLink = document.querySelector(".gpr-view .gpr-file-link");
  return {
    path: location.pathname,
    hash: location.hash,
    natives: natives.map(label),
    tabs: ours.map((t) => t.getAttribute("data-gpr")),
    counts: ours.map((t) => { const c = t.querySelector(".gpr-counter"); return c ? c.textContent.trim() : ""; }),
    inListItems: ours.filter((t) => t.parentElement.tagName === "LI").length,
    afterNatives: ours.every((t) => !lastNative || (lastNative.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)),
    duplicateTabs: document.querySelectorAll(".gpr-tab").length - ours.length,
    // Firefox gets a sticky copy of the tab bar (our tabs mirrored in it);
    // Chrome a tab bar that sticks itself.
    stickyCopy: !!sticky,
    mirrors: sticky ? sticky.querySelectorAll(".gpr-tab-mirror").length : 0,
    selected: nav ? Array.from(nav.querySelectorAll("li.active > a")).map((a) => a.getAttribute("data-gpr") || label(a)) : [],
    view: view ? view.id : null,
    inPlace: !!(view && view.closest("#diff-notes-app")),
    // As wide as the page's panel, like GitLab's own Changes tab.
    wide: !!view && view.getBoundingClientRect().width >= (document.querySelector(".js-static-panel-inner, .content-wrapper") || document.body).getBoundingClientRect().width - 80,
    // The fixed-width layout's limit (both test users have it) is back.
    limited: (document.querySelector("#content-body") || document.body).getBoundingClientRect().width <= 1300,
    diffSource: view ? view.getAttribute("data-gpr-diff-source") : null,
    blocks: document.querySelectorAll(".gpr-block:not(.gpr-leftover)").length,
    rows: document.querySelectorAll(".gpr-view .gpr-line").length,
    splitRows: document.querySelectorAll(".gpr-view .gpr-split-row").length,
    split: !!(view && view.classList.contains("gpr-layout-split")),
    railItems: document.querySelectorAll(".gpr-rail-item").length,
    placeholders: document.querySelectorAll(".gpr-placeholder").length,
    errors: Array.from(document.querySelectorAll(".gpr-blankslate")).map((b) => b.textContent.trim()),
    flashes: Array.from(document.querySelectorAll(".gpr-flash")).map((b) => b.textContent.trim()),
    coverage: (document.querySelector(".gpr-coverage") || {}).textContent || null,
    reviewed: reviewed ? reviewed.textContent.trim() : null,
    empty: ((document.querySelector(".gpr-view .gpr-empty-title") || {}).textContent || ""),
    emptyAction: ((document.querySelector(".gpr-view .gpr-empty-actions button") || {}).textContent || "").trim(),
    images: Array.from(document.querySelectorAll(".gpr-view img")).map((i) => (i.complete && i.naturalWidth > 0 ? "ok" : "pending")),
    threads: Array.from(document.querySelectorAll(".gpr-view .gpr-thread:not(.gpr-thread-new)")).map((t) => t.querySelectorAll(".gpr-comment").length),
    threadText: Array.from(document.querySelectorAll(".gpr-view .gpr-comment-body")).map((b) => b.textContent.trim()),
    fileLink: fileLink ? fileLink.getAttribute("href") : null,
    // GitLab's look: its syntax highlighting and word diff in the lines,
    // its classes on the diff, names, avatars and badges on comments.
    tokens: document.querySelectorAll(".gpr-view .gpr-code span[class]").length,
    wordDiffs: document.querySelectorAll(".gpr-view .gpr-code .idiff").length,
    gitlabDiff: !!document.querySelector(".gpr-view .gpr-diff-scroll.code-syntax-highlight-theme.rd-text-view-content"),
    commentNames: Array.from(document.querySelectorAll(".gpr-view .gpr-comment-author")).map((n) => n.textContent),
    badges: Array.from(document.querySelectorAll(".gpr-view .gpr-comment-badges")).map((b) => b.textContent),
    // Posting: a reply box only for a signed-in page.
    signInNotes: document.querySelectorAll(".gpr-view .gpr-thread-signin").length,
    replyButtons: document.querySelectorAll(".gpr-view .gpr-reply").length,
    addButtons: document.querySelectorAll(".gpr-view .gpr-add-comment").length,
    // Versions of a post: the menu button and the notice above the view.
    version: ((document.querySelector(".gpr-view .gpr-version-button") || {}).textContent || "").trim(),
    versionNotice: ((document.querySelector(".gpr-view .gpr-version-notice") || {}).textContent || "").trim(),
    versionItems: Array.from(document.querySelectorAll(".gpr-view .gpr-version-item")).map((i) => i.getAttribute("data-gpr-version")),
  };
}

/* ---------- actions, evaluated in the page ---------- */

function clickNative(text) {
  const nav = document.querySelector(".merge-request-tabs-container ul.merge-request-tabs");
  const a = nav && Array.from(nav.querySelectorAll("a[href]:not(.gpr-tab)")).find((e) => e.textContent.replace(/\s+/g, " ").trim().startsWith(text));
  if (a) a.click();
  return !!a;
}

function clickSelector(selector) {
  const el = document.querySelector(selector);
  if (el) el.click();
  return !!el;
}

function clickButton(text) {
  const b = Array.from(document.querySelectorAll(".gpr-view button, .gpr-placeholder button, .gpr-menu [role=menuitemradio], .gpr-menu button"))
    .find((e) => e.textContent.replace(/\s+/g, " ").trim().startsWith(text) && e.getClientRects().length);
  if (b) b.click();
  return !!b;
}

// A link of the page (not our views), by its href's ending.
function clickHref(ending) {
  const a = Array.from(document.querySelectorAll("a[href]")).find((e) => e.getAttribute("href").endsWith(ending) &&
    !e.closest(".gpr-view, .merge-request-tabs") && e.getClientRects().length);
  if (a) a.click();
  return !!a;
}

/* ---------- scenarios ---------- */

const ok = (s, ...names) => s.tabs.join() === names.join() && s.duplicateTabs === 0 && s.afterNatives && s.inListItems === names.length;
const noView = (s) => !s.view;
const LINE_LINK = /\/-\/merge_requests\/\d+\/diffs\?file_path=[^#]+#line_[0-9a-f]{9}_A?\d+$/;

function suite(mrs) {
  const u = (iid, page, hash) => BASE + "/" + PROJECT + "/-/merge_requests/" + iid + (page ? "/" + page : "") + (hash || "");
  const P = mrs.posts;
  const E = mrs.empty;
  const V = mrs.versions;
  const [v1, v2, v3] = V.guides;
  // Valid Guides posted by hand before the seed's count as older versions.
  const of = (id, latest) => "Version " + (V.all.indexOf(id) + 1) + " of " + V.all.length + (latest ? " (latest)" : "");
  // Without the seed's fixture only the version scenarios fail.
  const versions = V.error ? [{ name: "versions: the seed's fixture on !" + V.iid + " (" + V.error + "; run tools/gitlab-local/gitlab.sh seed)",
    go: u(V.iid), check: () => false }] : null;
  return [
    // --- overview: tabs, placeholders, switching ---
    { name: "overview: tabs after GitLab's, in list items, with counts", go: u(P),
      check: (s) => ok(s, "guide", "assets") && s.counts.join() === "2,2" && s.selected.join() === "Overview" && noView(s) && s.natives.length >= 4 },
    { name: "overview: the sticky tab bar has the tabs too", check: (s) => !s.stickyCopy || s.mirrors === 2 },
    { name: "overview: Guide and Assets posts replaced by placeholders", check: (s) => s.placeholders >= 2 },
    { name: "Guide opens in place, Guide tab selected", do: [["click", '.merge-request-tabs-container [data-gpr="guide"]']],
      check: (s) => s.view === "gpr-guide-panel" && s.inPlace && s.wide && s.selected.join() === "guide" && s.hash === "#guide" &&
        s.blocks === 2 && s.rows > 0 && s.diffSource === "mr-diff" && /\(4\/4\)/.test(s.coverage || "") && s.errors.length === 0 },
    { name: "Guide: links to GitLab's Changes lines", check: (s) => LINE_LINK.test(s.fileLink || "") },
    { name: "Guide: the review thread with its reply", check: (s) => s.threads.length === 1 && s.threads[0] >= 2 && s.threadText.some((t) => /6\.25 agreed/.test(t)) },
    { name: "Guide: lines with GitLab's syntax highlighting and word diff", check: (s) => s.gitlabDiff && s.tokens > 10 && s.wordDiffs > 0 },
    { name: "Guide: comments with names and badges, as GitLab shows them",
      check: (s) => s.commentNames[0] === "Test Reviewer" && /Author/.test(s.badges[0] || "") && /Maintainer/.test(s.badges[0] || "") },
    { name: "Guide: replying only when signed in", check: (s, before, layout) => (layout === "signedin"
      ? s.signInNotes === 0 && s.replyButtons === s.threads.length && s.addButtons > 0
      : s.signInNotes === s.threads.length && s.replyButtons === 0 && s.addButtons === 0) },
    { name: "Assets replaces Guide", do: [["click", '.merge-request-tabs-container [data-gpr="assets"]']],
      check: (s) => s.view === "gpr-assets-panel" && s.wide && s.selected.join() === "assets" && s.railItems === 2 },
    { name: "Assets: the uploaded image loads", check: (s) => s.images.length >= 1 && s.images.every((i) => i === "ok") },
    { name: "Back returns to Guide", do: [["back"]], check: (s) => s.view === "gpr-guide-panel" && s.selected.join() === "guide" && s.hash === "#guide" },
    { name: "Forward returns to Assets", do: [["forward"]], check: (s) => s.view === "gpr-assets-panel" && s.selected.join() === "assets" },
    { name: "the Overview tab closes the view in place", do: [["native", "Overview"]],
      check: (s) => noView(s) && s.limited && s.hash === "" && s.selected.join() === "Overview" && ok(s, "guide", "assets") },
    { name: "the sticky copy of a tab opens its view", do: [["click", '.gpr-tab-mirror[data-gpr-mirror="assets"], .merge-request-sticky-header [data-gpr="assets"]']],
      check: (s) => s.view === "gpr-assets-panel" && s.selected.join() === "assets" },
    { name: "Guide, then native Commits: view closes, Commits selected", do: [["click", '.merge-request-tabs-container [data-gpr="guide"]'], ["wait", 1500], ["native", "Commits"]],
      check: (s) => /\/commits$/.test(s.path) && noView(s) && s.hash === "" && s.selected.join() === "Commits" && ok(s, "guide", "assets") },
    { name: "Back from Commits returns to the Guide", do: [["back"]],
      check: (s) => new RegExp("/merge_requests/" + P + "$").test(s.path) && s.view === "gpr-guide-panel" && s.selected.join() === "guide" },
    { name: "reload keeps the Guide open", do: [["reload"]],
      check: (s) => s.view === "gpr-guide-panel" && s.selected.join() === "guide" && s.blocks === 2 && ok(s, "guide", "assets") },

    // --- Guide display ---
    { name: "Split layout", do: [["click", ".gpr-menu-wrap > button"], ["button", "Split"]], check: (s) => s.split && s.splitRows > 0 },
    { name: "Split survives a reload", do: [["reload"]], check: (s) => s.view === "gpr-guide-panel" && s.split && s.splitRows > 0 },
    { name: "back to Unified", do: [["click", ".gpr-menu-wrap > button"], ["button", "Unified"]], check: (s) => !s.split && s.rows > 0 },
    { name: "expanding context adds lines", do: [["count"], ["click", ".gpr-view .gpr-expand"]], check: (s, before) => s.rows > before.rows },
    { name: "marking a block reviewed", do: [["click", ".gpr-block input[type=checkbox]"]], check: (s) => s.reviewed === "1 / 2 reviewed" },
    { name: "unmarking it", do: [["click", ".gpr-block input[type=checkbox]"]], check: (s) => s.reviewed === "0 / 2 reviewed" },

    // --- Changes page ---
    { name: "Changes: Guide in place", go: u(P, "diffs", "#guide"),
      check: (s) => s.view === "gpr-guide-panel" && s.inPlace && s.selected.join() === "guide" && s.blocks === 2 },
    { name: "Changes: the native tab closes the Guide", do: [["native", "Changes"]],
      check: (s) => noView(s) && s.hash === "" && s.selected.join() === "Changes" && ok(s, "guide", "assets") },

    // --- one post per URL (#guide-<note>), the version menu ---
    ...(versions || [
    { name: "versions: the latest Guide, newest first in the menu", go: u(V.iid, "", "#guide"),
      check: (s) => s.hash === "#guide" && s.view === "gpr-guide-panel" && s.blocks === 3 && s.versionNotice === "" &&
        s.version === of(v3, true) && s.versionItems.join() === V.all.slice().reverse().join() && s.counts.join() === "3,0" },
    { name: "versions: #guide-<note> opens an older Guide with a notice", go: u(V.iid, "", "#guide-" + v1),
      check: (s) => s.view === "gpr-guide-panel" && s.selected.join() === "guide" && s.version === of(v1) && s.blocks === 1 &&
        s.versionNotice.includes("viewing an older Guide post (" + of(v1).toLowerCase() + ", by @") },
    { name: "versions: the menu goes back to the latest", do: [["click", ".gpr-version-button"], ["eval", () => {
        const latest = document.querySelector(".gpr-version-item .gpr-version-latest");
        if (latest) latest.closest(".gpr-version-item").click();
        return !!latest;
      }]],
      check: (s) => s.hash === "#guide" && s.blocks === 3 && s.versionNotice === "" && /\(latest\)$/.test(s.version) },
    { name: "versions: Back returns to the older one", do: [["back"]],
      check: (s) => s.hash === "#guide-" + v1 && s.blocks === 1 && /older Guide post/.test(s.versionNotice) },
    { name: "versions: the notice's Show latest", do: [["button", "Show latest"]],
      check: (s) => s.hash === "#guide" && s.blocks === 3 && s.versionNotice === "" },
    { name: "versions: the menu opens an older version", do: [["click", ".gpr-version-button"], ["click", '.gpr-version-item[data-gpr-version="' + v2 + '"]']],
      check: (s) => s.hash === "#guide-" + v2 && s.blocks === 2 && s.version === of(v2) && s.versionNotice.includes(of(v2).toLowerCase()) },
    { name: "versions: a comment that is no Guide shows the latest with a notice", go: u(V.iid, "", "#guide-" + V.comment),
      check: (s) => s.view === "gpr-guide-panel" && s.blocks === 3 &&
        new RegExp("There is no Guide post from a trusted author in comment " + V.comment + " on this merge request").test(s.versionNotice) },
    { name: "versions: each placeholder opens its own post", go: u(V.iid), wait: 4000,
      do: [["waitfor", "#gpr-ph-note_" + v2 + " [data-gpr-open=guide]"], ["click", "#gpr-ph-note_" + v2 + " [data-gpr-open=guide]"]],
      check: (s) => s.hash === "#guide-" + v2 && s.view === "gpr-guide-panel" && s.blocks === 2 && /older Guide post/.test(s.versionNotice) },
    { name: "versions: the Review Guide tab goes back to the latest", do: [["click", '.merge-request-tabs-container [data-gpr="guide"]']],
      check: (s) => s.hash === "#guide" && s.blocks === 3 && s.versionNotice === "" && s.selected.join() === "guide" },
    { name: "versions: reload keeps the older version", go: u(V.iid, "", "#guide-" + v1), do: [["wait", 2000], ["reload"]],
      check: (s) => s.hash === "#guide-" + v1 && s.blocks === 1 && s.version === of(v1) },
    { name: "versions: #guide-<note> on Changes", go: u(V.iid, "diffs", "#guide-" + v2),
      check: (s) => s.view === "gpr-guide-panel" && s.inPlace && s.blocks === 2 && s.version === of(v2) },
    ]),

    // --- a merge request without posts ---
    { name: "MR without posts: both tabs counting 0, no placeholders", go: u(E), wait: 4000,
      check: (s) => ok(s, "guide", "assets") && s.counts.join() === "0,0" && noView(s) && s.placeholders === 0 },
    { name: "MR without posts: Review Guide shows how to generate one", do: [["click", '.merge-request-tabs-container [data-gpr="guide"]']],
      check: (s) => s.view === "gpr-guide-panel" && s.empty === "No Review Guide yet" && s.emptyAction === "Generate Guide locally" && s.hash === "#guide" },
    { name: "MR without posts: Review Assets explains how to add them", do: [["click", '.merge-request-tabs-container [data-gpr="assets"]']],
      check: (s) => s.view === "gpr-assets-panel" && s.empty === "No Review Assets yet" && s.emptyAction === "" },

    // --- soft navigation ---
    { name: "MR → merge request list drops the tabs", go: u(P, "", "#guide"), do: [["wait", 2000], ["href", "/" + PROJECT + "/-/merge_requests"]],
      check: (s) => /\/-\/merge_requests\/?$/.test(s.path) && noView(s) && s.tabs.length === 0 },
    { name: "list → MR: tabs with that MR's own data", do: [["wait", 1500], ["href", "/-/merge_requests/" + P], ["waitfor", '.merge-request-tabs-container [data-gpr="guide"]'], ["click", '.merge-request-tabs-container [data-gpr="guide"]']],
      check: (s) => new RegExp("/merge_requests/" + P + "$").test(s.path) && s.view === "gpr-guide-panel" && s.blocks === 2 && s.counts.join() === "2,2" },
  ];
}

async function act(page, step) {
  const [verb, arg] = step;
  if (verb === "click") return page.evaluate(clickSelector, arg);
  if (verb === "native") return page.evaluate(clickNative, arg);
  if (verb === "button") return page.evaluate(clickButton, arg);
  if (verb === "href") return page.evaluate(clickHref, arg);
  if (verb === "eval") return page.evaluate(arg);
  if (verb === "waitfor") return page.waitForSelector(arg, { timeout: 20000 }).then(() => true, () => false);
  if (verb === "wait") { await sleep(arg); return true; }
  if (verb === "back") { await page.goBack({ timeout: 30000 }).catch(() => {}); return true; }
  if (verb === "forward") { await page.goForward({ timeout: 30000 }).catch(() => {}); return true; }
  if (verb === "reload") { await page.reload({ waitUntil: "load", timeout: 60000 }); return true; }
  throw new Error("unknown step " + verb);
}

/* The merge requests the suite uses, by source branch, and the versions
   MR's fixture: the seed's Guides, oldest first, and the comment that is
   none (or what is wrong with them). */
async function mergeRequests() {
  const get = async (route) => {
    const res = await fetch(BASE + "/api/v4/projects/" + encodeURIComponent(PROJECT) + route, { headers: { "PRIVATE-TOKEN": env.GITLAB_TEST_TOKEN } });
    if (!res.ok) throw new Error("GitLab: HTTP " + res.status + " (is it up and seeded? tools/gitlab-local/gitlab.sh up && … seed)");
    return res.json();
  };
  const find = async (branch) => {
    const list = await get("/merge_requests?state=opened&source_branch=" + encodeURIComponent(branch));
    if (!list.length) throw new Error("no open merge request from " + branch + ": run tools/gitlab-local/gitlab.sh seed");
    return list[0].iid;
  };
  const posts = await find("test/inline-comments");
  const empty = await find("feat/markdown-guides");
  // Without the versions MR or its fixture only the version scenarios fail.
  const iid = await find("test/full-review").catch(() => null);
  if (!iid) return { posts, empty, versions: { iid: posts, error: "no open merge request from test/full-review", all: [], guides: [] } };
  const head = (await get("/merge_requests/" + iid)).sha;
  const { error, all, guides, comment } = versionsFixture(await mrNotes(BASE, env.GITLAB_TEST_TOKEN, PROJECT, iid), head);
  return { posts, empty, versions: { iid, error, all, guides, comment } };
}

async function signIn(page) {
  await page.goto(BASE + "/users/sign_in", { waitUntil: "load", timeout: 60000 });
  await page.type("#user_login", env.GITLAB_TEST_USER);
  await page.type("#user_password", env.GITLAB_TEST_PASSWORD);
  await Promise.all([page.waitForNavigation({ waitUntil: "load", timeout: 60000 }), page.click('button[type="submit"], input[type="submit"]')]);
  if (/sign_in/.test(page.url())) throw new Error("signin: the test user could not sign in");
}

async function runLayout(name, ext, mrs) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "gpr-e2e-gitlab-"));
  const browser = await browsers.launch({
    profile,
    // Wide enough that the fixed-width layout's limit (1296px) shows;
    // GPR_WIDTH for a narrower screen when watching (HEADFUL).
    viewport: { width: +process.env.GPR_WIDTH || 2200, height: 1000 },
    firefox: LAUNCH,
  });
  let installed = null;
  const only = process.env.GPR_ONLY ? new RegExp(process.env.GPR_ONLY, "i") : null;
  let failed = 0;
  let passed = 0;
  try {
    installed = await browsers.install(browser, ext, [BASE], UUID, profile);
    await addHosts(browser, [BASE], installed.settings);
    const page = await browser.newPage();
    if (name === "signedin") await signIn(page);
    else await page.goto(BASE + "/explore", { waitUntil: "load", timeout: 60000 });
    await page.evaluate(() => { try { localStorage.removeItem("gpr:diff-layout"); } catch (e) {} });
    const groups = [];
    for (const sc of suite(mrs)) {
      if (sc.go || !groups.length) groups.push([]);
      groups[groups.length - 1].push(sc);
    }
    const chosen = groups.filter((g) => !only || g.some((sc) => only.test(sc.name)));
    for (const sc of [].concat(...chosen)) {
      if (sc.go) {
        // A link to the page already open only changes the hash: load it anew.
        if (page.url().split("#")[0] === sc.go.split("#")[0]) await page.goto("about:blank");
        await page.goto(sc.go, { waitUntil: "load", timeout: 60000 });
        await page.waitForSelector(".gpr-tab", { timeout: 10000 }).catch(() => {});
      }
      let before = null;
      let stepFailed = null;
      for (const step of sc.do || []) {
        if (step[0] === "count") { before = await page.evaluate(snapshot); continue; }
        if (!(await act(page, step))) stepFailed = step.join(" ");
        if (step[0] !== "wait") await sleep(400);
      }
      const deadline = Date.now() + (sc.wait || 15000);
      let s;
      let good = false;
      do {
        await sleep(400);
        s = await page.evaluate(snapshot).catch(() => null);
        good = !!s && !stepFailed && sc.check(s, before, name);
        if (good && sc.wait && Date.now() < deadline) continue;
        if (good) break;
      } while (Date.now() < deadline);
      if (good) passed++; else failed++;
      console.log((good ? "ok   - " : "FAIL - ") + "[" + name + "] " + sc.name +
        (good ? "" : (stepFailed ? "\n       step failed: " + stepFailed : "") + "\n       " + JSON.stringify(s)));
    }
  } finally {
    await browser.close();
    if (installed) installed.cleanUp();
    fs.rmSync(profile, { recursive: true, force: true });
  }
  return { passed, failed };
}

async function main() {
  const wanted = process.env.GPR_LAYOUTS ? process.env.GPR_LAYOUTS.split(",") : ["loggedout", "signedin"];
  for (const name of wanted) if (!/^(loggedout|signedin)$/.test(name)) throw new Error("unknown layout " + name);
  const mrs = await mergeRequests();
  let failed = 0;
  let passed = 0;
  for (const name of wanted) {
    const result = await runLayout(name, SOURCE, mrs);
    failed += result.failed;
    passed += result.passed;
  }
  console.log(failed ? failed + " failed, " + passed + " passed" : "all " + passed + " passed");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
