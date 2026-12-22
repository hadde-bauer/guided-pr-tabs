#!/usr/bin/env node
/* Guided PR Tabs local agent: a native-messaging host the extension talks
   to (browser.runtime.connectNative("guided_pr_tabs_agent")). It
   regenerates a pull request's Guide with a local agent CLI and posts it
   as a PR comment with the platform's CLI (platforms/: gh for GitHub,
   glab for GitLab). The
   PR's title and code (all it gets, with the diff) are untrusted input to the agent, so it runs
   read-only (see TOOLS, stripAgentConfig).

   Messages in (one JSON object each, length-prefixed as the browser sends):
     { type: "detect" }
     { type: "status", accounts?: [{ platform: "github" | "gitlab", host }] }
     { type: "regenerate", platform?: "github", host: "github.com", repo: "owner/name", number: 12, tool: "claude", model: "haiku", effort: "medium", label? }
     { type: "review-comments" | "comment" | "reply", platform?, host, repo, number, … }
   host is the page's host (GitLab: e.g. "gitlab.com", with repo
   "group/sub/app"; GitHub: github.com only).
     { type: "cancel" }
   Messages out:
     { type: "tools", tools: [{ id, label, available, note }], clis: { gh: bool } }
     { type: "status", helper, git, clis, tools, accounts } (see status)
     { type: "progress", step, message }
     { type: "done", commentUrl, warnings, blocks }
     { type: "error", message, detail?, workdir? }

   Install once with native/install.sh; `guided-pr-agent.js --check` lists
   the CLIs it can see. Commands run with argument arrays,
   never through a shell; repo, number and tool are validated first. */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const PROMPT_TEMPLATE = path.join(__dirname, "guide-prompt.md");
// The pr-review-guide skill owns the Guide format and the code that
// numbers the diff and finishes the links: one place for both.
const SKILL_DIR = path.join(__dirname, "..", ".agents", "skills", "pr-review-guide");
const SKILL_MD = path.join(SKILL_DIR, "SKILL.md");
const { annotateDiff, diffFiles, extractGuide } = require(path.join(SKILL_DIR, "scripts", "guide.js"));
// Where pull requests live, by the messages' "platform".
const PLATFORMS = { github: require("./platforms/github.js"), gitlab: require("./platforms/gitlab.js") };
const AGENT_TIMEOUT_MS = 20 * 60 * 1000;
const INLINE_DIFF_LIMIT = 120 * 1024;
const SHORT_PROMPT = "Read .guided-pr/PROMPT.md and follow its instructions exactly. " +
  "Answer with the Guide comment only.";

/* Agent CLIs. The extension's config (extension/config/agents.json) says
   which models and efforts each offers; here each CLI runs one of them
   isolated as far as the CLI allows (see README): the PR's text and code
   are untrusted input to the agent. A model id and effort only have to be
   well-formed (MODEL_RE, EFFORTS): users can change the config. */
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,99}$/;
const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

