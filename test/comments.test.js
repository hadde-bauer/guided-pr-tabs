/* Review comments in the Guide: threads under their lines, the "+" form,
   replies, and the helper's request validation. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const fs = require("node:fs");
const path = require("node:path");
const github = require("../native/platforms/github.js");
const { reviewRequest } = require("../native/guided-pr-agent.js");
const { loadScripts } = require("./scripts.js");

function makeWindow() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://github.com/o/r/pull/7", runScripts: "outside-only" });
  loadScripts(dom.window, ["main.js"]);
  return dom.window;
}

const DIFF = [
  "diff --git a/app/pricing.ts b/app/pricing.ts",
  "index 1111111..2222222 100644",
  "--- a/app/pricing.ts",
  "+++ b/app/pricing.ts",
  "@@ -1,4 +1,5 @@",
  " const a = 1;",
  "-const fee = 500;",
  "+const fee = 550;",
  " const b = 2;",
  " const c = 3;",
  "+const extra = 9;",
  "",
].join("\n");

const GUIDE = "## Guide\n\n#### Fee amount\n\nFee rises.\n\n- [pricing.ts · lines 1–5](https://github.com/o/r/pull/7/files)\n";

const HEAD = "2".repeat(40);

/* A comments model like GuidedPRComments.create's, without the network. */
function fakeModel(w, comments, helperAvailable) {
  const listeners = [];
  const calls = [];
  const model = {
    headSha: HEAD,
    helper: helperAvailable,
    threads: new w.GuidedPRComments.Threads(comments),
    onChange(fn) { listeners.push(fn); return () => {}; },
    load() { return Promise.resolve(model); },
    post(target) {
      calls.push(["post", target]);
      const c = { id: 900 + calls.length, inReplyTo: null, path: target.path, line: target.line, side: target.side, author: "me", body: target.body, bodyHtml: "<p>" + target.body + "</p>", createdAt: new Date().toISOString() };
      comments.push(c);
      model.threads = new w.GuidedPRComments.Threads(comments);
      listeners.forEach((fn) => fn(model));
      return Promise.resolve(c);
    },
    reply(id, body) {
      calls.push(["reply", id, body]);
      comments.push({ id: 990, inReplyTo: id, path: "app/pricing.ts", line: null, side: "RIGHT", author: "me", body, createdAt: new Date().toISOString() });
      model.threads = new w.GuidedPRComments.Threads(comments);
      listeners.forEach((fn) => fn(model));
      return Promise.resolve({});
    },
  };
  return { model, calls };
}

