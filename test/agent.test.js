const test = require("node:test");
const assert = require("node:assert");
const { annotateDiff, diffFiles, extractGuide } = require("../native/guided-pr-agent.js");

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 111..222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,4 @@",
  " one",
  "-two",
  "+TWO",
  "+three",
  " four",
  "diff --git a/old.txt b/old.txt",
  "deleted file mode 100644",
  "--- a/old.txt",
  "+++ /dev/null",
  "@@ -1,2 +0,0 @@",
  "-gone",
  "-also gone",
  "",
].join("\n");

const SHA = "0123456789abcdef0123456789abcdef01234567";

test("annotateDiff labels each line with the number a range uses for it", () => {
  const out = annotateDiff(DIFF);
  assert.match(out, /^R1 +  one$/m);
  // A deletion counts with the line that follows it: "-two / +TWO" are line 2.
  assert.match(out, /^R2 +- two$/m);
  assert.match(out, /^R2 +\+ TWO$/m);
  assert.match(out, /^R3 +\+ three$/m);
  assert.match(out, /^R4 +  four$/m);
  // A removed file keeps its old numbers.
  assert.match(out, /^L1 +- gone$/m);
  assert.match(out, /^@@ -1,3 \+1,4 @@$/m);
});

test("coverage: every changed line in exactly one block", () => {
  const files = diffFiles(DIFF);
  const guide = (ranges) => "## Guide\n\n### C\n\n" + ranges.map(([title, link]) => "#### " + title + "\n\nWhy.\n\nChanges:\n\n- [" + link + "](" + FILES_URL + ")\n").join("\n");
  const partial = extractGuide(guide([["First", "src/a.ts · lines 1–2"], ["Second", "src/a.ts · lines 2–4"]]), SHA, files, "", "", FILES_URL).coverage;
  assert.strictEqual(partial.total, 5);
  assert.strictEqual(partial.covered, 3);
  assert.deepStrictEqual(partial.unassigned, ["old.txt L1\u2013L2 in no block"]);
  // Line 2 is the deleted "two" and the added "TWO": both in both blocks.
  assert.deepStrictEqual(partial.overlaps, ["src/a.ts R2 in more than one block: \u00ABFirst\u00BB and \u00ABSecond\u00BB"]);
  const full = extractGuide(guide([["First", "src/a.ts · line 2"], ["Second", "src/a.ts · line 3"], ["Gone", "old.txt"]]), SHA, files, "", "", FILES_URL).coverage;
  assert.deepStrictEqual([full.covered, full.total, full.unassigned, full.overlaps], [5, 5, [], []]);
});

test("diffFiles knows each file's last changed line", () => {
  const files = diffFiles(DIFF);
  assert.strictEqual(files["src/a.ts"].maxNew, 4);
  assert.strictEqual(files["old.txt"].removed, true);
  assert.strictEqual(files["old.txt"].maxOld, 2);
});

const FILES_URL = "https://github.com/o/r/pull/7/files";
const anchorOf = (p) => require("crypto").createHash("sha256").update(p).digest("hex");

test("extractGuide completes the links: GitHub's diff anchor for file and range", () => {
  const answer = [
    "Sure! Here is the Guide.",
    "",
    "## Guide",
    "",
    "### Core",
    "",
    "#### First",
    "",
    "Does things.",
    "",
    "Changes:",
    "",
    "- [src/a.ts · lines 1–4](" + FILES_URL + ")",
    "- [a.ts · line 2](" + FILES_URL + ")",
    "",
    "#### Second",
    "",
    "Removes a file.",
    "",
    "Changes:",
    "",
    "- [old.txt · lines 1–2](" + FILES_URL + ")",
    "- [nope.txt · lines 1–2](" + FILES_URL + ")",
    "- [src/a.ts](" + FILES_URL + ")",
    "",
    "<details>",
    "<summary>Plugin metadata — Guide</summary>",
    "",
    "```xml",
    '<semantic-analysis version="1" commit="wrong"></semantic-analysis>',
    "```",
    "",
    "</details>",
  ].join("\n");
  const result = extractGuide(answer, SHA, diffFiles(DIFF), "claude", "haiku (low)", FILES_URL);
  assert.strictEqual(result.blocks, 2);
  assert.deepStrictEqual(result.warnings, ["nope.txt is not part of the diff"]);
  assert.ok(result.guide.startsWith("## Guide\n"));
  assert.doesNotMatch(result.guide, /Sure!|<details>|semantic-analysis/);
  const a = anchorOf("src/a.ts");
  assert.ok(result.guide.includes("- [src/a.ts · lines 1–4](" + FILES_URL + "#diff-" + a + "R1-R4)"));
  assert.ok(result.guide.includes("- [src/a.ts · line 2](" + FILES_URL + "#diff-" + a + "R2)"), "a unique file name resolves");
  assert.ok(result.guide.includes("- [old.txt · lines 1–2](" + FILES_URL + "#diff-" + anchorOf("old.txt") + "L1-L2)"), "deleted: old lines");
  assert.ok(result.guide.includes("- [src/a.ts](" + FILES_URL + "#diff-" + a + ")"), "a whole file");
  assert.ok(result.guide.includes("- [nope.txt · lines 1–2](" + FILES_URL + ")"), "unknown files stay as written");
  assert.ok(result.guide.trim().endsWith("<sub>Guide for commit " + SHA + " · claude, haiku (low)</sub>"));
});

