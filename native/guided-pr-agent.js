#!/usr/bin/env node
/* Guided PR Tabs local agent: a native-messaging host the extension talks
   to (browser.runtime.connectNative("guided_pr_tabs_agent")). It
   regenerates a pull request's Guide with a local agent CLI and posts it
   as a PR comment with the gh CLI. The PR's text and code are untrusted
   input to the agent, so it runs read-only (see TOOLS, stripAgentConfig).

   Messages in (one JSON object each, length-prefixed as the browser sends):
     { type: "detect" }
     { type: "regenerate", repo: "owner/name", number: 12, tool: "claude", model: "haiku", effort: "medium", label? }
     { type: "cancel" }
   Messages out:
     { type: "tools", tools: [{ id, label, available, note }], gh: bool }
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
const { annotateDiff, diffFiles, extractGuide, unquotePath } = require(path.join(SKILL_DIR, "scripts", "guide.js"));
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
    answer: (output) => claudeAnswer(output) },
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

/* The latest Guide written by someone the extension trusts: the PR author
   or a repository owner, member or collaborator. Others' text never
   reaches the agent. */
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
function previousGuide(body, comments, author) {
  const trusted = comments.filter((c) => c && (TRUSTED.has(String(c.author_association || "").toUpperCase()) ||
    (author && c.user && c.user.login === author)));
  const guides = [body || ""].concat(trusted.map((c) => c.body || "")).filter((b) => /^## Guide\s*$/m.test(b));
  return guides.length ? guides[guides.length - 1] : "";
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
      cwd: options.cwd, env: Object.assign({}, options.env || process.env, { GIT_TERMINAL_PROMPT: "0" }), stdio: ["ignore", "pipe", "pipe"], detached: true,
    });
    if (job) job.children.add(child);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; if (options.onOutput) options.onOutput(String(d)); });
    child.stderr.on("data", (d) => { err += d; if (options.onOutput) options.onOutput(String(d)); });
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
    gh: !!which("gh"),
  });
}



