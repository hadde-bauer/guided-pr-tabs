/* GitLab for the native helper: everything it does with a merge request
   through the glab CLI. Same members as platforms/github.js, plus
   review(), which answers review-comment requests that take more than one
   call (a reply needs its discussion, a new comment the MR's diff refs).

   A project is named with its host, "<host[:port]>/<group/…/project>",
   e.g. "gitlab.com/group/sub/app" or "127.0.0.1:8929/root/guided-pr-tabs":
   the extension knows the page's host, and glab serves several hosts.
   glab is called with GITLAB_HOST set to the project's host (its
   --hostname option takes no port) and uses its own login for that host
   (glab auth login --hostname <host>). Loopback hosts (local test
   instances) are reached over http, every other host over https. */
"use strict";
const path = require("path");
// The skill's diff parser: the helper and the skills read diffs alike.
const { diffFiles, unquotePath } = require(path.join(__dirname, "..", "..", ".agents", "skills", "pr-review-guide", "scripts", "guide.js"));

const SHA_RE = /^[0-9a-f]{40}$/;
const HOST_RE = /^(?:[A-Za-z0-9-]+\.)*[A-Za-z0-9-]+(?::\d{1,5})?$/;
const SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
// Developer access and up counts, as in the extension (gitlab.js).
const TRUSTED_ACCESS = 30;

/* "host/group/…/project" -> { host, path }, or null. */
function split(project) {
  const parts = String(project || "").split("/");
  if (parts.length < 3 || parts.length > 22) return null;
  const host = parts[0];
  const segments = parts.slice(1);
  if (!HOST_RE.test(host) || !segments.every((s) => SEGMENT_RE.test(s) && !/\.\.|\.git$/.test(s))) return null;
  return { host, path: segments.join("/") };
}

function validProject(project) { return !!split(project); }

function origin(host) {
  const name = host.replace(/:\d+$/, "");
  const loopback = name === "localhost" || name === "127.0.0.1" || /\.localhost$/.test(name);
  return (loopback ? "http://" : "https://") + host;
}

function glabEnv(host) {
  return Object.assign({}, process.env, { GITLAB_HOST: host, NO_COLOR: "1", GLAB_NO_PROMPT: "1" });
}

/* Runs glab api for the project's host; route is relative to the
   project (projects/<id>/…). */
function api(run, glab, project, route, extra, options) {
  const p = split(project);
  if (!p) throw new Error("Invalid repository name.");
  const endpoint = "projects/" + encodeURIComponent(p.path) + route;
  return run(glab, ["api"].concat(extra || [], [endpoint]), Object.assign({ env: glabEnv(p.host), timeout: 60 * 1000 }, options));
}

/* glab api --paginate --output ndjson: one JSON value per line. */
function ndjson(out) {
  return String(out || "").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}

// Built from the host, not from the API's http_url_to_repo: glab's token
// then only goes to that host, and over plain http only on loopback.
// Over HTTPS (or http on loopback) with glab's own login, whatever
// protocol glab is set to: an SSH agent may need a confirmation nobody
// sees from a background helper.
function cloneArgs(glab) {
  return ["-c", "credential.helper=", "-c", "credential.helper=!" + JSON.stringify(glab) + " auth git-credential"];
}
function cloneUrl(project) {
  const p = split(project);
  return origin(p.host) + "/" + p.path + ".git";
}
// The MR's head lives in the target project, also for MRs from forks.
function headRef(number) { return "refs/merge-requests/" + number + "/head"; }

function mrUrl(project, number) {
  const p = split(project);
  return origin(p.host) + "/" + p.path + "/-/merge_requests/" + number;
}
function filesUrl(project, number) { return mrUrl(project, number) + "/diffs"; }

/* Notes as { body, trusted }: no system notes, none on diff lines;
   trusted when written by the MR author or a member with Developer
   access or more (members/all: inherited membership included). */
function comments(notes, author, levels) {
  return notes.filter((n) => n && !n.system && n.type !== "DiffNote").map((n) => {
    const login = (n.author && n.author.username) || "";
    return { body: n.body || "", trusted: (!!author && login === author) || (levels[login] || 0) >= TRUSTED_ACCESS };
  });
}