test("extractGuide rejects answers without a Guide or usable ranges", () => {
  assert.throws(() => extractGuide("No guide here", SHA, diffFiles(DIFF), "claude"), /## Guide/);
  const bad = "## Guide\n\n#### X\n\nChanges:\n\n- [src/a.ts · lines 50–60](" + FILES_URL + ")\n";
  assert.throws(() => extractGuide(bad, SHA, diffFiles(DIFF), "claude", null, FILES_URL), /usable line range/);
});

test("the extension reads what the helper writes", () => {
  global.window = globalThis;
  require("../extension/src/core.js");
  const Core = globalThis.GuidedPRCore;
  const answer = "## Guide\n\n### Core\n\n#### First\n\nDoes `things`.\n\nChanges:\n\n- [src/a.ts · lines 2–3](" + FILES_URL + ")\n- [old.txt · lines 1–2](" + FILES_URL + ")\n";
  const { guide } = extractGuide(answer, SHA, diffFiles(DIFF), "claude", null, FILES_URL);
  const parsed = Core.parsePost(guide).guide;
  assert.strictEqual(parsed.valid, true);
  assert.strictEqual(parsed.commit, SHA);
  assert.strictEqual(parsed.blocks[0].description, "Does `things`.");
  assert.deepStrictEqual(parsed.blocks[0].refs.map((r) => [r.file, r.anchor, r.start, r.end, r.side]), [
    ["src/a.ts", anchorOf("src/a.ts"), 2, 3, "new"],
    ["old.txt", anchorOf("old.txt"), 1, 2, "old"],
  ]);
});

test("the agent config: every offered model is runnable by the helper", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const { TOOLS, MODEL_RE, EFFORTS } = require("../native/guided-pr-agent.js");
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, "../extension/config/agents.json"), "utf8"));
  const brand = (name) => fs.existsSync(path.join(__dirname, "../extension/icons/brands", name + ".svg"));
  const ids = config.tools.map((t) => t.id);
  assert.deepStrictEqual(ids, ["claude", "agy", "muse", "codex", "grok", "opencode"]);
  for (const tool of config.tools) {
    const helperTool = TOOLS.find((t) => t.id === tool.id);
    assert.ok(helperTool, tool.id + " is known to the helper");
    if (tool.brand) assert.ok(brand(tool.brand), tool.brand);
    if (!tool.models.length) { assert.ok(helperTool.unsupported, tool.id + " has no models because it is not offered"); continue; }
    assert.ok(!helperTool.unsupported, tool.id);
    assert.ok(tool.models.some((m) => m.id === tool.model), tool.id + "'s default model");
    for (const m of tool.models) {
      assert.match(m.target, MODEL_RE, m.id);
      assert.ok(m.efforts.length && m.efforts.every((e) => EFFORTS.includes(e) && config.efforts[e]), m.id + " efforts");
      assert.ok(m.efforts.includes(m.effort), m.id + " default effort");
      if (m.brand) assert.ok(brand(m.brand), m.brand);
    }
  }
  assert.deepStrictEqual(config.tools[0].models.map((m) => m.target), ["haiku", "sonnet", "opus", "fable"], "Claude by nickname");
  assert.deepStrictEqual(config.tools[1].models.map((m) => m.label), ["Neon", "Carbon", "Helium"]);
  assert.deepStrictEqual(config.tools[2].models.map((m) => m.label), ["Wonder", "Ember", "Spark"]);
});

