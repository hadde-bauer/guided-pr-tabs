/* The native helper's GitLab platform (native/platforms/gitlab.js) with a
   fake glab, and Guides written for a merge request as the GitLab adapter
   reads them. */
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const gitlab = require("../native/platforms/gitlab.js");
const { PLATFORMS, prTarget, reviewRequest, agentEnv, diffFiles, extractGuide } = require("../native/guided-pr-agent.js");

const PROJECT = "127.0.0.1:8929/root/guided-pr-tabs";
const MR_URL = "http://127.0.0.1:8929/root/guided-pr-tabs/-/merge_requests/3";
const HEAD = "a".repeat(40);
const DIFF = fs.readFileSync(path.join(__dirname, "fixtures", "gitlab-mr3.diff"), "utf8");

/* A fake run(): answers each glab call by its endpoint, records it. */
function fakeRun(answers) {
  const calls = [];
  const run = async (bin, args, options) => {
    calls.push({ bin, args, env: options && options.env, input: options && options.input });
    const endpoint = args[args.length - 1];
    const method = args.includes("-X") ? args[args.indexOf("-X") + 1] : "GET";
    const key = Object.keys(answers).find((k) => {
      const [m, re] = k.split(" ");
      return m === method && new RegExp(re).test(endpoint);
    });
    if (!key) throw Object.assign(new Error("glab exited with code 1"), { detail: "unexpected " + method + " " + endpoint });
    const answer = answers[key];
    return typeof answer === "function" ? answer(args, options) : answer;
  };
  return { run, calls };
}
/* A request as the extension sends it (the page's host, the project's
   path), validated as the helper does. */
const message = (m) => Object.assign({ platform: "gitlab", host: "127.0.0.1:8929" }, m, { repo: m.repo === PROJECT ? "root/guided-pr-tabs" : m.repo });
const req = (m) => reviewRequest(message(m)).request;
const nd = (items) => items.map((x) => JSON.stringify(x)).join("\n") + "\n";

test("GitLab is registered and projects carry their host and nested groups", () => {
  assert.equal(PLATFORMS.gitlab, gitlab);
  assert.equal(gitlab.cli, "glab");
  for (const ok of [PROJECT, "gitlab.com/group/sub/app", "gitlab.example.org/a/b/c/d.e_f-g"]) assert.ok(gitlab.validProject(ok), ok);
  for (const bad of ["root/guided-pr-tabs", "gitlab.com/onlyone", "gitlab.com/a/../b", "gitlab.com/a/b.git",
    "gitlab.com/a b/c", "gitlab.com/-x/y", "http://gitlab.com/a/b", "gitlab.com/a/b/", "gitlab.com:99999999/a/b", ""]) {
    assert.ok(!gitlab.validProject(bad), bad);
  }
  assert.deepEqual(gitlab.split("gitlab.com/group/sub/app"), { host: "gitlab.com", path: "group/sub/app" });
  assert.deepEqual(prTarget(message({ repo: PROJECT, number: "3" })).repo, PROJECT);
  assert.throws(() => prTarget({ platform: "gitlab", repo: "root/guided-pr-tabs", number: "3" }), /Invalid repository/);
  assert.throws(() => prTarget({ platform: "gitlab", host: "a b", repo: "root/guided-pr-tabs", number: "3" }), /Invalid repository/);
});

test("clone, head ref and links: https, http only on loopback", () => {
  assert.equal(gitlab.cloneUrl(PROJECT), "http://127.0.0.1:8929/root/guided-pr-tabs.git");
  assert.equal(gitlab.cloneUrl("gitlab.com/group/sub/app"), "https://gitlab.com/group/sub/app.git");
  assert.equal(gitlab.cloneUrl("localhost.evil.com/a/b"), "https://localhost.evil.com/a/b.git");
  assert.equal(gitlab.headRef("3"), "refs/merge-requests/3/head");
  assert.equal(gitlab.filesUrl(PROJECT, "3"), MR_URL + "/diffs");
});

test("the agent gets no GitLab tokens", () => {
  const saved = Object.assign({}, process.env);
  Object.assign(process.env, { GITLAB_TOKEN: "x", GLAB_TOKEN: "x", GITLAB_PRIVATE_TOKEN: "x", CI_JOB_TOKEN: "x", GLAB_CONFIG_DIR: "x", GITLAB_HOST: "keep" });
  try {
    const env = agentEnv();
    for (const name of ["GITLAB_TOKEN", "GLAB_TOKEN", "GITLAB_PRIVATE_TOKEN", "CI_JOB_TOKEN", "GLAB_CONFIG_DIR"]) assert.equal(env[name], undefined, name);
    assert.equal(env.GITLAB_HOST, "keep");
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  }
});