async function readPr(run, glab, project, number) {
  const [view, diff, notesOut, membersOut] = await Promise.all([
    api(run, glab, project, "/merge_requests/" + number),
    api(run, glab, project, "/merge_requests/" + number + "/raw_diffs", [], { timeout: 5 * 60 * 1000 }),
    api(run, glab, project, "/merge_requests/" + number + "/notes?per_page=100&sort=asc&order_by=created_at", ["--paginate", "--output", "ndjson"]),
    api(run, glab, project, "/members/all?per_page=100", ["--paginate", "--output", "ndjson"]).catch(() => ""),
  ]);
  const mr = JSON.parse(view);
  const author = mr.author && mr.author.username;
  const levels = {};
  ndjson(membersOut).forEach((m) => { if (m && m.username) levels[m.username] = m.access_level || 0; });
  return {
    title: mr.title, body: mr.description || "", url: mr.web_url, headSha: (mr.diff_refs && mr.diff_refs.head_sha) || mr.sha,
    // GitLab's own address for its pages (external_url), as the skill
    // writes the Guide's links.
    filesUrl: /^https?:\/\/[^/]+\/.+\/-\/merge_requests\/\d+$/.test(mr.web_url || "") ? mr.web_url + "/diffs" : null,
    diff, comments: comments(ndjson(notesOut), author, levels),
  };
}

async function postComment(run, glab, project, number, file) {
  let posted;
  try {
    posted = JSON.parse(await api(run, glab, project, "/merge_requests/" + number + "/notes", ["-X", "POST", "-F", "body=@" + file]));
  } catch (e) { throw new Error(error(e)); }
  return mrUrl(project, number) + "#note_" + posted.id;
}

/* ---------- review comments ---------- */

function checkRequest(message) {
  const repo = String(message.repo || "");
  const number = String(message.number || "");
  if (!validProject(repo)) throw new Error("Invalid repository name.");
  if (!/^\d{1,9}$/.test(number)) throw new Error("Invalid merge request number.");
  if (message.type === "review-comments") return { repo, number };
  const body = String(message.body == null ? "" : message.body);
  if (!body.trim()) throw new Error("The comment is empty.");
  if (body.length > 65536) throw new Error("The comment is too long.");
  if (message.type === "reply") {
    const id = String(message.inReplyTo || "");
    if (!/^\d{1,20}$/.test(id)) throw new Error("Invalid comment id.");
    return { repo, number, body, id };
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
    return { repo, number, body, file, line, side, commit };
  }
  throw new Error("Unknown request.");
}

/* The glab arguments of the request's first call (validated): the
   discussions to list, or to search for a reply's discussion. */
function reviewArgs(message) {
  const r = checkRequest(message);
  const p = split(r.repo);
  return ["api", "--paginate", "--output", "ndjson",
    "projects/" + encodeURIComponent(p.path) + "/merge_requests/" + r.number + "/discussions?per_page=100"];
}

/* Diff notes from discussions, each with its discussion's first note as
   gpr_reply_to and its URL: what the extension's reviewComment reads.
   refs: the MR's diff_refs. A thread is outdated as GitLab itself decides
   (DiffPositionableNote#active?, the "active" of its pages): its
   position's diff refs differ from the MR's. GitLab moves positions to a
   new head in a background job, so right after a push its own pages show
   those threads as outdated too, until the job has run. Outdated threads,
   like GitHub's, show under no line. */
function threadNotes(discussions, url, refs) {
  const keys = ["base_sha", "start_sha", "head_sha"];
  const outdated = (p) => !!refs && keys.some((k) => refs[k] && p[k] && p[k] !== refs[k]);
  const out = [];
  discussions.forEach((d) => {
    const notes = (d && d.notes) || [];
    const first = notes[0];
    if (!first || first.type !== "DiffNote" || !first.position) return;
    if (d.active === false || outdated(first.position)) return;
    notes.forEach((n, i) => {
      if (n.system) return;
      out.push(Object.assign({}, n, { position: n.position || first.position, gpr_reply_to: i ? first.id : null, gpr_url: url + "#note_" + n.id }));
    });
  });
  return out;
}

function reviewResult(message, out, refs) {
  const url = mrUrl(String(message.repo), String(message.number));
  if (message.type === "review-comments") return { type: "review-comments", comments: threadNotes(ndjson(out), url, refs) };
  const note = JSON.parse(out || "null") || {};
  return { type: message.type, comment: Object.assign(note, { gpr_url: url + "#note_" + note.id }) };
}

/* Where a comment on a diff line goes, as GitLab wants it: an added
   line by its new number, a removed one by its old number, any other
   (unchanged, also outside the diff's hunks) by both; the old path for a
   renamed file. side: "RIGHT" (new) or "LEFT" (old). */
