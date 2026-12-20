#!/usr/bin/env node
/* Review Guide tools: number a pull request's diff for writing a Guide,
   finish a written Guide (exact Files changed links, checked ranges, the
   "Guide for commit" line), and post it once it checks. Node 18+, no
   dependencies; talks to GitHub through the gh CLI, to GitLab through glab.

     node guide.js diff     [<pr>] [--out <file>]
     node guide.js finish   <draft.md> [<pr>] [--out <file>] [--by "<tool>, <model>"]
     node guide.js check    <guide.md> [<pr>]     (is it ready to post?)
     node guide.js post     <guide.md> [<pr>]     (check, then post as a new comment)
     node guide.js previous [<pr>]                (the newest Guide the extension shows)

   <pr> is a number or URL; without it, the CLI uses the current branch's
   PR (GitLab: merge request). The platform comes from --platform github|
   gitlab, else from a PR URL, else from the origin remote: GitLab when
   its host has gitlab in its name or glab is signed in to it, GitHub
   otherwise (github.com, Enterprise, SSH host aliases). `guide.js
   platform` prints it.
   Offline (tests): --diff <file> --head <sha> --files-url <url> replace
   the gh calls (not for post).

   The Guided PR Tabs helper (native/guided-pr-agent.js) uses the same
   functions, so the skill and the extension's "Generate Guide locally"
   write identical Guides. */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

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

function headerPath(rest) {
  const quoted = rest.includes('"') && rest.match(/^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/);
  const plain = rest.match(/^a\/(.*) b\/(.*)$/);
  return quoted ? unquotePath(quoted[2]).replace(/^b\//, "") : plain ? plain[2] : null;
}

/* The files of a unified diff by path: each with its header lines, its
   lines ({ type "+", "-" or " ", text, oldLine, newLine, hunk }), the
   last changed line on each side, and whether it is removed or binary. */
function diffFiles(diff) {
  const files = {};
  let file = null;
  let hunk = null;
  let oldLine = 0;
  let newLine = 0;
  for (const raw of String(diff).split("\n")) {
    if (raw.startsWith("diff --git ")) {
      const path = headerPath(raw.slice(11));
      file = path ? { path, diffLine: raw, header: [], lines: [], maxNew: 0, maxOld: 0, removed: false, binary: false } : null;
      if (file) files[path] = file;
      hunk = null;
      continue;
    }
    if (!file) continue;
    const h = raw.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (h) {
      oldLine = +h[1];
      newLine = +h[3];
      hunk = { header: raw, oldStart: oldLine, newStart: newLine };
      file.maxOld = Math.max(file.maxOld, oldLine + (h[2] === undefined ? 1 : +h[2]) - 1);
      file.maxNew = Math.max(file.maxNew, newLine + (h[4] === undefined ? 1 : +h[4]) - 1);
      continue;
    }
    if (!hunk) {
      if (raw.startsWith("deleted file")) file.removed = true;
      if (/^(Binary files|GIT binary patch)/.test(raw)) file.binary = true;
      if (/^(---|\+\+\+|new file|deleted file|rename|Binary)/.test(raw)) file.header.push(raw);
      continue;
    }
    const type = raw[0];
    if (type === "+") file.lines.push({ type, text: raw.slice(1), oldLine: null, newLine: newLine++, hunk });
    else if (type === "-") file.lines.push({ type, text: raw.slice(1), oldLine: oldLine++, newLine: null, hunk });
    else if (type === " ") file.lines.push({ type, text: raw.slice(1), oldLine: oldLine++, newLine: newLine++, hunk });
  }
  return files;
}

/* The line number a range uses for line i: its new-file number, or the
   old one in a removed file. A line without one (a deletion in a changed
   file) counts with the next numbered line of its hunk, or the previous
   one at the hunk's end: "-old / +new" at line 22 are both line 22. The
   extension's claimRange (extension/src/core.js) counts the same way. */
function rangeLine(file, i) {
  const key = file.removed ? "oldLine" : "newLine";
  const lines = file.lines;
  if (lines[i][key] != null) return lines[i][key];
  for (let j = i + 1; j < lines.length && lines[j].hunk === lines[i].hunk; j++) if (lines[j][key] != null) return lines[j][key];
  for (let k = i - 1; k >= 0 && lines[k].hunk === lines[i].hunk; k--) if (lines[k][key] != null) return lines[k][key];
  return file.removed ? lines[i].hunk.oldStart : lines[i].hunk.newStart;
}

/* The diff with every line labelled by the number a range uses for it:
   R<n> (L<n> in a removed file). A deleted line carries the number of the
   line it counts with. */
function annotateDiff(diff) {
  const out = [];
  for (const file of Object.values(diffFiles(diff))) {
    const side = file.removed ? "L" : "R";
    out.push("", file.diffLine, ...file.header);
    let hunk = null;
    file.lines.forEach((line, i) => {
      if (line.hunk !== hunk) { hunk = line.hunk; out.push(hunk.header); }
      out.push((side + rangeLine(file, i)).padEnd(7) + (line.type === " " ? " " : line.type) + " " + line.text);
    });
  }
  return out.join("\n").trim() + "\n";
}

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

/* "R3–R7, R12" for line numbers. */
function spans(numbers, side) {
  const sorted = Array.from(new Set(numbers)).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    out.push(side + sorted[i] + (j > i ? "\u2013" + side + sorted[j] : ""));
    i = j;
  }
  return out.join(", ");
}

