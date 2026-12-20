#!/usr/bin/env node
/* Review Assets check: is a post ready to go up? Node 18+, no
   dependencies.

     node assets.js check <assets.md>

   Prints the problems and exits 1, or prints OK and exits 0. Assets hosted
   outside GitHub are allowed but noted: the Assets tab loads them only
   after a reviewer clicks. */
"use strict";
const fs = require("fs");

// Types by file extension, as the Guided PR Tabs extension reads them.
const KNOWN = /\.(png|jpe?g|gif|webp|svg|avif|mp4|webm|mov|html?|md|markdown|pdf|txt|log|json|zip)([?#]|$)/i;
const UPLOAD = /^https:\/\/github\.com\/user-attachments\/assets\/[\w-]+$/;
const GITHUB_HOST = /^https:\/\/(github\.com|[\w.-]+\.githubusercontent\.com)\//;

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

function checkAssets(markdown) {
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
    if (!/^https:\/\//.test(asset.src)) { problems.push(name + ": " + asset.src + " is not a hosted https URL (no local paths)"); continue; }
    if (seen.has(asset.src)) problems.push(name + ": " + asset.src + " appears twice");
    seen.add(asset.src);
    const typed = KNOWN.test(asset.src) || asset.kind === "image" || (asset.kind === "url" && UPLOAD.test(asset.src));
    if (!typed) problems.push(name + ": " + asset.src + " has no known file type, so it would be an ordinary link (see the extension table)");
    if (!GITHUB_HOST.test(asset.src)) notes.push(name + " is hosted outside GitHub: reviewers load it with a click (tell the user)");
  }
  if (waiting) problems.push(waiting + " has no caption under it");
  if (!count) problems.push("no assets under \"## Assets\"");
  return { problems, notes, count };
}

function main(argv) {
  const [command, file] = argv;
  if (command !== "check" || !file) {
    console.error("usage: assets.js check <assets.md>");
    return 2;
  }
  const { problems, notes, count } = checkAssets(fs.readFileSync(file, "utf8"));
  for (const note of notes) console.error("NOTE: " + note);
  if (problems.length) {
    console.error("NOT READY TO POST: " + file + "\n- " + problems.join("\n- "));
    return 1;
  }
  console.error("OK: " + count + " assets in " + file);
  return 0;
}

module.exports = { checkAssets };

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error("ERROR: " + e.message); process.exitCode = 1; }
}