function linePosition(diff, file, side, line) {
  const info = diffFiles(diff)[file];
  if (!info) throw new Error("The file is not part of the merge request's diff.");
  const renamed = info.header.find((h) => h.startsWith("rename from "));
  const oldPath = renamed ? unquotePath(renamed.slice("rename from ".length)) : file;
  const own = side === "LEFT" ? "oldLine" : "newLine";
  const row = info.lines.find((l) => l[own] === line);
  if (row && row.type !== " ") return side === "LEFT" ? { old_path: oldPath, new_path: file, old_line: line } : { old_path: oldPath, new_path: file, new_line: line };
  if (row) return { old_path: oldPath, new_path: file, old_line: row.oldLine, new_line: row.newLine };
  // Outside the hunks: shifted by the lines added and removed before it.
  // Hunks that start before the line (on its side) count.
  const start = side === "LEFT" ? "oldStart" : "newStart";
  let nextOld = 1;
  let nextNew = 1;
  for (const l of info.lines) {
    if (l.hunk[start] > line) break;
    if (l.oldLine != null) nextOld = l.oldLine + 1;
    if (l.newLine != null) nextNew = l.newLine + 1;
  }
  const shift = nextNew - nextOld;
  return { old_path: oldPath, new_path: file, old_line: side === "LEFT" ? line : line - shift, new_line: side === "LEFT" ? line + shift : line };
}

/* Every review-comment request: list, reply (in the discussion of the
   note replied to), or a new comment on a diff line (a discussion with a
   position at the MR's current diff refs). */
async function review(run, glab, message) {
  const r = checkRequest(message);
  const url = mrUrl(r.repo, r.number);
  const mr = "/merge_requests/" + r.number;
  try {
    if (message.type === "review-comments") {
      const [list, info] = await Promise.all([
        run(glab, reviewArgs(message), { env: glabEnv(split(r.repo).host), timeout: 60 * 1000 }),
        api(run, glab, r.repo, mr),
      ]);
      const refs = JSON.parse(info).diff_refs || {};
      return reviewResult(message, list, refs);
    }
    if (message.type === "reply") {
      const discussions = ndjson(await api(run, glab, r.repo, mr + "/discussions?per_page=100", ["--paginate", "--output", "ndjson"]));
      const thread = discussions.find((d) => (d.notes || []).some((n) => String(n.id) === r.id));
      if (!thread) throw new Error("The thread was not found.");
      const root = thread.notes[0];
      // On stdin, as JSON: a long reply is no command-line argument (E2BIG).
      const note = JSON.parse(await api(run, glab, r.repo, mr + "/discussions/" + encodeURIComponent(thread.id) + "/notes",
        ["-X", "POST", "-H", "Content-Type: application/json", "--input", "-"], { input: JSON.stringify({ body: r.body }) }));
      return { type: "reply", comment: Object.assign(note, { position: note.position || root.position, gpr_reply_to: root.id, gpr_url: url + "#note_" + note.id }) };
    }
    const [info, diff] = await Promise.all([api(run, glab, r.repo, mr), api(run, glab, r.repo, mr + "/raw_diffs", [], { timeout: 5 * 60 * 1000 })]);
    const refs = JSON.parse(info).diff_refs || {};
    if (refs.head_sha !== r.commit) throw new Error("The merge request has new commits; reload the page.");
    const position = Object.assign({ position_type: "text", base_sha: refs.base_sha, start_sha: refs.start_sha, head_sha: refs.head_sha },
      linePosition(diff, r.file, r.side, r.line));
    const created = JSON.parse(await api(run, glab, r.repo, mr + "/discussions",
      ["-X", "POST", "-H", "Content-Type: application/json", "--input", "-"],
      { input: JSON.stringify({ body: r.body, position }) }));
    const note = (created.notes || [])[0] || {};
    return { type: "comment", comment: Object.assign(note, { gpr_url: url + "#note_" + note.id }) };
  } catch (e) {
    if (!e.detail && !e.stdout) throw e;
    throw new Error(error(e));
  }
}

/* glab's error as one readable line: GitLab's own reasons (JSON on
   stdout, e.g. {"message": {"line_code": ["can't be blank"]}}) or glab's
   message without its banner. */
function error(e) {
  try {
    const body = JSON.parse(e.stdout || "");
    const m = body.message != null ? body.message : body.error;
    if (typeof m === "string") return m;
    if (Array.isArray(m)) return m.join("; ");
    if (m && typeof m === "object") return Object.keys(m).map((k) => k + " " + [].concat(m[k]).join(", ")).join("; ");
  } catch (x) {}
  const detail = String(e.detail || "").split("\n").map((l) => l.trim()).filter((l) => l && !/^ERROR$/.test(l)).join(" ").trim();
  return detail.replace(/^glab: /, "") || e.message;
}

module.exports = {
  id: "gitlab", label: "GitLab", cli: "glab", terms: { pr: "merge request", ref: "!" },
  validProject, cloneArgs, cloneUrl, headRef, readPr, filesUrl, postComment, reviewArgs, reviewResult, review, error, comments, linePosition,
  split, origin,
  tokenEnv: /^(GITLAB|GLAB)_.*TOKEN$|^GITLAB_TOKEN$|^GLAB_|^CI_JOB_TOKEN$|^CI_JOB_JWT/i,
};
