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

test("annotateDiff numbers new lines with R and removed lines with L", () => {
  const out = annotateDiff(DIFF);
  assert.match(out, /^R1 +  one$/m);
  assert.match(out, /^L2 +- two$/m);
  assert.match(out, /^R2 +\+ TWO$/m);
  assert.match(out, /^R3 +\+ three$/m);
  assert.match(out, /^R4 +  four$/m);
  assert.match(out, /^L1 +- gone$/m);
});

test("diffFiles knows each file's last changed line", () => {
  const files = diffFiles(DIFF);
  assert.strictEqual(files["src/a.ts"].maxNew, 4);
  assert.strictEqual(files["old.txt"].removed, true);
  assert.strictEqual(files["old.txt"].maxOld, 2);
});

test("extractGuide merges per-block metadata into one section and pins the commit", () => {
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
    "<details>",
    "<summary>Plugin metadata — Guide</summary>",
    "",
    "```xml",
    '<semantic-analysis version="1" commit="wrong">',
    '  <block title="First">',
    '    <diff file="src/a.ts" start="1" end="4"/>',
    "  </block>",
    "</semantic-analysis>",
    "```",
    "",
    "</details>",
    "",
    "#### Second",
    "",
    "Removes a file.",
    "",
    "```xml",
    '<semantic-analysis version="1" commit="wrong">',
    '  <block title="Second">',
    '    <diff file="old.txt" start="1" end="2"/>',
    '    <diff file="nope.txt" start="1" end="2"/>',
    "  </block>",
    "</semantic-analysis>",
    "```",
    "",
    "Let me know if you want changes!",
  ].join("\n");
  const result = extractGuide(answer, SHA, diffFiles(DIFF), "claude");
  assert.strictEqual(result.blocks, 2);
  assert.deepStrictEqual(result.warnings, ["nope.txt is not part of the diff"]);
  assert.ok(result.guide.startsWith("## Guide\n"));
  assert.strictEqual((result.guide.match(/<details>/g) || []).length, 1);
  assert.strictEqual((result.guide.match(/<semantic-analysis /g) || []).length, 1);
  assert.match(result.guide, new RegExp('commit="' + SHA + '" generator="claude"'));
  assert.ok(result.guide.indexOf("#### Second") < result.guide.indexOf("<details>"));
  assert.doesNotMatch(result.guide, /Sure!|Let me know/);
});

test("extractGuide rejects answers without a Guide or usable ranges", () => {
  assert.throws(() => extractGuide("No guide here", SHA, diffFiles(DIFF), "claude"), /## Guide/);
  const bad = "## Guide\n\n#### X\n\n```xml\n<semantic-analysis version=\"1\" commit=\"x\">\n<block title=\"X\"><diff file=\"src/a.ts\" start=\"50\" end=\"60\"/></block>\n</semantic-analysis>\n```\n";
  assert.throws(() => extractGuide(bad, SHA, diffFiles(DIFF), "claude"), /usable line range/);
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

test("the Guide records which CLI and model wrote it", () => {
  const answer = "## Guide\n\n#### X\n\nText.\n\n```xml\n<semantic-analysis version=\"1\" commit=\"x\">\n<block title=\"X\"><diff file=\"src/a.ts\" start=\"1\" end=\"4\"/></block>\n</semantic-analysis>\n```\n";
  assert.match(extractGuide(answer, SHA, diffFiles(DIFF), "claude", "haiku").guide, /generator="claude" model="haiku">/);
  assert.match(extractGuide(answer, SHA, diffFiles(DIFF), "agy", null).guide, /generator="agy">/);
});
