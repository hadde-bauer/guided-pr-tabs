#!/usr/bin/env node
/* PreToolUse hook (Bash) of the pr-review-guide and pr-review-asset
   skills, active while the skill runs (one copy each, the same but
   SCRIPT): blocks gh and glab commands that write a PR or MR comment,
   note, review or description, so posts go up only through the script's
   `post`, which checks them first (its gh and glab run inside node,
   unseen here). Reads the hook's JSON from stdin; exit 2 blocks the
   command, stderr saying why.

   Deliberately coarse: the command line is cut at shell operators,
   quotes, $( and backticks, and every piece that starts with gh or glab
   is checked. A write inside quotes (bash -c '…', "$(…)") is a piece of
   its own, so it is caught; text that merely mentions gh (a commit
   message) is not a piece that starts with it. */
"use strict";
const path = require("path");
const SCRIPT = path.join(__dirname, "assets.js");

const FLAGS = String.raw`(?:-\S+\s+(?:[^-\s]\S*\s+)?)*`; // options before the subcommand, e.g. --repo o/r
const GH = new RegExp(String.raw`^${FLAGS}(?:pr|issue)\s+${FLAGS}(?:comment|edit|create|review)\b`);
// Variables, wrappers (command, env, xargs, …) and a path before the CLI.
const WRAPPED = /^\s*(?:(?:[A-Za-z_]\w*=\S*|command|builtin|exec|env|sudo|doas|time|nohup|nice|timeout(?:\s+\S+)?|xargs)\s+(?:-\S+\s+)*)*(?:\S*\/)?(gh|glab)\s+([\s\S]*)$/;
const GLAB = new RegExp(String.raw`^${FLAGS}mr\s+${FLAGS}(?:note|update|create)\b`);

/* Whether one piece of a command line writes. whole: the full line (a
   GraphQL query is a piece of its own). */
function writes(piece, whole) {
  const m = WRAPPED.exec(piece);
  if (!m) return false;
  const [, cli, rest] = m;
  if (cli === "gh" && GH.test(rest)) return true;
  if (cli === "glab" && GLAB.test(rest)) return !/\bnote\s+(?:draft\s+)?list\b/.test(rest);
  if (!/^api\b/.test(rest) || /\/uploads\b/.test(rest)) return false;
  if (/\bgraphql\b/.test(rest)) return /\bmutation\b/.test(whole);
  const method = /(?:^|\s)(?:-X|--method)[\s=]*([A-Za-z]+)/.exec(rest);
  if (method) return /^(POST|PUT|PATCH)$/i.test(method[1]);
  return /\s(?:-[fF]|--(?:raw-)?field|--form|--input)(?:[\s=]|$)|\s-[fF]\S/.test(rest); // fields: a POST
}

function blocks(command) {
  const line = String(command);
  return line.split(/[;&|\n`()'"]|\$\(/).some((piece) => writes(piece, line));
}

if (require.main === module) {
  let input = "";
  process.stdin.on("data", (d) => { input += d; });
  process.stdin.on("end", () => {
    let blocked;
    try { blocked = blocks((JSON.parse(input || "{}").tool_input || {}).command || ""); }
    catch (e) { blocked = /\b(gh|glab)\b/.test(input); } // fail closed
    if (!blocked) return;
    process.stderr.write(path.basename(path.dirname(__dirname)) + ": post with `node " + SCRIPT + " post <file> [<pr>]`, which checks the file " +
      "and posts it as a new comment. While this skill runs, other gh and glab writes to PR or MR comments, notes, reviews and descriptions are blocked.\n");
    process.exitCode = 2;
  });
}

module.exports = { blocks, writes };