/* Every changed line in exactly one block: which changed lines no block
   covers, and which several blocks cover. refs: { block, path, start,
   end } (start null for a whole file). */
/* Changed lines a Guide need not cover: blank lines, whitespace-only
   changes (a deleted and an added line of one change that differ only in
   whitespace, in the same order) and imports. Same rules as the
   extension's core.js (ignoredLines); keep the two in step.
   lines: a diff file's lines; side(line): "-", "+" or " "; filePath: which
   multi-line imports apply, and whether indentation matters. Returns
   { index: true }. */
const IMPORT_RE = [
  /^import\s+(?:type\s+)?(?:[\w$*{}\s,]+\s+from\s+)?['"][^'"]+['"];?$/,
  /^(?:const|let|var)\s+[\w${}\s,:]+=\s*require\(\s*['"][^'"]+['"]\s*\)(?:\.[\w$]+)*;?$/,
  /^import\s+(?:static\s+)?[\w.*]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*;?$/,
  /^import\s+[\w.]+\s+"[^"]+"$/,
  /^from\s+[\w.]+\s+import\s+[^(]+$/,
  /^from\s+[\w.]+\s+import\s*\(.*\)$/,
  /^(?:pub\s+)?use\s+[\w:\\{}*,\s]+;$/,
  /^using\s+(?:static\s+)?[\w.]+(?:\s*=\s*[\w.<>]+)?;$/,
  /^#\s*include\s*[<"][^>"]+[>"]$/,
  /^(?:require|require_relative|include|include_once|require_once)\s*\(?\s*['"][^'"]+['"]\s*\)?;?$/,
  /^@import\s.+;$/,
];
// [start, end, files]: a multi-line import, only in files of its language.
const IMPORT_BLOCKS = [
  [/^import\s+(?:type\s+)?\{[^}]*$/, /\}\s*from\s+['"][^'"]+['"];?$/, /\.(?:[cm]?[jt]sx?|vue|svelte)$/],
  [/^from\s+[\w.]+\s+import\s*\($/, /^\)$/, /\.pyi?$/],
  [/^import\s*\($/, /^\)$/, /\.go$/],
  [/^(?:pub\s+)?use\s+[\w:]+::\{[^}]*$/, /^\};$/, /\.rs$/],
];
// A line inside an import block: names, paths, aliases and commas.
const IMPORT_ENTRY_RE = /^[\w$*{}\s,"'.\/:@-]*$/;
// Indentation is meaning here: only trailing whitespace is noise.
const INDENTED_RE = /\.(?:py|pyi|ya?ml|coffee|pug|haml|sass|styl)$|(?:^|\/)(?:GNU)?[Mm]akefile$|\.mk$/;
function ignoredLines(lines, side, filePath) {
  var ignored = {};
  var file = String(filePath || "");
  var blocks = IMPORT_BLOCKS.filter(function (b) { return b[2].test(file); });
  // Imports, read on each side of the diff (old: context and deletions;
  // new: context and additions). A block counts only once it ends, and
  // a line that is no import entry ends it as no import.
  ["-", "+"].forEach(function (mine) {
    var open = null;
    var hunk = null;
    function mark(k) { if (side(lines[k]) === mine) ignored[k] = true; }
    lines.forEach(function (line, k) {
      var s = side(line);
      if (s !== " " && s !== mine) return;
      if (line.hunk !== hunk) { hunk = line.hunk; open = null; }
      var text = line.text.trim();
      if (open) {
        if (open.end.test(text)) { open.lines.concat([k]).forEach(mark); open = null; return; }
        if (IMPORT_ENTRY_RE.test(text)) { open.lines.push(k); return; }
        open = null;
      }
      if (IMPORT_RE.some(function (re) { return re.test(text); })) { mark(k); return; }
      for (var b = 0; b < blocks.length; b++) {
        if (blocks[b][0].test(text)) { open = { end: blocks[b][1], lines: [k] }; return; }
      }
    });
  });
  // Blank lines; and in each run of changes, deleted and added lines
  // equal but for whitespace, matched in order (a swap is a change).
  var strict = INDENTED_RE.test(file);
  function squash(text) {
    return strict ? text.replace(/\s+$/, "").replace(/(\S)\s+/g, "$1 ") : text.trim().replace(/\s+/g, " ");
  }
  for (var i = 0; i < lines.length; i++) {
    if (side(lines[i]) === " ") continue;
    var start = i;
    while (i + 1 < lines.length && side(lines[i + 1]) !== " " && lines[i + 1].hunk === lines[start].hunk) i++;
    var del = [];
    var add = [];
    for (var k = start; k <= i; k++) {
      if (!lines[k].text.trim()) { ignored[k] = true; continue; }
      (side(lines[k]) === "-" ? del : add).push(k);
    }
    matchInOrder(del.map(function (d) { return squash(lines[d].text); }), add.map(function (a) { return squash(lines[a].text); }))
      .forEach(function (pair) { ignored[del[pair[0]]] = true; ignored[add[pair[1]]] = true; });
  }
  return ignored;
}
/* The longest matching of equal items of a and b that keeps both orders
   (a longest common subsequence), as [index in a, index in b] pairs.
   Equal ends are matched directly (a re-indented file is one long run);
   the table covers only the middle. Past MATCH_CELLS equal items pair up
   regardless of order (b's indexes may then go back): moved lines count
   as matched. */
const MATCH_CELLS = 4000000;
function matchInOrder(a, b) {
  var pairs = [];
  var lo = 0;
  var hiA = a.length;
  var hiB = b.length;
  while (lo < hiA && lo < hiB && a[lo] === b[lo]) { pairs.push([lo, lo]); lo++; }
  var tail = [];
  while (hiA > lo && hiB > lo && a[hiA - 1] === b[hiB - 1]) { hiA--; hiB--; tail.unshift([hiA, hiB]); }
  var n = hiA - lo;
  var m = hiB - lo;
  if (n && m) {
    if ((n + 1) * (m + 1) > MATCH_CELLS) {
      // Too large for the table: equal items pair up in order of
      // appearance, whatever moved (a moved line in a reformatted file
      // of thousands of lines counts as reformatted).
      var waiting = Object.create(null);
      for (var h = lo; h < hiB; h++) (waiting[b[h]] = waiting[b[h]] || []).push(h);
      for (var g = lo; g < hiA; g++) {
        var queue = waiting[a[g]];
        if (queue && queue.length) pairs.push([g, queue.shift()]);
      }
      pairs.sort(function (p, q) { return p[0] - q[0]; });
    } else {
      var table = [];
      for (var x = 0; x <= n; x++) table.push(new Int32Array(m + 1));
      for (x = n - 1; x >= 0; x--) {
        for (var y = m - 1; y >= 0; y--) {
          table[x][y] = a[lo + x] === b[lo + y] ? table[x + 1][y + 1] + 1 : Math.max(table[x + 1][y], table[x][y + 1]);
        }
      }
      x = 0; y = 0;
      while (x < n && y < m) {
        if (a[lo + x] === b[lo + y]) { pairs.push([lo + x, lo + y]); x++; y++; }
        else if (table[x + 1][y] >= table[x][y + 1]) x++;
        else y++;
      }
    }
  }
  return pairs.concat(tail);
}
function coverage(files, refs) {
  let total = 0;
  let covered = 0;
  const unassigned = [];
  const overlaps = [];
  let overlapLines = 0;
  for (const file of Object.values(files)) {
    const mine = refs.filter((r) => r.path === file.path);
    const side = file.removed ? "L" : "R";
    // A binary file has no lines (and no count, as in the extension): a
    // link to it is enough.
    if (file.binary && !file.lines.length) {
      if (!mine.length) unassigned.push(file.path + " (binary) is in no block");
      continue;
    }
    const left = [];
    const shared = {}; // "A» and «B" -> line numbers
    const ignored = ignoredLines(file.lines, (line) => line.type, file.path);
    file.lines.forEach((line, i) => {
      if (line.type === " " || ignored[i]) return;
      total++;
      const n = rangeLine(file, i);
      const owners = Array.from(new Set(mine.filter((r) => r.start == null || (n >= r.start && n <= r.end)).map((r) => r.block)));
      if (!owners.length) { left.push(n); return; }
      covered++;
      if (owners.length > 1) (shared[owners.join("\u00BB and \u00AB")] = shared[owners.join("\u00BB and \u00AB")] || []).push(n);
    });
    if (left.length) unassigned.push(file.path + " " + spans(left, side) + " in no block");
    for (const [names, numbers] of Object.entries(shared)) {
      overlapLines += numbers.length;
      overlaps.push(file.path + " " + spans(numbers, side) + " in more than one block: \u00AB" + names + "\u00BB");
    }
  }
  return { total, covered, unassigned, overlaps, overlapLines };
}

/* A GitLab merge request's Changes tab (…/-/merge_requests/N/diffs), as
   opposed to GitHub's Files changed. */
const GITLAB_DIFFS_RE = /\/-\/merge_requests\/\d+\/diffs$/;

/* The link to a file and range in the PR's diff, as the platform's own
   line links write it. GitHub: #diff-<sha256 of the path>R<start>-R<end>.
   GitLab has no ranges: ?file_path=<path>#line_<sha1 of the path, 9
   digits>_A<start> (an added line; _<old line> for others), the link
   text giving the range. info: the file from diffFiles. */
function diffLink(base, file, info, start, end) {
  if (GITLAB_DIFFS_RE.test(base)) {
    const link = base + "?file_path=" + encodeURIComponent(file);
    if (start == null) return link;
    const hash = crypto.createHash("sha1").update(file).digest("hex").slice(0, 9);
    const row = info.lines.find((l) => (info.removed ? l.oldLine === start : l.newLine === start));
    const id = info.removed ? String(start) : row && row.type !== "+" && row.oldLine != null ? String(row.oldLine) : "A" + start;
    return link + "#line_" + hash + "_" + id;
  }
  const anchor = base + "#diff-" + crypto.createHash("sha256").update(file).digest("hex");
  if (start == null) return anchor;
  const side = info.removed ? "L" : "R";
  return anchor + side + start + (end !== start ? "-" + side + end : "");
}

/* The agent's answer as the posted Guide: from "## Guide" on, with every
   "Changes:" link rewritten to the platform's own diff link for its file
   and range (diffLink: what the extension reads), and a "Guide for
   commit" line. Ranges are checked
   against the diff, and the coverage of changed lines is measured; a
   Guide without one usable range is refused. files: diffFiles(diff). */
function extractGuide(output, headSha, files, toolId, model, filesUrl) {
  let text = String(output || "").replace(/\r\n?/g, "\n");
  const start = text.search(/^## Guide\s*$/m);
  if (start === -1) throw new Error("The agent's answer has no \"## Guide\" heading.");
  text = text.slice(start)
    // Old-style metadata sections and earlier commit lines are not kept:
    // only lines that are one, not text that mentions them.
    .replace(/^ {0,3}<details\b[\s\S]*?<\/details>[^\n]*$/gim, "")
    .replace(/^\s*(?:<sub>\s*)?Guide (?:for|written for) commit\b.*$/gim, "");
  const base = filesUrl || "";
  const warnings = [];
  const refs = [];
  let block = null;
  let blocks = 0;
  text = text.split("\n").map((line) => {
    const heading = /^####\s+(.*?)\s*$/.exec(line);
    if (heading) { block = heading[1]; blocks++; return line; }
    if (/^#{1,3}\s/.test(line)) { block = null; return line; }
    const link = /^(\s*[-*+]\s+)\[([^\]\n]+)\]\(([^)\s]*)\)(.*)$/.exec(line);
    if (!link) return line;
    const [all, bullet, label, , after] = link;
    const name = label.split("\u00B7")[0].trim();
    const file = resolvePath(files, name);
    if (!file) { warnings.push(name + " is not part of the diff"); return all; }
    const range = /\blines?\s*(\d+)(?:\s*[-\u2013\u2014]\s*(\d+))?/i.exec(label);
    if (!range) {
      if (block) refs.push({ block, path: file, start: null, end: null });
      return bullet + "[" + file + "](" + diffLink(base, file, files[file]) + ")" + after;
    }
    const s = +range[1];
    const e = range[2] ? +range[2] : s;
    const info = files[file];
    const max = info.removed ? info.maxOld : info.maxNew;
    if (s < 1 || e < s) { warnings.push(file + " has an invalid range " + s + "\u2013" + e); return all; }
    if (s > max) { warnings.push(file + " range " + s + "\u2013" + e + " starts after the last changed line"); return all; }
    if (block) refs.push({ block, path: file, start: s, end: e });
    return bullet + "[" + file + " \u00B7 " + (s === e ? "line " + s : "lines " + s + "\u2013" + e) + "](" +
      diffLink(base, file, info, s, e) + ")" + after;
  }).join("\n");
  if (!blocks || !refs.length) {
    const error = new Error("The agent's Guide has no block with a usable line range.");
    error.detail = warnings.join("\n");
    throw error;
  }
  const by = toolId ? " \u00B7 " + toolId + (model ? ", " + model : "") : "";
  const guide = text.replace(/\n{3,}/g, "\n\n").trim() + "\n\n<sub>Guide for commit " + headSha + by + "</sub>\n";
  return { guide, warnings, blocks, coverage: coverage(files, refs) };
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

/* The PR's diff, head commit and Files changed URL (GitLab: Changes),
   with review()'s fields to post on it. */
function pullRequest(pr, args) {
  if (args.diff) {
    if (!args.head) throw new Error("--diff needs --head <sha>");
    return { diff: fs.readFileSync(args.diff, "utf8"), head: args.head, filesUrl: args["files-url"] || "" };
  }
  const r = review(pr, args);
  if (r.platform === "gitlab") {
    return Object.assign(r, { diff: glab(["mr", "diff", ...r.target.args, "--raw"], r.target.env),
      head: (r.info.diff_refs && r.info.diff_refs.head_sha) || r.info.sha, filesUrl: r.url + "/diffs" });
  }
  return Object.assign(r, { diff: gh(["pr", "diff", r.url]), head: r.info.headRefOid, filesUrl: r.url + "/files" });
}

function write(text, out) {
  if (out) fs.writeFileSync(out, text);
  else process.stdout.write(text);
}

const USAGE = "usage:\n  guide.js diff [<pr>] [--out <file>]\n  guide.js finish <draft.md> [<pr>] [--out <file>] [--by \"<tool>, <model>\"]\n" +
  "  guide.js check <guide.md> [<pr>]\n  guide.js post <guide.md> [<pr>]\n  guide.js previous [<pr>]\n  guide.js platform [<pr>]   (github or gitlab)\n  [--platform github|gitlab]";

function main(argv) {
  const args = parseArgs(argv);
  const [command, ...rest] = args._;
  if (command === "diff") {
    const pr = pullRequest(rest[0], args);
    if (!pr.diff.trim()) throw new Error("The pull request has no changes.");
    write(annotateDiff(pr.diff), args.out);
    if (args.out) console.error("Numbered diff written to " + args.out + " (head " + pr.head + ")");
    return 0;
  }
  if (command === "finish") {
    if (!rest[0]) throw new Error("usage: guide.js finish <draft.md> [<pr>]");
    const pr = pullRequest(rest[1], args);
    const by = (args.by || "").split(",").map((x) => x.trim());
    let result;
    try {
      result = extractGuide(fs.readFileSync(rest[0], "utf8"), pr.head, diffFiles(pr.diff), by[0], by[1], pr.filesUrl);
    } catch (e) {
      console.error("NOT FINISHED: " + e.message + (e.detail ? "\n" + e.detail : ""));
      return 1;
    }
    const problems = problemsOf(result);
    if (problems.length) {
      console.error("NOT FINISHED (" + coverageLine(result) + "): fix the draft, then run finish again:\n- " + problems.join("\n- "));
      return 1;
    }
    write(result.guide, args.out);
    console.error("OK: " + result.blocks + " blocks, all " + result.coverage.total + " changed lines each in one block, commit " + pr.head + (args.out ? ", written to " + args.out : ""));
    return 0;
  }
  if (command === "platform") {
    process.stdout.write(platformOf(rest[0], args) + "\n");
    return 0;
  }
  if (command === "previous") {
    const post = previousPost(rest[0], "Guide", args);
    process.stdout.write(post ? "Newest Guide: " + post.author + ", " + post.at + "\n\n" + post.body + "\n" : "No earlier Guide.\n");
    return 0;
  }
  if (command === "check" || command === "post") {
    if (!rest[0]) throw new Error("usage: guide.js " + command + " <guide.md> [<pr>]");
    // A post is checked against the PR itself, never an offline diff.
    if (command === "post" && args.diff) throw new Error("post reads the PR itself: drop --diff");
    const pr = pullRequest(rest[1], args);
    const problems = checkGuide(fs.readFileSync(rest[0], "utf8"), pr);
    if (problems.length) {
      console.error((command === "post" ? "NOT POSTED, not ready: " : "NOT READY TO POST: ") + rest[0] + "\n- " + problems.join("\n- ") +
        (command === "post" ? "\nFix the draft, run guide.js finish again, and post the file it writes." : ""));
      return 1;
    }
    if (command === "check") {
      console.error("OK: " + rest[0] + " is a finished Guide for the PR's head commit");
      return 0;
    }
    process.stdout.write(postComment(pr, rest[0]) + "\n");
    return 0;
  }
  console.error(USAGE);
  return 2;
}

/* Links that do not resolve, changed lines in no block or in several. */
function problemsOf(result) {
  return result.warnings.concat(result.coverage.unassigned, result.coverage.overlaps);
}

function coverageLine(result) {
  return result.coverage.covered + " of " + result.coverage.total + " changed lines in a block";
}

const FOOTER_RE = /^<sub>Guide for commit ([0-9a-f]{7,40})(?: \u00B7 ([^,<]*)(?:, ([^<]*))?)?<\/sub>\s*$/m;

/* Why text is not a finished Guide for this PR, if it is not: finish must
   have written it for the PR's current head, and finishing it again must
   change nothing. pr: { diff, head, filesUrl }. */
function checkGuide(text, pr) {
  const footer = FOOTER_RE.exec(text);
  if (!footer) return ["no \"Guide for commit\" line: post only what guide.js finish wrote"];
  if (footer[1] !== pr.head) return ["written for commit " + footer[1] + ", but the PR head is " + pr.head + ": number the diff again and update the Guide"];
  let result;
  try {
    result = extractGuide(text, pr.head, diffFiles(pr.diff), footer[2], footer[3], pr.filesUrl);
  } catch (e) {
    return [e.message].concat(e.detail ? e.detail.split("\n") : []);
  }
  const problems = problemsOf(result);
  const tidy = (s) => s.replace(/[ \t]+$/gm, "").trim();
  if (!problems.length && tidy(result.guide) !== tidy(text.slice(text.search(/^## Guide\s*$/m)))) {
    problems.push("the links are not finished (anchors missing or not matching their text): run guide.js finish on the draft");
  }
  if (problems.length) problems.unshift(coverageLine(result));
  return problems;
}

module.exports = { ignoredLines, annotateDiff, unquotePath, diffFiles, diffLink, extractGuide, checkGuide, platformOf, originPlatform, gitlabTarget };

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error("ERROR: " + e.message); process.exitCode = 1; }
}