function guideView(w, model) {
  const posts = [{ id: "issuecomment-1", order: 0, author: "octocat", association: "OWNER", trusted: true, ...w.GuidedPRCore.parsePost(GUIDE) }];
  const selection = w.GuidedPRCore.selectVersion(posts, "guide");
  const files = w.GuidedPRCore.parseUnifiedDiff(DIFF);
  const view = w.GuidedPRGuide.buildGuideView(w.document, selection, files, { headSha: HEAD, pr: w.GuidedPRGitHub.parsePrUrl(w.location), platform: w.GuidedPRGitHub, prKey: "o/r/7", comments: model });
  w.document.body.appendChild(view);
  return view;
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const plain = (value) => JSON.parse(JSON.stringify(value));

test("threads group replies under their root and skip outdated ones", () => {
  const w = makeWindow();
  const threads = new w.GuidedPRComments.Threads([
    { id: 2, inReplyTo: 1, path: "a.ts", line: null, side: "RIGHT", createdAt: "2026-01-02" },
    { id: 1, inReplyTo: null, path: "a.ts", line: 3, side: "RIGHT", createdAt: "2026-01-01" },
    { id: 3, inReplyTo: null, path: "a.ts", line: null, side: "RIGHT", createdAt: "2026-01-03" },
    { id: 4, inReplyTo: null, path: "a.ts", line: 3, side: "LEFT", createdAt: "2026-01-04" },
  ]);
  assert.equal(threads.list.length, 2);
  const right = threads.at("a.ts", "RIGHT", 3);
  assert.equal(right.length, 1);
  assert.deepEqual(Array.from(right[0].replies, (c) => c.id), [2]);
  assert.equal(threads.at("a.ts", "LEFT", 3)[0].root.id, 4);
  assert.equal(threads.at("a.ts", "RIGHT", 4).length, 0);
});

test("existing threads show under their line, on the right side", async () => {
  const w = makeWindow();
  const { model } = fakeModel(w, [
    { id: 1, inReplyTo: null, path: "app/pricing.ts", line: 2, side: "RIGHT", author: "alice", association: "MEMBER", body: "Why 550?", bodyHtml: "<p>Why <strong>550</strong>?</p><script>alert(1)</script><img src=x onerror=alert(1)>", url: "https://github.com/o/r/pull/7#discussion_r1", createdAt: "2026-01-01T00:00:00Z" },
    { id: 2, inReplyTo: 1, path: "app/pricing.ts", line: 2, side: "RIGHT", author: "bob", body: "Policy.", createdAt: "2026-01-02T00:00:00Z" },
    { id: 3, inReplyTo: null, path: "app/pricing.ts", line: 2, side: "LEFT", author: "carol", body: "Old fee.", createdAt: "2026-01-03T00:00:00Z" },
  ], true);
  const view = guideView(w, model);
  await tick();
  const threads = view.querySelectorAll(".gpr-thread");
  assert.equal(threads.length, 2);
  // The RIGHT thread follows the added line 2, the LEFT one the deleted line 2.
  const added = threads[1].closest("tr").previousElementSibling;
  assert.match(added.className, /gpr-addition/);
  assert.equal(added.querySelectorAll(".gpr-num")[1].textContent, "2");
  const deleted = threads[0].closest("tr").previousElementSibling;
  assert.match(deleted.className, /gpr-deletion/);
  assert.deepEqual(Array.from(threads[1].querySelectorAll(".gpr-comment-header strong"), (s) => s.textContent), ["alice", "bob"]);
  const body = threads[1].querySelector(".gpr-comment-body");
  assert.equal(body.querySelector("strong").textContent, "550");
  assert.equal(body.querySelector("script"), null);
  assert.equal(body.querySelector("img").hasAttribute("onerror"), false);
  assert.equal(threads[1].querySelector(".gpr-comment-time").getAttribute("href"), "https://github.com/o/r/pull/7#discussion_r1");
});

test("the + on a line opens a form that posts to that line and side", async () => {
  const w = makeWindow();
  const { model, calls } = fakeModel(w, [], true);
  const view = guideView(w, model);
  const rows = Array.from(view.querySelectorAll("tr.gpr-line"));
  // Only diff lines get a "+": 5 diff rows here, one button each.
  assert.equal(view.querySelectorAll(".gpr-add-comment").length, rows.length);
  const deletion = rows.find((r) => /gpr-deletion/.test(r.className));
  deletion.querySelector(".gpr-add-comment").click();
  const area = view.querySelector(".gpr-thread-new textarea");
  assert.ok(area);
  area.value = "Keep 500?";
  area.dispatchEvent(new w.Event("input"));
  view.querySelector(".gpr-comment-submit").click();
  await tick();
  assert.deepEqual(plain(calls[0]), ["post", { path: "app/pricing.ts", side: "LEFT", line: 2, body: "Keep 500?" }]);
  assert.equal(view.querySelector(".gpr-thread-new"), null, "form closes");
  assert.equal(view.querySelectorAll(".gpr-thread").length, 1, "the new comment shows");
  const addition = Array.from(view.querySelectorAll("tr.gpr-line")).filter((r) => /gpr-addition/.test(r.className)).pop();
  addition.querySelector(".gpr-add-comment").click();
  const second = view.querySelector(".gpr-thread-new textarea");
  second.value = "New line";
  second.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true }));
  await tick();
  assert.deepEqual(plain(calls[1]), ["post", { path: "app/pricing.ts", side: "RIGHT", line: 5, body: "New line" }]);
});

