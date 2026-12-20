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
  return { registered, listeners, origins };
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
