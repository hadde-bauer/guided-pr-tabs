"use strict";
/* The agent skills: valid per the Agent Skills spec, the guide script's
   command line, and the helper's prompt using the skill's format. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { guidePrompt, markdownSection } = require("../native/guided-pr-agent.js");

const SKILLS = path.join(__dirname, "..", ".agents", "skills");
const GUIDE_JS = path.join(SKILLS, "pr-review-guide", "scripts", "guide.js");

function frontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  assert.ok(m, "frontmatter");
  const fields = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([a-z-]+):\s*(.*)$/.exec(line);
    if (kv) fields[kv[1]] = kv[2];
  }
  return { fields, body: m[2] };
}

for (const dir of fs.readdirSync(SKILLS)) {
  test("skill " + dir + " follows the Agent Skills spec", () => {
    const { fields, body } = frontmatter(fs.readFileSync(path.join(SKILLS, dir, "SKILL.md"), "utf8"));
    assert.equal(fields.name, dir, "name matches the directory");
    assert.match(fields.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(fields.name.length <= 64 && !/anthropic|claude/.test(fields.name));
    assert.ok(fields.description.length > 0 && fields.description.length <= 1024);
    assert.doesNotMatch(fields.description, /<[a-z/]/i, "no XML tags");
    assert.doesNotMatch(fields.description, /^(I|You|We)\b/, "third person");
    assert.match(fields.description, /\bUse when\b/, "says when to use it");
    assert.ok(body.split("\n").length < 500, "body under 500 lines");
    // The format is part of the skill, so it loads with it.
    assert.match(body, /^## Format$/m);
    for (const [, anchor] of body.matchAll(/\]\(#([\w-]+)\)/g)) {
      assert.match(body, new RegExp("^#+ " + anchor + "$", "mi"), "#" + anchor + " is a heading");
    }
    // Files it links exist inside the skill, one level deep.
    for (const [, target] of body.matchAll(/\]\(([\w.-]+(?:\/[\w.-]+)+)\)/g)) {
      assert.ok(fs.existsSync(path.join(SKILLS, dir, target)), dir + " links " + target);
      assert.ok(target.split("/").length <= 2, target + " is one level deep");
    }
  });
}

const SHA = "0123456789abcdef0123456789abcdef01234567";
const DIFF = [
  "diff --git a/src/app.js b/src/app.js",
  "--- a/src/app.js",
  "+++ b/src/app.js",
  "@@ -1,2 +1,4 @@",
  " const a = 1;",
  "+const b = 2;",
  "+const c = 3;",
  " module.exports = a;",
  "",
].join("\n");

function cli(args) {
  const r = spawnSync(process.execPath, [GUIDE_JS, ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("guide.js diff numbers the diff; finish anchors links and refuses bad ones", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guide-js-"));
  const diff = path.join(dir, "pr.diff");
  fs.writeFileSync(diff, DIFF);
  const offline = ["--diff", diff, "--head", SHA, "--files-url", "https://github.com/o/r/pull/1/files"];

  const numbered = cli(["diff", ...offline]);
  assert.equal(numbered.code, 0);
  assert.match(numbered.out, /^R2 +\+ const b = 2;$/m);

  const draft = path.join(dir, "draft.md");
  const good = "## Guide\n\n### Setup\n\n#### Constants\n\nTwo more.\n\nChanges:\n\n- [app.js · lines 2–3](https://github.com/o/r/pull/1/files)\n";
  // A line left out is not finished either.
  fs.writeFileSync(draft, good.replace("lines 2–3", "line 2"));
  const gap = cli(["finish", draft, ...offline]);
  assert.equal(gap.code, 1);
  assert.match(gap.err, /NOT FINISHED \(1 of 2 changed lines in a block\)[\s\S]*src\/app\.js R3 in no block/);

  fs.writeFileSync(draft, good + "- [missing.js · line 1](https://github.com/o/r/pull/1/files)\n");
  const bad = cli(["finish", draft, ...offline, "--out", path.join(dir, "guide.md")]);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /NOT FINISHED[\s\S]*missing\.js is not part of the diff/);
  assert.equal(fs.existsSync(path.join(dir, "guide.md")), false, "nothing written");

  fs.writeFileSync(draft, good);
  const ok = cli(["finish", draft, ...offline, "--out", path.join(dir, "guide.md")]);
  assert.equal(ok.code, 0, ok.err);
  const guide = fs.readFileSync(path.join(dir, "guide.md"), "utf8");
  const hash = require("crypto").createHash("sha256").update("src/app.js").digest("hex");
  assert.ok(guide.includes("- [src/app.js · lines 2–3](https://github.com/o/r/pull/1/files#diff-" + hash + "R2-R3)"));
  assert.ok(guide.trim().endsWith("<sub>Guide for commit " + SHA + "</sub>"), "commit line, no generator");

  assert.equal(cli(["nonsense"]).code, 2);
});

test("the helper's prompt carries the skill's Format section", () => {
  const skill = fs.readFileSync(path.join(SKILLS, "pr-review-guide", "SKILL.md"), "utf8");
  const format = markdownSection(skill, "Format");
  // The whole section: the template's "## Guide" lines inside the fences
  // do not end it.
  assert.match(format, /^### Example$/m);
  assert.match(format, /Every changed line in exactly one block/);
  const prompt = guidePrompt({ number: 7, repo: "o/r", title: "T", url: "u", headSha: SHA, filesUrl: "https://github.com/o/r/pull/7/files",
    body: "B", diffNote: "", diffInline: "", previousGuide: "There is no previous Guide." });
  assert.doesNotMatch(prompt, /\{\{\w+\}\}/, "every placeholder filled");
  assert.ok(prompt.includes(format), "the format, verbatim");
  assert.doesNotMatch(prompt, /^## Steps$/m, "only the Format section");
});

test("Claude Code finds each skill, and its hook runs the skill's own script", () => {
  for (const dir of fs.readdirSync(SKILLS)) {
    const link = path.join(__dirname, "..", ".claude", "skills", dir);
    assert.equal(fs.realpathSync(link), fs.realpathSync(path.join(SKILLS, dir)), ".claude/skills/" + dir);
    const text = fs.readFileSync(path.join(SKILLS, dir, "SKILL.md"), "utf8");
    const command = /^\s+command: '(.*)'$/m.exec(text.split("\n---\n")[0]);
    assert.ok(command, dir + " has a hook");
    // ${CLAUDE_SKILL_DIR} is not expanded in hook commands: a hook using
    // it never runs. $CLAUDE_PROJECT_DIR is.
    assert.equal(command[1], 'node "$CLAUDE_PROJECT_DIR/.agents/skills/' + dir + '/scripts/hook.js"');
    assert.ok(fs.existsSync(path.join(SKILLS, dir, "scripts", "hook.js")));
  }
});

test("guide.js check: only a finished, complete Guide for the head commit passes", () => {
  const { checkGuide, extractGuide, diffFiles } = require(GUIDE_JS);
  const pr = { diff: DIFF, head: SHA, filesUrl: "https://github.com/o/r/pull/1/files" };
  const draft = "## Guide\n\n### Setup\n\n#### Constants\n\nTwo more.\n\nChanges:\n\n- [src/app.js · lines 2–3](https://github.com/o/r/pull/1/files)\n";
  const finished = extractGuide(draft, SHA, diffFiles(DIFF), "", "", pr.filesUrl).guide;
  assert.deepEqual(checkGuide(finished, pr), []);
  assert.match(checkGuide(draft, pr)[0], /no "Guide for commit" line/);
  assert.match(checkGuide(finished, Object.assign({}, pr, { head: "f".repeat(40) }))[0], /written for commit 0123456/);
  // An anchor that does not match its text.
  const tampered = finished.replace(/R2-R3\)/, "R2-R9)");
  assert.notEqual(tampered, finished);
  assert.match(checkGuide(tampered, pr).join("\n"), /links are not finished/);
  // Lines left out.
  const partial = extractGuide(draft.replace("lines 2–3", "line 2"), SHA, diffFiles(DIFF), "", "", pr.filesUrl).guide;
  assert.match(checkGuide(partial, pr).join("\n"), /src\/app\.js R3 in no block/);
});

test("assets.js check: groups, captions, hosted URLs, known types", () => {
  const { checkAssets } = require(path.join(SKILLS, "pr-review-asset", "scripts", "assets.js"));
  const good = "## Assets\n\n### Checkout\n\n![Before](https://github.com/user-attachments/assets/3f2a)\n\nBefore.\n\n" +
    "https://github.com/user-attachments/assets/9c41\n\nA recording.\n\n[Trace](https://github.com/user-attachments/files/1/trace.log)\n\nThe log.\n";
  assert.deepEqual(checkAssets(good).problems, []);
  assert.equal(checkAssets(good).count, 3);
  const bad = "## Assets\n\n![Shot](shots/a.png)\n\n### G\n\n[Page](https://example.com/report)\n\n[Page](https://example.com/report)\n\nCaption.\n";
  const problems = checkAssets(bad).problems.join("\n");
  assert.match(problems, /Shot is not under a "###" group/);
  assert.match(problems, /shots\/a\.png is not a hosted https URL/);
  assert.match(problems, /Shot has no caption/);
  assert.match(problems, /has no known file type/);
  assert.match(problems, /appears twice/);
  assert.match(checkAssets("## Guide\n").problems[0], /no "## Assets" heading/);
});

test("blank lines, whitespace-only changes and imports need no block, in the skill and the extension alike", () => {
  const guide = require(GUIDE_JS);
  const vm = require("vm");
  const sandbox = {};
  sandbox.window = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "extension", "src", "core.js"), "utf8"), sandbox);
  const Core = sandbox.GuidedPRCore;
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,12 +1,17 @@",
    "-import { a } from \"./a\";",
    "+import { a, b } from \"./a\";",
    "+import {",
    "+  c,",
    "+  d,",
    "+} from \"./c\";",
    "+const fs = require(\"fs\");",
    " ",
    " function f() {",
    "-  return 1;",
    "+    return 1;",
    "+",
    "+  const important = 2;",
    " }",
    "-// import x from \"y\" is only a comment",
    "+// import x from \"y\" is only a comment, still",
    " const s = `",
    "+import x from \"not really\";",
    " `;",
    "-old();",
    "+renamed();",
    "diff --git a/app.py b/app.py",
    "--- a/app.py",
    "+++ b/app.py",
    "@@ -1,2 +1,5 @@",
    "+from os import (",
    "+    path,",
    "+)",
    "+import sys",
    " x = 1",
    "-y = 2",
    "+y = 3",
    "-    return 1",
    "+return 1",
    "diff --git a/src/b.js b/src/b.js",
    "--- a/src/b.js",
    "+++ b/src/b.js",
    "@@ -1,4 +1,8 @@",
    "-    charge();",
    "-    refund();",
    "+    refund();",
    "+    charge();",
    "-x = \"a b\";",
    "+x = \"ab\";",
    "+import(",
    "+  \"./m\"",
    "+).then(run);",
    "+deleteAll();",
  ].join("\n") + "\n";
  const keptBySkill = Object.values(guide.diffFiles(diff)).map((file) => {
    const ignored = guide.ignoredLines(file.lines, (l) => l.type, file.path);
    return file.lines.filter((l, i) => l.type !== " " && !ignored[i]).map((l) => l.type + l.text.trim());
  });
  const keptByExtension = Core.parseUnifiedDiff(diff).map((file) => {
    const ignored = Core.ignoredLines(file.lines, Core.lineSide, file.path);
    return file.lines.filter((l, i) => Core.lineSide(l) !== " " && !ignored[i]).map((l) => Core.lineSide(l) + l.text.trim());
  });
  // The rules read lines, not code: an import-like line inside a string
  // is ignored too (an accepted edge).
  assert.deepEqual(keptBySkill, [
    ["+const important = 2;", "-// import x from \"y\" is only a comment", "+// import x from \"y\" is only a comment, still",
      "-old();", "+renamed();"],
    // Indentation is meaning in Python.
    ["-y = 2", "+y = 3", "-return 1", "+return 1"],
    // A swap keeps one pair as a change; spaces inside a string count; a
    // dynamic import( is no import block in JavaScript.
    ["-charge();", "+charge();", "-x = \"a b\";", "+x = \"ab\";", "+import(", "+\"./m\"", "+).then(run);", "+deleteAll();"],
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(keptByExtension)), keptBySkill);
});

test("GitLab: platform, Changes links and the assets check", () => {
  const guide = require(GUIDE_JS);
  const { checkAssets, originBase } = require(path.join(SKILLS, "pr-review-asset", "scripts", "assets.js"));
  assert.equal(guide.platformOf("https://gitlab.example.com/g/a/-/merge_requests/3", {}), "gitlab");
  assert.equal(guide.platformOf("https://github.com/o/r/pull/3", {}), "github");
  assert.equal(guide.platformOf(null, { platform: "gitlab" }), "gitlab");
  assert.throws(() => guide.platformOf(null, { platform: "bitbucket" }));
  // Unknown hosts are GitHub (Enterprise, SSH aliases) unless glab is signed in to them.
  const { originPlatform } = require(path.join(SKILLS, "pr-review-asset", "scripts", "assets.js"));
  for (const platform of [guide.originPlatform, originPlatform]) {
    const none = () => false;
    assert.equal(platform("git@github.com:o/r.git", none), "github");
    assert.equal(platform("git@github-work:acme/app.git", none), "github");
    assert.equal(platform("https://github.acme.corp/o/r.git", none), "github");
    assert.equal(platform("git@gitlab.example.com:g/a.git", none), "gitlab");
    assert.equal(platform("https://code.acme.corp/g/a.git", none), "github");
    assert.equal(platform("http://127.0.0.1:8929/root/a.git", (h) => h === "127.0.0.1:8929"), "gitlab");
    assert.equal(platform("", none), "github");
  }
  assert.deepEqual(guide.gitlabTarget("http://127.0.0.1:8929/root/a/-/merge_requests/3"), { args: ["3", "-R", "http://127.0.0.1:8929/root/a"], env: { GITLAB_HOST: "127.0.0.1:8929" } });
  assert.deepEqual(guide.gitlabTarget("!4").args, ["4"]);
  assert.deepEqual(guide.gitlabTarget("feat/x").args, ["feat/x"]);
  assert.throws(() => guide.gitlabTarget("--help"));

  const diff = ["diff --git a/a b.ts b/a b.ts", "--- a/a b.ts", "+++ b/a b.ts", "@@ -1,2 +1,3 @@", " one", "+two", " three", ""].join("\n");
  const files = guide.diffFiles(diff);
  const base = "https://gitlab.example.com/g/a/-/merge_requests/3/diffs";
  const sha = require("crypto").createHash("sha1").update("a b.ts").digest("hex").slice(0, 9);
  assert.equal(guide.diffLink(base, "a b.ts", files["a b.ts"], 2, 2), base + "?file_path=a%20b.ts#line_" + sha + "_A2");
  assert.equal(guide.diffLink(base, "a b.ts", files["a b.ts"], 3, 3), base + "?file_path=a%20b.ts#line_" + sha + "_2");
  assert.equal(guide.diffLink(base, "a b.ts", files["a b.ts"]), base + "?file_path=a%20b.ts");
  assert.match(guide.diffLink("https://github.com/o/r/pull/1/files", "a b.ts", files["a b.ts"], 2, 3), /#diff-[0-9a-f]{64}R2-R3$/);

  assert.equal(originBase("http://user@127.0.0.1:8929/root/a.git"), "http://127.0.0.1:8929");
  assert.equal(originBase("git@gitlab.example.com:g/a.git"), "https://gitlab.example.com");
  const gl = { platform: "gitlab", origin: "https://gitlab.example.com" };
  const post = (src) => "## Assets\n\n### G\n\n![Shot](" + src + ")\n\nA shot.\n";
  assert.deepEqual(checkAssets(post("/uploads/0123abcd9/s.png"), gl).problems, []);
  assert.deepEqual(checkAssets(post("/uploads/0123abcd9/s.png"), gl).notes, []);
  assert.deepEqual(checkAssets(post("https://gitlab.example.com/g/a/-/raw/main/s.png"), gl).notes, []);
  assert.match(checkAssets(post("https://example.com/s.png"), gl).notes[0], /outside this GitLab/);
  assert.match(checkAssets(post("/uploads/0123abcd9/s.png")).problems[0], /not a hosted https URL/);
});

const ASSETS_JS = path.join(SKILLS, "pr-review-asset", "scripts", "assets.js");
const HOOKS = ["pr-review-guide", "pr-review-asset"].map((dir) => path.join(SKILLS, dir, "scripts", "hook.js"));

test("guide.js and assets.js share one copy of the GitHub and GitLab code; the hooks differ only in their script", () => {
  const shared = (file) => {
    const text = fs.readFileSync(file, "utf8");
    const m = /\/\* -{10} GitHub and GitLab: the same in guide\.js and assets\.js -{10}[\s\S]*?-{10} end of the part shared by guide\.js and assets\.js -{10} \*\//.exec(text);
    assert.ok(m, file + " has the shared part");
    return m[0];
  };
  const part = shared(GUIDE_JS);
  for (const name of ["parseArgs", "originUrl", "platformOf", "originPlatform", "glabKnows", "gitlabTarget", "previousPost", "postComment"]) {
    assert.match(part, new RegExp("^function " + name + "\\(", "m"), name + " is in the shared part");
  }
  assert.equal(shared(ASSETS_JS), part);
  const [guideHook, assetHook] = HOOKS.map((f) => fs.readFileSync(f, "utf8"));
  assert.equal(assetHook, guideHook.replace('path.join(__dirname, "guide.js")', 'path.join(__dirname, "assets.js")'));
});

/* Runs a skill script with fake gh and glab first on PATH: each prints
   the reply whose key starts its command line, and logs the call. No real
   gh or glab runs. */