test("a failed post keeps the draft and shows the error", async () => {
  const w = makeWindow();
  const { model } = fakeModel(w, [], true);
  model.post = () => Promise.reject(new Error("line must be part of the diff"));
  const view = guideView(w, model);
  view.querySelector("tr.gpr-addition .gpr-add-comment").click();
  const area = view.querySelector(".gpr-thread-new textarea");
  area.value = "Draft";
  area.dispatchEvent(new w.Event("input"));
  view.querySelector(".gpr-comment-submit").click();
  await tick();
  await tick();
  assert.equal(view.querySelector(".gpr-thread-new textarea").value, "Draft");
  assert.match(view.querySelector(".gpr-comment-error").textContent, /part of the diff/);
});

test("Escape or Cancel asks before a typed comment goes", () => {
  const w = makeWindow();
  const { model } = fakeModel(w, [], true);
  const view = guideView(w, model);
  const answers = [false, true];
  const asked = [];
  w.confirm = (text) => { asked.push(text); return answers.shift(); };
  view.querySelector("tr.gpr-addition .gpr-add-comment").click();
  const area = view.querySelector(".gpr-thread-new textarea");
  area.value = "Half a thought";
  area.dispatchEvent(new w.Event("input"));
  area.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape" }));
  assert.equal(view.querySelector(".gpr-thread-new textarea").value, "Half a thought");
  Array.from(view.querySelectorAll(".gpr-thread-new button")).find((b) => b.textContent === "Cancel").click();
  assert.equal(view.querySelector(".gpr-thread-new"), null);
  assert.deepEqual(asked, ["Discard this comment?", "Discard this comment?"]);
  view.querySelector("tr.gpr-addition .gpr-add-comment").click();
  view.querySelector(".gpr-thread-new textarea").dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape" }));
  assert.equal(view.querySelector(".gpr-thread-new"), null, "an empty form closes without asking");
  assert.equal(asked.length, 2);
});

test("replying from a thread", async () => {
  const w = makeWindow();
  const { model, calls } = fakeModel(w, [
    { id: 7, inReplyTo: null, path: "app/pricing.ts", line: 4, side: "RIGHT", author: "alice", body: "Hm", createdAt: "2026-01-01T00:00:00Z" },
  ], true);
  const view = guideView(w, model);
  view.querySelector(".gpr-reply").click();
  const area = view.querySelector('[data-thread="7"] textarea');
  area.value = "Agreed";
  area.dispatchEvent(new w.Event("input"));
  view.querySelector('[data-thread="7"] .gpr-comment-submit').click();
  await tick();
  assert.deepEqual(plain(calls[0]), ["reply", 7, "Agreed"]);
  assert.equal(view.querySelectorAll('[data-thread="7"] .gpr-comment').length, 2);
});

test("without the helper: threads still show, writing points to Files changed", async () => {
  const w = makeWindow();
  const { model } = fakeModel(w, [
    { id: 7, inReplyTo: null, path: "app/pricing.ts", line: 4, side: "RIGHT", author: "alice", body: "Hm", url: "https://github.com/o/r/pull/7#discussion_r7", createdAt: "2026-01-01T00:00:00Z" },
  ], false);
  const view = guideView(w, model);
  assert.equal(view.querySelector(".gpr-reply"), null);
  assert.equal(view.querySelector('[data-thread="7"] a.gpr-button').textContent, "Reply on GitHub");
  view.querySelector("tr.gpr-addition .gpr-add-comment").click();
  assert.equal(view.querySelector(".gpr-thread-new textarea"), null);
  assert.match(view.querySelector(".gpr-comment-note").textContent, /native\/install\.sh/);
});

