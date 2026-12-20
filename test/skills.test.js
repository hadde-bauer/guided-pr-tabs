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