function withFakeCli(replies, script, args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-cli-"));
  const log = path.join(dir, "calls.jsonl");
  fs.writeFileSync(path.join(dir, "replies.json"), JSON.stringify(replies));
  const fake = "#!" + process.execPath + "\n" +
    "const fs = require(\"fs\"), path = require(\"path\");\n" +
    "const call = [path.basename(process.argv[1]), ...process.argv.slice(2)];\n" +
    "fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(call) + \"\\n\");\n" +
    "const replies = JSON.parse(fs.readFileSync(process.env.FAKE_REPLIES, \"utf8\"));\n" +
    "const key = Object.keys(replies).find((k) => call.join(\" \").startsWith(k));\n" +
    "if (key === undefined) { process.stderr.write(\"unexpected: \" + call.join(\" \")); process.exit(1); }\n" +
    "process.stdout.write(replies[key]);\n";
  for (const name of ["gh", "glab"]) fs.writeFileSync(path.join(dir, name), fake, { mode: 0o755 });
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", cwd: dir,
    env: Object.assign({}, process.env, { PATH: dir + path.delimiter + process.env.PATH, FAKE_LOG: log, FAKE_REPLIES: path.join(dir, "replies.json") }) });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  return { code: r.status, out: r.stdout, err: r.stderr, calls };
}