test("each CLI runs isolated: the arguments that do it", () => {
  const { TOOLS, readDenyOutside } = require("../native/guided-pr-agent.js");
  const choice = { model: "haiku", effort: "low" };
  const ctx = { checkout: "/tmp/guided-pr-x/repo" };
  const claude = TOOLS.find((t) => t.id === "claude").args(choice, ctx);
  for (const flag of ["--restricted", "--safe-mode", "--strict-mcp-config"]) assert.ok(claude.includes(flag), flag);
  assert.deepStrictEqual(claude.slice(claude.indexOf("--tools"), claude.indexOf("--tools") + 2), ["--tools", "Read,Grep,Glob"]);
  assert.deepStrictEqual(claude.slice(claude.indexOf("--effort"), claude.indexOf("--effort") + 2), ["--effort", "low"]);

  const agy = TOOLS.find((t) => t.id === "agy").args({ model: "gemini-helium", effort: "low" }, ctx);
  const settings = JSON.parse(agy[agy.indexOf("--settings") + 1]);
  for (const rule of ["command(*)", "write_file(*)", "read_url(*)", "mcp(*)", "read_file(/etc)", "read_file(/home)"]) {
    assert.ok(settings.permissions.deny.includes(rule), rule);
  }
  assert.ok(!settings.permissions.deny.some((r) => r === "read_file(/tmp)"), "the path to the checkout stays readable");
  assert.ok(agy.includes("--sandbox"));

  const muse = TOOLS.find((t) => t.id === "muse").args({ model: "muse-spark-1.3", effort: "low" }, ctx);
  for (const flag of ["--disable-shell", "--disable-write", "--disable-web-tools", ":read-only"]) assert.ok(muse.includes(flag), flag);
  assert.deepStrictEqual(muse.slice(muse.indexOf("--workspace"), muse.indexOf("--workspace") + 2), ["--workspace", ctx.checkout]);

  // Reads beside the path to a folder: everything but the path itself.
  const deny = readDenyOutside(__dirname);
  assert.ok(deny.includes("/etc"));
  assert.ok(!deny.some((d) => __dirname === d || __dirname.startsWith(d + "/")));
  for (const id of ["codex", "grok", "opencode"]) assert.ok(TOOLS.find((t) => t.id === id).unsupported, id);
});


test("extractGuide keeps text that mentions a commit line or <details>", () => {
  // PR 14's generated Guide lost a description that quoted the commit line.
  const answer = "## Guide\n\n### C\n\n#### Commit line\n\n`COMMIT_RE` reads the `<sub>Guide for commit <sha></sub>` line; `<details>` sections are skipped.\n\nChanges:\n\n" +
    "- [src/a.ts · lines 1–4](" + FILES_URL + ")\n\n<details>\n<summary>old</summary>\nx\n</details>\n\nGuide for commit 1234567\n";
  const guide = extractGuide(answer, SHA, diffFiles(DIFF), "", "", FILES_URL).guide;
  assert.match(guide, /`COMMIT_RE` reads the `<sub>Guide for commit <sha><\/sub>` line; `<details>` sections are skipped\./);
  assert.doesNotMatch(guide, /<summary>|Guide for commit 1234567/);
});

