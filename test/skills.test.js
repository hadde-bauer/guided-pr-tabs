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

test("the hooks find what a gh command posts, and block only bad posts", () => {
  const guideHook = require(path.join(SKILLS, "pr-review-guide", "scripts", "hook.js"));
  const assetHook = require(path.join(SKILLS, "pr-review-asset", "scripts", "hook.js"));
  assert.deepEqual(guideHook.words(`gh pr comment 14 --body 'a "b"' && echo "x \\"y\\""`), ["gh", "pr", "comment", "14", "--body", 'a "b"', "&", "&", "echo", 'x "y"']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-"));
  fs.writeFileSync(path.join(dir, "bad.md"), "## Assets\n\n![Shot](shot.png)\n");
  fs.writeFileSync(path.join(dir, "good.md"), "## Assets\n\n### G\n\n![Shot](https://github.com/user-attachments/assets/1)\n\nA shot.\n");
  const run = (hook, command) => hook.decide({ cwd: dir, tool_input: { command } });
  assert.deepEqual(guideHook.posts("gh pr comment 14 --body-file good.md --repo o/r", dir).map((p) => [p.target, p.repo, !!p.body]), [["14", "o/r", true]]);
  assert.deepEqual(guideHook.posts("gh api repos/o/r/issues/9/comments -F body=@good.md", dir).map((p) => p.target), ["https://github.com/o/r/pull/9"]);
  assert.match(run(assetHook, "gh pr comment --body-file bad.md"), /not ready to post[\s\S]*not a hosted https URL/);
  assert.equal(run(assetHook, "gh pr comment --body-file good.md"), null);
  assert.equal(run(assetHook, "git status && ls"), null);
  assert.match(run(assetHook, "gh api -X PATCH repos/o/r/issues/comments/5 -F body=@good.md"), /new PR comment/);
  assert.match(run(assetHook, 'gh pr comment --body-file - <<EOF\n## Assets\nEOF'), /--body-file/);
  // The Guide hook leaves Assets posts alone (no gh call needed).
  assert.equal(run(guideHook, "gh pr comment --body-file good.md"), null);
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

test("GitLab: the hooks find what a glab command posts", () => {
  const guideHook = require(path.join(SKILLS, "pr-review-guide", "scripts", "hook.js"));
  const assetHook = require(path.join(SKILLS, "pr-review-asset", "scripts", "hook.js"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-"));
  fs.writeFileSync(path.join(dir, "guide.md"), "## Guide\n\n#### A\n\nText.\n\nChanges:\n\n- [a.ts · line 1](x)\n");
  fs.writeFileSync(path.join(dir, "bad.md"), "## Assets\n\n![Shot](shot.png)\n");
  fs.writeFileSync(path.join(dir, "good.md"), "## Assets\n\n### G\n\n![Shot](/uploads/0123abcd9/shot.png)\n\nA shot.\n");
  const posts = (command) => guideHook.posts(command, dir).map((p) => [p.platform, p.target, p.body && p.body.slice(0, 8)]);
  assert.deepEqual(posts('glab api -X POST "projects/:id/merge_requests/7/notes" -F body=@guide.md'),
    [["gitlab", { project: ":id", mr: "7", repo: null }, "## Guide"]]);
  assert.deepEqual(posts("glab api projects/group%2Fapp/merge_requests/7/notes --raw-field=body=hi"),
    [["gitlab", { project: "group/app", mr: "7", repo: null }, "hi"]]);
  assert.deepEqual(posts('glab mr note 7 -R group/app -m "$(cat guide.md)"'), [["gitlab", { project: null, mr: "7", repo: "group/app" }, "## Guide"]]);
  assert.deepEqual(posts("glab mr note create --message=hello"), [["gitlab", { project: null, mr: null, repo: null }, "hello"]]);
  assert.deepEqual(posts("glab api -X PUT projects/:id/merge_requests/7/notes/9 -F body=@guide.md").map((p) => p[1]), ["unknown"]);
  assert.deepEqual(posts("glab mr note update 7 9 -m x").map((p) => p[1]), ["unknown"]);
  // Reads, line notes and replies are no posts.
  assert.deepEqual(posts("glab api projects/:id/merge_requests/7/notes"), []);
  assert.deepEqual(posts("glab mr note 7 --file a.ts --line 3 -m x"), []);
  assert.deepEqual(posts("glab mr note list 7"), []);
  // Discussions start a note too; bodies from --input files and from
  // substitutions, quoted or not.
  fs.writeFileSync(path.join(dir, "note.json"), JSON.stringify({ body: "## Guide\n" }));
  fs.writeFileSync(path.join(dir, "line.json"), JSON.stringify({ body: "## Guide\n", position: { new_line: 3 } }));
  assert.deepEqual(posts("glab api -X POST projects/:id/merge_requests/5/discussions -F body=@guide.md"),
    [["gitlab", { project: ":id", mr: "5", repo: null }, "## Guide"]]);
  assert.deepEqual(posts("glab api -X POST projects/:id/merge_requests/5/notes --input note.json").map((p) => p[2]), ["## Guide"]);
  assert.deepEqual(posts("glab api -X POST projects/:id/merge_requests/5/discussions --input line.json"), []);
  assert.deepEqual(posts("glab api -X POST projects/:id/merge_requests/5/discussions -F body=x -F position[new_line]=3"), []);
  assert.deepEqual(posts("glab api -X POST projects/:id/merge_requests/5/discussions/abc/notes -F body=@guide.md").map((p) => p[1]), ["unknown"]);
  assert.deepEqual(posts("glab api -X PUT projects/:id/merge_requests/5/discussions/abc -F resolved=true"), []);
  assert.deepEqual(posts('glab api -X POST projects/:id/merge_requests/5/notes -f "body=$(cat guide.md)"').map((p) => p[2]), ["## Guide"]);
  assert.deepEqual(posts("glab mr note 5 -m $(cat guide.md)").map((p) => p[2]), ["## Guide"]);
  assert.deepEqual(posts('glab api -X POST projects/:id/merge_requests/5/notes -f "body=$(./make-guide)"').map((p) => p[2]), [null]);

  const run = (hook, command) => hook.decide({ cwd: dir, tool_input: { command } });
  assert.match(run(guideHook, "glab api -X PUT projects/:id/merge_requests/7/notes/9 -F body=@guide.md"), /new merge request note/);
  assert.match(run(assetHook, "glab api -X POST projects/:id/merge_requests/7/notes -F body=@bad.md"), /not ready to post[\s\S]*not a GitLab upload/);
  assert.equal(run(assetHook, "glab api -X POST projects/:id/merge_requests/7/notes -F body=@good.md"), null);
  assert.match(run(assetHook, "glab mr note 7 -m \"$(cat <<'EOF'\n## Assets\n\n### G\nEOF\n)\""), /post it with glab api -X POST .* -F body=@<file>/);
  assert.equal(run(guideHook, "glab mr list && glab api projects/:id/merge_requests/7/notes"), null);
  // Notes whose text cannot be read are not posted unchecked; drafts and
  // replies are posts too.
  for (const command of ["glab mr note create 7 < guide.md", "cat guide.md | glab mr note 7", "glab mr note 7",
    "glab api -X POST projects/:id/merge_requests/7/notes -F body=@-", "glab api -X POST projects/:id/merge_requests/7/notes --input -",
    "glab mr note draft create 7", "glab mr note 7 --reply abcdef12"]) {
    assert.match(run(guideHook, command) || "", /-F body=@<file>, so it can be checked/, command);
    assert.match(run(assetHook, command) || "", /-F body=@<file>, so it can be checked/, command);
  }
  assert.deepEqual(posts("glab api -X POST projects/:id/merge_requests/7/notes --form body=@guide.md").map((p) => p[2]), ["## Guide"]);
  assert.deepEqual(posts("glab api projects/:id/merge_requests/7/notes --form=body=@guide.md").map((p) => p[2]), ["## Guide"]);
  assert.deepEqual(posts("glab mr note draft create 7 -m \"$(cat guide.md)\"").map((p) => [p[1].mr, p[2]]), [["7", "## Guide"]]);
  assert.deepEqual(posts("glab api -X POST projects/:id/merge_requests/7/draft_notes -F note=@guide.md").map((p) => p[2]), ["## Guide"]);
  assert.deepEqual(posts("glab api -X POST projects/:id/merge_requests/7/draft_notes/bulk_publish"), []);
  assert.deepEqual(posts("glab mr note 7 --reply abcdef12 -m \"$(cat guide.md)\"").map((p) => p[1]), ["unknown"]);
  assert.match(run(guideHook, "glab mr note 7 --reply abcdef12 -m \"$(cat guide.md)\""), /replying in a thread/);
  assert.equal(run(guideHook, "glab mr note 7 --reply abcdef12 -m LGTM"), null);
  assert.equal(run(guideHook, "glab mr note draft list 7"), null);
  // Writes on notes that carry no text are no posts; -f sends "@file" as text.
  assert.equal(run(guideHook, "glab api -X POST projects/:id/merge_requests/7/notes/9/award_emoji -f name=thumbsup"), null);
  assert.equal(run(guideHook, "glab api -X PUT projects/:id/merge_requests/7/discussions/abc/notes/9 -f resolved=true"), null);
  assert.deepEqual(posts("glab api -X POST projects/:id/merge_requests/7/notes -f body=@guide.md").map((p) => p[2]), ["@guide.m"]); // (posts() keeps 8 characters)
  assert.deepEqual(posts('glab mr note -m "$(cat guide.md)" 2>/dev/null').map((p) => p[1].mr), [null]);
  assert.deepEqual(posts('glab mr note 7 -m "$(cat guide.md)" 2> err.log').map((p) => p[1].mr), ["7"]);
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
  for (const [url, host] of [["https://gitlab.com/g/a.git", "gitlab.com"], ["git@gitlab.example.com:g/a.git", "gitlab.example.com"],
    ["ssh://git@host.x:2222/g/a.git", "host.x"], ["http://127.0.0.1:8929/root/a.git", "127.0.0.1"]]) assert.equal(guide.remoteHost(url), host);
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