test("readPr: the MR, its raw diff and its trusted notes, through glab api on the project's host", async () => {
  const { run, calls } = fakeRun({
    "GET merge_requests/3$": JSON.stringify({ title: "T", description: "D", web_url: MR_URL, sha: "b".repeat(40),
      diff_refs: { head_sha: HEAD }, author: { username: "author" } }),
    "GET merge_requests/3/raw_diffs$": DIFF,
    "GET merge_requests/3/notes": nd([
      { body: "by the author", author: { username: "author" } },
      { body: "by a developer", author: { username: "dev" } },
      { body: "by a reporter", author: { username: "rep" } },
      { body: "by a stranger", author: { username: "x" } },
      { body: "changed the description", system: true, author: { username: "author" } },
      { body: "on a line", type: "DiffNote", author: { username: "author" } },
    ]),
    "GET members/all": nd([{ username: "dev", access_level: 30 }, { username: "rep", access_level: 20 }]),
  });
  const pr = await gitlab.readPr(run, "glab", PROJECT, "3");
  assert.equal(pr.title, "T");
  assert.equal(pr.body, "D");
  assert.equal(pr.url, MR_URL);
  assert.equal(pr.filesUrl, MR_URL + "/diffs");
  assert.equal(pr.headSha, HEAD);
  assert.equal(pr.diff, DIFF);
  assert.deepEqual(pr.comments, [
    { body: "by the author", trusted: true }, { body: "by a developer", trusted: true },
    { body: "by a reporter", trusted: false }, { body: "by a stranger", trusted: false },
  ]);
  for (const call of calls) {
    assert.equal(call.args[0], "api");
    assert.equal(call.env.GITLAB_HOST, "127.0.0.1:8929");
    assert.match(call.args[call.args.length - 1], /^projects\/root%2Fguided-pr-tabs\//);
  }
});

test("readPr: without the members list only the author is trusted", async () => {
  const { run } = fakeRun({
    "GET merge_requests/3$": JSON.stringify({ web_url: MR_URL, sha: HEAD, author: { username: "author" } }),
    "GET raw_diffs": DIFF,
    "GET notes": nd([{ body: "a", author: { username: "author" } }, { body: "b", author: { username: "dev" } }]),
  });
  const pr = await gitlab.readPr(run, "glab", PROJECT, "3");
  assert.deepEqual(pr.comments.map((c) => c.trusted), [true, false]);
  assert.equal(pr.headSha, HEAD);
});

test("postComment posts the file as a note and answers its URL", async () => {
  const { run, calls } = fakeRun({ "POST merge_requests/3/notes$": JSON.stringify({ id: 42 }) });
  assert.equal(await gitlab.postComment(run, "glab", PROJECT, "3", "/tmp/guide.md"), MR_URL + "#note_42");
  assert.deepEqual(calls[0].args.slice(0, 5), ["api", "-X", "POST", "-F", "body=@/tmp/guide.md"]);
});

const DISCUSSIONS = [
  { id: "d1", notes: [{ id: 1, type: null, body: "overview" }] },
  { id: "d2", notes: [
    { id: 4, type: "DiffNote", body: "Why?", position: { new_path: "a.ts", new_line: 13, head_sha: HEAD } },
    { id: 5, type: "DiffNote", body: "Because.", position: { new_path: "a.ts", new_line: 13, head_sha: HEAD } },
    { id: 6, system: true, type: "DiffNote", body: "resolved" },
  ] },
];

test("review comments: diff notes only, replies pointing at their first note; outdated threads left out", async () => {
  // Outdated as GitLab's own "active" decides: diff refs other than the MR's.
  const outdated = { id: "d3", notes: [{ id: 8, type: "DiffNote", body: "Old", position: { new_path: "a.ts", new_line: 2, head_sha: "f".repeat(40) } }] };
  const rebased = { id: "d4", notes: [{ id: 9, type: "DiffNote", body: "Rebased", position: { new_path: "a.ts", new_line: 3, base_sha: "0".repeat(40), head_sha: HEAD } }] };
  const { run } = fakeRun({
    "GET merge_requests/3/discussions": nd(DISCUSSIONS.concat([outdated, rebased])),
    "GET merge_requests/3$": JSON.stringify({ diff_refs: { base_sha: "1".repeat(40), head_sha: HEAD } }),
  });
  const reply = await gitlab.review(run, "glab", req({ type: "review-comments", repo: PROJECT, number: "3" }));
  assert.deepEqual(reply.comments.map((c) => [c.id, c.gpr_reply_to, c.gpr_url]), [
    [4, null, MR_URL + "#note_4"], [5, 4, MR_URL + "#note_5"],
  ]);
});

test("reply: posted in the discussion of the note replied to", async () => {
  const { run, calls } = fakeRun({
    "GET merge_requests/3/discussions": nd(DISCUSSIONS),
    "POST discussions/d2/notes$": JSON.stringify({ id: 7, type: "DiffNote", body: "ok" }),
  });
  const reply = await gitlab.review(run, "glab", req({ type: "reply", repo: PROJECT, number: "3", inReplyTo: "5", body: "ok" }));
  assert.equal(reply.comment.id, 7);
  assert.equal(reply.comment.gpr_reply_to, 4);
  assert.deepEqual(reply.comment.position, DISCUSSIONS[1].notes[0].position);
  assert.deepEqual(calls[1].args.slice(0, 7), ["api", "-X", "POST", "-H", "Content-Type: application/json", "--input", "-"]);
  assert.deepEqual(JSON.parse(calls[1].input), { body: "ok" });
  await assert.rejects(gitlab.review(run, "glab", req({ type: "reply", repo: PROJECT, number: "3", inReplyTo: "99", body: "ok" })), /not found/);
});

test("a new line comment: a discussion with a position at the MR's diff refs", async () => {
  const refs = { base_sha: "1".repeat(40), start_sha: "2".repeat(40), head_sha: HEAD };
  const { run, calls } = fakeRun({
    "GET merge_requests/3$": JSON.stringify({ diff_refs: refs }),
    "GET merge_requests/3/raw_diffs$": "diff --git a/src/a b.ts b/src/a b.ts\n--- a/src/a b.ts\n+++ b/src/a b.ts\n@@ -10,3 +10,4 @@\n x\n-y\n+Y\n+Z\n w\n",
    "POST merge_requests/3/discussions$": (args, options) => JSON.stringify({ id: "d9", notes: [Object.assign({ id: 9, type: "DiffNote" }, JSON.parse(options.input))] }),
  });
  const message = { type: "comment", repo: PROJECT, number: "3", path: "src/a b.ts", line: 13, side: "RIGHT", commit: HEAD, body: "@file -F x=1" };
  const reply = await gitlab.review(run, "glab", req(message));
  assert.equal(reply.comment.id, 9);
  assert.equal(reply.comment.gpr_url, MR_URL + "#note_9");
  const sent = JSON.parse(calls.find((c) => c.args.includes("--input")).input);
  assert.deepEqual(sent, { body: "@file -F x=1", position: Object.assign({ position_type: "text", new_path: "src/a b.ts", old_path: "src/a b.ts", old_line: 12, new_line: 13 }, refs) });
  const post = calls.find((c) => c.args.includes("--input"));
  assert.deepEqual(JSON.parse(post.input), sent);

  const left = await gitlab.review(run, "glab", req(Object.assign({}, message, { side: "LEFT", line: 11 })));
  assert.equal(left.comment.position.old_line, 11);
  assert.equal(left.comment.position.new_line, undefined);
  await assert.rejects(gitlab.review(run, "glab", req(Object.assign({}, message, { commit: "c".repeat(40) }))), /new commits/);
});

test("review requests are validated before glab runs", () => {
  const base = { repo: PROJECT, number: "3" };
  const bad = [
    { ...base, repo: "x", type: "review-comments" },
    { ...base, number: "3a", type: "review-comments" },
    { ...base, type: "reply", inReplyTo: "x", body: "b" },
    { ...base, type: "reply", inReplyTo: "1", body: " " },
    { ...base, type: "comment", path: "/etc/passwd", line: 1, side: "RIGHT", commit: HEAD, body: "b" },
    { ...base, type: "comment", path: "a", line: 0, side: "RIGHT", commit: HEAD, body: "b" },
    { ...base, type: "comment", path: "a", line: 1, side: "UP", commit: HEAD, body: "b" },
    { ...base, type: "comment", path: "a", line: 1, side: "RIGHT", commit: "abc", body: "b" },
    { ...base, type: "delete" },
  ];
  for (const m of bad) assert.throws(() => req(m), undefined, JSON.stringify(m));
  assert.deepEqual(gitlab.reviewArgs(req({ ...base, type: "review-comments" })),
    ["api", "--paginate", "--output", "ndjson", "projects/root%2Fguided-pr-tabs/merge_requests/3/discussions?per_page=100"]);
});

test("glab errors read as one line: GitLab's reasons first", () => {
  assert.equal(gitlab.error({ stdout: '{"message":{"line_code":["can\'t be blank"],"base":["x","y"]}}' }), "line_code can't be blank; base x, y");
  assert.equal(gitlab.error({ stdout: '{"message":"404 Not found"}' }), "404 Not found");
  assert.equal(gitlab.error({ detail: "\n   ERROR  \n\n  glab: 401 Unauthorized\n", message: "glab exited" }), "401 Unauthorized");
  assert.equal(gitlab.error({ message: "glab exited with code 1" }), "glab exited with code 1");
});

test("a Guide the helper finishes for an MR links GitLab's Changes, and the GitLab adapter reads it back", () => {
  global.window = globalThis;
  require("../extension/src/core.js");
  require("../extension/src/ext.js");
  globalThis.location = new URL(MR_URL);
  require("../extension/src/gitlab.js");
  const Core = globalThis.GuidedPRCore;
  const adapter = globalThis.GuidedPRGitLab;
  const files = diffFiles(DIFF);
  const paths = Object.keys(files);
  const changed = paths.find((p) => !files[p].removed && files[p].lines.some((l) => l.type === "+"));
  const first = files[changed].lines.find((l) => l.type === "+").newLine;
  const filesUrl = gitlab.filesUrl(PROJECT, "3");
  const answer = "## Guide\n\n#### One\n\nText.\n\nChanges:\n\n- [" + changed + " · line " + first + "](x)\n- [" + changed + "](x)\n";
  const { guide } = extractGuide(answer, HEAD, files, "claude", null, filesUrl);
  const hash = crypto.createHash("sha1").update(changed).digest("hex");
  assert.ok(guide.includes("(" + filesUrl + "?file_path=" + encodeURIComponent(changed) + "#line_" + hash.slice(0, 9) + "_A" + first + ")"), guide);
  assert.ok(guide.includes("(" + filesUrl + "?file_path=" + encodeURIComponent(changed) + ")"), guide);
  const parsed = Core.parsePost(guide, adapter.anchors).guide;
  assert.equal(parsed.valid, true);
  assert.equal(parsed.commit, HEAD);
  assert.deepEqual(parsed.blocks[0].refs.map((r) => [r.file, r.start, r.end]), [[changed, first, first], [changed, 1, Infinity]]);
});

test("line positions: added and removed lines by one number, unchanged ones by both, also outside the hunks", () => {
  const diff = [
    "diff --git a/old.ts b/new.ts", "similarity index 90%", "rename from old.ts", "rename to new.ts",
    "--- a/old.ts", "+++ b/new.ts",
    "@@ -3,4 +3,5 @@", " three", "-four", "+FOUR", "+four and a half", " five", " six",
    "@@ -20,2 +21,1 @@", "-twenty", " twenty-one", "",
  ].join("\n");
  const at = (side, line) => gitlab.linePosition(diff, "new.ts", side, line);
  const paths = { old_path: "old.ts", new_path: "new.ts" };
  assert.deepEqual(at("RIGHT", 4), { ...paths, new_line: 4 });
  assert.deepEqual(at("LEFT", 4), { ...paths, old_line: 4 });
  assert.deepEqual(at("RIGHT", 6), { ...paths, old_line: 5, new_line: 6 });
  assert.deepEqual(at("LEFT", 5), { ...paths, old_line: 5, new_line: 6 });
  // Before the first hunk, between the hunks, after the last one.
  assert.deepEqual(at("RIGHT", 1), { ...paths, old_line: 1, new_line: 1 });
  assert.deepEqual(at("RIGHT", 10), { ...paths, old_line: 9, new_line: 10 });
  assert.deepEqual(at("LEFT", 19), { ...paths, old_line: 19, new_line: 20 });
  assert.deepEqual(at("RIGHT", 21), { ...paths, old_line: 21, new_line: 21 });
  assert.deepEqual(at("RIGHT", 30), { ...paths, old_line: 30, new_line: 30 });
  assert.throws(() => gitlab.linePosition(diff, "other.ts", "RIGHT", 1), /not part/);
});
