/* The settings page: its JSON checked, hosts as typed -> the permission
   to ask for. The background script registers the content scripts for
   every granted host. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { hostPattern, parseSettings } = require("../extension/options/options.js");

const EXTENSION = path.join(__dirname, "../extension");
const DEFAULTS = JSON.parse(fs.readFileSync(path.join(EXTENSION, "config/agents.json"), "utf8"));
const MANIFEST = JSON.parse(fs.readFileSync(path.join(EXTENSION, "manifest.json"), "utf8"));

test("an instance's address becomes a pattern for the whole host", () => {
  assert.equal(hostPattern("gitlab.example.com"), "*://gitlab.example.com/*");
  assert.equal(hostPattern("  https://gitlab.example.com/group/project  "), "*://gitlab.example.com/*");
  assert.equal(hostPattern("http://127.0.0.1:8929"), "*://127.0.0.1/*");
  assert.equal(hostPattern("HTTP://Git.Example.COM"), "*://git.example.com/*");
});

test("addresses that cannot be added say why", () => {
  assert.throws(() => hostPattern(""), /must be the instance's address/);
  assert.throws(() => hostPattern("ftp://example.com"), /Only http and https/);
  assert.throws(() => hostPattern("https://*.example.com"), /without wildcards/);
  assert.throws(() => hostPattern("https://exa mple.com"), /not a web address/);
  assert.throws(() => hostPattern("gitlab.com"), /works without an entry/);
  assert.throws(() => hostPattern("https://github.com/o/r"), /works without an entry/);
});

test("settings: hosts with their patterns, and the agent config", () => {
  const hosts = [{ url: "https://gitlab.example.com", platform: "gitlab" }, { url: "http://127.0.0.1:8929", platform: "gitlab" }];
  assert.deepEqual(parseSettings(JSON.stringify({ hosts })), { hosts, patterns: ["*://gitlab.example.com/*", "*://127.0.0.1/*"], agents: undefined });
  assert.deepEqual(parseSettings("{}"), { hosts: [], patterns: [], agents: undefined });
  assert.deepEqual(parseSettings(JSON.stringify({ agents: DEFAULTS })).agents, DEFAULTS);
});

test("broken settings name what is wrong", () => {
  const wrong = (settings, why) => assert.throws(() => parseSettings(typeof settings === "string" ? settings : JSON.stringify(settings)), why);
  wrong("{ nope", /Not valid JSON/);
  wrong([], /must be a JSON object/);
  wrong({ host: [] }, /Unknown setting: host\./);
  wrong({ hosts: "gitlab.example.com" }, /"hosts" must be a list/);
  wrong({ hosts: [{ url: "https://gitlab.example.com" }] }, /hosts\[0\]: "platform" must be "gitlab"/);
  wrong({ hosts: [{ url: "gitlab.com", platform: "gitlab" }] }, /hosts\[0\]: gitlab\.com works without an entry/);
  wrong({ agents: { models: [] } }, /"agents" must be an object with a "tools" list/);
});

/* background.js with permissions and scripting: what it registers. */
function loadBackground(origins) {
  // Firefox gives the content scripts' files as full URLs.
  const full = (files) => files.map((f) => "moz-extension://uuid/" + f);
  const manifest = Object.assign({}, MANIFEST, { content_scripts: [Object.assign({}, MANIFEST.content_scripts[0],
    { js: full(MANIFEST.content_scripts[0].js), css: full(MANIFEST.content_scripts[0].css) })] });
  const registered = [];
  const listeners = {};
  const on = (name) => ({ addListener: (fn) => { listeners[name] = fn; } });
  const api = {
    runtime: { onMessage: on("message"), onConnect: on("connect"), onStartup: on("startup"), onInstalled: on("installed"), getManifest: () => manifest, getURL: (p) => p },
    permissions: { getAll: async () => ({ origins: origins.slice() }), onAdded: on("added"), onRemoved: on("removed") },
    scripting: {
      getRegisteredContentScripts: async ({ ids }) => registered.filter((s) => ids.includes(s.id)),
      registerContentScripts: async (list) => { registered.push(...list); },
      unregisterContentScripts: async ({ ids }) => { for (const id of ids) registered.splice(registered.findIndex((s) => s.id === id), 1); },
    },
  };
  const context = vm.createContext({ browser: api, chrome: undefined, Promise, JSON, Object, Array, Date, String, Number, setTimeout, URL, console });
  vm.runInContext(fs.readFileSync(path.join(EXTENSION, "src/background.js"), "utf8"), context);
  return { registered, listeners, origins, api };
}
const settle = () => new Promise((r) => setTimeout(r, 10));