const GH_PR = "https://github.com/o/r/pull/1";
const GL_MR = "https://gitlab.example.com/g/a/-/merge_requests/7";
const GH_REPLIES = {
  ["gh pr view " + GH_PR + " --json url,headRefOid"]: JSON.stringify({ url: GH_PR, headRefOid: SHA }),
  "gh pr diff": DIFF,
  "gh pr comment": GH_PR + "#issuecomment-5\n",
};
const GL_REPLIES = {
  "glab mr view 7 -R https://gitlab.example.com/g/a -F json": JSON.stringify({ iid: 7, project_id: 42, web_url: GL_MR, sha: SHA, diff_refs: { head_sha: SHA },
    author: { username: "ann" }, description: "## Assets\n\nFrom the description." }),
  "glab mr diff": DIFF,
  "glab api -X POST": JSON.stringify({ id: 99 }),
};
const commentCalls = (calls) => calls.filter((c) => c.includes("comment") || c.includes("POST"));

test("guide.js post refuses a Guide that does not check and posts one that does, with gh or glab", () => {
  const { extractGuide, diffFiles } = require(GUIDE_JS);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "post-"));
  const draft = "## Guide\n\n### Setup\n\n#### Constants\n\nTwo more.\n\nChanges:\n\n- [src/app.js · lines 2–3](x)\n";
  const write = (name, text) => { fs.writeFileSync(path.join(dir, name), text); return path.join(dir, name); };
  const unfinished = write("draft.md", draft);
  const github = write("github.md", extractGuide(draft, SHA, diffFiles(DIFF), "", "", GH_PR + "/files").guide);
  const gitlab = write("gitlab.md", extractGuide(draft, SHA, diffFiles(DIFF), "", "", GL_MR + "/diffs").guide);

  let r = withFakeCli(GH_REPLIES, GUIDE_JS, ["post", unfinished, GH_PR]);
  assert.equal(r.code, 1);
  assert.match(r.err, /NOT POSTED[\s\S]*no "Guide for commit" line/);
  assert.deepEqual(commentCalls(r.calls), [], "nothing posted");
  // Finished for the MR's Changes, not for this PR's Files changed.
  r = withFakeCli(GH_REPLIES, GUIDE_JS, ["post", gitlab, GH_PR]);
  assert.match(r.err, /NOT POSTED[\s\S]*links are not finished/);
  assert.deepEqual(commentCalls(r.calls), []);
  r = withFakeCli(GH_REPLIES, GUIDE_JS, ["post", github, GH_PR, "--diff", unfinished, "--head", SHA]);
  assert.match(r.err, /post reads the PR itself/);
  assert.deepEqual(r.calls, []);

  r = withFakeCli(GH_REPLIES, GUIDE_JS, ["post", github, GH_PR]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, GH_PR + "#issuecomment-5\n");
  assert.deepEqual(commentCalls(r.calls), [["gh", "pr", "comment", GH_PR, "--body-file", github]]);

  r = withFakeCli(GL_REPLIES, GUIDE_JS, ["post", gitlab, GL_MR]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, GL_MR + "#note_99\n");
  assert.deepEqual(commentCalls(r.calls), [["glab", "api", "-X", "POST", "projects/42/merge_requests/7/notes", "-F", "body=@" + gitlab]]);
});