const TOOLS = [
  { id: "claude", label: "Claude CLI", bin: "claude",
    // --restricted: the file tools only reach the working directory (also
    // through links), no Bash or web tools, no settings files. --tools:
    // only Read, Grep and Glob exist; anything else is refused (dontAsk).
    // No MCP servers, no project settings, no CLAUDE.md, skills or plugins
    // (--safe-mode).
    args: (c) => ["-p", SHORT_PROMPT, "--model", c.model, "--effort", c.effort, "--restricted", "--safe-mode",
      "--setting-sources", "user", "--strict-mcp-config", "--tools", "Read,Grep,Glob",
      "--allowedTools", "Read,Grep,Glob", "--permission-mode", "dontAsk", "--output-format", "stream-json", "--verbose"],
    // One JSON event per line: what the agent does now, and its answer.
    activity: (line, ctx) => claudeActivity(line, ctx),
    answer: (output) => claudeAnswer(output),
    failure: (output) => claudeFailure(output) },
  { id: "agy", label: "Antigravity CLI (agy)", bin: "agy",
    args: (c, ctx) => ["--model", c.model, "--effort", c.effort, "--mode", "accept-edits", "--sandbox",
      "--settings", agySettings(ctx.checkout), "--disable-slash-commands", "--print", SHORT_PROMPT] },
  { id: "muse", label: "Muse CLI", bin: "muse",
    // No shell, writes or web tools; the read-only permission profile
    // (reads stay out of the home folder); the workspace stays untrusted
    // (its AGENTS.md, skills, rules and MCP servers are not loaded).
    args: (c, ctx) => ["exec", "--model", c.model, "--reasoning-effort", c.effort, "--permission-profile", ":read-only",
      "--disable-shell", "--disable-write", "--disable-web-tools", "--no-foreign-personal-context", "--no-session-log",
      "--workspace", ctx.checkout, SHORT_PROMPT] },
  // Not offered until their isolation is verified (see README).
  { id: "codex", label: "Codex CLI", bin: "codex", unsupported: "not verified: reads are not limited to the checkout" },
  { id: "grok", label: "Grok CLI", bin: "grok", unsupported: "not verified yet" },
  { id: "opencode", label: "OpenCode", bin: "opencode", unsupported: "no sandbox" },
];

/* agy's own isolation, per run (--settings): its plan mode is only a
   prompt, so deny rules do the work. No commands, writes, web or MCP
   tools. Reads: deny beats allow, so they cannot be allowed for the
   checkout alone; instead every folder beside the path to it is denied,
   from / down (other top-level folders, the rest of the temp folder, …).
   Its --sandbox covers commands only. */
function readDenyOutside(dir) {
  const deny = [];
  let current = path.parse(path.resolve(dir)).root;
  for (const part of path.relative(current, path.resolve(dir)).split(path.sep).filter(Boolean)) {
    let entries = [];
    try { entries = fs.readdirSync(current); } catch (e) {}
    for (const name of entries) if (name !== part) deny.push(path.join(current, name));
    current = path.join(current, part);
  }
  return deny;
}
function agySettings(checkout) {
  return JSON.stringify({
    allowNonWorkspaceAccess: false,
    permissions: { deny: ["command(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"]
      .concat(readDenyOutside(checkout).map((p) => "read_file(" + p + ")")) },
  });
}

/* Agent CLIs read project configuration from their working directory, and
   some of it starts commands (MCP servers, hooks, plugins). The checkout is
   the PR author's code, so before any agent runs, every dot-entry goes
   (tool and editor configuration, whatever the tool; git's own files
   stay), and so do the instruction files that would steer the agent (it
   follows only our prompt). Anywhere in the tree. Symbolic links that
   lead out of the checkout go too: the agent reads through them. */
const KEEP_DOT = new Set([".git", ".gitignore", ".gitattributes", ".gitmodules"]);
const INSTRUCTIONS = /^((claude|agents|gemini|grok|muse|codex)(\.local)?\.md|copilot-instructions\.md|opencode\.jsonc?|mcp\.json)$/i;

function leavesTree(root, link) {
  const inside = (p) => p === root || p.startsWith(root + path.sep);
  try { return !inside(fs.realpathSync(link)); } catch (e) {
    // Dangling: judge by where it points.
    try { return !inside(path.resolve(path.dirname(link), fs.readlinkSync(link))); } catch (e2) { return true; }
  }
}

function stripAgentConfig(dir) {
  const removed = [];
  const root = fs.realpathSync(dir);
  (function walk(current, depth) {
    if (depth > 12) return;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const full = path.join(current, entry.name);
      if ((entry.name.startsWith(".") && !KEEP_DOT.has(entry.name)) || INSTRUCTIONS.test(entry.name) ||
          (entry.isSymbolicLink() && leavesTree(root, full))) {
        fs.rmSync(full, { recursive: true, force: true });
        removed.push(path.relative(dir, full));
      } else if (entry.isDirectory() && !entry.isSymbolicLink()) {
        walk(full, depth + 1);
      }
    }
  })(dir, 0);
  return removed;
}

/* ---------- native messaging ---------- */

function send(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([header, body]));
}