test("granted hosts beyond the manifest's get the manifest's content scripts", async () => {
  const bg = loadBackground(MANIFEST.host_permissions.concat(["*://gitlab.example.com/*"]));
  await settle();
  assert.equal(bg.registered.length, 1);
  const entry = bg.registered[0];
  assert.deepEqual(entry.matches, ["*://gitlab.example.com/*"]);
  assert.deepEqual(entry.js, MANIFEST.content_scripts[0].js);
  assert.deepEqual(entry.css, MANIFEST.content_scripts[0].css);
  assert.equal(entry.runAt, "document_idle");

  bg.origins.push("*://127.0.0.1/*");
  bg.listeners.added();
  await settle();
  assert.deepEqual(bg.registered.map((s) => s.matches), [["*://gitlab.example.com/*", "*://127.0.0.1/*"]]);

  bg.origins.splice(0, bg.origins.length, ...MANIFEST.host_permissions);
  bg.listeners.removed();
  await settle();
  assert.deepEqual(bg.registered, []);
});

test("without added hosts nothing is registered; access to all websites is no host", async () => {
  const bg = loadBackground(MANIFEST.host_permissions.concat(["*://*/*", "<all_urls>"]));
  await settle();
  assert.deepEqual(bg.registered, []);
});

const Options = require("../extension/options/options.js");

test("planting a host keeps its origin and asks for its whole host; the same origin twice is refused", () => {
  const planted = Options.planHostAdd([], "  http://127.0.0.1:8929/root/project/ ", "gitlab");
  assert.deepEqual(planted, { hosts: [{ url: "http://127.0.0.1:8929", platform: "gitlab" }], pattern: "*://127.0.0.1/*" });
  assert.deepEqual(Options.planHostAdd(planted.hosts, "gitlab.example.com", "gitlab").hosts[1], { url: "https://gitlab.example.com", platform: "gitlab" });
  assert.throws(() => Options.planHostAdd(planted.hosts, "http://127.0.0.1:8929", "gitlab"), /already in the garden/);
  assert.throws(() => Options.planHostAdd([], "gitlab.com", "gitlab"), /works without an entry/);
  assert.throws(() => Options.planHostAdd([], "ghe.example.com", "github"), /Only GitLab/);
});

test("uprooting a host drops its permission only when no other host needs it", () => {
  const hosts = [{ url: "http://127.0.0.1:8929", platform: "gitlab" }, { url: "http://127.0.0.1:9000", platform: "gitlab" }, { url: "https://gitlab.example.com", platform: "gitlab" }];
  assert.deepEqual(Options.planHostRemove(hosts, "http://127.0.0.1:8929"), { hosts: hosts.slice(1), drop: [] });
  assert.deepEqual(Options.planHostRemove(hosts, "https://gitlab.example.com"), { hosts: hosts.slice(0, 2), drop: ["*://gitlab.example.com/*"] });
});

test("agent edits: default model, efforts in menu order, a default effort that stays switched on", () => {
  const order = Object.keys(DEFAULTS.efforts);
  let config = Options.edits.defaultModel(DEFAULTS, "claude", "opus");
  assert.equal(config.tools[0].model, "opus");
  assert.equal(DEFAULTS.tools[0].model, "haiku");
  config = Options.edits.toggleEffort(config, "claude", "haiku", "medium", order);
  const haiku = () => config.tools[0].models.find((m) => m.id === "haiku");
  assert.deepEqual(haiku().efforts, ["low", "high", "xhigh", "max"]);
  assert.ok(haiku().efforts.includes(haiku().effort));
  config = Options.edits.toggleEffort(config, "claude", "haiku", "medium", order);
  assert.deepEqual(haiku().efforts, ["low", "medium", "high", "xhigh", "max"]);
  config = Options.edits.defaultEffort(config, "claude", "haiku", "max");
  assert.equal(haiku().effort, "max");
  for (const e of ["low", "medium", "high", "xhigh"]) config = Options.edits.toggleEffort(config, "claude", "haiku", e, order);
  assert.throws(() => Options.edits.toggleEffort(config, "claude", "haiku", "max", order), /at least one effort/);
  assert.throws(() => Options.edits.defaultEffort(config, "claude", "haiku", "low"), /Switch the effort on first/);
});

test("agent edits: model ids as the helper accepts them; added models get a free id; removing the default picks another", () => {
  assert.throws(() => Options.edits.target(DEFAULTS, "claude", "haiku", "claude haiku"), /no spaces/);
  assert.equal(Options.edits.target(DEFAULTS, "claude", "haiku", "claude-haiku-5-5").tools[0].models[0].target, "claude-haiku-5-5");
  assert.throws(() => Options.edits.rename(DEFAULTS, "claude", "haiku", "  "), /needs a name/);
  let config = Options.edits.addModel(DEFAULTS, "claude");
  config = Options.edits.addModel(config, "claude");
  const added = config.tools[0].models.slice(-2);
  assert.deepEqual(added.map((m) => m.id), ["new-model", "new-model-2"]);
  assert.deepEqual(added[0].efforts, DEFAULTS.tools[0].models[0].efforts);
  config = Options.edits.removeModel(config, "claude", "haiku");
  assert.equal(config.tools[0].model, "sonnet");
  const empty = Options.edits.addModel(Object.assign({}, DEFAULTS, { tools: [{ id: "x", label: "X", models: [] }] }), "x", ["low", "high"]);
  assert.equal(empty.tools[0].model, "new-model");
  assert.ok(Options.sameConfig(Options.edits.removeModel(Options.edits.addModel(DEFAULTS, "agy"), "agy", "new-model"), DEFAULTS));
});

