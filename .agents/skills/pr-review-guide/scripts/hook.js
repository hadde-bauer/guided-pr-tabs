#!/usr/bin/env node
/* PreToolUse hook (Bash) of the pr-review-guide skill: blocks posting a
   Review Guide that `guide.js check` rejects. Reads the hook's JSON from
   stdin; exit 2 blocks the command and stderr tells the agent why, exit 0
   lets it run. Commands that post no Guide pass untouched. */
"use strict";
const fs = require("fs");
const path = require("path");
const { checkGuide, pullRequest, glab } = require("./guide.js");

const GUIDE = /(^|\n)## Guide[ \t]*(\r?\n|$)/;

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
   null, repo: -R value or null } }), or an edit (target "unknown").
   Notes on diff lines (--file, --reply) are no posts. */
function glabPost(rawArgs, read) {
  const args = joinSubstitutions(rawArgs);
  const value = (names) => { const k = args.findIndex((a) => names.includes(a)); return k >= 0 ? args[k + 1] : undefined; };
  const prefixed = (prefix) => { const a = args.find((x) => x.startsWith(prefix)); return a && a.slice(prefix.length); };
  if (args[0] === "mr" && args[1] === "note") {
    const sub = /^(create|update|delete|list|resolve|reopen|draft)$/.test(args[2] || "") ? args[2] : null;
    if (sub && sub !== "create" && sub !== "update") return null;
    if (args.some((a) => /^--(file|reply|line|old-line)(=|$)/.test(a))) return null;
    const message = value(["-m", "--message"]) !== undefined ? value(["-m", "--message"]) : prefixed("--message=");
    const body = message === undefined ? null : substituted(message, read);
    if (sub === "update") return { body, target: "unknown" };
    const flagged = new Set(["-m", "--message", "-R", "--repo", "--attach"]);
    const rest = args.slice(sub ? 3 : 2).filter((a, k, all) => !a.startsWith("-") && !flagged.has(all[k - 1]));
    return { body, target: { project: null, mr: rest[0] || null, repo: value(["-R", "--repo"]) || prefixed("--repo=") || null } };
  }
  if (args[0] === "api") {
    // Notes, and discussions (a note that starts a thread): the same
    // notes the tabs read, unless they sit on a diff line (a position).
    const endpoint = args.find((a) => /^\/?projects\/[^/]+\/merge_requests\/\d+\/(notes|discussions)\b/.test(a));
    if (!endpoint) return null;
    const m = /projects\/([^/]+)\/merge_requests\/(\d+)\/(notes|discussions)(\/[^/?\s]+)?(\/notes)?/.exec(endpoint);
    const method = (value(["-X", "--method"]) || prefixed("--method=") || "").toUpperCase();
    const fields = args.filter((a, k) => /^-[fF]$|^--(raw-)?field$/.test(args[k - 1] || "") || /^--(raw-)?field=/.test(a))
      .map((a) => a.replace(/^--(raw-)?field=/, ""));
    const input = value(["--input"]) || prefixed("--input=");
    if (fields.some((a) => /^position\b/.test(a))) return null;
    if (m[3] === "discussions" && m[4] && !m[5]) return null; // a discussion's own route (resolve)
    let body;
    if (input !== undefined) {
      const text = read(input);
      let json = null;
      try { json = text === null ? null : JSON.parse(text); } catch (e) { json = null; }
      if (json && json.position) return null;
      body = json && typeof json.body === "string" ? json.body : null;
    } else {
      const field = fields.find((a) => a.startsWith("body="));
      if (!field && method !== "PUT") return null; // a read
      body = field === undefined ? null : field.startsWith("body=@") ? read(field.slice(6)) : substituted(field, read);
      if (body !== null && !field.startsWith("body=@")) body = body.slice(5);
    }
    if (method === "PUT" || (m[3] === "notes" && m[4]) || m[5]) return { body, target: "unknown" };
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

/* The merge request a glab post goes to, as guide.js takes it: its URL,
   or a number or branch (null: the current branch's) in this repository. */
function gitlabMr(target) {
  const project = target.project || (target.repo && !/^https?:\/\//.test(target.repo) ? target.repo : null);
  if (target.repo && /^https?:\/\//.test(target.repo)) {
    if (!/^\d+$/.test(target.mr || "")) throw new Error("name the merge request by number with -R");
    return target.repo.replace(/\/+$/, "") + "/-/merge_requests/" + target.mr;
  }
  if (!project) return target.mr;
  if (!/^\d+$/.test(target.mr || "")) throw new Error("name the merge request by number with -R");
  const web = JSON.parse(glab(["api", "projects/" + (project === ":id" ? ":id" : encodeURIComponent(project))])).web_url;
  return web + "/-/merge_requests/" + target.mr;
}

function decide(input) {
  const command = (input.tool_input && input.tool_input.command) || "";
  if (!/\b(gh|glab)\b/.test(command)) return null;
  for (const post of posts(command, input.cwd || process.cwd())) {
    if (post.body === null) {
      if (GUIDE.test(command)) {
        return "Write the Guide to a file and post it with " + (post.platform === "gitlab" ? "glab api … -F body=@<file>" : "--body-file") + ", so it can be checked first.";
      }
      continue;
    }
    if (!GUIDE.test(post.body)) continue;
    if (post.target === "unknown") {
      return post.platform === "gitlab"
        ? "Post a Guide as a new merge request note (glab api -X POST \"projects/:id/merge_requests/<n>/notes\" -F body=@<file>), not by editing an existing note."
        : "Post a Guide as a new PR comment (gh pr comment --body-file), not by editing an existing comment.";
    }
    let target;
    try {
      target = post.platform === "gitlab" ? gitlabMr(post.target)
        : post.repo && post.target && !/^https:/.test(post.target) ? "https://github.com/" + post.repo + "/pull/" + post.target : post.target;
    } catch (e) {
      return "The Guide could not be checked (" + e.message + "). Try again.";
    }
    // Without the commit line it is a draft: no need to ask GitHub.
    let problems = /^<sub>Guide for commit /m.test(post.body) ? null : checkGuide(post.body, { head: "" });
    try {
      problems = problems || checkGuide(post.body, pullRequest(target, { platform: post.platform || "github" }));
    } catch (e) {
      return "The Guide could not be checked (" + e.message + "). Try again.";
    }
    if (problems.length) {
      return "This Guide is not ready to post:\n- " + problems.join("\n- ") +
        "\nFix the draft, run guide.js finish again, and post the file it writes.";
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
      if (/\bgh\b[\s\S]*\bcomments?\b|\bglab\b[\s\S]*\bnotes?\b/.test(input)) reason = "The Guide check failed (" + e.message + "). Try again.";
    }
    if (reason) { process.stderr.write("pr-review-guide: " + reason + "\n"); process.exitCode = 2; }
  });
}