function serve() {
  let pending = Buffer.alloc(0);
  process.stdin.on("data", (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const size = pending.readUInt32LE(0);
      if (pending.length < 4 + size) break;
      const raw = pending.subarray(4, 4 + size).toString("utf8");
      pending = pending.subarray(4 + size);
      let message;
      try { message = JSON.parse(raw); } catch (e) { send({ type: "error", message: "Bad message" }); continue; }
      handle(message);
    }
  });
  // The browser closes stdin when the extension disconnects: stop any job.
  process.stdin.on("end", () => { cancelJob(); setTimeout(() => process.exit(0), 500); });
}

/* ---------- helpers ---------- */

function which(bin) {
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, bin);
    try { fs.accessSync(candidate, fs.constants.X_OK); return candidate; } catch (e) {}
  }
  return null;
}

let job = null; // { children: Set, cancelled, workdir }

function run(bin, args, options) {
  options = options || {};
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: options.cwd, env: Object.assign({}, options.env || process.env, { GIT_TERMINAL_PROMPT: "0" }), stdio: [options.input != null ? "pipe" : "ignore", "pipe", "pipe"], detached: true,
    });
    if (options.input != null) {
      // A child that exits before reading all of it (EPIPE) fails through
      // its exit code below, not as an uncaught error of the helper.
      child.stdin.on("error", () => {});
      child.stdin.end(options.input);
    }
    if (job) job.children.add(child);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; if (options.onOutput) options.onOutput(String(d), "stdout"); });
    child.stderr.on("data", (d) => { err += d; if (options.onOutput) options.onOutput(String(d), "stderr"); });
    const timer = options.timeout ? setTimeout(() => {
      try { process.kill(-child.pid, "SIGTERM"); } catch (e) {}
    }, options.timeout) : null;
    child.on("error", (e) => { if (timer) clearTimeout(timer); reject(e); });
    child.on("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      if (job) job.children.delete(child);
      if (job && job.cancelled) return reject(new Error("Cancelled"));
      if (code === 0) return resolve(out);
      const error = new Error(path.basename(bin) + " exited with " + (signal || "code " + code));
      error.detail = (err || out).slice(-4000);
      error.stdout = out.slice(-16000);
      reject(error);
    });
  });
}

function cancelJob() {
  if (!job) return;
  job.cancelled = true;
  for (const child of job.children) {
    try { process.kill(-child.pid, "SIGTERM"); } catch (e) {}
  }
}

/* The PR diff with every line numbered: R<n> new file, L<n> old file. */
function fill(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (all, key) => (values[key] != null ? String(values[key]) : all));
}

/* A "## <title>" section of a Markdown file, without its heading; "##"
   lines inside code fences do not end it. */