async function regenerate(message) {
  const repo = String(message.repo || "");
  const number = String(message.number || "");
  const tool = TOOLS.find((t) => t.id === message.tool);
  if (!REPO_RE.test(repo)) throw new Error("Invalid repository name.");
  if (!/^\d{1,9}$/.test(number)) throw new Error("Invalid pull request number.");
  if (!tool) throw new Error("Unknown agent CLI.");
  const model = String(message.model || "");
  const effort = String(message.effort || "");
  if (!MODEL_RE.test(model)) throw new Error("Invalid model name: " + model);
  if (!EFFORTS.includes(effort)) throw new Error("Invalid effort: " + effort);
  const choice = { model, effort };
  const toolPath = which(tool.bin);
  if (!toolPath) throw new Error(tool.label + " (" + tool.bin + ") is not installed or not on PATH.");
  const gh = which("gh");
  if (!gh) throw new Error("The gh CLI is not installed or not on PATH.");

  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "guided-pr-"));
  job.workdir = workdir;
  const checkout = path.join(workdir, "repo");
  const progress = (step, text, extra) => send(Object.assign({ type: "progress", step, message: text }, extra));
  const started = Date.now();

  // Over HTTPS with gh's own login, whatever protocol gh is set to: an SSH
  // agent may need a confirmation nobody sees from a background helper.
  const git = which("git");
  if (!git) throw new Error("git is not installed or not on PATH.");
  const auth = ["-c", "credential.helper=", "-c", "credential.helper=!" + JSON.stringify(gh) + " auth git-credential"];
  progress("clone", "Cloning " + repo + "…");
  await run(git, auth.concat(["clone", "--quiet", "--filter=blob:none", "--no-checkout", "https://github.com/" + repo + ".git", checkout]), { timeout: 10 * 60 * 1000 });

  progress("checkout", "Checking out pull request #" + number + "…");
  // pull/N/head lives in the base repository, also for PRs from forks.
  await run(git, auth.concat(["fetch", "--quiet", "origin", "pull/" + number + "/head"]), { cwd: checkout, timeout: 5 * 60 * 1000 });
  await run(git, ["checkout", "--quiet", "--detach", "FETCH_HEAD"], { cwd: checkout, timeout: 5 * 60 * 1000 });

  progress("read", "Reading the pull request…");
  const [view, diff, commentPages] = await Promise.all([
    run(gh, ["pr", "view", number, "--repo", repo, "--json", "title,body,url,headRefOid,author"], { cwd: checkout }),
    run(gh, ["pr", "diff", number, "--repo", repo], { cwd: checkout, timeout: 5 * 60 * 1000 }),
    run(gh, ["api", "--paginate", "--slurp", "repos/" + repo + "/issues/" + number + "/comments?per_page=100"], { cwd: checkout }),
  ]);
  const info = JSON.parse(view);
  if (!diff.trim()) throw new Error("The pull request has no changes.");
  const comments = JSON.parse(commentPages).flat();
  const previous = previousGuide(info.body, comments, info.author && info.author.login);
  stripAgentConfig(checkout);

  const dir = path.join(checkout, ".guided-pr");
  fs.mkdirSync(dir);
  fs.appendFileSync(path.join(checkout, ".git", "info", "exclude"), "\n.guided-pr/\n");
  const annotated = annotateDiff(diff);
  fs.writeFileSync(path.join(dir, "diff-annotated.txt"), annotated);
  const filesUrl = "https://github.com/" + repo + "/pull/" + number + "/files";
  const inline = annotated.length <= INLINE_DIFF_LIMIT;
  const prompt = guidePrompt({
    number, repo, title: info.title, url: info.url, headSha: info.headRefOid, filesUrl,
    body: (info.body || "(no description)").replace(/^ {0,3}<details\b[\s\S]*?<\/details>[^\n]*$/gim, "").trim(),
    diffNote: inline ? "It is also included below." : "It is too large to include here: read it from the file.",
    diffInline: inline ? "```diff\n" + annotated + "```" : "",
    previousGuide: previous ? "~~~\n" + previous.trim() + "\n~~~" : "There is no previous Guide.",
  });

  const running = "Running " + tool.label + " (" + (message.label || model) + ", " + effort + " effort)…";
  const files = diffFiles(diff);
  const finish = (answer) => extractGuide(answer, info.headRefOid, files, tool.id, model + " (" + effort + ")", filesUrl);
  // The agent reads .guided-pr/PROMPT.md; each run gets a fresh last-message file.
  const lines = diff.split("\n").filter((l) => /^[+-](?![+-]{2} )/.test(l)).length;
  const runKey = { tool: tool.id, model, effort, lines };
  const expected = estimate(readHistory(), runKey);
  const ask = async (text, round, status) => {
    fs.writeFileSync(path.join(dir, "PROMPT.md"), text);
    const ctx = { lastMessageFile: path.join(dir, "last-message-" + round + ".md"), checkout };
    const step = round === 1 ? "agent" : "retry";
    progress(step, status, { estimate: expected });
    // Live: the agent's current action (Claude), else a heartbeat.
    let pending = "";
    let shown = null;
    let lastSent = 0;
    const output = await run(toolPath, tool.args(choice, ctx), {
      cwd: checkout, timeout: AGENT_TIMEOUT_MS, env: agentEnv(),
      onOutput: (chunk) => {
        let activity = null;
        if (tool.activity) {
          pending += chunk;
          const parts = pending.split("\n");
          pending = parts.pop();
          for (const line of parts) activity = tool.activity(line, ctx) || activity;
        }
        const now = Date.now();
        if ((activity && activity !== shown && now - lastSent > 250) || now - lastSent > 5000) {
          lastSent = now;
          if (activity) shown = activity;
          progress(step, status, { activity: shown });
        }
      },
    });
    const answer = fs.existsSync(ctx.lastMessageFile) ? fs.readFileSync(ctx.lastMessageFile, "utf8")
      : tool.answer ? tool.answer(output) : output;
    fs.writeFileSync(path.join(dir, "agent-output-" + round + ".md"), answer);
    return answer;
  };

  const result = await writeGuide(prompt, (text, round) => ask(text, round, round === 1 ? running
    : "Asking " + tool.label + " to place the leftover lines…"), finish, () => progress("validate", "Checking the new Guide…"),
  () => job && job.cancelled);
  saveRun(Object.assign({ seconds: Math.round((Date.now() - started) / 1000), rounds: result.rounds, at: new Date().toISOString() }, runKey));
  const guideFile = path.join(dir, "guide.md");
  fs.writeFileSync(guideFile, result.guide);

  progress("post", "Posting the Guide comment with gh…");
  let posted;
  try {
    posted = JSON.parse(await run(gh, ["api", "repos/" + repo + "/issues/" + number + "/comments", "-F", "body=@" + guideFile], { cwd: checkout }));
  } catch (e) { throw new Error(ghError(e)); }
  // Lines in no block or in several: posted anyway, the Guide shows them.
  const warnings = result.warnings.concat(result.coverage.unassigned, result.coverage.overlaps);
  send({ type: "done", commentUrl: posted.html_url, warnings, blocks: result.blocks,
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
      const rel = path.relative(ctx.checkout, String(p || "")) || ".";
      if (rel === path.join(".guided-pr", "diff-annotated.txt")) return "the numbered diff";
      if (rel === path.join(".guided-pr", "PROMPT.md")) return "the task";
      return rel.startsWith("..") ? path.basename(String(p)) : rel;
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

/* The final answer in Claude's stream-json output (its "result" event). */
function claudeAnswer(output) {
  const lines = String(output).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let event;
    try { event = JSON.parse(lines[i]); } catch (e) { continue; }
    if (event && event.type === "result") {
      if (event.is_error) throw new Error("The agent stopped: " + (event.result || event.subtype || "error"));
      return String(event.result || "");
    }
  }
  return String(output);
}

/* Earlier runs, to estimate how long the next one takes: the last 50, in
   the helper's cache folder. */
const HISTORY_FILE = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "guided-pr-tabs", "runs.json");
function readHistory(file) {
  try { const list = JSON.parse(fs.readFileSync(file || HISTORY_FILE, "utf8")); return Array.isArray(list) ? list : []; } catch (e) { return []; }
}
function saveRun(run, file) {
  file = file || HISTORY_FILE;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(readHistory(file).concat([run]).slice(-50)));
  } catch (e) { /* an estimate is a nicety */ }
}
/* Seconds a run will likely take, from earlier runs with the same CLI,
   model and effort, scaled to the PR's size (time grows slower than the
   diff: the agent reads, it doesn't go line by line). null: no history. */