/* What the lamps say, from a page state. */
function pageState(fields) {
  return Object.assign({ hosts: [], granted: [], registered: [], ownAgents: null, builtInAgents: DEFAULTS, helper: null, sessions: {},
    busy: { helper: false, sessions: false, hosts: {} } }, fields);
}
const tile = (state, key) => Options.vibeTiles(state).find((t) => t.key === key);
const READY = {
  installed: true, outdated: false, helper: { path: "/x/native/guided-pr-agent.js", node: "v26.0.0", version: "0.2.0" }, git: { path: "/usr/bin/git", version: "2.50.0" },
  clis: [{ id: "gh", platform: "github", path: "/usr/bin/gh", version: "2.1.0" }, { id: "glab", platform: "gitlab", path: "/usr/bin/glab", version: "1.9.0" }],
  tools: [{ id: "claude", label: "Claude CLI", available: true, path: "/bin/claude", version: "2.1.0" }, { id: "codex", label: "Codex CLI", available: false, path: "/bin/codex" }],
  accounts: [{ platform: "github", host: "github.com", user: "octo" }, { platform: "gitlab", host: "gitlab.com", user: "fox" },
    { platform: "gitlab", host: "gitlab.example.com:8443", user: null, error: "glab: 401 Unauthorized (HTTP 401)" }],
};

test("without the helper its lamp is red with the install command, and the lamps that need it sleep", () => {
  const state = pageState({ helper: { installed: false, code: "missing", error: "Specified native messaging host not found." } });
  assert.equal(tile(state, "helper").state, "bad");
  assert.equal(tile(state, "helper").fix, "native/install.sh");
  for (const key of ["git", "gh", "glab", "agents"]) assert.equal(tile(state, key).state, "off");
  const outdated = pageState({ helper: Object.assign({}, READY, { outdated: true, accounts: null }) });
  assert.equal(tile(outdated, "helper").state, "warn");
  assert.equal(tile(outdated, "gh").state, "ok");
});

test("CLI lamps say who is signed in, and the login command for a host that is not", () => {
  const hosts = [{ url: "https://gitlab.example.com:8443", platform: "gitlab" }];
  const state = pageState({ helper: READY, hosts });
  assert.equal(tile(state, "gh").headline, "Signed in as @octo");
  assert.equal(tile(state, "glab").state, "warn");
  assert.equal(tile(state, "glab").fix, "glab auth login --hostname gitlab.example.com");
  assert.equal(tile(state, "agents").headline, "1 agent ready to write Guides");
  const lamps = Options.hostLamps(state, hosts[0]);
  assert.deepEqual(lamps.map((l) => l.key + "=" + l.state), ["reach=busy", "access=bad", "tabs=off", "cli=warn", "session=busy"]);
  assert.equal(lamps.find((l) => l.key === "access").action, "grant");
  assert.equal(lamps.find((l) => l.key === "cli").text, "not signed in");
});

test("a host blooms when everything but the browser session is green", () => {
  const hosts = [{ url: "https://gitlab.example.com", platform: "gitlab" }];
  const helper = Object.assign({}, READY, { accounts: READY.accounts.slice(0, 2).concat([{ platform: "gitlab", host: "gitlab.example.com", user: "fox" }]) });
  const sessions = { "gitlab.example.com": { reachable: true, gitlab: true, user: null } };
  const state = pageState({ helper, hosts, sessions, granted: ["*://gitlab.example.com/*"], registered: ["*://gitlab.example.com/*"] });
  assert.equal(Options.hostLamps(state, hosts[0]).find((l) => l.key === "session").state, "warn");
  assert.equal(tile(state, "hosts").state, "ok");
  sessions["gitlab.example.com"] = { reachable: false, error: "Failed to fetch" };
  assert.equal(tile(state, "hosts").state, "bad");
});

test("the mood: curious while checking, worried with a red lamp, happy when all glow; sleeping lamps don't count", () => {
  assert.equal(Options.moodOf([{ state: "ok" }, { state: "busy" }]).mood, "curious");
  assert.equal(Options.moodOf([{ state: "ok" }, { state: "bad" }, { state: "warn" }]).mood, "worried");
  assert.equal(Options.moodOf([{ state: "ok" }, { state: "warn" }]).mood, "hopeful");
  assert.deepEqual(Options.moodOf([{ state: "ok" }, { state: "off" }]), { ok: 1, total: 1, mood: "happy" });
});

test("pages ask the background script to open the settings", async () => {
  const bg = loadBackground(MANIFEST.host_permissions);
  let opened = 0;
  bg.api.runtime.openOptionsPage = () => { opened++; };
  assert.equal(bg.listeners.message({ type: "gpr-open-settings" }, { url: "https://github.com/o/r/pull/1" }, () => {}), false);
  assert.equal(opened, 1);
});
