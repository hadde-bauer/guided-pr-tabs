#!/usr/bin/env node
/* Review Assets tools. Node 18+, no dependencies.

     node assets.js check    <assets.md> [--platform github|gitlab]
     node assets.js post     <assets.md> [<pr>]  (check, then post as a new comment)
     node assets.js previous [<pr>]              (the newest Assets the extension shows)
     node assets.js upload   <file>              (GitLab: upload to the project)
     node assets.js platform [<pr>]              (prints github or gitlab)

   check prints the problems and exits 1, or prints OK and exits 0. Assets
   hosted outside GitHub (GitLab: outside the project's GitLab) are allowed
   but noted: the Assets tab loads them only after a reviewer clicks.
   post runs the same check and posts only a post that passes, printing
   the comment URL. upload sends a file to the merge request's project
   with glab and prints the URL to use (/uploads/<hash>/<name>).
   <pr> is a number or URL; without it, the current branch's PR (GitLab:
   merge request). The platform comes from --platform, else from a PR
   URL, else from the origin remote: GitLab when its host has gitlab in
   its name or glab is signed in to it, GitHub otherwise (github.com,
   Enterprise, SSH host aliases). `assets.js platform` prints it. */
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

// Types by file extension, as the Guided PR Tabs extension reads them.
const KNOWN = /\.(png|jpe?g|gif|webp|svg|avif|mp4|webm|mov|html?|md|markdown|pdf|txt|log|json|zip)([?#]|$)/i;
const UPLOAD = /^https:\/\/github\.com\/user-attachments\/assets\/[\w-]+$/;
const GITHUB_HOST = /^https:\/\/(github\.com|[\w.-]+\.githubusercontent\.com)\//;
// GitLab writes uploads relative to the project: /uploads/<hash>/<name>.
const GITLAB_UPLOAD = /^\/uploads\/[0-9a-f]{8,}\/[^/\s]+$/;

/* The origin remote's web origin: https://host (http as the remote says,
   for a local instance), or null. */
function originBase(url) {
  url = url === undefined ? originUrl() : url;
  const web = /^(https?):\/\/(?:[^@/]+@)?([^/]+)/i.exec(url);
  if (web) return web[1].toLowerCase() + "://" + web[2].toLowerCase();
  const ssh = /^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)/i.exec(url) || /^(?:[^@/]+@)?([^/:]+):/.exec(url);
  return ssh ? "https://" + ssh[1].toLowerCase() : null;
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

/* ---------- GitHub and GitLab: the same in guide.js and assets.js ----------
   (skills cannot share files; a test keeps the two copies identical) */

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) args[argv[i].slice(2)] = argv[++i];
    else args._.push(argv[i]);
  }
  return args;
}

const TRIES = 3;
const RETRY_MS = 3000;

/* Runs gh or glab, returning its output. A read is tried again on a 5xx
   answer (GitHub answers large diffs with an occasional 502/503); a post
   is not, so it never lands twice. */
function cli(tool, args, env, retry) {
  for (let attempt = 1; ; attempt++) {
    try {
      return execFileSync(tool, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
        env: Object.assign({}, process.env, { NO_COLOR: "1" }, env || {}) });
    } catch (e) {
      const why = e.code === "ENOENT" ? "the " + tool + " CLI is not installed" : String(e.stderr || e.stdout || e.message).trim();
      if (retry && attempt < TRIES && /HTTP 5\d\d|\b5\d\d (Internal|Bad Gateway|Service Unavailable|Gateway Time)/i.test(why)) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
        continue;
      }
      throw new Error(tool + " " + args.join(" ") + " failed: " + why);
    }
  }
}
const gh = (args) => cli("gh", args, null, true);
const glab = (args, env) => cli("glab", args, env, true);