test("helper: review-comment requests are validated before gh runs", () => {
  const base = { host: "github.com", repo: "o/r", number: "7", asUser: "octocat" };
  const args = (m) => github.reviewArgs(reviewRequest(m).request);
  assert.deepEqual(args({ ...base, type: "review-comments" }).slice(0, 4), ["api", "--paginate", "--slurp", "repos/o/r/pulls/7/comments?per_page=100"]);
  const comment = args({ ...base, type: "comment", path: "a b/c=d.ts", line: 12, side: "LEFT", commit: HEAD, body: "@file -F x=1" });
  assert.ok(comment.includes("body=@file -F x=1"), "body is a raw (-f) field");
  assert.equal(comment[comment.indexOf("body=@file -F x=1") - 1], "-f");
  assert.ok(comment.includes("path=a b/c=d.ts"));
  assert.ok(comment.includes("line=12"));
  assert.ok(comment.includes("side=LEFT"));
  assert.deepEqual(args({ ...base, type: "reply", inReplyTo: 99, body: "ok" }).slice(0, 4), ["api", "-X", "POST", "repos/o/r/pulls/7/comments/99/replies"]);
  const bad = [
    { ...base, type: "comment", path: "a.ts", line: 1, side: "RIGHT", commit: HEAD, body: "  " },
    { ...base, type: "comment", path: "/etc/passwd", line: 1, side: "RIGHT", commit: HEAD, body: "x" },
    { ...base, type: "comment", path: "a.ts", line: 0, side: "RIGHT", commit: HEAD, body: "x" },
    { ...base, type: "comment", path: "a.ts", line: 1, side: "UP", commit: HEAD, body: "x" },
    { ...base, type: "comment", path: "a.ts", line: 1, side: "RIGHT", commit: "main", body: "x" },
    { ...base, type: "reply", inReplyTo: "1/../2", body: "x" },
    { ...base, repo: "o/r;rm", type: "review-comments" },
    { ...base, number: "7a", type: "review-comments" },
    { ...base, host: "gitlab.com", type: "review-comments" },
  ];
  for (const message of bad) assert.throws(() => reviewRequest(message), undefined, JSON.stringify(message));
  // Posting names the page's user; the helper checks it against the CLI's.
  assert.throws(() => reviewRequest({ ...base, asUser: "", type: "reply", inReplyTo: 99, body: "ok" }), /Sign in/);
  assert.throws(() => reviewRequest({ ...base, asUser: "a b", type: "reply", inReplyTo: 99, body: "ok" }), /user name/);
  assert.equal(reviewRequest({ ...base, type: "reply", inReplyTo: 99, body: "ok" }).request.asUser, "octocat");
  const trimmed = makeWindow().GuidedPRGitHub.reviewComment({ id: 5, in_reply_to_id: 4, path: "a", line: 3, side: "LEFT", user: { login: "x" }, body: "b", body_html: "<p>b</p>", html_url: "u", created_at: "t", author_association: "OWNER" });
  assert.deepEqual(plain(trimmed), { id: 5, inReplyTo: 4, path: "a", line: 3, side: "LEFT", author: "x", association: "OWNER", body: "b", bodyHtml: "<p>b</p>", url: "u", createdAt: "t" });
});

/* Posting goes out as the CLI's user, so the Guide offers it only to the
   user the page is signed in as. */
function postingView(posting) {
  const w = makeWindow();
  const { model } = fakeModel(w, [
    { id: 7, inReplyTo: null, path: "app/pricing.ts", line: 4, side: "RIGHT", author: "alice", body: "Hm", createdAt: "2026-01-01T00:00:00Z" },
  ], true);
  model.posting = () => posting;
  return guideView(w, model);
}

test("signed out: no reply box and no +, a sign-in link instead", () => {
  const view = postingView({ reason: "signed-out", signIn: "https://github.com/login?return_to=%2Fo%2Fr%2Fpull%2F7" });
  assert.equal(view.querySelector(".gpr-reply"), null);
  assert.equal(view.querySelectorAll(".gpr-add-comment").length, 0);
  const note = view.querySelector('[data-thread="7"] .gpr-thread-signin');
  assert.equal(note.textContent, "Please sign in to reply");
  assert.equal(note.querySelector("a").getAttribute("href"), "https://github.com/login?return_to=%2Fo%2Fr%2Fpull%2F7");
});

