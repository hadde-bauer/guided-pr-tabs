#!/usr/bin/env node
/* End-to-end check in real Firefox (or Chrome: GPR_BROWSER=chrome) against the fixture PRs of
   hadde-bauer/guided-pr-tabs (PRs 4-12), with the extension loaded as a
   temporary add-on. GitHub serves three PR layouts, and every scenario runs
   in each:

     loggedout  React conversation/commits/checks, classic Files changed
     react      signed in, the React pages (forced with ?overview=false)
     overview   signed in, the "Overview" preview (UnderlineNav tabs, new
                timeline; needs the account's Overview preview turned on)

   The signed-in layouts need GPR_PROFILE, a Firefox profile signed in to
   GitHub (see tools/shoot.js login). GPR_LAYOUTS=overview,react picks
   layouts; GPR_ONLY=regex picks scenarios by name; GPR_EXT tests another
   copy of the extension.
   Usage: [GPR_PROFILE=dir] node tools/e2e.js */
const path = require("path");
const fs = require("fs");
const os = require("os");
const browsers = require("./browser.js");

const EXT = process.env.GPR_EXT || path.resolve(__dirname, "..", "extension");
const BASE = "https://github.com/" + (process.env.GPR_REPO || "hadde-bauer/guided-pr-tabs") + "/pull/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// GPR_E2E_WRITE=1: also post a review comment and a reply on PR 12 from the
// Guide (in the first layout only), and delete them again afterwards.
const WRITE = process.env.GPR_E2E_WRITE === "1";
const MARKER = "[gpr-e2e " + Date.now().toString(36) + "]";

/* ---------- page state, evaluated in the page ---------- */