test("assets.js post refuses Assets that do not check and posts ones that do, with gh or glab", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "post-"));
  const write = (name, text) => { fs.writeFileSync(path.join(dir, name), text); return path.join(dir, name); };
  const bad = write("bad.md", "## Assets\n\n![Shot](shot.png)\n");
  const github = write("github.md", "## Assets\n\n### G\n\n![Shot](https://github.com/user-attachments/assets/1)\n\nA shot.\n");
  const gitlab = write("gitlab.md", "## Assets\n\n### G\n\n![Shot](/uploads/0123abcd9/shot.png)\n\nA shot.\n");

  let r = withFakeCli(GH_REPLIES, ASSETS_JS, ["post", bad, GH_PR]);
  assert.equal(r.code, 1);
  assert.match(r.err, /NOT POSTED[\s\S]*not a hosted https URL/);
  assert.deepEqual(commentCalls(r.calls), []);
  r = withFakeCli(GH_REPLIES, ASSETS_JS, ["post", gitlab, GH_PR]);
  assert.match(r.err, /NOT POSTED[\s\S]*not a hosted https URL/, "GitLab uploads are no GitHub assets");

  r = withFakeCli(GH_REPLIES, ASSETS_JS, ["post", github, GH_PR]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, GH_PR + "#issuecomment-5\n");
  assert.deepEqual(commentCalls(r.calls), [["gh", "pr", "comment", GH_PR, "--body-file", github]]);

  r = withFakeCli(GL_REPLIES, ASSETS_JS, ["post", gitlab, GL_MR]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, GL_MR + "#note_99\n");
  assert.deepEqual(commentCalls(r.calls), [["glab", "api", "-X", "POST", "projects/42/merge_requests/7/notes", "-F", "body=@" + gitlab]]);
});