test("page and CLI signed in as different users: posting is off and says why", () => {
  const view = postingView({ reason: "mismatch", cli: "gh", viewer: "bot", pageUser: "octocat" });
  assert.equal(view.querySelector(".gpr-reply"), null);
  assert.equal(view.querySelectorAll(".gpr-add-comment").length, 0);
  assert.match(view.querySelector(".gpr-thread-signin").textContent, /gh is signed in as @bot, this page as @octocat/);
  const note = view.querySelector(".gpr-posting-note");
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /^Commenting from the Guide is off: gh is signed in as @bot, this page as @octocat\./);
  assert.equal(postingView({ reason: "signed-out" }).querySelector(".gpr-posting-note").hidden, true);
});

test("the comments model: posting only as the page's user", async () => {
  const w = makeWindow();
  w.GuidedPRExt.askHelper = () => Promise.resolve({ comments: [], viewer: "octocat" });
  const platform = Object.assign({}, w.GuidedPRGitHub, { pageUser: () => Promise.resolve("octocat"), reviewComments: () => Promise.resolve([]) });
  const pr = w.GuidedPRGitHub.parsePrUrl(w.location);
  const model = w.GuidedPRComments.create(pr, { platform });
  await model.load();
  assert.deepEqual(plain(model.posting()), { ok: true });
  model.pageUser = "someone";
  assert.equal(model.posting().reason, "mismatch");
  model.pageUser = null;
  assert.equal(model.posting().reason, "signed-out");
  model.helper = false;
  assert.equal(model.posting().reason, "signed-out", "signed out, the helper's absence does not matter");
  model.pageUser = "octocat";
  assert.equal(model.posting().reason, "helper");
});

/* A GitLab-like platform: threads from the page, posts through the helper. */
function pagePlatform(w, reads, user) {
  return Object.assign({}, w.GuidedPRGitHub, {
    readsPageComments: true,
    pageUser: () => user,
    reviewComments: () => reads.shift() || Promise.resolve([]),
    reviewComment: (c) => c,
  });
}
const note = (id, body) => ({ id, inReplyTo: null, path: "app/pricing.ts", line: 4, side: "RIGHT", author: "octocat", body });

test("the comments model: the + stays offered until the page's user is known; posts wait for it", async () => {
  const w = makeWindow();
  let signedIn;
  const user = new Promise((r) => { signedIn = r; });
  const sent = [];
  w.GuidedPRExt.askHelper = (m) => {
    sent.push(m);
    return m.type === "review-comments" ? Promise.resolve({ comments: [], viewer: "octocat" }) : Promise.resolve({ comment: note(5, m.body) });
  };
  const model = w.GuidedPRComments.create(w.GuidedPRGitHub.parsePrUrl(w.location), { platform: pagePlatform(w, [], user) });
  model.load();
  await tick();
  assert.equal(model.posting().ok, true, "not known yet: offered");
  const posting = model.reply(1, "ok");
  await tick();
  assert.equal(sent.filter((m) => m.type === "reply").length, 0, "the post waits for the page's user");
  signedIn("octocat");
  await posting;
  assert.equal(sent.find((m) => m.type === "reply").asUser, "octocat");
});

test("the comments model: a lagging read of the page keeps what was posted, and nothing twice", async () => {
  const w = makeWindow();
  let lagging;
  const reads = [Promise.resolve([note(1, "first")]), new Promise((r) => { lagging = r; })];
  w.GuidedPRExt.askHelper = (m) => (m.type === "review-comments" ? Promise.resolve({ comments: [], viewer: "octocat" })
    : Promise.resolve({ comment: note(2, m.body) }));
  const model = w.GuidedPRComments.create(w.GuidedPRGitHub.parsePrUrl(w.location), { platform: pagePlatform(w, reads, Promise.resolve("octocat")) });
  await model.load();
  await model.reply(1, "second");
  const bodies = () => plain(model.threads.list.flatMap((t) => [t.root].concat(t.replies)).map((c) => c.body));
  assert.deepEqual(bodies(), ["first", "second"]);
  lagging([note(1, "first")]); // a replica without the new note yet
  await tick();
  assert.deepEqual(bodies(), ["first", "second"], "the posted note stays");
  reads.push(Promise.resolve([note(1, "first"), note(2, "second")]));
  await model.reply(1, "second"); // the helper answers with id 2 again: no duplicate
  await tick();
  assert.deepEqual(bodies(), ["first", "second"]);
});
