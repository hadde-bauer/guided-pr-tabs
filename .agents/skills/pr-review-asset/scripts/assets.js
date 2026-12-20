#!/usr/bin/env node
/* Review Assets tools. Node 18+, no dependencies.

     node assets.js check  <assets.md> [--platform github|gitlab]
     node assets.js upload <file>        (GitLab: upload to the project)
     node assets.js platform             (prints github or gitlab)

   check prints the problems and exits 1, or prints OK and exits 0. Assets
   hosted outside GitHub (GitLab: outside the project's GitLab) are allowed
   but noted: the Assets tab loads them only after a reviewer clicks.
   upload sends a file to the merge request's project with glab and
   prints the URL to use (/uploads/<hash>/<name>). The platform comes from
   --platform, else from the origin remote: GitLab when its host has
   gitlab in its name or glab is signed in to it, GitHub otherwise
   (github.com, Enterprise, SSH host aliases). `assets.js platform`
   prints it. */
"use strict";
const fs = require("fs");
const { execFileSync } = require("child_process");

// Types by file extension, as the Guided PR Tabs extension reads them.
const KNOWN = /\.(png|jpe?g|gif|webp|svg|avif|mp4|webm|mov|html?|md|markdown|pdf|txt|log|json|zip)([?#]|$)/i;
const UPLOAD = /^https:\/\/github\.com\/user-attachments\/assets\/[\w-]+$/;
const GITHUB_HOST = /^https:\/\/(github\.com|[\w.-]+\.githubusercontent\.com)\//;
// GitLab writes uploads relative to the project: /uploads/<hash>/<name>.
const GITLAB_UPLOAD = /^\/uploads\/[0-9a-f]{8,}\/[^/\s]+$/;

function originUrl() {
  try {
    return execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch (e) { return ""; }
}

/* The origin remote's web origin: https://host (http as the remote says,
   for a local instance), or null. */
function originBase(url) {
  url = url === undefined ? originUrl() : url;
  const web = /^(https?):\/\/(?:[^@/]+@)?([^/]+)/i.exec(url);
  if (web) return web[1].toLowerCase() + "://" + web[2].toLowerCase();
  const ssh = /^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)/i.exec(url) || /^(?:[^@/]+@)?([^/:]+):/.exec(url);
  return ssh ? "https://" + ssh[1].toLowerCase() : null;
}

function platformOf(args) {
  if (args.platform) {
    if (!/^(github|gitlab)$/.test(args.platform)) throw new Error("--platform is github or gitlab");
    return args.platform;
  }
  return originPlatform(originUrl());
}

/* The platform of a remote URL: GitLab when its host says so or glab is
   signed in to it, GitHub otherwise (github.com, GitHub Enterprise, SSH
   host aliases). */
function originPlatform(url, knows) {
  const m = /^[a-z+]+:\/\/(?:[^@/]+@)?([^/]+)/i.exec(url || "") || /^(?:[^@/]+@)?([^/:]+):/.exec(url || "");
  if (!m) return "github";
  const hostPort = m[1].toLowerCase();
  const host = hostPort.replace(/:\d+$/, "");
  if (host === "github.com") return "github";
  if (/(^|[.-])gitlab([.-]|$)/.test(host)) return "gitlab";
  return [...new Set([hostPort, host])].some(knows || glabKnows) ? "gitlab" : "github";
}

function glabKnows(host) {
  try {
    return !!execFileSync("glab", ["config", "get", "user", "--host", host],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim();
  } catch (e) { return false; }
}

/* Paragraphs outside code fences: { heading level, text } or { text }. */
function paragraphs(markdown) {
  const out = [];
  let current = null;
  let fence = null;
  const flush = () => { if (current) out.push(current); current = null; };
  for (const line of String(markdown).replace(/\r\n?/g, "\n").split("\n")) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) { if (mark && mark[1][0] === fence[0]) fence = null; continue; }
    if (mark) { flush(); fence = mark[1]; continue; }
    const heading = /^ {0,3}(#{1,6})\s+(.*?)\s*$/.exec(line);
    if (heading) { flush(); out.push({ level: heading[1].length, text: heading[2] }); continue; }
    if (!line.trim()) { flush(); continue; }
    current = current ? { text: current.text + "\n" + line.trim() } : { text: line.trim() };
  }
  flush();
  return out;
}

/* The asset a paragraph is, if it is one: { src, title, kind }. */
function assetOf(text) {
  let m = /^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)$/.exec(text);
  if (m) return { title: m[1], src: m[2], kind: "image" };
  m = /^\[([^\]]+)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)$/.exec(text);
  if (m) return { title: m[1], src: m[2], kind: "link" };
  if (/^\S+:\/\/\S+$/.test(text) || /^\S+\.\w{2,5}$/.test(text)) return { title: "", src: text, kind: "url" };
  return null;
}

