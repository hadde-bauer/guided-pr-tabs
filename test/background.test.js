/* The background script's agent relay: the dialog's choice (by the
   config's nicknames) goes to the helper as the CLI's model id. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CONFIG_TEXT = fs.readFileSync(path.join(__dirname, "../extension/config/agents.json"), "utf8");

function load(stored = {}, senderUrl = "https://github.com/o/r/pull/1") {
  const natives = [];
  let onConnect = null;
  const api = {
    runtime: {
      onMessage: { addListener() {} },
      onConnect: { addListener: (fn) => { onConnect = fn; } },
      getURL: (p) => "moz-extension://x/" + p,
      getManifest: () => ({ host_permissions: ["https://github.com/*"] }),
      connectNative: () => {
        const native = { sent: [], listeners: [], onMessage: { addListener: (fn) => native.listeners.push(fn) }, onDisconnect: { addListener() {} }, postMessage: (m) => native.sent.push(JSON.parse(JSON.stringify(m))), disconnect() {} };
        native.reply = (m) => native.listeners.forEach((fn) => fn(m));
        natives.push(native);
        return native;
      },
    },
    storage: { local: { get: async (key) => (key in stored ? { [key]: stored[key] } : {}) }, onChanged: { addListener() {} } },
  };
  const context = vm.createContext({
    browser: api, chrome: undefined, Promise, JSON, Object, Array, Date, String, Number, setTimeout, URL,
    fetch: async (url) => { assert.equal(url, "moz-extension://x/config/agents.json"); return { json: async () => JSON.parse(CONFIG_TEXT) }; },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src/background.js"), "utf8"), context);
  const received = [];
  const listeners = [];
  const port = { name: "gpr-agent", sender: { url: senderUrl }, postMessage: (m) => received.push(JSON.parse(JSON.stringify(m))), onMessage: { addListener: (fn) => listeners.push(fn) }, onDisconnect: { addListener() {} } };
  onConnect(port);
  return { natives, received, send: (m) => listeners.forEach((fn) => fn(m)) };
}
const settle = () => new Promise((r) => setTimeout(r, 10));

test("the dialog gets the agent config from the extension's file", async () => {
  const { received, send } = load();
  send({ type: "config" });
  await settle();
  assert.equal(received[0].type, "config");
  assert.deepEqual(received[0].config.tools.map((t) => t.id), ["claude", "agy", "muse", "codex", "grok", "opencode"]);
});

test("a user's own config replaces the file", async () => {
  const own = { tools: [{ id: "claude", label: "Mine", models: [{ id: "x", label: "X", target: "claude-x", efforts: ["low"], effort: "low" }] }] };
  const { received, send } = load({ agentsConfig: own });
  send({ type: "config" });
  await settle();
  assert.equal(received[0].config.tools[0].label, "Mine");
});

test("starting a job: nickname to model id, and nothing outside the config", async () => {
  const { natives, received, send } = load();
  send({ type: "start", prKey: "o/r#1", host: "github.com", repo: "o/r", number: 1, tool: "agy", model: "helium", effort: "low" });
  await settle();
  assert.deepEqual(natives[0].sent[0], { type: "regenerate", host: "github.com", repo: "o/r", number: 1, tool: "agy", model: "gemini-helium", effort: "low", label: "Helium" });
  send({ type: "start", prKey: "o/r#2", host: "github.com", repo: "o/r", number: 2, tool: "claude", model: "--dangerous", effort: "low" });
  await settle();
  assert.equal(natives.length, 1, "no helper started for an unknown model");
  assert.ok(received.some((m) => m.type === "state" && m.state && m.state.status === "error"));
});

test("a job's steps: each ends when the next starts, the agent's action shows, a failure marks its step", async () => {
  const { natives, received, send } = load();
  send({ type: "start", prKey: "o/r#1", host: "github.com", repo: "o/r", number: 1, tool: "claude", model: "sonnet", effort: "medium" });
  await settle();
  const native = natives[0];
  const last = () => received.filter((m) => m.type === "state").pop().state;
  native.reply({ type: "progress", step: "clone", message: "Cloning…" });
  native.reply({ type: "progress", step: "agent", message: "Running…" });
  native.reply({ type: "progress", step: "agent", message: "Running…", activity: "Reading core.js" });
  let state = last();
  assert.deepEqual(state.steps.map((s) => [s.id, !!s.endedAt]), [["start", true], ["clone", true], ["agent", false]]);
  assert.equal(state.activity, "Reading core.js");
  native.reply({ type: "progress", step: "validate", message: "Checking…" });
  assert.equal(last().activity, null, "a new step starts without the old action");
  native.reply({ type: "error", message: "gh failed" });
  state = last();
  assert.equal(state.status, "error");
  assert.deepEqual(state.steps.map((s) => [s.id, !!s.failed]), [["start", false], ["clone", false], ["agent", false], ["validate", true]]);
});

test("a stopped job ends as cancelled, its step not failed", async () => {
  const { natives, received, send } = load();
  send({ type: "start", prKey: "o/r#1", host: "github.com", repo: "o/r", number: 1, tool: "claude", model: "sonnet", effort: "medium" });
  await settle();
  natives[0].reply({ type: "progress", step: "agent", message: "Running…" });
  natives[0].reply({ type: "error", message: "Cancelled.", cancelled: true });
  const state = received.filter((m) => m.type === "state").pop().state;
  assert.equal(state.cancelled, true);
  assert.ok(state.steps.every((s) => !s.failed));
});

test("requests may name only the sending tab's own host", async () => {
  const tab = "http://127.0.0.1:8929/root/app/-/merge_requests/3";
  const { natives, received, send } = load({}, tab);
  send({ type: "review-comments", requestId: "c1", platform: "gitlab", host: "evil.example", repo: "root/app", number: 3 });
  send({ type: "start", prKey: "k", platform: "gitlab", host: "evil.example", repo: "root/app", number: 3, tool: "claude", model: "sonnet", effort: "low" });
  // No host: not github.com either.
  send({ type: "review-comments", requestId: "c3", platform: "github", repo: "o/r", number: 3 });
  await settle();
  assert.equal(natives.length, 0);
  assert.deepEqual(received.map((m) => [m.type, m.requestId || (m.state && m.state.status)]), [["error", "c1"], ["state", "error"], ["error", "c3"]]);
  send({ type: "review-comments", requestId: "c2", platform: "gitlab", host: "127.0.0.1:8929", repo: "root/app", number: 3 });
  await settle();
  assert.equal(natives.length, 1);
  assert.deepEqual([natives[0].sent[0].host, natives[0].sent[0].repo], ["127.0.0.1:8929", "root/app"]);
});
