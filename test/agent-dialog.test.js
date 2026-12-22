/* The Regenerate dialog: one CLI › model picker, the choice remembered per
   repository, and a finished job closes the dialog and reloads the Guide. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const { loadScripts } = require("./scripts.js");
const PR = { platform: "github", host: "github.com", project: "O/R", key: "o/r#3", owner: "O", repo: "R", number: "3" };
const CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, "../extension/config/agents.json"), "utf8"));
// What the helper found installed.
const DETECTED = [
  { id: "claude", available: true }, { id: "agy", available: true },
  { id: "muse", available: false, note: "not installed" },
  { id: "codex", available: false, note: "not verified" }, { id: "grok", available: false, note: "not verified yet" },
  { id: "opencode", available: false, note: "no sandbox" },
];
const ready = (deliver) => { deliver({ type: "config", config: CONFIG }); deliver({ type: "tools", tools: DETECTED, clis: { gh: true } }); };

function setup(stored = {}) {
  const dom = new JSDOM("<!doctype html><html data-color-mode=\"light\"><body></body></html>", { runScripts: "outside-only", url: "https://github.com/o/r/pull/3" });
  const w = dom.window;
  const sent = [];
  const listeners = [];
  const store = Object.assign({}, stored);
  const port = {
    postMessage: (m) => sent.push(JSON.parse(JSON.stringify(m))),
    onMessage: { addListener: (fn) => listeners.push(fn) },
    disconnect() {},
  };
  w.browser = {
    runtime: { connect: () => port, getURL: (p) => "moz-extension://x/" + p },
    storage: { local: {
      get: async (keys) => Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, store[k]])),
      set: async (items) => { Object.assign(store, JSON.parse(JSON.stringify(items))); },
    } },
  };
  loadScripts(w, ["main.js"]);
  const deliver = (m) => listeners.forEach((fn) => fn(m));
  const doneCalls = [];
  w.GuidedPRAgent.openDialog(w.document, PR, (s) => doneCalls.push(s));
  const q = (sel) => w.document.querySelector(sel);
  return { w, sent, deliver, doneCalls, store, q, tick: () => new Promise((r) => setTimeout(r, 0)) };
}

const labels = (menu) => Array.from(menu.querySelectorAll('[role^="menuitem"] .gpr-picker-label'), (n) => n.textContent);
const menus = (w) => Array.from(w.document.querySelectorAll(".gpr-picker-menu"));
const item = (menu, key) => Array.from(menu.querySelectorAll('[role^="menuitem"]')).find((n) => n.dataset.key === key);
const hover = (w, node) => node.dispatchEvent(new w.MouseEvent("mouseenter"));

test("cascading menus: CLI, then its models, then the effort", async () => {
  const { w, deliver, sent, q, tick } = setup();
  try {
    await tick();
    assert.ok(sent.some((m) => m.type === "config"), "asks for the agent config");
    deliver({ type: "state", state: null });
    ready(deliver);
    assert.ok(!sent.some((m) => m.type === "models"), "no model lists from the helper");
    assert.match(q(".gpr-picker-button").textContent, /Claude CLI›Haiku›Medium/);

    q(".gpr-picker-button").click();
    assert.equal(menus(w).length, 1);
    assert.deepEqual(labels(menus(w)[0]), ["Claude CLI", "Antigravity CLI (agy)", "Muse CLI", "Codex CLI", "Grok CLI", "OpenCode"]);
    assert.equal(item(menus(w)[0], "codex").getAttribute("aria-disabled"), "true");
    assert.match(item(menus(w)[0], "muse").textContent, /not installed/);
    // How each CLI is isolated, as chips; untested CLIs get a warning chip.
    const chips = (key) => Array.from(item(menus(w)[0], key).querySelectorAll(".gpr-chip"), (c) => c.textContent + (c.classList.contains("gpr-chip-warn") ? "!" : ""));
    assert.deepEqual(chips("claude"), ["sandboxed", "read-only"]);
    assert.deepEqual(chips("muse"), ["partly sandboxed", "read-only"]);
    assert.deepEqual(chips("codex"), ["sandboxed", "read-only", "untested!"]);
    assert.deepEqual(chips("opencode"), ["read-only", "untested!"]);
    assert.match(item(menus(w)[0], "muse").querySelector(".gpr-picker-chips").title, /\/tmp/);
    hover(w, item(menus(w)[0], "codex"));
    assert.equal(menus(w).length, 1, "an unavailable CLI opens nothing");

    hover(w, item(menus(w)[0], "claude"));
    assert.deepEqual(labels(menus(w)[1]), ["Haiku", "Sonnet", "Opus", "Fable"]);
    const icons = Array.from(menus(w)[1].querySelectorAll(".gpr-brand img"), (i) => i.getAttribute("src").split("/").pop());
    assert.deepEqual(icons, ["anthropic.svg", "anthropic.svg", "anthropic.svg", "anthropic.svg"]);
    hover(w, item(menus(w)[1], "opus"));
    assert.deepEqual(labels(menus(w)[2]), ["Low", "Medium (default)", "High", "Extra high", "Max"]);
    item(menus(w)[2], "high").click();
    assert.equal(menus(w).length, 0);
    assert.match(q(".gpr-picker-button").textContent, /Claude CLI›Opus›High/);

    // agy: the configured Gemini models, with Gemini's icon.
    q(".gpr-picker-button").click();
    hover(w, item(menus(w)[0], "agy"));
    assert.deepEqual(labels(menus(w)[1]), ["Neon", "Carbon", "Helium"]);
    assert.equal(menus(w)[1].querySelector(".gpr-brand img").getAttribute("src").split("/").pop(), "google-gemini.svg");
    hover(w, item(menus(w)[1], "carbon"));
    assert.deepEqual(labels(menus(w)[2]), ["Low", "Medium", "High (default)"]);
  } finally { w.close(); }
});

test("menu aim: heading diagonally for the open submenu does not switch it", async () => {
  const { w, deliver, q } = setup();
  w.GuidedPRAgent.Picker.AIM_REST = 120;
  deliver({ type: "state", state: null });
  ready(deliver);
  q(".gpr-picker-button").click();
  // CLI rows 32px high from y=100 at x 0–300; submenus to their right.
  const rect = (x, y, wd, h) => ({ left: x, top: y, right: x + wd, bottom: y + h, width: wd, height: h, x, y });
  Array.from(menus(w)[0].children).forEach((row, i) => { row.getBoundingClientRect = () => rect(0, 100 + 32 * i, 300, 32); });
  const move = (x, y) => w.document.dispatchEvent(new w.MouseEvent("mousemove", { clientX: x, clientY: y, bubbles: true }));
  const models = () => labels(menus(w)[1] || { querySelectorAll: () => [] });
  hover(w, item(menus(w)[0], "claude"));
  menus(w)[1].getBoundingClientRect = () => rect(302, 95, 200, 140);
  assert.deepEqual(models(), ["Haiku", "Sonnet", "Opus", "Fable"]);

  // From Claude (y≈110) down-right toward its submenu, crossing agy's row.
  move(200, 110); move(220, 125); move(240, 140);
  hover(w, item(menus(w)[0], "agy"));
  assert.deepEqual(models(), ["Haiku", "Sonnet", "Opus", "Fable"], "still Claude's models while aiming");
  // Still crossing rows where the submenu overlaps the menu's edge.
  move(303, 112);
  assert.deepEqual(models(), ["Haiku", "Sonnet", "Opus", "Fable"], "over the submenu's edge counts as aiming");
  move(240, 140);
  // Resting on agy's row: it takes over.
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(models(), ["Neon", "Carbon", "Helium"]);

  // Leaving the triangle (moving back left) switches at once.
  menus(w)[1].getBoundingClientRect = () => rect(302, 60, 200, 200); // agy's models, reaching up past Claude
  move(240, 140); move(250, 135); move(260, 130);
  hover(w, item(menus(w)[0], "claude"));
  assert.deepEqual(models(), ["Neon", "Carbon", "Helium"], "aiming at agy's models");
  move(150, 115);
  assert.deepEqual(models(), ["Haiku", "Sonnet", "Opus", "Fable"]);
  assert.equal(w.document.activeElement.dataset.key, "claude");

  // Moving straight down, away from the submenu, switches at once.
  hover(w, item(menus(w)[0], "claude"));
  move(100, 110); move(100, 120); move(100, 140);
  hover(w, item(menus(w)[0], "agy"));
  assert.deepEqual(models(), ["Neon", "Carbon", "Helium"]);
  w.GuidedPRAgent.Picker.AIM_REST = 500;
});

test("keyboard: arrows move and open, Escape closes one level at a time", async () => {
  const { w, deliver, q, tick } = setup();
  try {
    await tick();
    ready(deliver);
    const key = (k) => w.document.activeElement.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    q(".gpr-picker-button").dispatchEvent(new w.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    assert.equal(w.document.activeElement.dataset.key, "claude");
    key("ArrowRight");
    assert.equal(w.document.activeElement.dataset.key, "haiku", "opens on the current model");
    key("ArrowDown");
    key("ArrowRight");
    assert.equal(w.document.activeElement.dataset.key, "medium");
    key("ArrowDown");
    key("Escape");
    assert.equal(menus(w).length, 2);
    assert.equal(w.document.activeElement.dataset.key, "sonnet");
    key("ArrowLeft");
    assert.equal(menus(w).length, 1);
    key("Escape");
    assert.equal(menus(w).length, 0);
    assert.ok(q(".gpr-overlay"), "the dialog stays open");
    q(".gpr-picker-button").click();
    key("ArrowRight");
    key("ArrowDown");
    key("Enter");
    key("ArrowDown");
    key("Enter");
    assert.match(q(".gpr-picker-button").textContent, /Claude CLI›Sonnet›High/);
  } finally { w.close(); }
});

test("the choice (with its effort) is saved per repository and comes back next time", async () => {
  const first = setup();
  try {
    await first.tick();
    ready(first.deliver);
    first.q(".gpr-picker-button").click();
    hover(first.w, item(menus(first.w)[0], "claude"));
    hover(first.w, item(menus(first.w)[1], "opus"));
    item(menus(first.w)[2], "low").click();
    first.q(".gpr-dialog-footer .gpr-button-primary").click();
    const start = first.sent.find((m) => m.type === "start");
    assert.deepEqual([start.tool, start.model, start.effort], ["claude", "opus", "low"]);
    await first.tick();
    assert.deepEqual(first.store["agentChoice:github.com/o/r"], { tool: "claude", model: "opus", effort: "low" });
    assert.deepEqual(first.store.agentChoice, { tool: "claude", model: "opus", effort: "low" });
  } finally { first.w.close(); }

  const again = setup({ "agentChoice:github.com/o/r": { tool: "agy", model: "helium", effort: "low" }, agentChoice: { tool: "claude", model: "opus", effort: "low" } });
  try {
    await again.tick();
    ready(again.deliver);
    assert.match(again.q(".gpr-picker-button").textContent, /Antigravity CLI \(agy\)›Helium›Low/);
  } finally { again.w.close(); }
});

test("a saved model that is no longer offered falls back to the CLI's default", async () => {
  const { deliver, q, tick } = setup({ agentChoice: { tool: "claude", model: "claude-opus-5-5", effort: "max" } });
  await tick();
  ready(deliver);
  assert.match(q(".gpr-picker-button").textContent, /Claude CLI›Haiku›Medium/);
});

test("when the Guide is posted, the dialog closes and the Guide reloads (once)", async () => {
  const { w, deliver, sent, doneCalls, q, tick } = setup();
  try {
    await tick();
    deliver({ type: "state", state: { status: "running", step: "agent", message: "Running Claude CLI…", startedAt: Date.now(), tool: "claude", model: "haiku" } });
    assert.equal(q(".gpr-picker-button").disabled, true);
    const done = { status: "done", finishedAt: 42, commentUrl: "https://github.com/O/R/pull/3#issuecomment-9", warnings: [], blocks: 4 };
    deliver({ type: "state", state: done });
    deliver({ type: "state", state: done });
    assert.equal(q(".gpr-overlay"), null);
    assert.equal(doneCalls.length, 1);
    assert.equal(doneCalls[0].commentUrl, done.commentUrl);
    assert.equal(sent.filter((m) => m.type === "forget").length, 1);
  } finally { w.close(); }
});

test("the dialog warns that the agent reads untrusted code", async () => {
  const { w, q } = setup();
  try {
    assert.match(q(".gpr-dialog-warning").textContent, /read-only, without shell access.*only regenerate Guides for repositories and pull requests you trust/);
    assert.ok(q(".gpr-dialog-warning .octicon-alert"));
  } finally { w.close(); }
});

test("the dialog says Generate for a PR without a Guide, Regenerate otherwise", () => {
  for (const [first, word] of [[true, "Generate Guide"], [false, "Regenerate Guide"]]) {
    const { w } = setup();
    w.document.querySelector(".gpr-overlay").remove(); // setup opened one already
    w.GuidedPRAgent.openDialog(w.document, PR, () => {}, first);
    const dialogs = w.document.querySelectorAll(".gpr-dialog");
    const dialog = dialogs[dialogs.length - 1];
    assert.equal(dialog.querySelector(".gpr-dialog-title").textContent, word);
    assert.equal(dialog.querySelector(".gpr-button-primary").textContent, word);
    assert.match(dialog.textContent, first ? /Generating the Guide/ : /Regenerating the Guide/);
  }
});

test("a running job shows its steps and the agent's action; a failed step is red", async () => {
  const { deliver, q, tick } = setup();
  await tick();
  ready(deliver);
  const now = Date.now();
  deliver({ type: "state", state: { status: "running", message: "Running Claude CLI…", startedAt: now - 5000, activity: "Reading core.js",
    steps: [{ id: "clone", startedAt: now - 5000, endedAt: now - 2000 }, { id: "agent", startedAt: now - 2000 }] } });
  const steps = Array.from(document().querySelectorAll(".gpr-step"), (li) => li.className.replace("gpr-step ", "") + " " + li.querySelector(".gpr-step-label").textContent);
  assert.deepEqual(steps, ["gpr-step-done Clone the repository", "gpr-step-running Write the Guide"]);
  assert.equal(q(".gpr-step-running .gpr-step-activity").textContent, "Reading core.js");
  assert.equal(q(".gpr-step-done .gpr-step-time").textContent, "3 s");

  deliver({ type: "state", state: { status: "error", message: "gh failed", startedAt: now - 5000,
    steps: [{ id: "clone", startedAt: now - 5000, endedAt: now - 2000 }, { id: "post", startedAt: now - 2000, endedAt: now, failed: true }] } });
  assert.match(q(".gpr-step-failed").textContent, /Post the comment/);
  function document() { return q("body").ownerDocument; }
});

test("a pick is remembered for the repository without generating", async () => {
  const { w, deliver, store, q, tick } = setup();
  try {
    await tick();
    deliver({ type: "state", state: null });
    ready(deliver);
    q(".gpr-picker-button").click();
    hover(w, item(menus(w)[0], "agy"));
    hover(w, item(menus(w)[1], "helium"));
    item(menus(w)[2], "medium").click();
    q(".gpr-dialog-close").click();
    assert.deepEqual(store["agentChoice:github.com/o/r"], { tool: "agy", model: "helium", effort: "medium" });
  } finally { w.close(); }
});

test("a stopped run is no error: the dialog is ready to start again", async () => {
  const { w, deliver, q, tick } = setup();
  try {
    await tick();
    ready(deliver);
    deliver({ type: "state", state: { status: "error", cancelled: true, message: "Cancelled.", finishedAt: 1, steps: [{ id: "start", startedAt: 0, endedAt: 1 }] } });
    assert.equal(q(".gpr-status-error"), null);
    assert.match(q(".gpr-dialog-status").textContent, /Stopped/);
    const [secondary, primary] = q(".gpr-dialog-footer").querySelectorAll("button");
    assert.equal(primary.textContent, "Regenerate Guide");
    assert.equal(secondary.textContent, "Close");
  } finally { w.close(); }
});

/* Ports that Chrome can drop: each connect() makes a new one. */
function droppablePorts(w) {
  const ports = [];
  w.browser = {
    runtime: {
      connect: () => {
        const port = { sent: [], listeners: [], drops: [], dropped: false };
        port.postMessage = (m) => { if (port.dropped) throw new Error("Attempting to use a disconnected port object"); port.sent.push(JSON.parse(JSON.stringify(m))); };
        port.onMessage = { addListener: (fn) => port.listeners.push(fn) };
        port.onDisconnect = { addListener: (fn) => port.drops.push(fn) };
        port.disconnect = () => { port.dropped = true; };
        port.drop = () => { port.dropped = true; port.drops.forEach((fn) => fn(port)); };
        port.deliver = (m) => port.listeners.forEach((fn) => fn(m));
        ports.push(port);
        return port;
      },
      getURL: (p) => "chrome-extension://x/" + p,
    },
    storage: { local: { get: async () => ({}), set: async () => {} } },
  };
  return ports;
}