test("previous: the newest trusted Guide or Assets, on GitHub and GitLab", () => {
  const github = Object.assign({}, GH_REPLIES, {
    ["gh pr view " + GH_PR + " --json author,body,comments"]: JSON.stringify({ author: { login: "ann" }, body: "## Assets\n\nFrom the description.", comments: [
      { author: { login: "bob" }, authorAssociation: "MEMBER", createdAt: "t1", body: "## Guide\n\nbob's" },
      { author: { login: "eve" }, authorAssociation: "NONE", createdAt: "t2", body: "## Guide\n\neve's" },
      { author: { login: "ann" }, authorAssociation: "NONE", createdAt: "t3", body: "Not a post. ## Guide" },
    ] }),
  });
  const ndjson = (items) => items.map((x) => JSON.stringify(x)).join("\n") + "\n";
  const gitlab = Object.assign({
    "glab api --paginate --output ndjson projects/42/merge_requests/7/notes": ndjson([
      { author: { username: "bob" }, created_at: "t1", body: "## Guide\n\nbob's" },
      { author: { username: "eve" }, created_at: "t2", body: "## Guide\n\neve's" },
      { author: { username: "ann" }, created_at: "t3", body: "## Guide\n\non a line", type: "DiffNote" },
      { author: { username: "ann" }, created_at: "t4", body: "## Guide\n\nchanged the title", system: true },
    ]),
    "glab api --paginate --output ndjson projects/42/members/all": ndjson([{ username: "bob", access_level: 30 }, { username: "eve", access_level: 20 }]),
  }, GL_REPLIES);
  for (const [replies, pr] of [[github, GH_PR], [gitlab, GL_MR]]) {
    const guide = withFakeCli(replies, GUIDE_JS, ["previous", pr]);
    assert.equal(guide.code, 0, guide.err);
    assert.equal(guide.out, "Newest Guide: bob, t1\n\n## Guide\n\nbob's\n", pr);
    const assets = withFakeCli(replies, ASSETS_JS, ["previous", pr]);
    assert.equal(assets.out, "Newest Assets: ann, description\n\n## Assets\n\nFrom the description.\n", pr);
    assert.deepEqual(commentCalls(guide.calls.concat(assets.calls)), [], "previous only reads");
  }
  const none = withFakeCli({ ["gh pr view " + GH_PR + " --json author,body,comments"]: JSON.stringify({ author: { login: "ann" }, body: "", comments: [] }) },
    GUIDE_JS, ["previous", GH_PR]);
  assert.equal(none.out, "No earlier Guide.\n");
});

