/* GitHub for the native helper: everything it does with a pull request
   through the gh CLI. guided-pr-agent.js picks a platform by the
   message's "platform" (default "github"); a GitLab module (glab) has the
   same members:

     id, label, cli                    "github", "GitHub", "gh"
     terms                             { pr, ref }: "pull request", "#"
     project(host, repo)               the project as named here ("owner/name")
     validProject(project)             "owner/name" is well-formed
     gitProtocol(run, cliPath, project) "ssh" or "https", as the CLI is set to
     cloneUrl(project, protocol), headRef(number)  what git fetches
     readPr(run, cliPath, project, number) -> { title, url, headSha, diff, filesUrl? }
     filesUrl(project, number)         Files changed, for the Guide's links
     postComment(run, cliPath, project, number, file) -> comment URL
     account(run, cliPath, host)       the user the CLI is signed in as on host
     review(run, cliPath, request)     answers a review-comment request (validated by guided-pr-agent.js reviewRequest)
     error(e)                          a failed CLI call as one readable line
     tokenEnv                          environment variables with the platform's tokens */
"use strict";

const PROJECT_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const FULL_JSON = "Accept: application/vnd.github.full+json";

/* The project as the helper names it: "owner/name", on github.com only. */
function project(host, repo) {
  if (host != null && host !== "github.com") throw new Error("Invalid repository host.");
  return repo;
}

function validProject(project) {
  return PROJECT_RE.test(project);
}

async function gitProtocol(run, gh) {
  return (await run(gh, ["config", "get", "git_protocol", "--host", "github.com"], { timeout: 30 * 1000 })).trim();
}
function cloneUrl(project, protocol) {
  return (protocol === "ssh" ? "git@github.com:" : "https://github.com/") + project + ".git";
}
// pull/N/head lives in the base repository, also for PRs from forks.
function headRef(number) { return "pull/" + number + "/head"; }

/* What the agent gets: the title and the diff (and where they are).
   Nobody's comments or description reach it. */
async function readPr(run, gh, project, number) {
  const [view, diff] = await Promise.all([
    run(gh, ["pr", "view", number, "--repo", project, "--json", "title,url,headRefOid"]),
    run(gh, ["pr", "diff", number, "--repo", project], { timeout: 5 * 60 * 1000 }),
  ]);
  const info = JSON.parse(view);
  return { title: info.title, url: info.url, headSha: info.headRefOid, diff };
}

function filesUrl(project, number) { return "https://github.com/" + project + "/pull/" + number + "/files"; }

async function postComment(run, gh, project, number, file) {
  let posted;
  try {
    posted = JSON.parse(await run(gh, ["api", "repos/" + project + "/issues/" + number + "/comments", "-F", "body=@" + file]));
  } catch (e) { throw new Error(error(e)); }
  return posted.html_url;
}

/* The user gh is signed in as. */
async function viewer(run, gh) {
  return String(await run(gh, ["api", "user", "--jq", ".login"], { timeout: 30 * 1000 })).trim();
}

/* The user gh is signed in as on host (github.com only, for now). */
async function account(run, gh, host) {
  if (host !== "github.com") throw new Error("Only github.com.");
  return viewer(run, gh);
}

/* The gh arguments for a review-comment request (validated). gh runs
   without a shell; values go in as -f (raw string) fields. */
function reviewArgs(r) {
  const base = "repos/" + r.repo + "/pulls/" + r.number + "/comments";
  if (r.type === "review-comments") return ["api", "--paginate", "--slurp", base + "?per_page=100", "-H", FULL_JSON];
  if (r.type === "reply") return ["api", "-X", "POST", base + "/" + r.id + "/replies", "-H", FULL_JSON, "-f", "body=" + r.body];
  return ["api", "-X", "POST", base, "-H", FULL_JSON,
    "-f", "body=" + r.body, "-f", "commit_id=" + r.commit, "-f", "path=" + r.file, "-F", "line=" + r.line, "-f", "side=" + r.side];
}

/* GitHub's JSON as it is: the extension's adapter (reviewComment) picks
   the fields it shows. */
async function review(run, gh, r) {
  let out;
  try { out = await run(gh, reviewArgs(r), { timeout: 60 * 1000 }); } catch (e) { throw new Error(error(e)); }
  const data = JSON.parse(out || "null");
  if (r.type === "review-comments") return { type: "review-comments", comments: [].concat(...(Array.isArray(data) ? data : [])) };
  return { type: r.type, comment: data || {} };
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
  id: "github", label: "GitHub", cli: "gh", terms: { pr: "pull request", ref: "#" },
  project, validProject, gitProtocol, cloneUrl, headRef, readPr, filesUrl, postComment, review, reviewArgs, error, viewer, account, validHost: (host) => host === "github.com",
  tokenEnv: /^(GH|GITHUB)_.*TOKEN$|^GH_ENTERPRISE_TOKEN$|^GITHUB_TOKEN$/i,
};