function originUrl() {
  try {
    return execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch (e) { return ""; }
}

/* "github" or "gitlab": --platform, a PR URL, or the origin's host. */
function platformOf(pr, args) {
  if (args && args.platform) {
    if (!/^(github|gitlab)$/.test(args.platform)) throw new Error("--platform is github or gitlab");
    return args.platform;
  }
  if (pr && /\/-\/merge_requests\/\d+/.test(pr)) return "gitlab";
  if (pr && /^https:\/\/github\.com\//.test(pr)) return "github";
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

/* glab arguments naming a merge request: its number, a URL (with -R for
   its project), or nothing for the current branch's. */
function gitlabTarget(pr) {
  if (!pr) return { args: [], env: {} };
  const url = /^(https?:\/\/([^/]+)\/.+?)\/-\/merge_requests\/(\d+)/.exec(pr);
  if (url) return { args: [url[3], "-R", url[1]], env: { GITLAB_HOST: url[2] } };
  if (/^!?\d+$/.test(pr)) return { args: [pr.replace(/^!/, "")], env: {} };
  // A source branch, as glab takes it.
  if (/^[\w./-]+$/.test(pr) && !pr.startsWith("-")) return { args: [pr], env: {} };
  throw new Error("a merge request is a number, a branch or a URL: " + pr);
}

/* The PR (GitLab: merge request) a number, URL or nothing (the current
   branch's) names: { platform, url, info (gh pr view or glab mr view),
   target (gitlabTarget) }. */
function review(pr, args) {
  if (platformOf(pr, args) === "gitlab") {
    const target = gitlabTarget(pr);
    const info = JSON.parse(glab(["mr", "view", ...target.args, "-F", "json"], target.env));
    return { platform: "gitlab", url: info.web_url, info, target };
  }
  const info = JSON.parse(gh(["pr", "view", ...(pr ? [pr] : []), "--json", "url,headRefOid"]));
  return { platform: "github", url: info.url, info, target: null };
}

/* The newest post under "## <heading>" the extension would show: in the
   description or a comment by the PR author or a repository owner,
   member or collaborator (GitLab: the MR author or a member with
   Developer access or more). { author, at, body } or null. */
function previousPost(pr, heading, args) {
  const re = new RegExp("(^|\\n)## " + heading + "[ \\t]*(\\r?\\n|$)");
  let posts;
  if (platformOf(pr, args) === "gitlab") {
    const { info, target } = review(pr, args);
    const project = "projects/" + info.project_id;
    const lines = (out) => out.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
    const notes = lines(glab(["api", "--paginate", "--output", "ndjson", project + "/merge_requests/" + info.iid + "/notes?sort=asc&order_by=created_at&per_page=100"], target.env));
    let levels = {};
    try {
      for (const m of lines(glab(["api", "--paginate", "--output", "ndjson", project + "/members/all?per_page=100"], target.env))) levels[m.username] = m.access_level;
    } catch (e) { levels = {}; }
    const author = info.author && info.author.username;
    posts = [{ author, at: "description", body: info.description || "" }]
      .concat(notes.filter((n) => !n.system && n.type !== "DiffNote").map((n) => ({ author: n.author && n.author.username, at: n.created_at, body: n.body || "" })))
      .filter((p) => p.author === author || (levels[p.author] || 0) >= 30);
  } else {
    const info = JSON.parse(gh(["pr", "view", ...(pr ? [pr] : []), "--json", "author,body,comments"]));
    const author = info.author && info.author.login;
    posts = [{ author, at: "description", body: info.body || "" }]
      .concat((info.comments || []).filter((c) => (c.author && c.author.login) === author || /^(OWNER|MEMBER|COLLABORATOR)$/.test(c.authorAssociation))
        .map((c) => ({ author: c.author && c.author.login, at: c.createdAt, body: c.body || "" })));
  }
  posts = posts.filter((p) => re.test(p.body));
  return posts.length ? posts[posts.length - 1] : null;
}

/* Posts a file as a new comment (GitLab: note) on review()'s PR and
   returns the comment's URL. */
function postComment(pr, file) {
  const body = path.resolve(file);
  if (pr.platform === "gitlab") {
    const notes = "projects/" + pr.info.project_id + "/merge_requests/" + pr.info.iid + "/notes";
    const note = JSON.parse(cli("glab", ["api", "-X", "POST", notes, "-F", "body=@" + body], pr.target.env, false));
    return pr.url + "#note_" + note.id;
  }
  return cli("gh", ["pr", "comment", pr.url, "--body-file", body], null, false).trim();
}

/* ---------- end of the part shared by guide.js and assets.js ---------- */

/* Uploads a file to the current repository's GitLab project. */
function upload(file) {
  if (!fs.existsSync(file)) throw new Error("no such file: " + file);
  return JSON.parse(cli("glab", ["api", "-X", "POST", "projects/:id/uploads", "--form", "file=@" + file], null, false)).url;
}

/* Prints the check's notes and problems: whether the post is ready. */
function report(file, { problems, notes, count }, command) {
  for (const note of notes) console.error("NOTE: " + note);
  if (problems.length) {
    console.error((command === "post" ? "NOT POSTED, not ready: " : "NOT READY TO POST: ") + file + "\n- " + problems.join("\n- "));
    return false;
  }
  if (command === "check") console.error("OK: " + count + " assets in " + file);
  return true;
}

const USAGE = "usage: assets.js check <assets.md> [--platform github|gitlab]\n       assets.js post <assets.md> [<pr>]\n" +
  "       assets.js previous [<pr>]\n       assets.js upload <file>   (GitLab)\n       assets.js platform [<pr>]";

function main(argv) {
  const args = parseArgs(argv);
  const [command, file, pr] = args._;
  if (command === "platform") {
    process.stdout.write(platformOf(file, args) + "\n");
    return 0;
  }
  if (command === "previous") {
    const post = previousPost(file, "Assets", args);
    process.stdout.write(post ? "Newest Assets: " + post.author + ", " + post.at + "\n\n" + post.body + "\n" : "No earlier Assets.\n");
    return 0;
  }
  if (command === "upload" && file) {
    if (platformOf(null, args) !== "gitlab") throw new Error("upload is for GitLab; on GitHub ask the user to upload (see SKILL.md)");
    process.stdout.write(upload(file) + "\n");
    return 0;
  }
  if (command === "post" && file) {
    const text = fs.readFileSync(file, "utf8");
    const target = review(pr, args);
    // GitLab: uploads and URLs of the merge request's own instance.
    const options = target.platform === "gitlab" ? { platform: "gitlab", origin: new URL(target.url).origin } : {};
    if (!report(file, checkAssets(text, options), command)) return 1;
    process.stdout.write(postComment(target, file) + "\n");
    return 0;
  }
  if (command !== "check" || !file) {
    console.error(USAGE);
    return 2;
  }
  const options = platformOf(null, args) === "gitlab" ? { platform: "gitlab", origin: originBase() } : {};
  return report(file, checkAssets(fs.readFileSync(file, "utf8"), options), command) ? 0 : 1;
}

module.exports = { checkAssets, originBase, originPlatform };

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error("ERROR: " + e.message); process.exitCode = 1; }
}