function markdownSection(text, title) {
  const lines = text.split("\n");
  const start = lines.indexOf("## " + title);
  if (start === -1) throw new Error("No \"## " + title + "\" section");
  let fence = null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const mark = /^(```|~~~)/.exec(lines[i]);
    if (mark && (!fence || mark[1] === fence)) fence = fence ? null : mark[1];
    else if (!fence && /^## /.test(lines[i])) { end = i; break; }
  }
  return lines.slice(start + 1, end).join("\n").trim();
}

/* The agent's prompt: the run's details, then the Format section of the
   pr-review-guide skill. */
function guidePrompt(values) {
  const format = markdownSection(fs.readFileSync(SKILL_MD, "utf8"), "Format");
  return fill(fs.readFileSync(PROMPT_TEMPLATE, "utf8"), Object.assign({}, values, { format }));
}

/* ---------- jobs ---------- */

function detect() {
  send({
    type: "tools",
    tools: TOOLS.map((t) => ({ id: t.id, label: t.label,
      available: !t.unsupported && !!which(t.bin), note: !which(t.bin) ? "not installed" : t.unsupported ? "not offered yet" : null })),
    clis: Object.fromEntries(Object.values(PLATFORMS).map((p) => [p.cli, !!which(p.cli)])),
  });
}

/* The settings page's lamps: the helper itself, git, the platform CLIs
   and the agent CLIs with where they are and their versions, and who each
   platform CLI is signed in as on the hosts asked about. Nothing here
   reads a token. deps (tests): { run, which }. */
const VERSION_RE = /\d+\.\d+(?:\.\d+)?/;

async function versionOf(run, bin) {
  try {
    const out = String(await run(bin, ["--version"], { timeout: 8 * 1000 }));
    const found = VERSION_RE.exec(out);
    return found ? found[0] : out.split("\n")[0].trim().slice(0, 40) || null;
  } catch (e) { return null; }
}

function oneLine(e) {
  const lines = String((e && (e.detail || e.message)) || "").split("\n").map((l) => l.trim()).filter(Boolean);
  return (lines.pop() || "failed").slice(0, 200);
}

async function status(message, deps) {
  const exec = (deps && deps.run) || run;
  const find = (deps && deps.which) || which;
  const binary = async (bin) => {
    const found = find(bin);
    return { path: found || null, version: found ? await versionOf(exec, found) : null };
  };
  const asked = (Array.isArray(message.accounts) ? message.accounts : []).slice(0, 32).filter((a) =>
    a && PLATFORMS[a.platform] && PLATFORMS[a.platform].validHost(String(a.host)));
  const [git, clis, tools, accounts] = await Promise.all([
    binary("git"),
    Promise.all(Object.values(PLATFORMS).map(async (p) => Object.assign({ id: p.cli, platform: p.id, label: p.label }, await binary(p.cli)))),
    Promise.all(TOOLS.map(async (t) => Object.assign({ id: t.id, label: t.label, available: !t.unsupported && !!find(t.bin),
      note: !find(t.bin) ? "not installed" : t.unsupported ? "not offered yet: " + t.unsupported : null }, await binary(t.bin)))),
    Promise.all(asked.map(async (a) => {
      const platform = PLATFORMS[a.platform];
      const host = String(a.host);
      const answer = { platform: platform.id, host, cli: platform.cli, user: null, error: null };
      const bin = find(platform.cli);
      if (!bin) return Object.assign(answer, { error: platform.cli + " is not installed" });
      try { answer.user = (await platform.account(exec, bin, host)) || null; } catch (e) { answer.error = oneLine(e); }
      if (!answer.user && !answer.error) answer.error = "signed out";
      return answer;
    })),
  ]);
  let version = null;
  try { version = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "extension", "manifest.json"), "utf8")).version; } catch (e) {}
  return { type: "status", helper: { path: __filename, node: process.version, version }, git, clis, tools, accounts };
}

/* The platform, project and number a request names, checked. The
   project is the platform's own name for it (platform.project: GitLab's
   includes the host). */
function prTarget(message) {
  const platform = PLATFORMS[message.platform || "github"];
  if (!platform) throw new Error("Unknown platform.");
  const repo = platform.project(message.host == null ? null : String(message.host), String(message.repo || ""));
  const number = String(message.number || "");
  if (!platform.validProject(repo)) throw new Error("Invalid repository name.");
  if (!/^\d{1,9}$/.test(number)) throw new Error("Invalid pull request number.");
  return { platform, repo, number };
}

function requireBin(bin, label) {
  const found = which(bin);
  if (!found) throw new Error((label || "The " + bin + " CLI") + " is not installed or not on PATH.");
  return found;
}

/* The PR's head commit, with git over the protocol the CLI is set to
   (git_protocol). HTTPS takes the CLI's login; SSH the user's own setup. */
async function fetchHead(git, cli, platform, repo, number, checkout) {
  const protocol = await platform.gitProtocol(run, cli, repo);
  const auth = ["-c", "credential.helper=", "-c", "credential.helper=!" + JSON.stringify(cli) + " auth git-credential"];
  await run(git, ["init", "--quiet", checkout]);
  await run(git, auth.concat(["fetch", "--quiet", "--depth=1", platform.cloneUrl(repo, protocol), platform.headRef(number)]), { cwd: checkout, timeout: 10 * 60 * 1000 });
}

async function regenerate(message) {
  const { platform, repo, number } = prTarget(message);
  const tool = TOOLS.find((t) => t.id === message.tool);
  if (!tool) throw new Error("Unknown agent CLI.");
  const model = String(message.model || "");
  const effort = String(message.effort || "");
  if (!MODEL_RE.test(model)) throw new Error("Invalid model name: " + model);
  if (!EFFORTS.includes(effort)) throw new Error("Invalid effort: " + effort);
  const choice = { model, effort };
  const toolPath = requireBin(tool.bin, tool.label + " (" + tool.bin + ")");
  const cli = requireBin(platform.cli);
  const git = requireBin("git", "git");

  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "guided-pr-"));
  job.workdir = workdir;
  const checkout = path.join(workdir, "repo");
  const progress = (step, text, extra) => send(Object.assign({ type: "progress", step, message: text }, extra));

  // The PR's data needs no checkout: read it while cloning.
  const reading = platform.readPr(run, cli, repo, number);
  reading.catch(() => {});
  const terms = platform.terms;
  progress("clone", "Cloning " + repo + "…");
  await fetchHead(git, cli, platform, repo, number, checkout);
  progress("checkout", "Checking out " + terms.pr + " " + terms.ref + number + "…");
  await run(git, ["checkout", "--quiet", "--detach", "FETCH_HEAD"], { cwd: checkout, timeout: 5 * 60 * 1000 });

  progress("read", "Reading the " + terms.pr + "…");
  const info = await reading;
  const diff = info.diff;
  if (!diff.trim()) throw new Error("The " + terms.pr + " has no changes.");
  stripAgentConfig(checkout);

  const dir = path.join(checkout, ".guided-pr");
  fs.mkdirSync(dir);
  fs.appendFileSync(path.join(checkout, ".git", "info", "exclude"), "\n.guided-pr/\n");
  const annotated = annotateDiff(diff);
  fs.writeFileSync(path.join(dir, "diff-annotated.txt"), annotated);
  const filesUrl = info.filesUrl || platform.filesUrl(repo, number);
  const inline = annotated.length <= INLINE_DIFF_LIMIT;
  const prompt = guidePrompt({
    number, repo, title: info.title, url: info.url, headSha: info.headSha, filesUrl,
    diffNote: inline ? "It is also included below." : "It is too large to include here: read it from the file.",
    diffInline: inline ? "```diff\n" + annotated + "```" : "",
  });

  const running = "Running " + tool.label + " (" + (message.label || model) + ", " + effort + " effort)…";
  const files = diffFiles(diff);
  const finish = (answer) => extractGuide(answer, info.headSha, files, tool.id, model + " (" + effort + ")", filesUrl);
  // The agent reads .guided-pr/PROMPT.md; each run gets a fresh last-message file.
  const ask = async (text, round, status) => {
    fs.writeFileSync(path.join(dir, "PROMPT.md"), text);
    const ctx = { lastMessageFile: path.join(dir, "last-message-" + round + ".md"), checkout };
    const step = round === 1 ? "agent" : "retry";
    progress(step, status);
    // Live: the agent's current action (Claude, from stdout only), at
    // most every 250 ms but never left stale; else a heartbeat.
    let pending = "";
    let latest = null;
    let lastSent = 0;
    let timer = null;
    const flush = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      lastSent = Date.now();
      progress(step, status, { activity: latest });
    };
    let output;
    try {
      output = await run(toolPath, tool.args(choice, ctx), {
        cwd: checkout, timeout: AGENT_TIMEOUT_MS, env: agentEnv(),
        onOutput: (chunk, stream) => {
          let activity = null;
          if (tool.activity && stream === "stdout") {
            pending += chunk;
            const parts = pending.split("\n");
            pending = parts.pop();
            for (const line of parts) activity = tool.activity(line, ctx) || activity;
          }
          const wait = 250 - (Date.now() - lastSent);
          if (activity && activity !== latest) {
            latest = activity;
            if (wait <= 0) flush();
            else if (!timer) timer = setTimeout(flush, wait);
          } else if (Date.now() - lastSent > 5000) flush();
        },
      });
    } catch (e) {
      // Claude's own words for a failed run, not its raw event stream.
      if (tool.failure && e.stdout) { const why = tool.failure(e.stdout); if (why) { e.message = tool.label + ": " + why; e.detail = why; } }
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
    const answer = fs.existsSync(ctx.lastMessageFile) ? fs.readFileSync(ctx.lastMessageFile, "utf8")
      : tool.answer ? tool.answer(output) : output;
    fs.writeFileSync(path.join(dir, "agent-output-" + round + ".md"), answer);
    return answer;
  };

  const result = await writeGuide(prompt, (text, round) => ask(text, round, round === 1 ? running
    : "Asking " + tool.label + " to place the leftover lines…"), finish, () => progress("validate", "Checking the new Guide…"),
  () => job && job.cancelled);
  const guideFile = path.join(dir, "guide.md");
  fs.writeFileSync(guideFile, result.guide);

  progress("post", "Posting the Guide comment with " + platform.cli + "…");
  const commentUrl = await platform.postComment(run, cli, repo, number, guideFile);
  // Lines in no block or in several: posted anyway, the Guide shows them.
  const warnings = result.warnings.concat(result.coverage.unassigned, result.coverage.overlaps);
  send({ type: "done", commentUrl, warnings, blocks: result.blocks,
    coverage: { covered: result.coverage.covered, total: result.coverage.total } });
}

/* What the agent is doing, from one line of Claude's stream-json output:
   "Reading core.js", "Searching for “ignoredLines”", or null. */
function claudeActivity(line, ctx) {
  let event;
  try { event = JSON.parse(line); } catch (e) { return null; }
  if (!event || event.type !== "assistant" || !event.message || !Array.isArray(event.message.content)) return null;
  let out = null;
  for (const block of event.message.content) {
    const input = block.input || {};
    const short = (p) => {
      // Relative to the checkout, also when the agent reports its real
      // path (macOS: /private/var/… for /var/…).
      const file = path.resolve(ctx.checkout, String(p || ""));
      let rel = path.relative(ctx.checkout, file);
      if (rel.startsWith("..")) { try { rel = path.relative(fs.realpathSync(ctx.checkout), file); } catch (e) { /* keep it */ } }
      if (rel === path.join(".guided-pr", "diff-annotated.txt")) return "the numbered diff";
      if (rel === path.join(".guided-pr", "PROMPT.md")) return "the task";
      return rel.startsWith("..") ? path.basename(file) : rel || ".";
    };
    const clip = (t) => (t.length > 48 ? t.slice(0, 47) + "\u2026" : t);
    if (block.type === "tool_use" && block.name === "Read") out = "Reading " + short(input.file_path);
    else if (block.type === "tool_use" && block.name === "Grep") out = "Searching for \u201C" + clip(String(input.pattern || "")) + "\u201D";
    else if (block.type === "tool_use" && block.name === "Glob") out = "Listing " + clip(String(input.pattern || "files"));
    else if (block.type === "thinking") out = "Thinking";
    else if (block.type === "text" && block.text && block.text.trim()) out = "Writing the Guide";
  }
  return out;
}

/* Claude's stream-json output as events, skipping lines that aren't JSON
   (a line cut off when the output was trimmed). */
function claudeEvents(output) {
  return String(output).split("\n").map((line) => { try { return JSON.parse(line); } catch (e) { return null; } }).filter(Boolean);
}

/* The final answer in Claude's stream-json output: its "result" event, or
   without one the text of its last message. */
function claudeAnswer(output) {
  const events = claudeEvents(output);
  const result = events.filter((e) => e.type === "result").pop();
  if (result) {
    if (result.is_error) throw new Error("The agent stopped: " + (result.result || result.subtype || "error"));
    return String(result.result || "");
  }
  const last = events.filter((e) => e.type === "assistant" && e.message && Array.isArray(e.message.content)
    && e.message.content.some((b) => b.type === "text")).pop();
  if (last) return last.message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  throw new Error("The agent ended without an answer.");
}

/* Why a Claude run failed, in Claude's words (its "result" event), if it
   said so. */
function claudeFailure(output) {
  const result = claudeEvents(output).filter((e) => e.type === "result").pop();
  return result && result.result ? String(result.result) : null;
}

/* The agent's Guide, finished: one round, and if lines are left in no
   block or in several, one more round with the exact list. The second
   answer is kept only if it is valid and leaves fewer problems.
   ask(text, round) -> answer; finish(answer) -> extractGuide result. */
async function writeGuide(prompt, ask, finish, checking, cancelled) {
  const answer = await ask(prompt, 1);
  if (checking) checking();
  const result = finish(answer);
  const left = problems(result);
  if (!left.length) return Object.assign(result, { rounds: 1, used: 1 });
  try {
    // A second answer often drops the "## Guide" heading: restore it.
    let second = String(await ask(fixPrompt(prompt, answer, left), 2) || "");
    if (checking) checking();
    if (!/^## Guide\s*$/m.test(second) && /^### /m.test(second)) second = "## Guide\n\n" + second.slice(second.search(/^### /m));
    const retry = finish(second);
    if (problemLines(retry) < problemLines(result)) return Object.assign(retry, { rounds: 2, used: 2 });
  } catch (e) {
    if (cancelled && cancelled()) throw e;
  }
  return Object.assign(result, { rounds: 2, used: 1 });
}

/* Changed lines in no block, plus lines in more than one. */
function problemLines(result) {
  return (result.coverage.total - result.coverage.covered) + (result.coverage.overlapLines || 0);
}

/* What keeps a Guide from covering every changed line exactly once. */
function problems(result) {
  return result.coverage.unassigned.concat(result.coverage.overlaps);
}

/* The second round: the same task, the agent's own answer, and the exact
   lines to fix. The agent answers with the whole Guide again. */
function fixPrompt(prompt, answer, list) {
  answer = String(answer).trim();
  // A fence longer than any run of tildes in the answer, so it can't end early.
  const fence = "~".repeat(Math.max(3, ...(answer.match(/~{3,}/g) || []).map((t) => t.length + 1)));
  return prompt.trimEnd() + "\n\n## Your previous answer\n\n" + fence + "markdown\n" + answer + "\n" + fence + "\n\n" +
    "## Fix it\n\nThat answer does not put every changed line in exactly one block:\n\n" +
    list.map((p) => "- " + p).join("\n") + "\n\n" +
    "Answer with the complete Guide again, with these lines fixed: add a line in no block to the block it belongs " +
    "to (widen a range or add a link), and end ranges that share lines where the next begins. Keep everything " +
    "else as it was. Answer with the Guide comment only, starting with the `## Guide` heading.\n";
}

/* The agent gets no platform credentials: it only reads the checkout. */
function agentEnv() {
  const env = Object.assign({}, process.env);
  for (const name of Object.keys(env)) {
    if (Object.values(PLATFORMS).some((p) => p.tokenEnv.test(name))) delete env[name];
  }
  return env;
}

/* ---------- review comments (Guide: comment on a line, reply) ---------- */

/* A review-comment request, validated, as the platforms' review() takes
   it: { type, repo, number } plus { body, id } for a reply and { body,
   file, line, side, commit } for a new comment. */
function reviewRequest(message) {
  const { platform, repo, number } = prTarget(message);
  const r = { type: message.type, repo, number };
  if (r.type === "review-comments") return { platform, request: r };
  // Posting goes out as the CLI's user: only for the user the page is
  // signed in as (checked against the CLI in reviewComments).
  const asUser = String(message.asUser || "");
  if (!asUser) throw new Error("Sign in to comment.");
  if (!/^[A-Za-z0-9_.-]{1,255}$/.test(asUser)) throw new Error("Invalid user name.");
  r.asUser = asUser;
  const body = String(message.body == null ? "" : message.body);
  if (!body.trim()) throw new Error("The comment is empty.");
  if (body.length > 65536) throw new Error("The comment is too long.");
  if (r.type === "reply") {
    const id = String(message.inReplyTo || "");
    if (!/^\d{1,20}$/.test(id)) throw new Error("Invalid comment id.");
    return { platform, request: Object.assign(r, { body, id }) };
  }
  if (r.type === "comment") {
    const file = String(message.path || "");
    const line = Number(message.line);
    const side = String(message.side || "");
    const commit = String(message.commit || "");
    if (!file || file.length > 4096 || /[\0\r\n]/.test(file) || file.startsWith("/")) throw new Error("Invalid file path.");
    if (!Number.isInteger(line) || line < 1 || line > 10000000) throw new Error("Invalid line number.");
    if (side !== "LEFT" && side !== "RIGHT") throw new Error("Invalid diff side.");
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Invalid commit.");
    return { platform, request: Object.assign(r, { body, file, line, side, commit }) };
  }
  throw new Error("Unknown request.");
}

/* Listing also says who the CLI is signed in as (viewer, null when
   unknown), so the Guide offers posting only to that user. Posting checks
   it first. */
async function reviewComments(message) {
  const { platform, request } = reviewRequest(message);
  const bin = requireBin(platform.cli);
  const who = () => platform.viewer(run, bin, request.repo);
  if (request.type === "review-comments") {
    const [result, viewer] = await Promise.all([platform.review(run, bin, request), who().catch(() => null)]);
    return Object.assign(result, { viewer: viewer || null });
  }
  let viewer;
  try { viewer = await who(); } catch (e) { viewer = null; }
  if (!viewer) throw new Error(platform.cli + " could not say which user it is signed in as.");
  if (viewer.toLowerCase() !== request.asUser.toLowerCase()) {
    throw new Error(platform.cli + " is signed in as @" + viewer + ", but this page as @" + request.asUser + ": sign in as the same user to comment.");
  }
  return platform.review(run, bin, request);
}

async function handle(message) {
  if (message.type === "detect") return detect();
  if (message.type === "status") return send(await status(message).catch((e) => ({ type: "error", message: e.message })));
  if (message.type === "cancel") return cancelJob();
  if (message.type === "review-comments" || message.type === "comment" || message.type === "reply") {
    try { send(await reviewComments(message)); } catch (e) { send({ type: "error", message: e.message }); }
    return;
  }
  if (message.type !== "regenerate") return send({ type: "error", message: "Unknown request." });
  if (job) return send({ type: "error", message: "A Guide is already being regenerated." });
  job = { children: new Set(), cancelled: false, workdir: null };
  try {
    await regenerate(message);
    if (job.workdir) fs.rmSync(job.workdir, { recursive: true, force: true });
  } catch (error) {
    const cancelled = job.cancelled;
    if (cancelled && job.workdir) fs.rmSync(job.workdir, { recursive: true, force: true });
    send({
      type: "error",
      message: cancelled ? "Cancelled." : error.message,
      cancelled,
      detail: error.detail || null,
      // Kept for debugging: the prompt, the annotated diff and the agent's answer.
      workdir: cancelled ? null : job.workdir,
    });
  } finally {
    job = null;
  }
}

if (require.main === module) {
  if (process.argv.includes("--check")) {
    // native/install.sh and humans: list the agent CLIs this host can see.
    for (const t of TOOLS) {
      const ok = !t.unsupported && which(t.bin);
      console.log((ok ? "  \u2713 " : "  \u2717 ") + t.label + (t.label.includes("(" + t.bin + ")") ? "" : " (" + t.bin + ")") +
        (t.unsupported ? " \u2014 not supported: " + t.unsupported : ""));
    }
    for (const p of Object.values(PLATFORMS)) console.log((which(p.cli) ? "  \u2713 " : "  \u2717 ") + p.cli + " CLI (" + p.label + ")");
  } else {
    serve(); // started by the browser
  }
}

module.exports = { status, fetchHead, annotateDiff, diffFiles, extractGuide, guidePrompt, fixPrompt, problems, writeGuide, claudeActivity, claudeAnswer, claudeFailure, markdownSection, stripAgentConfig, prTarget, reviewRequest, agentEnv, readDenyOutside, PLATFORMS, TOOLS, MODEL_RE, EFFORTS };
