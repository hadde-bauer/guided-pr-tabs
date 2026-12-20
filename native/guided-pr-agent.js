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
const crypto = require("crypto");
const { spawn } = require("child_process");

const PROMPT_TEMPLATE = path.join(__dirname, "guide-prompt.md");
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
      "--allowedTools", "Read,Grep,Glob", "--permission-mode", "dontAsk", "--output-format", "text"] },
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
function annotateDiff(diff) {
  const out = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) { inHunk = false; out.push("", line); continue; }
    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) { oldLine = +hunk[1]; newLine = +hunk[2]; inHunk = true; out.push(line); continue; }
    if (!inHunk) { if (/^(---|\+\+\+|new file|deleted file|rename|Binary)/.test(line)) out.push(line); continue; }
    if (line.startsWith("\\")) continue;
    if (line.startsWith("+")) out.push(("R" + newLine++).padEnd(7) + "+ " + line.slice(1));
    else if (line.startsWith("-")) out.push(("L" + oldLine++).padEnd(7) + "- " + line.slice(1));
    else if (line.startsWith(" ")) { out.push(("R" + newLine).padEnd(7) + "  " + line.slice(1)); oldLine++; newLine++; }
  }
  return out.join("\n").trim() + "\n";
}

/* Files and their new-file line counts touched by the diff. */
/* Git quotes paths with special or non-ASCII characters: "b/\303\274.md". */
function unquotePath(value) {
  if (!/^".*"$/.test(value)) return value;
  const simple = { n: 10, t: 9, r: 13, b: 8, f: 12, a: 7, v: 11 };
  const bytes = [];
  const inner = value.slice(1, -1);
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== "\\") { bytes.push(...Buffer.from(inner[i], "utf8")); continue; }
    const octal = inner.slice(i + 1).match(/^[0-7]{1,3}/);
    if (octal) { bytes.push(parseInt(octal[0], 8)); i += octal[0].length; continue; }
    const next = inner[++i];
    bytes.push(simple[next] != null ? simple[next] : next.charCodeAt(0));
  }
  return Buffer.from(bytes).toString("utf8");
}

function diffFiles(diff) {
  const files = {};
  let current = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const rest = line.slice(11);
      const quoted = rest.includes('"') && rest.match(/^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/);
      const plain = rest.match(/^a\/(.*) b\/(.*)$/);
      const path = quoted ? unquotePath(quoted[2]).replace(/^b\//, "") : plain ? plain[2] : null;
      current = path ? { path, maxNew: 0, maxOld: 0, removed: false } : null;
      if (current) files[path] = current;
      continue;
    }
    if (!current) continue;
    if (line.startsWith("deleted file")) current.removed = true;
    const hunk = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (hunk) {
      current.maxOld = Math.max(current.maxOld, +hunk[1] + (hunk[2] === undefined ? 1 : +hunk[2]) - 1);
      current.maxNew = Math.max(current.maxNew, +hunk[3] + (hunk[4] === undefined ? 1 : +hunk[4]) - 1);
    }
  }
  return files;
}

/* Pull the Guide out of the agent's answer, normalise it, and check it
   against the diff. Agents sometimes repeat the metadata after every block
   or add closing remarks: all <block> entries are merged into one metadata
   section at the end, and anything after the last one is dropped. */
/* The file of the diff a link names: full path, path suffix, or a file
   name only one file has. */