test("the hooks block every gh and glab write of a comment, note, review or description, and nothing else", () => {
  const WRITES = [
    "gh pr comment 14 --body-file d.md",
    "cat d.md | gh pr comment --body-file -",
    'gh pr comment --body "$(cat d.md)"',
    "gh pr comment 14 --body-file ~/d.md",
    "gh pr edit --body-file d.md",
    "gh pr create --fill",
    "gh pr review 14 --comment -b looks-good",
    "gh pr --repo o/r comment 14 -b x",
    "gh issue comment 14 -b x",
    "gh api repos/o/r/issues/14/comments --input d.json",
    "gh api repos/o/r/issues/14/comments -F body=@d.md",
    "gh api -X PATCH repos/o/r/issues/comments/5 -F body=@d.md",
    "gh api --method=PATCH repos/o/r/pulls/14 -f body=x",
    "gh api repos/o/r/pulls/14/reviews -f event=COMMENT",
    "gh api graphql -f query='mutation { addComment(input: {}) { clientMutationId } }'",
    "glab mr note 7 -m hi",
    "glab mr note create 7 < d.md",
    "glab mr note draft create 7",
    "glab mr note 7 --reply abcdef12 -m hi",
    "glab mr -R g/a note 7 -m hi",
    'glab mr update 7 --description "$(cat d.md)"',
    "glab mr create --fill",
    'glab api -X POST "projects/:id/merge_requests/7/notes" -F body=@d.md',
    "glab api projects/group%2Fapp/merge_requests/7/notes --raw-field=body=hi",
    "glab api -X PUT projects/:id/merge_requests/7/notes/9 -F body=@d.md",
    "glab api -X POST projects/:id/merge_requests/7/discussions --input d.json",
    "glab api projects/:id/merge_requests/7/draft_notes -F note=@d.md",
    "glab api -X PUT projects/:id/merge_requests/7 -f description=x",
    // Wherever the command sits.
    "git push && /usr/bin/gh pr comment 14 -F d.md",
    'echo "$(gh pr comment 14 -F d.md)"',
    "echo `glab mr note 7 -m hi`",
    "bash -c 'gh pr comment 14 -F d.md'",
    "bash <<'EOF'\ngh pr comment 14 -F d.md\nEOF",
    "cat > d.md <<'EOF'\nit's done\nEOF\ngh pr comment 14 -F d.md",
    'glab api -f "body=a;b" projects/:id/merge_requests/7/notes',
    'gh api "repos/o/r/issues/14/comments" -f body=hi',
    "gh api -X 'POST' repos/o/r/issues/14/comments -f body=x",
    'gh --repo "o/r" pr comment 14 --body-file d.md',
    "for i in 1; do gh pr comment 14 -F d.md; done",
    "if true; then gh pr comment 14 -F d.md; fi",
    "env -u FOO gh pr comment 14 -F d.md",
    "glab api -X POST projects/:id/merge_requests/7/notes -F body=@/tmp/uploads/g.md",
    "gh pr close 14 --comment done",
    "gh issue reopen 14 -c again",
    "glab mr comment 7 -m hi",
    "gh api graphql -f query=@m.graphql",
  ];
  const READS = [
    "gh pr view --json number,url,headRefOid,baseRefName",
    "gh pr view --json author,body,comments --jq .comments",
    "gh pr diff 14",
    "gh pr list --search review",
    "gh api repos/o/r/issues/14/comments | grep -F Guide",
    "gh api -X GET repos/o/r/issues/14/comments -f per_page=100",
    "gh api graphql -f query='query { viewer { login } }'",
    "glab mr view -F json",
    'glab api --paginate "projects/:id/merge_requests/7/notes?sort=asc&per_page=100"',
    "glab mr note list 7",
    "glab api -X POST projects/:id/uploads --form file=@shot.png",
  ];
  const OTHER = [
    "git status && ls",
    'git commit -m "post it with gh pr comment"',
    "node .agents/skills/pr-review-guide/scripts/guide.js post /tmp/w/guide.md",
    "cat > d.md <<'EOF'\nthen gh pr comment 14 -F d.md\nEOF",
    "# gh pr comment 14\nls",
    "gh pr close 14",
    'git commit -m "gh pr create flow fixed"',
  ];
  for (const file of HOOKS) {
    const hook = require(file);
    const blocks = (command) => hook.commands(command).some(hook.writes);
    for (const command of WRITES) assert.equal(blocks(command), true, "blocks " + command);
    for (const command of READS.concat(OTHER)) assert.equal(blocks(command), false, "lets through " + command);
  }
  // As Claude Code runs it: exit 2 and the post command; exit 0 for the rest;
  // blocked when it cannot read what looks like a write.
  const run = (file, input) => spawnSync(process.execPath, [file], { input, encoding: "utf8" });
  for (const [file, script] of [[HOOKS[0], "guide.js"], [HOOKS[1], "assets.js"]]) {
    const blocked = run(file, JSON.stringify({ tool_input: { command: "gh pr comment --body-file d.md" } }));
    assert.equal(blocked.status, 2);
    assert.match(blocked.stderr, new RegExp("node \\S+/scripts/" + script.replace(".", "\\.") + " post <file>"));
    assert.equal(run(file, JSON.stringify({ tool_input: { command: "gh pr view" } })).status, 0);
    assert.equal(run(file, "{not json gh pr comment").status, 2);
    assert.equal(run(file, "{not json").status, 0);
  }
});