test("the toolbar button attaches again after the background dropped its port", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { runScripts: "outside-only", url: "https://github.com/o/r/pull/3" });
  const w = dom.window;
  try {
    const ports = droppablePorts(w);
    loadScripts(w, ["main.js"]);
    const button = w.GuidedPRAgent.buildButton(w.document, PR, () => {}, false);
    w.document.body.appendChild(button);
    assert.deepEqual(ports[0].sent, [{ type: "attach", prKey: PR.key }]);
    ports[0].drop();

    w.GuidedPRAgent.openDialog(w.document, PR, () => {});
    const dialogPort = ports[1];
    dialogPort.deliver({ type: "config", config: CONFIG });
    dialogPort.deliver({ type: "tools", tools: DETECTED, clis: { gh: true } });
    w.document.querySelector(".gpr-dialog-footer .gpr-button-primary").click();
    assert.ok(dialogPort.sent.some((m) => m.type === "start"));
    const again = ports[2];
    assert.ok(again, "the button connected again");
    assert.deepEqual(again.sent, [{ type: "attach", prKey: PR.key }]);
    again.deliver({ type: "state", state: { status: "running", startedAt: Date.now(), steps: [] } });
    assert.match(button.textContent, /Regenerating Guide/);
  } finally { w.close(); }
});

test("a dialog left open past the background's idle stop still starts the job", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { runScripts: "outside-only", url: "https://github.com/o/r/pull/3" });
  const w = dom.window;
  try {
    const ports = droppablePorts(w);
    loadScripts(w, ["main.js"]);
    w.GuidedPRAgent.openDialog(w.document, PR, () => {});
    ports[0].deliver({ type: "config", config: CONFIG });
    ports[0].deliver({ type: "tools", tools: DETECTED, clis: { gh: true } });
    ports[0].drop();
    w.document.querySelector(".gpr-dialog-footer .gpr-button-primary").click();
    assert.ok(ports[1] && ports[1].sent.some((m) => m.type === "start"), "start went out on a new port");
  } finally { w.close(); }
});