/* options: { platform: "gitlab", origin: "https://gitlab.example.com" }
   for a merge request; GitHub without. */
function checkAssets(markdown, options) {
  const gitlab = !!options && options.platform === "gitlab";
  const origin = (gitlab && options.origin) || null;
  const own = (src) => (gitlab ? GITLAB_UPLOAD.test(src) || (!!origin && src.startsWith(origin + "/")) : GITHUB_HOST.test(src));
  const problems = [];
  const notes = [];
  if (/^ {0,3}<details\b/im.test(markdown) || /<(semantic-analysis|assets)\b/i.test(markdown)) {
    problems.push("contains <details> or XML metadata: the Markdown is all");
  }
  const blocks = paragraphs(markdown);
  const start = blocks.findIndex((b) => b.level === 2 && /^assets$/i.test(b.text));
  if (start === -1) return { problems: ["no \"## Assets\" heading"], notes, count: 0 };
  let group = null;
  let waiting = null; // the asset whose caption comes next
  const seen = new Set();
  let count = 0;
  for (const b of blocks.slice(start + 1)) {
    if (b.level) {
      if (b.level <= 2) break;
      if (waiting) { problems.push(waiting + " has no caption under it"); waiting = null; }
      group = b.level === 3 ? b.text : group;
      continue;
    }
    const asset = assetOf(b.text);
    if (!asset) {
      if (!waiting && count) notes.push("text that is not a caption: \"" + b.text.slice(0, 60) + "\"");
      waiting = null;
      continue;
    }
    if (waiting) problems.push(waiting + " has no caption under it");
    const name = asset.title || asset.src;
    count++;
    waiting = name;
    if (!group) problems.push(name + " is not under a \"###\" group");
    if (!/^https:\/\//.test(asset.src) && !(gitlab && own(asset.src))) {
      problems.push(name + ": " + asset.src + (gitlab ? " is not a GitLab upload (/uploads/…) or a hosted https URL (no local paths)" : " is not a hosted https URL (no local paths)"));
      continue;
    }
    if (seen.has(asset.src)) problems.push(name + ": " + asset.src + " appears twice");
    seen.add(asset.src);
    const typed = KNOWN.test(asset.src) || asset.kind === "image" || (asset.kind === "url" && UPLOAD.test(asset.src));
    if (!typed) problems.push(name + ": " + asset.src + " has no known file type, so it would be an ordinary link (see the extension table)");
    if (!own(asset.src)) notes.push(name + " is hosted outside " + (gitlab ? "this GitLab" : "GitHub") + ": reviewers load it with a click (tell the user)");
  }
  if (waiting) problems.push(waiting + " has no caption under it");
  if (!count) problems.push("no assets under \"## Assets\"");
  return { problems, notes, count };
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) args[argv[i].slice(2)] = argv[++i];
    else args._.push(argv[i]);
  }
  return args;
}

/* Uploads a file to the current repository's GitLab project. */
function upload(file) {
  if (!fs.existsSync(file)) throw new Error("no such file: " + file);
  let out;
  try {
    out = execFileSync("glab", ["api", "-X", "POST", "projects/:id/uploads", "--form", "file=@" + file],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: Object.assign({}, process.env, { NO_COLOR: "1" }) });
  } catch (e) {
    throw new Error("glab upload failed: " + (e.code === "ENOENT" ? "the glab CLI is not installed" : String(e.stderr || e.message).trim()));
  }
  return JSON.parse(out).url;
}

function main(argv) {
  const args = parseArgs(argv);
  const [command, file] = args._;
  if (command === "platform") {
    process.stdout.write(platformOf(args) + "\n");
    return 0;
  }
  if (command === "upload" && file) {
    if (platformOf(args) !== "gitlab") throw new Error("upload is for GitLab; on GitHub ask the user to upload (see SKILL.md)");
    process.stdout.write(upload(file) + "\n");
    return 0;
  }
  if (command !== "check" || !file) {
    console.error("usage: assets.js check <assets.md> [--platform github|gitlab]\n       assets.js upload <file>   (GitLab)\n       assets.js platform");
    return 2;
  }
  const options = platformOf(args) === "gitlab" ? { platform: "gitlab", origin: originBase() } : {};
  const { problems, notes, count } = checkAssets(fs.readFileSync(file, "utf8"), options);
  for (const note of notes) console.error("NOTE: " + note);
  if (problems.length) {
    console.error("NOT READY TO POST: " + file + "\n- " + problems.join("\n- "));
    return 1;
  }
  console.error("OK: " + count + " assets in " + file);
  return 0;
}

module.exports = { checkAssets, originBase, originPlatform };

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error("ERROR: " + e.message); process.exitCode = 1; }
}