function estimate(history, run) {
  const same = history.filter((h) => h.tool === run.tool && h.model === run.model && h.effort === run.effort && h.seconds > 0 && h.lines > 0);
  if (!same.length) return null;
  const guesses = same.slice(-10).map((h) => h.seconds * Math.sqrt(Math.max(run.lines, 1) / h.lines)).sort((a, b) => a - b);
  return Math.round(guesses[Math.floor(guesses.length / 2)]);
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
  if (!left.length) return Object.assign(result, { rounds: 1 });
  try {
    // A second answer often drops the "## Guide" heading: restore it.
    let second = String(await ask(fixPrompt(prompt, answer, left), 2) || "");
    if (!/^## Guide\s*$/m.test(second) && /^### /m.test(second)) second = "## Guide\n\n" + second.slice(second.search(/^### /m));
    const retry = finish(second);
    if (problems(retry).length < left.length) return Object.assign(retry, { rounds: 2 });
  } catch (e) {
    if (cancelled && cancelled()) throw e;
  }
  return Object.assign(result, { rounds: 2 });
}

/* What keeps a Guide from covering every changed line exactly once. */
function problems(result) {
  return result.coverage.unassigned.concat(result.coverage.overlaps);
}

/* The second round: the same task, the agent's own answer, and the exact
   lines to fix. The agent answers with the whole Guide again. */
function fixPrompt(prompt, answer, list) {
  return prompt.trimEnd() + "\n\n## Your previous answer\n\n~~~markdown\n" + String(answer).trim() + "\n~~~\n\n" +
    "## Fix it\n\nThat answer does not put every changed line in exactly one block:\n\n" +
    list.map((p) => "- " + p).join("\n") + "\n\n" +
    "Answer with the complete Guide again, with these lines fixed: add a line in no block to the block it belongs " +
    "to (widen a range or add a link), and end ranges that share lines where the next begins. Keep everything " +
    "else as it was. Answer with the Guide comment only, starting with the `## Guide` heading.\n";
}

/* The agent gets no GitHub credentials: it only reads the checkout. */
function agentEnv() {
  const env = Object.assign({}, process.env);
  for (const name of Object.keys(env)) {
    if (/^(GH|GITHUB)_.*TOKEN$|^GH_ENTERPRISE_TOKEN$|^GITHUB_TOKEN$/i.test(name)) delete env[name];
  }
  return env;
}

/* ---------- review comments (Guide: comment on a line, reply) ---------- */

const SHA_RE = /^[0-9a-f]{40}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const FULL_JSON = "Accept: application/vnd.github.full+json";

/* Validates a review-comment request and returns the gh arguments for it.
   gh runs without a shell; values go in as -f (raw string) fields. */
function reviewArgs(message) {
  const repo = String(message.repo || "");
  const number = String(message.number || "");
  if (!REPO_RE.test(repo)) throw new Error("Invalid repository name.");
  if (!/^\d{1,9}$/.test(number)) throw new Error("Invalid pull request number.");
  const base = "repos/" + repo + "/pulls/" + number + "/comments";
  if (message.type === "review-comments") return ["api", "--paginate", "--slurp", base + "?per_page=100", "-H", FULL_JSON];
  const body = String(message.body == null ? "" : message.body);
  if (!body.trim()) throw new Error("The comment is empty.");
  if (body.length > 65536) throw new Error("The comment is too long.");
  if (message.type === "reply") {
    const id = String(message.inReplyTo || "");
    if (!/^\d{1,20}$/.test(id)) throw new Error("Invalid comment id.");
    return ["api", "-X", "POST", base + "/" + id + "/replies", "-H", FULL_JSON, "-f", "body=" + body];
  }
  if (message.type === "comment") {
    const file = String(message.path || "");
    const line = Number(message.line);
    const side = String(message.side || "");
    const commit = String(message.commit || "");
    if (!file || file.length > 4096 || /[\0\r\n]/.test(file) || file.startsWith("/")) throw new Error("Invalid file path.");
    if (!Number.isInteger(line) || line < 1 || line > 10000000) throw new Error("Invalid line number.");
    if (side !== "LEFT" && side !== "RIGHT") throw new Error("Invalid diff side.");
    if (!SHA_RE.test(commit)) throw new Error("Invalid commit.");
    return ["api", "-X", "POST", base, "-H", FULL_JSON,
      "-f", "body=" + body, "-f", "commit_id=" + commit, "-f", "path=" + file, "-F", "line=" + line, "-f", "side=" + side];
  }
  throw new Error("Unknown request.");
}

/* gh's error as one readable line: GitHub's own reasons (JSON on stdout,
   e.g. "line must be part of the diff") or gh's message without hints. */
function ghError(error) {
  try {
    const body = JSON.parse(error.stdout || "");
    const reasons = (body.errors || []).map((e) => (typeof e === "string" ? e : [String(e.field || "").split(".").pop(), e.message || e.code].filter(Boolean).join(" "))).filter(Boolean);
    if (reasons.length) return (body.message ? body.message + ": " : "") + reasons.join("; ");
    if (body.message) return body.message;
  } catch (e) {}
  const detail = String(error.detail || "").split("\n").filter((l) => l.trim() && !/^\s*(hint:|-\s)/.test(l)).join(" ").trim();
  const api = detail.match(/gh: (.+?)(?: \(HTTP \d+\))?$/);
  return api ? api[1] : detail || error.message;
}

async function reviewComments(message) {
  const args = reviewArgs(message);
  const gh = which("gh");
  if (!gh) throw new Error("The gh CLI is not installed or not on PATH.");
  let out;
  try {
    out = await run(gh, args, { timeout: 60 * 1000 });
  } catch (error) {
    throw new Error(ghError(error));
  }
  // GitHub's JSON as it is: the extension picks the fields it shows.
  const data = JSON.parse(out || "null");
  if (message.type === "review-comments") return { type: "review-comments", comments: [].concat(...(Array.isArray(data) ? data : [])) };
  return { type: message.type, comment: data || {} };
}

async function handle(message) {
  if (message.type === "detect") return detect();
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
    console.log((which("gh") ? "  \u2713 " : "  \u2717 ") + "gh CLI");
  } else {
    serve(); // started by the browser
  }
}

module.exports = { annotateDiff, diffFiles, extractGuide, unquotePath, guidePrompt, fixPrompt, problems, writeGuide, claudeActivity, claudeAnswer, estimate, readHistory, saveRun, markdownSection, previousGuide, stripAgentConfig, reviewArgs, agentEnv, agySettings, readDenyOutside, TOOLS, MODEL_RE, EFFORTS };
