#!/usr/bin/env node
/* PreToolUse hook (Bash) of the pr-review-guide and pr-review-asset
   skills, active while the skill runs (one copy each, the same but
   SCRIPT): blocks every gh or glab command that writes a PR or MR
   comment, note, review or description, so posts go up only through the
   script's `post`, which checks them first (its gh and glab run inside
   node, unseen here). Reads the hook's JSON from stdin; exit 2 blocks the
   command, stderr saying why. */
"use strict";
const path = require("path");
const SCRIPT = path.join(__dirname, "assets.js");
const SHELL = /^((ba|z|da|k)?sh|eval)$/;

/* The simple commands of a shell line, as word lists: quotes removed,
   $(…) and `…` commands of their own, comments skipped, and heredoc
   bodies skipped unless a shell reads them. Shell -c and eval strings
   are read as commands too. */
function commands(line, out = []) {
  const start = out.length, stack = [], heredocs = [];
  let cmd = [], word = null, quote = null;
  const endWord = () => { if (word !== null) cmd.push(word); word = null; };
  const endCmd = () => { endWord(); if (cmd.length) out.push(cmd); cmd = []; };
  for (let i = 0; i < line.length; i++) {
    const c = line[i], top = stack[stack.length - 1];
    const doc = c === "<" && !quote && line[i - 1] !== "<" && /^<<(?!<)-?\s*(['"]?)([^\s'"<>;&|()]+)\1/.exec(line.slice(i, i + 200));
    if (quote === "'") { if (c === "'") quote = null; else word += c; }
    else if (c === "\\") word = (word || "") + (line[++i] || "");
    else if ((c === "$" && line[i + 1] === "(") || (c === "`" && !(top && top.close === "`"))) {
      stack.push({ cmd, word: (word || "") + "$", quote, close: c === "$" ? ")" : "`" });
      i += c === "$" ? 1 : 0; cmd = []; word = null; quote = null;
    } else if (top && !quote && c === top.close) { endCmd(); ({ cmd, word, quote } = stack.pop()); }
    else if (quote === '"') { if (c === '"') quote = null; else word += c; }
    else if (c === '"' || c === "'") { quote = c; word = word || ""; }
    else if (doc) { endWord(); heredocs.push({ end: doc[2], shell: SHELL.test(path.basename(cmd[0] || "")) }); i += doc[0].length - 1; }
    else if (c === "#" && word === null) { const nl = line.indexOf("\n", i); i = nl < 0 ? line.length : nl - 1; }
    else if (c === "\n") {
      endCmd();
      for (const { end, shell } of heredocs.splice(0)) {
        const lines = line.slice(i + 1).split("\n");
        const k = lines.findIndex((l) => l.replace(/^\t+/, "") === end);
        const body = lines.slice(0, k < 0 ? lines.length : k).join("\n");
        if (shell) commands(body, out);
        i += k < 0 ? line.length : lines.slice(0, k + 1).join("\n").length + 1;
      }
    } else if (/[;&|()]/.test(c)) endCmd();
    else if (/\s/.test(c)) endWord();
    else word = (word || "") + c;
  }
  while (stack.length) { endCmd(); ({ cmd, word, quote } = stack.pop()); }
  endCmd();
  for (const [first, ...rest] of out.slice(start)) if (SHELL.test(path.basename(first))) rest.forEach((w) => commands(w, out));
  return out;
}

/* Whether a command runs gh or glab to write a comment, note, review or
   description. Reads pass (gh pr view, glab mr note list, GETs), and so
   do assets.js's uploads (projects/:id/uploads). */
function writes(cmd) {
  const at = cmd.findIndex((w) => /^(gh|glab)$/.test(path.basename(w)));
  if (at < 0) return false;
  const args = cmd.slice(at + 1);
  const words = args.filter((w, k) => !w.startsWith("-") && !/^(-R|--repo)$/.test(args[k - 1] || ""));
  if (path.basename(cmd[at]) === "gh" && /^(pr|issue)$/.test(words[0])) {
    if (/^(comment|edit|create|review)$/.test(words[1])) return true;
    // Closing or reopening with a comment posts it.
    if (/^(close|reopen)$/.test(words[1]) && args.some((w) => /^(-c|--comment)(=|$)|^-c./.test(w))) return true;
  }
  if (words[0] === "mr" && /^(note|comment|update|create)$/.test(words[1])) return !(words[1] === "note" && /^(draft )?list\b/.test(words.slice(2).join(" ")));
  if (words[0] !== "api") return false;
  const method = args.map((w, k) => (/^(-X|--method)$/.test(args[k - 1] || "") ? w : (/^(-X|--method=)(\w+)$/.exec(w) || [])[2])).filter(Boolean).pop();
  const fields = args.some((w) => /^(-[fF]|--(raw-)?field|--form|--input)(=|$)|^-[fF]./.test(w));
  if (!/^(POST|PUT|PATCH)$/i.test(method || (fields ? "POST" : "GET"))) return false;
  return words.slice(1).some((w) => /(^|\/)(comments|notes|discussions|draft_notes|pulls|merge_requests|issues)(\/|\?|$)/.test(w) ||
    (w === "graphql" && args.some((a) => /mutation|=@/.test(a))));
}

if (require.main === module) {
  let input = "";
  process.stdin.on("data", (d) => { input += d; });
  process.stdin.on("end", () => {
    let blocked;
    try { blocked = commands(String((JSON.parse(input || "{}").tool_input || {}).command || "")).some(writes); }
    catch (e) { blocked = /\b(gh|glab)\b[\s\S]*\b(api|comment|edit|create|review|note|update)\b/.test(input); } // fail closed
    if (!blocked) return;
    process.stderr.write(path.basename(path.dirname(__dirname)) + ": post with `node " + SCRIPT + " post <file> [<pr>]`, which checks the file " +
      "and posts it as a new comment. While this skill runs, other gh and glab writes to PR or MR comments, notes, reviews and descriptions are blocked.\n");
    process.exitCode = 2;
  });
}

module.exports = { commands, writes };
