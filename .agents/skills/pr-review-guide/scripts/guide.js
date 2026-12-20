#!/usr/bin/env node
/* Review Guide tools: number a pull request's diff for writing a Guide,
   and finish a written Guide (exact Files changed links, checked ranges,
   the "Guide for commit" line). Node 18+, no dependencies; talks to
   GitHub through the gh CLI.

     node guide.js diff   [<pr>] [--out <file>]
     node guide.js finish <draft.md> [<pr>] [--out <file>] [--by "<tool>, <model>"]
     node guide.js check  <guide.md> [<pr>]     (is it ready to post?)

   <pr> is a number or URL; without it, gh uses the current branch's PR.
   Offline (tests): --diff <file> --head <sha> --files-url <url> replace
   the gh calls.

   The Guided PR Tabs helper (native/guided-pr-agent.js) uses the same
   functions, so the skill and the extension's "Generate Guide locally"
   write identical Guides. */
"use strict";
const fs = require("fs");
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
   whitespace) and imports. Same rules as the extension's core.js
   (ignoredLines); keep the two in step. lines: a diff file's
   lines; side(line): "-", "+" or " ". Returns { index: true }. */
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
const IMPORT_BLOCKS = [
  [/^import\s+(?:type\s+)?\{[^}]*$/, /\}\s*from\s+['"][^'"]+['"];?$/],
  [/^from\s+[\w.]+\s+import\s*\($/, /\)$/],
  [/^import\s*\($/, /^\)$/],
  [/^(?:pub\s+)?use\s+[\w:]+::\{[^}]*$/, /\};$/],
];
function ignoredLines(lines, side) {
  var ignored = {};
  var i;
  // Imports, read on each side of the diff (old: context and deletions;
  // new: context and additions); a hunk starts outside any block.
  ["-", "+"].forEach(function (mine) {
    var end = null;
    var hunk = null;
    lines.forEach(function (line, k) {
      var s = side(line);
      if (s !== " " && s !== mine) return;
      if (line.hunk !== hunk) { hunk = line.hunk; end = null; }
      var text = line.text.trim();
      var isImport = false;
      if (end) {
        isImport = true;
        if (end.test(text)) end = null;
      } else if (IMPORT_RE.some(function (re) { return re.test(text); })) {
        isImport = true;
      } else {
        for (var b = 0; b < IMPORT_BLOCKS.length; b++) {
          if (IMPORT_BLOCKS[b][0].test(text)) { isImport = true; end = IMPORT_BLOCKS[b][1]; break; }
        }
      }
      if (isImport && s === mine) ignored[k] = true;
    });
  });
  // Blank lines, and whitespace-only changes within one run of changes.
  for (i = 0; i < lines.length; i++) {
    if (side(lines[i]) === " ") continue;
    var start = i;
    while (i + 1 < lines.length && side(lines[i + 1]) !== " " && lines[i + 1].hunk === lines[start].hunk) i++;
    var deleted = {};
    for (var k = start; k <= i; k++) {
      var squashed = lines[k].text.replace(/\s+/g, "");
      if (!squashed) { ignored[k] = true; continue; }
      if (side(lines[k]) === "-") (deleted[squashed] = deleted[squashed] || []).push(k);
      else if (deleted[squashed] && deleted[squashed].length) {
        ignored[k] = true;
        ignored[deleted[squashed].shift()] = true;
      }
    }
  }
  return ignored;
}
function coverage(files, refs) {
  let total = 0;
  let covered = 0;
  const unassigned = [];
  const overlaps = [];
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
    const ignored = ignoredLines(file.lines, (line) => line.type);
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
      overlaps.push(file.path + " " + spans(numbers, side) + " in more than one block: \u00AB" + names + "\u00BB");
    }
  }
  return { total, covered, unassigned, overlaps };
}

/* The agent's answer as the posted Guide: from "## Guide" on, with every
   "Changes:" link rewritten to GitHub's own Files changed link for its
   file and range (#diff-<sha256 of the path>R<start>-R<end>, the anchor the
   extension reads), and a "Guide for commit" line. Ranges are checked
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
    const anchor = base + "#diff-" + crypto.createHash("sha256").update(file).digest("hex");
    const range = /\blines?\s*(\d+)(?:\s*[-\u2013\u2014]\s*(\d+))?/i.exec(label);
    if (!range) {
      if (block) refs.push({ block, path: file, start: null, end: null });
      return bullet + "[" + file + "](" + anchor + ")" + after;
    }
    const s = +range[1];
    const e = range[2] ? +range[2] : s;
    const info = files[file];
    const max = info.removed ? info.maxOld : info.maxNew;
    if (s < 1 || e < s) { warnings.push(file + " has an invalid range " + s + "\u2013" + e); return all; }
    if (s > max) { warnings.push(file + " range " + s + "\u2013" + e + " starts after the last changed line"); return all; }
    if (block) refs.push({ block, path: file, start: s, end: e });
    const side = info.removed ? "L" : "R";
    return bullet + "[" + file + " \u00B7 " + (s === e ? "line " + s : "lines " + s + "\u2013" + e) + "](" +
      anchor + side + s + (e !== s ? "-" + side + e : "") + ")" + after;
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

/* ---------- command line ---------- */

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) args[a.slice(2)] = argv[++i];
    else args._.push(a);
  }
  return args;
}

// GitHub answers large diffs with an occasional 502/503: try again.
const GH_TRIES = 3;
const GH_RETRY_MS = 3000;

function gh(args) {
  for (let attempt = 1; ; attempt++) {
    try {
      return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      const why = e.code === "ENOENT" ? "the gh CLI is not installed" : String(e.stderr || e.message).trim();
      if (attempt < GH_TRIES && /HTTP 5\d\d/.test(why)) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, GH_RETRY_MS);
        continue;
      }
      throw new Error("gh " + args.join(" ") + " failed: " + why);
    }
  }
}

/* The PR's diff, head commit and Files changed URL. */
function pullRequest(pr, args) {
  if (args.diff) {
    if (!args.head) throw new Error("--diff needs --head <sha>");
    return { diff: fs.readFileSync(args.diff, "utf8"), head: args.head, filesUrl: args["files-url"] || "" };
  }
  const target = pr ? [pr] : [];
  const info = JSON.parse(gh(["pr", "view", ...target, "--json", "url,headRefOid"]));
  return { diff: gh(["pr", "diff", ...target]), head: info.headRefOid, filesUrl: info.url + "/files" };
}

function write(text, out) {
  if (out) fs.writeFileSync(out, text);
  else process.stdout.write(text);
}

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
  if (command === "check") {
    if (!rest[0]) throw new Error("usage: guide.js check <guide.md> [<pr>]");
    const problems = checkGuide(fs.readFileSync(rest[0], "utf8"), pullRequest(rest[1], args));
    if (problems.length) {
      console.error("NOT READY TO POST: " + rest[0] + "\n- " + problems.join("\n- "));
      return 1;
    }
    console.error("OK: " + rest[0] + " is a finished Guide for the PR's head commit");
    return 0;
  }
  console.error("usage:\n  guide.js diff [<pr>] [--out <file>]\n  guide.js finish <draft.md> [<pr>] [--out <file>] [--by \"<tool>, <model>\"]\n  guide.js check <guide.md> [<pr>]");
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

module.exports = { ignoredLines, annotateDiff, unquotePath, diffFiles, rangeLine, resolvePath, coverage, extractGuide, checkGuide, pullRequest };

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error("ERROR: " + e.message); process.exitCode = 1; }
}