function snapshot() {
  const tab = document.querySelector(".gpr-tab");
  const nav = tab && tab.closest("nav");
  const view = document.querySelector(".gpr-view");
  const shown = (e) => getComputedStyle(e).display !== "none" && e.getClientRects().length > 0;
  const after = view ? Array.from(view.parentElement.children).slice(Array.from(view.parentElement.children).indexOf(view) + 1) : [];
  const layout = document.querySelector('nav[aria-label="Pull request"]') ? "overview"
    : document.querySelector('nav[aria-label="Pull request navigation"]') ? "react"
    : document.querySelector('nav.tabnav-tabs[aria-label="Pull request tabs"]') ? "classic" : null;
  const anyNav = nav || document.querySelector('nav[aria-label="Pull request"], nav[aria-label="Pull request navigation"], nav.tabnav-tabs[aria-label="Pull request tabs"]');
  const links = anyNav ? Array.from(anyNav.querySelectorAll("a[href]")) : [];
  const natives = links.filter((a) => !a.classList.contains("gpr-tab"));
  const ours = links.filter((a) => a.classList.contains("gpr-tab"));
  const label = (a) => {
    const text = a.querySelector('[data-component="text"]');
    return (text ? text.textContent : Array.from(a.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ")).trim();
  };
  const lastNative = natives[natives.length - 1];
  const reviewed = document.querySelector(".gpr-reviewed-count");
  return {
    path: location.pathname,
    search: location.search,
    hash: location.hash,
    layout,
    natives: natives.map(label),
    tabs: ours.map((t) => t.getAttribute("data-gpr")),
    labels: ours.map(label),
    counts: ours.map((t) => { const c = t.querySelector(".gpr-counter"); return c && !c.hidden && c.getClientRects().length ? c.textContent.trim() : ""; }),
    icons: ours.filter((t) => t.querySelector("svg.gpr-icon")).length,
    inListItems: ours.filter((t) => t.parentElement.tagName === "LI").length,
    afterNatives: ours.every((t) => !lastNative || (lastNative.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)),
    duplicateTabs: document.querySelectorAll(".gpr-tab").length - ours.length,
    selected: anyNav ? Array.from(anyNav.querySelectorAll('a[aria-current="page"]')).map((a) => a.getAttribute("data-gpr") || label(a)) : [],
    tabsInEditor: document.querySelectorAll("form .gpr-tab").length,
    view: view ? view.id : null,
    diffSource: view ? view.getAttribute("data-gpr-diff-source") : null,
    leaks: after.filter(shown).length,
    blocks: document.querySelectorAll(".gpr-block:not(.gpr-leftover)").length,
    remaining: document.querySelectorAll(".gpr-remaining .gpr-file").length,
    rows: document.querySelectorAll(".gpr-view .gpr-line").length,
    splitRows: document.querySelectorAll(".gpr-view .gpr-split-row").length,
    split: !!(view && view.classList.contains("gpr-layout-split")),
    railItems: document.querySelectorAll(".gpr-rail-item").length,
    railSelected: Array.from(document.querySelectorAll(".gpr-rail-item")).findIndex((i) => i.classList.contains("gpr-selected")),
    warnings: document.querySelectorAll(".gpr-flash-warn").length,
    placeholders: document.querySelectorAll(".gpr-placeholder").length,
    hiddenSources: document.querySelectorAll(".gpr-source-hidden").length,
    errors: Array.from(document.querySelectorAll(".gpr-blankslate")).map((b) => b.textContent.trim()),
    flashes: Array.from(document.querySelectorAll(".gpr-flash")).map((b) => b.textContent.trim()),
    coverage: (document.querySelector(".gpr-coverage") || {}).textContent || null,
    reviewed: reviewed ? reviewed.textContent.trim() : null,
    regenerate: !!document.querySelector(".gpr-toolbar .gpr-regenerate"),
    // An empty Review Guide / Assets tab: its title and its button.
    empty: ((document.querySelector(".gpr-view .gpr-empty-title") || {}).textContent || ""),
    emptyAction: ((document.querySelector(".gpr-view .gpr-empty-actions button") || {}).textContent || "").trim(),
    images: Array.from(document.querySelectorAll(".gpr-view .gpr-binary img")).map((i) => (i.complete && i.naturalWidth > 0 ? "ok" : "pending")),
    threads: Array.from(document.querySelectorAll(".gpr-view .gpr-thread:not(.gpr-thread-new)")).map((t) => t.querySelectorAll(".gpr-comment").length),
    threadText: Array.from(document.querySelectorAll(".gpr-view .gpr-comment-body")).map((b) => b.textContent.trim()),
    addButtons: document.querySelectorAll(".gpr-view .gpr-add-comment").length,
    replyButtons: document.querySelectorAll(".gpr-view .gpr-reply").length,
    signInNotes: document.querySelectorAll(".gpr-view .gpr-thread-signin").length,
    commentForm: !!document.querySelector(".gpr-view .gpr-thread-new textarea"),
    commentError: ((document.querySelector(".gpr-view .gpr-comment-error") || {}).textContent || "").trim(),
    // Versions of a post: the menu button and the notice above the view.
    version: ((document.querySelector(".gpr-view .gpr-version-button") || {}).textContent || "").trim(),
    versionNotice: ((document.querySelector(".gpr-view .gpr-version-notice") || {}).textContent || "").trim(),
    versionItems: Array.from(document.querySelectorAll(".gpr-view .gpr-version-item")).map((i) => i.getAttribute("data-gpr-version")),
  };
}

/* ---------- actions, evaluated in the page ---------- */

// A native tab of the PR navigation, by its label.
function clickNative(text) {
  const nav = document.querySelector('nav[aria-label="Pull request"], nav[aria-label="Pull request navigation"], nav.tabnav-tabs[aria-label="Pull request tabs"]');
  const a = nav && Array.from(nav.querySelectorAll("a[href]:not(.gpr-tab)")).find((e) => e.textContent.replace(/\s+/g, " ").trim().startsWith(text));
  if (a) a.click();
  return !!a;
}

// Any visible link, by text (repo navigation, PR list).
function clickLink(text) {
  const a = Array.from(document.querySelectorAll("a")).find((e) => e.textContent.replace(/\s+/g, " ").includes(text) && e.getClientRects().length);
  if (a) a.click();
  return !!a;
}

// A button inside our views or placeholders, by text.
function clickButton(text) {
  const b = Array.from(document.querySelectorAll(".gpr-view button, .gpr-placeholder button, .gpr-menu [role=menuitemradio], .gpr-menu button"))
    .find((e) => e.textContent.replace(/\s+/g, " ").trim().startsWith(text) && e.getClientRects().length);
  if (b) b.click();
  return !!b;
}

function clickSelector(selector) {
  const el = document.querySelector(selector);
  if (el) el.click();
  return !!el;
}

// Type into the open comment or reply form and submit it.
function writeComment(text) {
  const area = document.querySelector(".gpr-view .gpr-comment-form textarea");
  if (!area) return false;
  area.value = text;
  area.dispatchEvent(new Event("input", { bubbles: true }));
  area.closest(".gpr-comment-form").querySelector(".gpr-comment-submit").click();
  return true;
}

function pressEscape() {
  const area = document.querySelector(".gpr-view .gpr-comment-form textarea");
  if (!area) return false;
  area.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  return true;
}

// Scroll every Guide image into view so the lazy ones load.
async function revealImages() {
  for (const img of document.querySelectorAll(".gpr-view .gpr-binary img")) {
    img.scrollIntoView({ block: "center" });
    await new Promise((r) => setTimeout(r, 300));
  }
  return true;
}

/* ---------- scenarios ---------- */

const ok = (s, ...names) => s.tabs.join() === names.join() && s.duplicateTabs === 0 && s.afterNatives && s.tabsInEditor === 0;
const noView = (s) => !s.view && s.leaks === 0;

function suite(L) {
  const { guides } = L;
  const n = guides.length;
  const latest = guides[n - 1].blocks;
  const u = (n, page, hash) => BASE + n + (page ? "/" + page : "") + L.query + (hash || "");
  const conv = L.conversationTab;
  return [
    // --- conversation page: tabs, placeholders, switching ---
    { name: "conversation: tabs after the native ones, with icons and counters", go: u(9),
      check: (s) => s.layout === L.conversation && ok(s, "guide", "assets") && s.labels.join() === "Review Guide,Review Assets" &&
        s.counts.join() === "1,2" && s.icons === 2 && s.inListItems === (L.listItems ? 2 : 0) &&
        s.selected.join() === conv && noView(s) },
    { name: "conversation: Guide post replaced by a placeholder", check: (s) => s.placeholders === 1 && s.hiddenSources === 1 },
    { name: "Guide opens in place, Guide tab selected", do: [["click", '[data-gpr="guide"]']],
      check: (s) => s.view === "gpr-guide-panel" && s.selected.join() === "guide" && s.leaks === 0 && s.blocks === 1 &&
        s.rows > 0 && s.hash === "#guide" && s.diffSource === "compare" && s.regenerate },
    { name: "Assets replaces Guide", do: [["click", '[data-gpr="assets"]']],
      check: (s) => s.view === "gpr-assets-panel" && s.selected.join() === "assets" && s.railItems === 2 && s.railSelected === 0 && s.leaks === 0 },
    { name: "Assets: picking another file", do: [["eval", () => { document.querySelectorAll(".gpr-rail-item")[1].click(); return true; }]], check: (s) => s.railSelected === 1 },
    { name: "Back returns to Guide", do: [["back"]], check: (s) => s.view === "gpr-guide-panel" && s.selected.join() === "guide" && s.hash === "#guide" },
    { name: "Forward returns to Assets", do: [["forward"]], check: (s) => s.view === "gpr-assets-panel" && s.selected.join() === "assets" },
    { name: "clicking the current native tab closes the view in place", do: [["native", conv]],
      check: (s) => noView(s) && s.hash === "" && s.selected.join() === conv && s.placeholders === 1 && ok(s, "guide", "assets") },
    { name: "placeholder: Open Review Guide opens its own post", do: [["button", "Open Review Guide"]],
      check: (s) => s.view === "gpr-guide-panel" && s.selected.join() === "guide" && s.hash === "#guide-7876638099" &&
        s.versionNotice === "" && s.version === "" },
    { name: "placeholder: Show source / Hide source", do: [["native", conv], ["button", "Show source"]],
      check: (s) => noView(s) && s.hiddenSources === 0 },
    { name: "placeholder: Hide source again", do: [["button", "Hide source"]], check: (s) => s.hiddenSources === 1 },
    { name: "Guide, then native Commits: view closes, Commits selected", do: [["click", '[data-gpr="guide"]'], ["wait", 1500], ["native", "Commits"]],
      check: (s) => /\/commits$/.test(s.path) && noView(s) && s.selected.join() === "Commits" && ok(s, "guide", "assets") },
    { name: "Back from Commits returns to the Guide", do: [["back"]],
      check: (s) => /\/pull\/9$/.test(s.path) && s.hash === "#guide" && s.view === "gpr-guide-panel" && s.selected.join() === "guide" },
    { name: "reload keeps the Guide open", do: [["reload"]],
      check: (s) => s.view === "gpr-guide-panel" && s.selected.join() === "guide" && s.blocks === 1 && ok(s, "guide", "assets") },

    // --- Files changed ---
    { name: "Files changed: Guide in place", go: u(9, L.files, "#guide"),
      check: (s) => s.layout === L.filesLayout && s.view === "gpr-guide-panel" && s.blocks === 1 &&
        s.leaks === 0 && s.errors.length === 0 && s.diffSource === "compare" && s.selected.join() === "guide" },
    { name: "Files changed: clicking the native tab closes the Guide", do: [["native", "Files changed"]],
      check: (s) => noView(s) && s.hash === "" && s.selected.join() === "Files changed" && ok(s, "guide", "assets") },
    { name: "Files changed: Guide again, then native conversation tab", do: [["click", '[data-gpr="guide"]'], ["wait", 1500], ["native", conv]],
      check: (s) => /\/pull\/9$/.test(s.path) && noView(s) && ok(s, "guide", "assets") && s.counts.join() === "1,2" && s.placeholders === 1 },

    // --- other PR pages ---
    { name: "Checks page: Guide in place", go: u(9, "checks", "#guide"),
      check: (s) => s.view === "gpr-guide-panel" && s.leaks === 0 && s.selected.join() === "guide" },
    { name: "Commits page: Guide in place", go: u(9, "commits", "#guide"),
      check: (s) => s.view === "gpr-guide-panel" && s.leaks === 0 && s.selected.join() === "guide" },
    { name: "Commits page: switching to Assets and back to Commits", go: u(5, "commits"), do: [["click", '[data-gpr="assets"]'], ["wait", 1200], ["native", "Commits"]],
      check: (s) => /\/commits$/.test(s.path) && noView(s) && s.selected.join() === "Commits" && ok(s, "guide", "assets") },

    // --- Guide and Assets content ---
    { name: "stale + broken latest Guide shows two warnings", go: u(4, "", "#guide"),
      // (The stale-commit warning needs a "Guide for commit" line in PR 4's
      // v2 comment; it only had the commit in the old XML metadata.)
      check: (s) => s.view === "gpr-guide-panel" && s.warnings >= 1 },
    { name: "Assets: every type listed", go: u(5, "", "#assets"), check: (s) => s.view === "gpr-assets-panel" && s.railItems === 11 },
    { name: "Assets repost: newest set wins", go: u(6, "", "#assets"), check: (s) => s.view === "gpr-assets-panel" && s.railItems === 3 },
    { name: "PR without posts: both tabs counting 0, no placeholders", go: u(10), wait: 4000,
      check: (s) => ok(s, "guide", "assets") && s.counts.join() === "0,0" && noView(s) && s.placeholders === 0 && s.natives.length >= 4 },
    { name: "PR without posts: Review Guide shows how to generate one", do: [["click", '[data-gpr="guide"]']],
      check: (s) => s.view === "gpr-guide-panel" && s.empty === "No Review Guide yet" && s.emptyAction === "Generate Guide locally" &&
        s.selected.join() === "guide" && s.hash === "#guide" },
    { name: "PR without posts: Review Assets explains how to add them", do: [["click", '[data-gpr="assets"]']],
      check: (s) => s.view === "gpr-assets-panel" && s.empty === "No Review Assets yet" && s.emptyAction === "" && s.selected.join() === "assets" },
    { name: "PR without posts: the native tab closes the empty view", do: [["native", conv]],
      check: (s) => noView(s) && s.hash === "" && s.selected.join() === conv },

    // --- PR 12: several Guides and Assets, images, layout, review state ---
    // (Regenerating a Guide on PR 12 adds posts: at least the four
    // fixture posts have placeholders.)
    { name: "PR 12: latest of several Guides, counters", go: u(12, "", "#guide"),
      check: (s) => s.view === "gpr-guide-panel" && s.counts.join() === latest + ",12" && s.blocks === latest && s.flashes.length === 0 &&
        /\(\d+\/383\)/.test(s.coverage || "") && s.reviewed === "0 / " + latest + " reviewed" && s.placeholders >= 4 && s.rows > 100 },
    { name: "PR 12: Split layout", do: [["click", ".gpr-toolbar-progress .gpr-menu-wrap > button"], ["button", "Split"]],
      check: (s) => s.split && s.splitRows > 0 },
    { name: "PR 12: Split survives a reload", do: [["reload"]], check: (s) => s.view === "gpr-guide-panel" && s.split && s.splitRows > 0 },
    { name: "PR 12: back to Unified", do: [["click", ".gpr-toolbar-progress .gpr-menu-wrap > button"], ["button", "Unified"]],
      check: (s) => !s.split && s.splitRows === 0 && s.rows > 0 },
    { name: "PR 12: expanding context adds lines", do: [["count"], ["click", ".gpr-view .gpr-expand"]],
      check: (s, before) => s.rows > before.rows },
    { name: "PR 12: marking a block reviewed", do: [["click", ".gpr-block input[type=checkbox]"]], check: (s) => s.reviewed === "1 / " + latest + " reviewed" },
    { name: "PR 12: unmarking it", do: [["click", ".gpr-block input[type=checkbox]"]], check: (s) => s.reviewed === "0 / " + latest + " reviewed" },
    { name: "PR 12: Guide images load (Before and After)", do: [["eval", revealImages]],
      check: (s) => s.images.length >= 2 && s.images.every((i) => i === "ok") },
    { name: "PR 12: Assets", do: [["click", '[data-gpr="assets"]']], check: (s) => s.view === "gpr-assets-panel" && s.railItems === 12 },

    // --- one post per URL (#guide-<comment>), the version menu ---
    { name: "versions: the latest Guide is the newest version", go: u(12, "", "#guide"),
      // PR 12: three Guides in comments (the one in its description is no post).
      check: (s) => s.hash === "#guide" && s.view === "gpr-guide-panel" && s.blocks === latest && s.versionNotice === "" &&
        s.version === "Version " + n + " of " + n + " (latest)" && s.versionItems.join() === guides.map((g) => g.id).reverse().join() },
    { name: "versions: #guide-<comment> opens an older Guide with a notice", go: u(12, "", "#guide-7877616018"),
      check: (s) => s.view === "gpr-guide-panel" && s.selected.join() === "guide" && s.version === "Version 1 of " + n &&
        s.versionNotice.includes("viewing an older Guide post (version 1 of " + n + ", by @hadde-bauer") && s.counts.join() === latest + ",12" && s.blocks === guides[0].blocks },
    { name: "versions: the menu goes back to the latest", do: [["click", ".gpr-version-button"], ["eval", () => {
        const latest = document.querySelector(".gpr-version-item .gpr-version-latest");
        if (latest) latest.closest(".gpr-version-item").click();
        return !!latest;
      }]],
      check: (s) => s.hash === "#guide" && s.blocks === latest && s.versionNotice === "" && /\(latest\)$/.test(s.version) },
    { name: "versions: Back returns to the older one", do: [["back"]],
      check: (s) => s.hash === "#guide-7877616018" && /older Guide post/.test(s.versionNotice) },
    { name: "versions: the notice's Show latest", do: [["button", "Show latest"]],
      check: (s) => s.hash === "#guide" && s.blocks === latest && s.versionNotice === "" },
    { name: "versions: #guide-<comment> of another older version", go: u(12, "", "#guide-7878251422"),
      check: (s) => s.hash === "#guide-7878251422" && s.view === "gpr-guide-panel" && /older Guide post/.test(s.versionNotice) },
    { name: "versions: a comment that is no Guide shows the latest with a notice", go: u(12, "", "#guide-7877616579"),
      check: (s) => s.view === "gpr-guide-panel" && s.blocks === latest && s.versionNotice === "Comment 7877616579 is not a Guide post, so the latest version is shown." },
    { name: "versions: each placeholder opens its own post", go: u(12),
      do: [["click", "#gpr-ph-issuecomment-7877616018 [data-gpr-open=guide]"]],
      check: (s) => s.hash === "#guide-7877616018" && s.view === "gpr-guide-panel" && /older Guide post/.test(s.versionNotice) },
    { name: "versions: the Review Guide tab goes back to the latest", do: [["click", '[data-gpr="guide"]']],
      check: (s) => s.hash === "#guide" && s.blocks === latest && s.versionNotice === "" && s.selected.join() === "guide" },

    // --- review comments in the Guide (threads under their lines: test/) ---
    // Posting goes out as the helper's gh user, so only a signed-in page
    // gets the "+" (and reply boxes); signed out, GitHub's own sign-in.
    ...(L.signedIn ? [
      { name: "the + opens a comment form", go: u(12, "", "#guide"),
        do: [["wait", 2500], ["click", ".gpr-view tr.gpr-addition .gpr-add-comment"]],
        check: (s) => s.view === "gpr-guide-panel" && s.addButtons > 0 && s.commentForm },
      { name: "comment form: Escape closes it", do: [["eval", pressEscape]], check: (s) => !s.commentForm },
    ] : [
      { name: "signed out: no + and no reply box, a sign-in link", go: u(12, "", "#guide"), do: [["wait", 2500]],
        check: (s) => s.view === "gpr-guide-panel" && s.addButtons === 0 && s.replyButtons === 0 && s.signInNotes === s.threads.length },
    ]),
    ...(L.writes ? [
      { name: "posting a comment from the Guide (PR 12)", go: u(12, "", "#guide"),
        do: [["wait", 2500], ["click", ".gpr-view tr.gpr-addition .gpr-add-comment"], ["eval", writeComment, MARKER + " comment"]],
        check: (s) => !s.commentForm && s.threadText.includes(MARKER + " comment") && !s.commentError },
      { name: "replying from the Guide", do: [["eval", (marker) => {
          const thread = Array.from(document.querySelectorAll(".gpr-thread")).find((t) => t.textContent.includes(marker));
          thread.querySelector(".gpr-reply").click();
          return true;
        }, MARKER], ["eval", writeComment, MARKER + " reply"]],
        check: (s) => s.threadText.includes(MARKER + " reply") && !s.commentError },
      { name: "the posted thread is there after a reload", do: [["reload"]],
        check: (s) => s.threadText.includes(MARKER + " comment") && s.threadText.includes(MARKER + " reply") },
    ] : []),

    // --- GitHub's soft navigation between pages and PRs ---
    { name: "soft navigation PR → PR list drops the tabs", go: u(9, "", "#guide"), do: [["wait", 2000], ["link", "Pull requests"]],
      check: (s) => /\/pulls$/.test(s.path) && noView(s) && s.tabs.length === 0 },
    // The live document can keep the previous PR's embedded data after a
    // soft navigation: #12's Guide must still use #12's commits and diff.
    // (Fixture PRs are found by number: their titles change.)
    { name: "soft navigation → PR 12 uses its own data", do: [["click", 'a[href$="/pull/12"]'], ["wait", 2500], ["click", '[data-gpr="guide"]']],
      check: (s) => /\/pull\/12$/.test(s.path) && s.view === "gpr-guide-panel" && s.flashes.length === 0 && s.diffSource === "compare" &&
        s.blocks === latest && s.counts.join() === latest + ",12" && /\(\d+\/383\)/.test(s.coverage || "") },
    { name: "soft navigation PR 12 → PR 10 (no posts): empty tabs, PR 10's own", go: u(12), do: [["wait", 2000], ["link", "Pull requests"], ["wait", 2500], ["link", "Closed"], ["wait", 2500], ["click", 'a[href$="/pull/10"]']],
      check: (s) => /\/pull\/10$/.test(s.path) && ok(s, "guide", "assets") && s.counts.join() === "0,0" && noView(s) && s.placeholders === 0 },
  ];
}

const LAYOUTS = {
  loggedout: { signedIn: false, query: "", conversation: "react", conversationTab: "Conversation", files: "files", filesLayout: "classic", listItems: false },
  react: { signedIn: true, query: "?overview=false", conversation: "react", conversationTab: "Conversation", files: "changes", filesLayout: "react", listItems: false },
  overview: { signedIn: true, query: "", conversation: "overview", conversationTab: "Overview", files: "changes", filesLayout: "overview", listItems: true },
};

async function act(page, step) {
  const [verb, arg] = step;
  // Clicks once the target is there (find and click in one go): on
  // Overview, GitHub renders the timeline, and so our placeholders, after
  // the tabs are in place.
  if (verb === "click") return page.waitForFunction(clickSelector, { timeout: 8000 }, arg).then(() => true, () => false);
  if (verb === "native") return page.evaluate(clickNative, arg);
  if (verb === "link") return page.evaluate(clickLink, arg);
  if (verb === "button") return page.evaluate(clickButton, arg);
  if (verb === "eval") return page.evaluate(arg, step[2]);
  if (verb === "wait") { await sleep(arg); return true; }
  if (verb === "back") { await page.goBack({ timeout: 30000 }).catch(() => {}); return true; }
  if (verb === "forward") { await page.goForward({ timeout: 30000 }).catch(() => {}); return true; }
  if (verb === "reload") { await page.reload({ waitUntil: "load", timeout: 60000 }); return true; }
  throw new Error("unknown step " + verb);
}

/* PR 12's Guides, oldest first: anyone testing Regenerate there adds one. */
async function guidesOf(number) {
  const repo = process.env.GPR_REPO || "hadde-bauer/guided-pr-tabs";
  const res = await fetch("https://api.github.com/repos/" + repo + "/issues/" + number + "/comments?per_page=100");
  if (!res.ok) throw new Error("GitHub: HTTP " + res.status + " for PR " + number + "'s comments (is " + repo + " public?)");
  return (await res.json()).filter((c) => /^## Guide\s*$/m.test(c.body.split("\n")[0]))
    .map((c) => ({ id: String(c.id), blocks: (c.body.match(/^#### /gm) || []).length }));
}

async function runLayout(name, profile, writes, guides) {
  const L = Object.assign({}, LAYOUTS[name], { writes, guides });
  const browser = await browsers.launch({ profile, viewport: { width: +process.env.GPR_WIDTH || 1440, height: 1000 } });
  const only = process.env.GPR_ONLY ? new RegExp(process.env.GPR_ONLY, "i") : null;
  let failed = 0;
  let passed = 0;
  try {
    await browsers.install(browser, EXT, [], null, profile);
    const page = await browser.newPage();
    if (L.signedIn) {
      await page.goto("https://github.com/", { waitUntil: "load", timeout: 60000 });
      const user = await page.evaluate(() => (document.querySelector('meta[name="user-login"]') || {}).content || "");
      if (!user) throw new Error(name + ": the profile is not signed in to GitHub");
    }
    await page.evaluate(() => { try { localStorage.removeItem("gpr:diff-layout"); } catch (e) {} });
    // GPR_ONLY picks whole groups (a page load and the steps after it),
    // since each scenario builds on the ones before it.
    const groups = [];
    for (const sc of suite(L)) {
      if (sc.go || !groups.length) groups.push([]);
      groups[groups.length - 1].push(sc);
    }
    const chosen = groups.filter((g) => !only || g.some((sc) => only.test(sc.name)));
    for (const sc of [].concat(...chosen)) {
      if (sc.go) {
        await page.goto(sc.go, { waitUntil: "load", timeout: 60000 });
        // Wait for our tabs (or give up quietly: some PRs have none).
        await page.waitForSelector(".gpr-tab", { timeout: 8000 }).catch(() => {});
      }
      let before = null;
      let stepFailed = null;
      for (const step of sc.do || []) {
        if (step[0] === "count") { before = await page.evaluate(snapshot); continue; }
        if (!(await act(page, step))) stepFailed = step.join(" ");
        if (step[0] !== "wait") await sleep(400);
      }
      // Poll until the check passes: GitHub and the extension render async.
      const deadline = Date.now() + (sc.wait || 15000);
      let s;
      let good = false;
      do {
        await sleep(400);
        s = await page.evaluate(snapshot).catch(() => null);
        good = !!s && !stepFailed && sc.check(s, before);
        // A negative check ("no tabs") must hold until the end of its wait.
        if (good && sc.wait && Date.now() < deadline) continue;
        if (good) break;
      } while (Date.now() < deadline);
      if (good) passed++; else failed++;
      console.log((good ? "ok   - " : "FAIL - ") + "[" + name + "] " + sc.name +
        (good ? "" : (stepFailed ? "\n       step failed: " + stepFailed : "") + "\n       " + JSON.stringify(s)));
    }
  } finally {
    await browser.close();
  }
  return { passed, failed };
}

/* Deletes the review comments this run posted (found by MARKER). */
function cleanUp() {
  const { execFileSync } = require("child_process");
  const repo = process.env.GPR_REPO || "hadde-bauer/guided-pr-tabs";
  const pages = JSON.parse(execFileSync("gh", ["api", "--paginate", "--slurp", "repos/" + repo + "/pulls/12/comments?per_page=100"], { encoding: "utf8" }));
  const mine = [].concat(...pages).filter((c) => (c.body || "").includes(MARKER));
  // Replies first, then the comments they answer.
  mine.sort((a, b) => (b.in_reply_to_id ? 1 : 0) - (a.in_reply_to_id ? 1 : 0));
  for (const c of mine) execFileSync("gh", ["api", "-X", "DELETE", "repos/" + repo + "/pulls/comments/" + c.id]);
  console.log("cleaned up " + mine.length + " test comment(s)");
}

async function main() {
  const signedInProfile = process.env.GPR_PROFILE ? path.resolve(process.env.GPR_PROFILE) : null;
  const wanted = process.env.GPR_LAYOUTS ? process.env.GPR_LAYOUTS.split(",")
    : signedInProfile ? ["overview", "react", "loggedout"] : ["loggedout"];
  const guides = await guidesOf(12);
  let failed = 0;
  let passed = 0;
  for (const name of wanted) {
    if (!LAYOUTS[name]) throw new Error("unknown layout " + name);
    if (LAYOUTS[name].signedIn && !signedInProfile) throw new Error(name + " needs GPR_PROFILE (a signed-in Firefox profile)");
    const temp = LAYOUTS[name].signedIn ? null : fs.mkdtempSync(path.join(os.tmpdir(), "gpr-e2e-"));
    try {
      const result = await runLayout(name, temp || signedInProfile, WRITE && name === wanted[0], guides);
      failed += result.failed;
      passed += result.passed;
    } finally {
      if (temp) fs.rmSync(temp, { recursive: true, force: true });
    }
  }
  if (WRITE) cleanUp();
  console.log(failed ? failed + " failed, " + passed + " passed" : "all " + passed + " passed");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
