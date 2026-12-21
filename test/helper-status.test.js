/* The helper's answer to the settings page's lamps: CLIs with versions,
   and who gh and glab are signed in as on the hosts asked about. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { status } = require("../native/guided-pr-agent.js");

const BINS = { git: "/usr/bin/git", gh: "/usr/bin/gh", glab: "/usr/bin/glab", claude: "/opt/claude", codex: "/opt/codex" };
const VERSIONS = { git: "git version 2.50.1", gh: "gh version 2.106.0 (2026-11-25)", glab: "glab 1.134.0 ()", claude: "2.1.351 (Claude Code)", codex: "codex-cli 0.178.0" };

function fakes() {
  const calls = [];
  const run = async (bin, args, options) => {
    const name = Object.keys(BINS).find((k) => BINS[k] === bin);
    calls.push({ name, args, host: options && options.env && options.env.GITLAB_HOST });
    if (args[0] === "--version") return VERSIONS[name] + "\n";
    if (name === "gh") return "octo\n";
    if (name === "glab" && options.env.GITLAB_HOST === "gitlab.com") return JSON.stringify({ username: "fox" });
    throw Object.assign(new Error("glab exited with code 1"), { detail: "some noise\nglab: 401 Unauthorized (HTTP 401)\n" });
  };
  return { calls, deps: { run, which: (bin) => BINS[bin] || null } };
}

test("status: versions, logins per host, and only hosts that are well-formed", async () => {
  const { calls, deps } = fakes();
  const answer = await status({ accounts: [
    { platform: "github", host: "github.com" }, { platform: "gitlab", host: "gitlab.com" }, { platform: "gitlab", host: "gitlab.example.com:8443" },
    { platform: "gitlab", host: "evil host; rm -rf" }, { platform: "github", host: "ghe.example.com" }, { platform: "bitbucket", host: "x.org" },
  ] }, deps);
  assert.equal(answer.type, "status");
  assert.deepEqual(answer.git, { path: "/usr/bin/git", version: "2.50.1" });
  assert.deepEqual(answer.clis.map((c) => c.id + " " + c.version), ["gh 2.106.0", "glab 1.134.0"]);
  const tools = Object.fromEntries(answer.tools.map((t) => [t.id, t]));
  assert.equal(tools.claude.available, true);
  assert.equal(tools.claude.version, "2.1.351");
  assert.equal(tools.codex.available, false);
  assert.match(tools.codex.note, /not offered yet/);
  assert.equal(tools.agy.path, null);
  assert.deepEqual(answer.accounts, [
    { platform: "github", host: "github.com", cli: "gh", user: "octo", error: null },
    { platform: "gitlab", host: "gitlab.com", cli: "glab", user: "fox", error: null },
    { platform: "gitlab", host: "gitlab.example.com:8443", cli: "glab", user: null, error: "glab: 401 Unauthorized (HTTP 401)" },
  ]);
  assert.deepEqual(calls.filter((c) => c.name === "glab" && c.args[0] === "api").map((c) => c.host), ["gitlab.com", "gitlab.example.com:8443"]);
  assert.ok(!calls.some((c) => c.args.some((a) => /token/i.test(a))));
});

test("status: a CLI that is not installed is said so, not run", async () => {
  const { calls, deps } = fakes();
  const answer = await status({ accounts: [{ platform: "github", host: "github.com" }] }, { run: deps.run, which: (bin) => (bin === "gh" ? null : BINS[bin] || null) });
  assert.deepEqual(answer.accounts, [{ platform: "github", host: "github.com", cli: "gh", user: null, error: "gh is not installed" }]);
  assert.ok(!calls.some((c) => c.name === "gh"));
});