test("leftover lines get one fix round with the exact list", () => {
  const { fixPrompt, problems } = require("../native/guided-pr-agent.js");
  const list = problems({ coverage: { unassigned: ["src/a.js R5–R6 in no block"], overlaps: ["src/b.js R2 in more than one block: «A» and «B»"] } });
  assert.equal(list.length, 2);
  const text = fixPrompt("# Task\n\nWrite a Guide.\n", "## Guide\n\n#### A\n", list);
  assert.match(text, /^# Task\n\nWrite a Guide\.\n\n## Your previous answer\n\n~~~markdown\n## Guide\n\n#### A\n~~~/);
  assert.match(text, /- src\/a\.js R5–R6 in no block\n- src\/b\.js R2 in more than one block/);
  assert.match(text, /complete Guide again/);
});

test("writeGuide asks once more for leftover lines and keeps only a better answer", async () => {
  const { writeGuide, diffFiles: files, extractGuide: extract } = require("../native/guided-pr-agent.js");
  const diff = [
    "diff --git a/src/a.js b/src/a.js",
    "--- a/src/a.js",
    "+++ b/src/a.js",
    "@@ -1,2 +1,2 @@",
    " const x = 1;",
    "-const y = 2;",
    "+const y = 3;",
    "diff --git a/src/b.js b/src/b.js",
    "--- a/src/b.js",
    "+++ b/src/b.js",
    "@@ -1,2 +1,2 @@",
    " const p = 1;",
    "-const q = 2;",
    "+const q = 4;",
  ].join("\n") + "\n";
  const url = "https://github.com/o/r/pull/1/files";
  const finish = (answer) => extract(answer, "0123456789abcdef0123456789abcdef01234567", files(diff), "claude", "sonnet", url);
  const guide = (...links) => "## Guide\n\n### Values\n\n#### New values\n\ny and q change.\n\nChanges:\n\n" +
    links.map((l) => "- [" + l + "](" + url + ")").join("\n") + "\n";
  const partial = guide("src/a.js · line 2");
  const complete = guide("src/a.js · line 2", "src/b.js · line 2");
  async function run(answers) {
    const prompts = [];
    const result = await writeGuide("# Task\n", async (text, round) => { prompts.push(text); return answers[round - 1]; }, finish);
    return { result, prompts };
  }

  // Everything covered: one round.
  let { result, prompts } = await run([complete]);
  assert.equal(prompts.length, 1);
  assert.equal(result.rounds, 1);
  assert.equal(result.coverage.covered, result.coverage.total);

  // A line left out: the second round gets the list and its answer wins.
  ({ result, prompts } = await run([partial, complete]));
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /^# Task\n\n## Your previous answer\n[\s\S]*- src\/b\.js R2 in no block/);
  assert.equal(result.rounds, 2);
  assert.equal(result.coverage.covered, 4);

  // A second answer without its "## Guide" heading still counts.
  ({ result } = await run([partial, complete.replace("## Guide\n\n", "")]));
  assert.equal(result.rounds, 2);
  assert.equal(result.coverage.covered, 4);

  // A second answer that is no better, or not a Guide: the first stays.
  for (const second of [partial, "Sorry, I can't."]) {
    ({ result } = await run([partial, second]));
    assert.equal(result.coverage.covered, 2);
    assert.deepEqual(result.coverage.unassigned, ["src/b.js R2 in no block"]);
  }
});

test("the retry keeps the answer with fewer problem lines, not fewer entries", async () => {
  const { writeGuide, fixPrompt } = require("../native/guided-pr-agent.js");
  // Round 1: one line left in each of two files. Round 2: 150 lines in one.
  const results = {
    first: { coverage: { total: 300, covered: 298, overlapLines: 0, unassigned: ["a.js R5 in no block", "b.js R9 in no block"], overlaps: [] } },
    worse: { coverage: { total: 300, covered: 150, overlapLines: 0, unassigned: ["a.js R1–R150 in no block"], overlaps: [] } },
    better: { coverage: { total: 300, covered: 299, overlapLines: 0, unassigned: ["a.js R5 in no block"], overlaps: [] } },
  };
  const finish = (answer) => ({ ...results[answer.replace("## Guide\n\n### x\n", "").trim()] });
  const run = (second) => writeGuide("# Task", async (text, round) => (round === 1 ? "first" : second), finish);
  assert.equal((await run("worse")).coverage.covered, 298);
  assert.equal((await run("better")).coverage.covered, 299);
  const kept = await run("worse");
  assert.equal(kept.rounds, 2);
  assert.equal(kept.used, 1);

  // An answer with its own ~~~ fence can't end the quoted answer early.
  const text = fixPrompt("# Task", "## Guide\n\n~~~\ncode\n~~~\n", ["a.js R5 in no block"]);
  assert.match(text, /\n~~~~markdown\n## Guide\n\n~~~\ncode\n~~~\n~~~~\n/);
});

test("Claude's live output: its current action and its answer", () => {
  const { claudeActivity, claudeAnswer, claudeFailure } = require("../native/guided-pr-agent.js");
  const ctx = { checkout: "/tmp/x/repo" };
  const use = (name, input) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
  assert.equal(claudeActivity(use("Read", { file_path: "/tmp/x/repo/extension/src/core.js" }), ctx), "Reading extension/src/core.js");
  assert.equal(claudeActivity(use("Read", { file_path: "/tmp/x/repo/.guided-pr/diff-annotated.txt" }), ctx), "Reading the numbered diff");
  assert.equal(claudeActivity(use("Grep", { pattern: "ignoredLines" }), ctx), "Searching for \u201CignoredLines\u201D");
  assert.equal(claudeActivity(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "## Guide" }] } }), ctx), "Writing the Guide");
  assert.equal(claudeActivity("not json", ctx), null);
  assert.equal(claudeActivity(JSON.stringify({ type: "system", subtype: "init" }), ctx), null);

  const stream = [JSON.stringify({ type: "system" }), use("Read", { file_path: "a" }),
    JSON.stringify({ type: "result", subtype: "success", result: "## Guide\n" }), ""].join("\n");
  assert.equal(claudeAnswer(stream), "## Guide\n");
  assert.throws(() => claudeAnswer(JSON.stringify({ type: "result", is_error: true, result: "rate limited" })), /rate limited/);
  // No result event: the last message's text, else a clear error.
  assert.equal(claudeAnswer([use("Read", { file_path: "a" }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "## Guide\n" }] } })].join("\n")), "## Guide\n");
  assert.throws(() => claudeAnswer(use("Read", { file_path: "a" })), /without an answer/);
  // A failed run: Claude's own reason, also after a line cut off in front.
  assert.equal(claudeFailure('ype":"assistant"}\n' + JSON.stringify({ type: "result", is_error: true, result: "rate limited" })), "rate limited");
  assert.equal(claudeFailure("not json"), null);
  // A relative path counts from the checkout.
  assert.equal(claudeActivity(use("Read", { file_path: "src/a/index.js" }), ctx), "Reading src/a/index.js");
});
