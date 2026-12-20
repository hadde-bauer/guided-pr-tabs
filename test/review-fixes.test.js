/* Regression tests for issues found in code review. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const helper = require("../native/guided-pr-agent.js");

function win(html) {
  const dom = new JSDOM(html || "<!doctype html><body></body>", { url: "https://github.com/o/r/pull/7", runScripts: "outside-only" });
  for (const f of ["core.js", "icons.js", "github.js"]) dom.window.eval(fs.readFileSync(path.join(__dirname, "..", "extension", "src", f), "utf8"));
  return dom.window;
}
function body(w, html) { const d = w.document.createElement("div"); d.innerHTML = html; return d; }

test("only the ## Guide section makes blocks, even after other sections", () => {
  const w = win();
  const post = w.GPTCore.parsePost(body(w, `<h2>Summary</h2><h4>Background</h4><ul><li><a href="x">notes.md</a></li></ul>
    <h2>Guide</h2><h4>Real</h4><p>Why.</p><ul><li><a href="https://github.com/o/r/pull/7/files">pricing.ts · lines 1–3</a></li></ul>`));
  assert.deepEqual(Array.from(post.guide.blocks, (b) => b.title), ["Real"]);
});

test("file names without an extension are refs; prose links are not", () => {
  const w = win();
  const post = w.GPTCore.parsePost(body(w, `<h2>Guide</h2><h4>Build</h4>
    <ul><li><a href="https://github.com/o/r/pull/7/files">Makefile · lines 1–3</a></li></ul>
    <h4>Docs</h4><ul><li><a href="https://example.com">see the docs</a></li></ul>`));
  const [build, docs] = post.guide.blocks;
  assert.equal(build.refs[0].file, "Makefile");
  assert.equal(build.refs[0].start, 1);
  assert.equal(docs.refs.length, 0);
});

test("an image wrapped in a link is one asset, with its alt text", () => {
  const w = win();
  const post = w.GPTCore.parsePost(body(w, `<h2>Assets</h2><p><a href="/o/r/blob/main/x.png"><img src="/o/r/raw/main/x.png" alt="Shot"></a></p>`));
  assert.equal(post.assets.assets.length, 1);
  assert.equal(post.assets.assets[0].src, "/o/r/raw/main/x.png");
  assert.equal(post.assets.assets[0].title, "Shot");
});

test("quoted (non-ASCII) paths in diff headers", () => {
  const w = win();
  const files = w.GPTCore.parseUnifiedDiff([
    'diff --git "a/docs/\\303\\234bersicht.md" "b/docs/\\303\\234bersicht.md"',
    "index 1..2 100644",
    '--- "a/docs/\\303\\234bersicht.md"',
    '+++ "b/docs/\\303\\234bersicht.md"',
    "@@ -1 +1 @@", "-a", "+b",
    "diff --git a/a b.txt b/a b.txt", "new file mode 100644", "--- /dev/null", "+++ b/a b.txt", "@@ -0,0 +1 @@", "+x", "",
  ].join("\n"));
  assert.deepEqual(Array.from(files, (f) => f.path), ["docs/Übersicht.md", "a b.txt"]);
  assert.equal(files[1].status, "added");
  assert.ok(helper.diffFiles('diff --git "a/\\303\\244.txt" "b/\\303\\244.txt"\n@@ -1 +1 @@\n')["ä.txt"]);
});

test("helper: the previous Guide comes only from trusted authors", () => {
  const guide = (t) => "## Guide\n\n#### " + t + "\n";
  const comments = [
    { author_association: "MEMBER", user: { login: "m" }, body: guide("member") },
    { author_association: "NONE", user: { login: "drive-by" }, body: guide("injected") },
  ];
  assert.match(helper.previousGuide("", comments, "author"), /member/);
  comments.push({ author_association: "CONTRIBUTOR", user: { login: "author" }, body: guide("pr author") });
  assert.match(helper.previousGuide("", comments, "author"), /pr author/);
  assert.equal(helper.previousGuide("", [comments[1]], "author"), "");
});

test("helper: agent configuration is removed from the checkout", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gpt-strip-"));
  try {
    for (const p of [".gemini/settings.json", "sub/.mcp.json", ".newtool/config.json", "sub/CLAUDE.md", "AGENTS.md", ".git/config", ".gitignore", "src/app.js", "README.md"]) {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), "x");
    }
    const removed = helper.stripAgentConfig(dir).sort();
    assert.deepEqual(removed, [".gemini", ".newtool", "AGENTS.md", path.join("sub", ".mcp.json"), path.join("sub", "CLAUDE.md")].sort());
    for (const kept of [".git/config", ".gitignore", "src/app.js", "README.md"]) assert.ok(fs.existsSync(path.join(dir, kept)), kept);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the helper and the extension read the same file paths from a diff", () => {
  const w = win();
  const diff = [
    'diff --git "a/docs/\\303\\234bersicht.md" "b/docs/\\303\\234bersicht.md"', "--- \"a/docs/\\303\\234bersicht.md\"", "+++ \"b/docs/\\303\\234bersicht.md\"", "@@ -1 +1 @@", "-a", "+b",
    "diff --git a/old name.txt b/new name.txt", "similarity index 90%", "rename from old name.txt", "rename to new name.txt", "--- a/old name.txt\t", "+++ b/new name.txt\t", "@@ -1 +1 @@", "-x", "+y",
    "diff --git a/gone.js b/gone.js", "deleted file mode 100644", "--- a/gone.js", "+++ /dev/null", "@@ -1 +0,0 @@", "-z",
    'diff --git "a/tab\\there.txt" "b/tab\\there.txt"', "new file mode 100644", "--- /dev/null", '+++ "b/tab\\there.txt"', "@@ -0,0 +1 @@", "+t", "",
  ].join("\n");
  const extension = Array.from(w.GPTCore.parseUnifiedDiff(diff), (f) => f.path);
  assert.deepEqual(extension, ["docs/Übersicht.md", "new name.txt", "gone.js", "tab\there.txt"]);
  assert.deepEqual(Object.keys(helper.diffFiles(diff)), extension);
});

test("a prose link above Changes does not take a block's file reference", () => {
  const w = win();
  const body = w.document.createElement("div");
  body.innerHTML = "<h2>Guide</h2><h4>Fees</h4><p>Why.</p><ul><li>see <a href=\"https://example.com/docs\">docs</a></li></ul>" +
    "<p>Changes:</p><ul><li><a href=\"https://github.com/o/r/pull/3/files#diff-abc\">pricing.ts</a></li></ul>";
  const refs = JSON.parse(JSON.stringify(w.GPTCore.parsePost(body).guide.blocks[0].refs));
  assert.equal(refs.length, 1);
  assert.equal(refs[0].file, "pricing.ts");
  assert.equal(refs[0].start, 1);
});

test("comment HTML loses javascript: links hidden with whitespace", () => {
  const w = win();
  const box = w.GPTGitHub.htmlBody(w.document, '<a href="java&#9;script:alert(1)">a</a><a href="&#1;javascript:x">b</a><a href="https://ok.example/">c</a>', true);
  const hrefs = Array.from(box.querySelectorAll("a"), (a) => a.getAttribute("href"));
  assert.deepEqual(hrefs, [null, null, "https://ok.example/"]);
});

test("the agent never gets GitHub tokens, and outbound links are removed from the checkout", () => {
  const saved = { GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN };
  process.env.GH_TOKEN = "x"; process.env.GITHUB_TOKEN = "y";
  try {
    const env = helper.agentEnv();
    assert.equal(env.GH_TOKEN, undefined);
    assert.equal(env.GITHUB_TOKEN, undefined);
    assert.equal(env.PATH, process.env.PATH);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gpt-links-"));
  try {
    fs.mkdirSync(path.join(dir, "docs"));
    fs.writeFileSync(path.join(dir, "docs/a.md"), "a");
    fs.symlinkSync("/etc/hostname", path.join(dir, "docs/out.md"));
    fs.symlinkSync("../../../nowhere", path.join(dir, "docs/dangling.md"));
    fs.symlinkSync("a.md", path.join(dir, "docs/in.md"));
    fs.writeFileSync(path.join(dir, "opencode.json"), "{}");
    const removed = helper.stripAgentConfig(dir).sort();
    assert.deepEqual(removed, [path.join("docs", "dangling.md"), path.join("docs", "out.md"), "opencode.json"]);
    assert.ok(fs.existsSync(path.join(dir, "docs/in.md")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