function resolvePath(files, name) {
  const want = String(name || "").trim().replace(/^`|`$/g, "").replace(/^\.?\//, "");
  if (files[want]) return want;
  const paths = Object.keys(files);
  const suffix = paths.filter((p) => ("/" + p).endsWith("/" + want));
  if (suffix.length === 1) return suffix[0];
  return null;
}

/* The agent's answer as the posted Guide: from "## Guide" on, with every
   "Changes:" link rewritten to GitHub's own Files changed link for its
   file and range (#diff-<sha256 of the path>R<start>-R<end>, the anchor the
   extension reads), and a "Guide for commit" line. Ranges are checked
   against the diff; a Guide without one usable range is refused. */
function extractGuide(output, headSha, files, toolId, model, filesUrl) {
  let text = String(output || "").replace(/\r\n?/g, "\n");
  const start = text.search(/^## Guide\s*$/m);
  if (start === -1) throw new Error("The agent's answer has no \"## Guide\" heading.");
  text = text.slice(start)
    // Old-style metadata sections and earlier commit lines are not kept.
    .replace(/<details>[\s\S]*?<\/details>/g, "")
    .replace(/^.*\bGuide (?:for|written for) commit\b.*$/gim, "");
  const base = filesUrl || "";
  const warnings = [];
  let valid = 0;
  text = text.replace(/^(\s*[-*+]\s+)\[([^\]\n]+)\]\(([^)\s]*)\)/gm, (all, bullet, label) => {
    const name = label.split("\u00B7")[0].trim();
    const file = resolvePath(files, name);
    if (!file) { warnings.push(name + " is not part of the diff"); return all; }
    const anchor = base + "#diff-" + crypto.createHash("sha256").update(file).digest("hex");
    const range = /\blines?\s*(\d+)(?:\s*[-\u2013\u2014]\s*(\d+))?/i.exec(label);
    if (!range) { valid++; return bullet + "[" + file + "](" + anchor + ")"; }
    const s = +range[1];
    const e = range[2] ? +range[2] : s;
    const info = files[file];
    const max = info.removed ? info.maxOld : info.maxNew;
    if (s < 1 || e < s) { warnings.push(file + " has an invalid range " + s + "\u2013" + e); return all; }
    if (s > max) { warnings.push(file + " range " + s + "\u2013" + e + " starts after the last changed line"); return all; }
    valid++;
    const side = info.removed ? "L" : "R";
    return bullet + "[" + file + " \u00B7 " + (s === e ? "line " + s : "lines " + s + "\u2013" + e) + "](" +
      anchor + side + s + (e !== s ? "-" + side + e : "") + ")";
  });
  const blocks = (text.match(/^#### /gm) || []).length;
  if (!blocks || !valid) {
    const error = new Error("The agent's Guide has no block with a usable line range.");
    error.detail = warnings.join("\n");
    throw error;
  }
  const guide = text.replace(/\n{3,}/g, "\n\n").trim() + "\n\n<sub>Guide for commit " + headSha +
    " \u00B7 " + toolId + (model ? ", " + model : "") + "</sub>\n";
  return { guide, warnings, blocks };
}

function fill(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (all, key) => (values[key] != null ? String(values[key]) : all));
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
  const progress = (step, text) => send({ type: "progress", step, message: text });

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
  const prompt = fill(fs.readFileSync(PROMPT_TEMPLATE, "utf8"), {
    number, repo, title: info.title, url: info.url, headSha: info.headRefOid, filesUrl,
    body: (info.body || "(no description)").replace(/<details>[\s\S]*?<\/details>/g, "").trim(),
    diffNote: inline ? "It is also included below." : "It is too large to include here: read it from the file.",
    diffInline: inline ? "```diff\n" + annotated + "```" : "",
    previousGuide: previous ? "~~~\n" + previous.trim() + "\n~~~" : "There is no previous Guide.",
  });
  fs.writeFileSync(path.join(dir, "PROMPT.md"), prompt);

  const running = "Running " + tool.label + " (" + (message.label || model) + ", " + effort + " effort)…";
  progress("agent", running + " this can take a few minutes.");
  const ctx = { lastMessageFile: path.join(dir, "last-message.md"), checkout };
  let lastBeat = 0;
  const output = await run(toolPath, tool.args(choice, ctx), {
    cwd: checkout, timeout: AGENT_TIMEOUT_MS, env: agentEnv(),
    onOutput: () => {
      const now = Date.now();
      if (now - lastBeat > 5000) { lastBeat = now; progress("agent", running + " (working)"); }
    },
  });
  const answer = fs.existsSync(ctx.lastMessageFile) ? fs.readFileSync(ctx.lastMessageFile, "utf8") : output;
  fs.writeFileSync(path.join(dir, "agent-output.md"), answer);

  progress("validate", "Checking the new Guide…");
  const result = extractGuide(answer, info.headRefOid, diffFiles(diff), tool.id, model + " (" + effort + ")", filesUrl);
  const guideFile = path.join(dir, "guide.md");
  fs.writeFileSync(guideFile, result.guide);

  progress("post", "Posting the Guide comment with gh…");
  let posted;
  try {
    posted = JSON.parse(await run(gh, ["api", "repos/" + repo + "/issues/" + number + "/comments", "-F", "body=@" + guideFile], { cwd: checkout }));
  } catch (e) { throw new Error(ghError(e)); }
  send({ type: "done", commentUrl: posted.html_url, warnings: result.warnings, blocks: result.blocks });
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

module.exports = { annotateDiff, diffFiles, extractGuide, unquotePath, previousGuide, stripAgentConfig, reviewArgs, agentEnv, agySettings, readDenyOutside, TOOLS, MODEL_RE, EFFORTS };
