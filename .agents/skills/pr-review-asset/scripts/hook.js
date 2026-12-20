#!/usr/bin/env node
/* PreToolUse hook (Bash) of the pr-review-asset skill: blocks posting
   Review Assets that `assets.js check` rejects. (Skills cannot share
   files, so the command parsing repeats pr-review-guide's hook.) Reads the hook's JSON from
   stdin; exit 2 blocks the command and stderr tells the agent why, exit 0
   lets it run. Commands that post no Assets pass untouched. */
"use strict";
const fs = require("fs");
const path = require("path");
const { checkAssets, originBase } = require("./assets.js");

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

/* ---------- glab (GitLab) ---------- */

/* A file a shell substitution reads: "$(cat f)" or "$(< f)". Anything
   else with $ or a backtick cannot be read: null. */
function substituted(value, read) {
  if (!/[`$]/.test(value)) return value;
  const m = /^(body=)?\$\(\s*(?:cat\s+(?:--\s+)?|<\s*)([^\s;&|()]+)\s*\)$/.exec(value);
  const text = m ? read(m[2]) : null;
  return text === null ? null : (m[1] || "") + text;
}

/* Words with an unquoted substitution split apart ("$(cat", "f)") joined. */
function joinSubstitutions(args) {
  const out = [];
  for (let k = 0; k < args.length; k++) {
    let a = args[k];
    while (/\$\([^)]*$/.test(a) && k + 1 < args.length) a += " " + args[++k];
    out.push(a);
  }
  return out;
}

/* What a glab command posts on a merge request: a new note ({ body,
   target: { project: ":id" | id or path | null, mr: number, branch or
   null, repo: -R value or null } }), or an edit or a reply (target
   "unknown"); body null when it cannot be read (stdin, an editor, a
   substitution). Draft notes count: they are published as notes. Notes
   on diff lines (--file, a position) are no posts. */
function glabPost(rawArgs, read) {
  const args = joinSubstitutions(rawArgs);
  const value = (names) => { const k = args.findIndex((a) => names.includes(a)); return k >= 0 ? args[k + 1] : undefined; };
  const prefixed = (prefix) => { const a = args.find((x) => x.startsWith(prefix)); return a && a.slice(prefix.length); };
  if (args[0] === "mr" && args[1] === "note") {
    const rest = args.slice(args[2] === "draft" ? 3 : 2);
    const sub = /^(create|update|delete|list|resolve|reopen|publish)$/.test(rest[0] || "") ? rest[0] : null;
    if (sub && sub !== "create" && sub !== "update") return null;
    if (args.some((a) => /^--(file|line|old-line)(=|$)/.test(a))) return null;
    const message = value(["-m", "--message"]) !== undefined ? value(["-m", "--message"]) : prefixed("--message=");
    const body = message === undefined ? null : substituted(message, read);
    if (sub === "update" || args.some((a) => /^--reply(=|$)/.test(a))) return { body, target: "unknown" };
    const flagged = new Set(["-m", "--message", "-R", "--repo", "--attach"]);
    // Not the MR: flags, their values, redirections (2>/dev/null, &>log, < f).
    const ids = rest.slice(sub ? 1 : 0).filter((a, k, all) => !/^(-|\d*[<>]|&>)/.test(a) && !/^\d*[<>]&?$|^&>$/.test(all[k - 1] || "") && !flagged.has(all[k - 1]));
    return { body, target: { project: null, mr: ids[0] || null, repo: value(["-R", "--repo"]) || prefixed("--repo=") || null } };
  }
  if (args[0] === "api") {
    // Notes, discussions (a note that starts a thread) and draft notes:
    // what the tabs read, unless they sit on a diff line (a position).
    const route = /^\/?projects\/([^/]+)\/merge_requests\/(\d+)\/(notes|discussions|draft_notes)(\/[^/?\s]+)?(\/[^/?\s]+)?/;
    const endpoint = args.find((a) => route.test(a));
    if (!endpoint) return null;
    const m = route.exec(endpoint);
    const values = (flag, eq) => args.filter((a, k) => flag.test(args[k - 1] || "") || eq.test(a)).map((a) => a.replace(eq, ""));
    // -F/--field/--form read "@file" (- for stdin); -f/--raw-field send it as text.
    const typed = values(/^-F$|^--field$|^--form$/, /^--(field|form)=/);
    const raw = values(/^-f$|^--raw-field$/, /^--raw-field=/);
    const fields = typed.concat(raw);
    const input = value(["--input"]) !== undefined ? value(["--input"]) : prefixed("--input=");
    const method = (value(["-X", "--method"]) || prefixed("--method=") || (fields.length || input !== undefined ? "POST" : "GET")).toUpperCase();
    if (method === "GET" || method === "DELETE") return null;
    if (fields.some((a) => /^position\b/.test(a))) return null;
    if (m[3] === "discussions" && m[4] && !m[5]) return null; // resolving a thread
    if (m[5] && m[5] !== "/notes") return null; // award emoji and the like
    if (m[3] === "draft_notes" && /publish/.test((m[4] || "") + (m[5] || ""))) return null; // publishing drafts checked before
    const key = m[3] === "draft_notes" ? "note" : "body";
    let body = null;
    if (input !== undefined) {
      const text = read(input);
      let json = null;
      try { json = text === null ? null : JSON.parse(text); } catch (e) { json = null; }
      if (json && json.position) return null;
      body = json && typeof json[key] === "string" ? json[key] : null;
    } else {
      const field = fields.find((a) => a.startsWith(key + "="));
      if (field === undefined) return null; // no text: no post (resolving, and the like)
      const v = field.slice(key.length + 1);
      body = typed.includes(field) && v.startsWith("@") ? read(v.slice(1)) : substituted(v, read);
    }
    if (method !== "POST" || m[4]) return { body, target: "unknown" };
    return { body, target: { project: decodeURIComponent(m[1]), mr: m[2], repo: null } };
  }
  return null;
}

/* The comments a command posts: { body (text, or null if unreadable),
   target (PR number or URL, or null for the current branch; GitLab: see
   glabPost), repo, platform ("gitlab" for glab) }. */
function posts(command, cwd) {
  const all = words(command);
  const found = [];
  for (let i = 0; i < all.length; i++) {
    if (all[i] !== "gh" && all[i] !== "glab") continue;
    const args = [];
    for (let j = i + 1; j < all.length && !/^[;&|]$/.test(all[j]); j++) args.push(all[j]);
    const value = (names) => { const k = args.findIndex((a) => names.includes(a)); return k >= 0 ? args[k + 1] : undefined; };
    const prefixed = (prefix) => { const a = args.find((x) => x.startsWith(prefix)); return a && a.slice(prefix.length); };
    const read = (file) => {
      if (file === "-") return null;
      try { return fs.readFileSync(path.resolve(cwd, file), "utf8"); } catch (e) { return null; }
    };
    if (all[i] === "glab") {
      const post = glabPost(args, read);
      if (post) found.push(Object.assign({ platform: "gitlab", repo: null }, post));
      continue;
    }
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
  if (!/\b(gh|glab)\b/.test(command)) return null;
  for (const post of posts(command, input.cwd || process.cwd())) {
    // A merge request note whose text cannot be read is not posted
    // unchecked: it may be an Assets post.
    if (post.body === null && post.platform === "gitlab") {
      return "Write the note to a file and post it with glab api -X POST \"projects/:id/merge_requests/<n>/notes\" -F body=@<file>, so it can be checked first.";
    }
    if (post.body === null) {
      if (ASSETS.test(command)) {
        return "Write the Assets post to a file and post it with " + "--body-file" + ", so it can be checked first.";
      }
      continue;
    }
    if (!ASSETS.test(post.body)) continue;
    if (post.target === "unknown") {
      return post.platform === "gitlab"
        ? "Post Assets as a new merge request note (glab api -X POST \"projects/:id/merge_requests/<n>/notes\" -F body=@<file>), not by editing a note or replying in a thread."
        : "Post Assets as a new PR comment (gh pr comment --body-file), not by editing an existing comment.";
    }
    const { problems } = checkAssets(post.body, post.platform === "gitlab" ? { platform: "gitlab", origin: originBase() } : {});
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
      if (/\bgh\b[\s\S]*\bcomments?\b|\bglab\b[\s\S]*(notes?|discussions)\b/.test(input)) reason = "The Assets post check failed (" + e.message + "). Try again.";
    }
    if (reason) { process.stderr.write("pr-review-asset: " + reason + "\n"); process.exitCode = 2; }
  });
}
