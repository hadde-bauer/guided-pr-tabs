#!/usr/bin/env node
/* PreToolUse hook (Bash) of the pr-review-asset skill: blocks posting
   Review Assets that `assets.js check` rejects. (Skills cannot share
   files, so the command parsing repeats pr-review-guide's hook.) Reads the hook's JSON from
   stdin; exit 2 blocks the command and stderr tells the agent why, exit 0
   lets it run. Commands that post no Assets pass untouched. */
"use strict";
const fs = require("fs");
const path = require("path");
const { checkAssets } = require("./assets.js");

const ASSETS = /(^|\n)## Assets[ \t]*(\r?\n|$)/;

/* Shell words of a command line: quotes and backslashes, no expansion. */
function words(command) {
  const out = [];
  let word = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (/\s/.test(ch)) { if (word !== null) out.push(word); word = null; continue; }
    if (/[;&|]/.test(ch)) { if (word !== null) out.push(word); word = null; out.push(ch); continue; }
    word = word || "";
    if (ch === "'") { const end = command.indexOf("'", i + 1); word += command.slice(i + 1, end < 0 ? undefined : end); i = end < 0 ? command.length : end; }
    else if (ch === '"') {
      let j = i + 1;
      for (; j < command.length && command[j] !== '"'; j++) word += command[j] === "\\" && /["\\$`]/.test(command[j + 1]) ? command[++j] : command[j];
      i = j;
    } else if (ch === "\\") word += command[++i] || "";
    else word += ch;
  }
  if (word !== null) out.push(word);
  return out;
}

/* The comments a command posts: { body (text, or null if unreadable),
   target (PR number or URL, or null for the current branch), repo }. */
function posts(command, cwd) {
  const all = words(command);
  const found = [];
  for (let i = 0; i < all.length; i++) {
    if (all[i] !== "gh") continue;
    const args = [];
    for (let j = i + 1; j < all.length && !/^[;&|]$/.test(all[j]); j++) args.push(all[j]);
    const value = (names) => { const k = args.findIndex((a) => names.includes(a)); return k >= 0 ? args[k + 1] : undefined; };
    const prefixed = (prefix) => { const a = args.find((x) => x.startsWith(prefix)); return a && a.slice(prefix.length); };
    const read = (file) => {
      if (file === "-") return null;
      try { return fs.readFileSync(path.resolve(cwd, file), "utf8"); } catch (e) { return null; }
    };
    const repo = value(["--repo", "-R"]) || prefixed("--repo=");
    if ((args[0] === "pr" || args[0] === "issue") && args[1] === "comment") {
      const file = value(["--body-file", "-F"]) || prefixed("--body-file=");
      const inline = value(["--body", "-b"]) || prefixed("--body=");
      const target = args[2] && !args[2].startsWith("-") ? args[2] : null;
      found.push({ body: file !== undefined ? read(file) : inline !== undefined ? inline : null, target, repo });
    } else if (args[0] === "api" && args.some((a) => /\/(issues|pulls)\/(\d+\/)?comments\b/.test(a))) {
      const endpoint = args.find((a) => /\/(issues|pulls)\/(\d+\/)?comments\b/.test(a));
      const pr = /repos\/([^/]+\/[^/]+)\/(?:issues|pulls)\/(\d+)\/comments/.exec(endpoint);
      const field = args.map((a, k) => (/^-[fF]$|^--(raw-)?field$/.test(args[k - 1] || "") ? a : null)).find((a) => a && a.startsWith("body="));
      const body = field === undefined ? null : field.startsWith("body=@") ? read(field.slice(6)) : field.slice(5);
      found.push({ body, target: pr ? "https://github.com/" + pr[1] + "/pull/" + pr[2] : "unknown", repo: null });
    }
  }
  return found;
}

function decide(input) {
  const command = (input.tool_input && input.tool_input.command) || "";
  if (!/\bgh\b/.test(command)) return null;
  for (const post of posts(command, input.cwd || process.cwd())) {
    if (post.body === null) {
      if (ASSETS.test(command)) return "Write the Assets post to a file and post it with --body-file, so it can be checked first.";
      continue;
    }
    if (!ASSETS.test(post.body)) continue;
    if (post.target === "unknown") return "Post Assets as a new PR comment (gh pr comment --body-file), not by editing an existing comment.";
    const { problems } = checkAssets(post.body);
    if (problems.length) {
      return "These Assets are not ready to post:\n- " + problems.join("\n- ") + "\nFix the post and check it again with assets.js check.";
    }
  }
  return null;
}

module.exports = { words, posts, decide };

if (require.main === module) {
  let input = "";
  process.stdin.on("data", (d) => { input += d; });
  process.stdin.on("end", () => {
    let reason = null;
    try { reason = decide(JSON.parse(input || "{}")); } catch (e) {
      // Fail closed only for what could be a post: never block other work.
      if (/\bgh\b[\s\S]*\bcomments?\b/.test(input)) reason = "The Assets post check failed (" + e.message + "). Try again.";
    }
    if (reason) { process.stderr.write("pr-review-asset: " + reason + "\n"); process.exitCode = 2; }
  });
}
