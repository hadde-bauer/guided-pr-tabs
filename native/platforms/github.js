/* GitHub for the native helper: everything it does with a pull request
   through the gh CLI. guided-pr-agent.js picks a platform by the
   message's "platform" (default "github"); a GitLab module (glab) has the
   same members:

     id, label, cli                    "github", "GitHub", "gh"
     validProject(project)             "owner/name" is well-formed
     cloneArgs(cliPath)                git -c options: HTTPS with the CLI's login
     cloneUrl(project), headRef(number) what git clones and fetches
     readPr(run, cliPath, project, number) -> { title, body, url, headSha, diff, comments: [{ body, trusted }] }
     filesUrl(project, number)         Files changed, for the Guide's links
     postComment(run, cliPath, project, number, file) -> comment URL
     reviewArgs(message)               CLI arguments for a review-comment request (validated)
     reviewResult(message, out)        the reply for it
     error(e)                          a failed CLI call as one readable line
     tokenEnv                          environment variables with the platform's tokens */
"use strict";

const SHA_RE = /^[0-9a-f]{40}$/;
const PROJECT_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const FULL_JSON = "Accept: application/vnd.github.full+json";
// Who counts besides the PR author, as in the extension (Core.isTrusted).
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

function validProject(project) {
  return PROJECT_RE.test(project);
}

// Over HTTPS with gh's own login, whatever protocol gh is set to: an SSH
// agent may need a confirmation nobody sees from a background helper.
function cloneArgs(gh) {
  return ["-c", "credential.helper=", "-c", "credential.helper=!" + JSON.stringify(gh) + " auth git-credential"];
}
function cloneUrl(project) { return "https://github.com/" + project + ".git"; }
// pull/N/head lives in the base repository, also for PRs from forks.
function headRef(number) { return "pull/" + number + "/head"; }

/* Issue comments as { body, trusted }: trusted when written by the PR
   author or a repository owner, member or collaborator. */
function comments(items, author) {
  return items.filter(Boolean).map((c) => ({
    body: c.body || "",
    trusted: TRUSTED.has(String(c.author_association || "").toUpperCase()) || (!!author && !!c.user && c.user.login === author),
  }));
}

async function readPr(run, gh, project, number) {
  const [view, diff, pages] = await Promise.all([
    run(gh, ["pr", "view", number, "--repo", project, "--json", "title,body,url,headRefOid,author"]),
    run(gh, ["pr", "diff", number, "--repo", project], { timeout: 5 * 60 * 1000 }),
    run(gh, ["api", "--paginate", "--slurp", "repos/" + project + "/issues/" + number + "/comments?per_page=100"]),
  ]);
  const info = JSON.parse(view);
  const author = info.author && info.author.login;
  return { title: info.title, body: info.body, url: info.url, headSha: info.headRefOid, diff,
    comments: comments(JSON.parse(pages).flat(), author) };
}

function filesUrl(project, number) { return "https://github.com/" + project + "/pull/" + number + "/files"; }

async function postComment(run, gh, project, number, file) {
  let posted;
  try {
    posted = JSON.parse(await run(gh, ["api", "repos/" + project + "/issues/" + number + "/comments", "-F", "body=@" + file]));
  } catch (e) { throw new Error(error(e)); }
  return posted.html_url;
}

/* Validates a review-comment request and returns the gh arguments for it.
   gh runs without a shell; values go in as -f (raw string) fields. */
function reviewArgs(message) {
  const repo = String(message.repo || "");
  const number = String(message.number || "");
  if (!validProject(repo)) throw new Error("Invalid repository name.");
  if (!/^\d{1,9}$/.test(number)) throw new Error("Invalid pull request number.");
  const base = "repos/" + repo + "/pulls/" + number + "/comments";
  if (message.type === "review-comments") return ["api", "--paginate", "--slurp", base + "?per_page=100", "-H", FULL_JSON];
  const body = String(message.body == null ? "" : message.body);
  if (!body.trim()) throw new Error("The comment is empty.");
  if (body.length > 65536) throw new Error("The comment is too long.");
  if (message.type === "reply") {
    const id = String(message.inReplyTo || "");
    if (!/^\d{1,20}$/.test(id)) throw new Error("Invalid comment id.");
    return ["api", "-X", "POST", base + "/" + id + "/replies", "-H", FULL_JSON, "-f", "body=" + body];
  }
  if (message.type === "comment") {
    const file = String(message.path || "");
    const line = Number(message.line);
    const side = String(message.side || "");
    const commit = String(message.commit || "");
    if (!file || file.length > 4096 || /[\0\r\n]/.test(file) || file.startsWith("/")) throw new Error("Invalid file path.");
    if (!Number.isInteger(line) || line < 1 || line > 10000000) throw new Error("Invalid line number.");
    if (side !== "LEFT" && side !== "RIGHT") throw new Error("Invalid diff side.");
    if (!SHA_RE.test(commit)) throw new Error("Invalid commit.");
    return ["api", "-X", "POST", base, "-H", FULL_JSON,
      "-f", "body=" + body, "-f", "commit_id=" + commit, "-f", "path=" + file, "-F", "line=" + line, "-f", "side=" + side];
  }
  throw new Error("Unknown request.");
}

/* GitHub's JSON as it is: the extension's adapter (reviewComment) picks
   the fields it shows. */
function reviewResult(message, out) {
  const data = JSON.parse(out || "null");
  if (message.type === "review-comments") return { type: "review-comments", comments: [].concat(...(Array.isArray(data) ? data : [])) };
  return { type: message.type, comment: data || {} };
}

/* gh's error as one readable line: GitHub's own reasons (JSON on stdout,
   e.g. "line must be part of the diff") or gh's message without hints. */
function error(e) {
  try {
    const body = JSON.parse(e.stdout || "");
    const reasons = (body.errors || []).map((x) => (typeof x === "string" ? x : [String(x.field || "").split(".").pop(), x.message || x.code].filter(Boolean).join(" "))).filter(Boolean);
    if (reasons.length) return (body.message ? body.message + ": " : "") + reasons.join("; ");
    if (body.message) return body.message;
  } catch (x) {}
  const detail = String(e.detail || "").split("\n").filter((l) => l.trim() && !/^\s*(hint:|-\s)/.test(l)).join(" ").trim();
  const api = detail.match(/gh: (.+?)(?: \(HTTP \d+\))?$/);
  return api ? api[1] : detail || e.message;
}

module.exports = {
  id: "github", label: "GitHub", cli: "gh",
  validProject, cloneArgs, cloneUrl, headRef, readPr, filesUrl, postComment, reviewArgs, reviewResult, error, comments,
  tokenEnv: /^(GH|GITHUB)_.*TOKEN$|^GH_ENTERPRISE_TOKEN$|^GITHUB_TOKEN$/i,
};
