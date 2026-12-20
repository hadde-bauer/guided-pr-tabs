#!/usr/bin/env node
/* Captures test/fixtures/gitlab-*: merge request !3 of root/guided-pr-tabs
   on the local GitLab (tools/gitlab-local), signed in as the test user and
   signed out. The page is trimmed like capture-fixtures.js does for
   GitHub: from the MR's tab list up to <body> every ancestor is kept, its
   other children as empty shells; the tab panes keep the description and
   the comments (where placeholders go). The MR's API data (merge request,
   notes, members, discussions) and its .diff are saved too, trimmed to
   what the adapter reads. The extension is not loaded.
   Usage: node tools/capture-gitlab-fixtures.js (GitLab running and seeded) */
const path = require("path");
const fs = require("fs");
const os = require("os");
const puppeteer = require("puppeteer-core");
const { loadEnv } = require("./gitlab-local/lib");

const env = loadEnv();
const BASE = env.GITLAB_URL;
const PROJECT = "root/guided-pr-tabs";
const MR = 3;
const MR_URL = `${BASE}/${PROJECT}/-/merge_requests/${MR}`;
const OUT = path.resolve(__dirname, "..", "test", "fixtures");

/* Runs in the page. */
function capture() {
  const SKIP = /^(SCRIPT|TEMPLATE|STYLE|LINK|META|NOSCRIPT)$/;
  const clean = (root) => {
    root.querySelectorAll("script, template, style, noscript, svg use").forEach((e) => e.remove());
    for (const el of [root, ...root.querySelectorAll("*")]) {
      el.removeAttribute("style");
      el.removeAttribute("data-app-data");
      // Session-bound form tokens never go into a fixture.
      if (el.getAttribute("name") === "authenticity_token") el.setAttribute("value", "redacted");
      if (el.tagName.toLowerCase() === "path") el.setAttribute("d", "");
    }
    return root;
  };
  const shell = (el) => { const c = el.cloneNode(false); c.removeAttribute("style"); return c; };
  const nav = document.querySelector(".merge-request-tabs-container ul.merge-request-tabs");
  if (!nav) throw new Error("no MR tabs on " + location.href);
  const content = document.getElementById("diff-notes-app");
  const sticky = document.querySelector(".issue-sticky-header ul.merge-request-tabs");

  /* The tab panes: #notes with the description and the comments, the
     others empty, #diffs with only its Rapid Diffs marker. */
  const panes = shell(content);
  for (const pane of content.children) {
    const copy = shell(pane);
    if (pane.id === "notes") {
      const description = pane.querySelector(".detail-page-description");
      if (description) copy.appendChild(clean(description.cloneNode(true)));
      const list = document.createElement("ul");
      list.id = "notes-list";
      list.className = "notes main-notes-list timeline";
      pane.querySelectorAll("#notes li.note[id^='note_']").forEach((note) => list.appendChild(clean(note.cloneNode(true))));
      const notes = document.createElement("div");
      notes.id = "notes";
      notes.appendChild(list);
      copy.appendChild(notes);
    } else if (pane.id === "diffs") {
      const app = pane.querySelector(".rd-app");
      if (app) copy.appendChild(shell(app));
    }
    panes.appendChild(copy);
  }

  let node = clean(nav.cloneNode(true));
  for (let el = nav; el.parentElement && el.parentElement !== document.body; el = el.parentElement) {
    const parent = shell(el.parentElement);
    for (const child of el.parentElement.children) {
      if (SKIP.test(child.tagName)) continue;
      if (child === el) { parent.appendChild(node); continue; }
      if (child === content) { parent.appendChild(panes); continue; }
      if (sticky && child.contains(sticky)) {
        // The sticky header: its tab copy, in its ancestors' shells.
        let copy = clean(sticky.cloneNode(true));
        for (let up = sticky; up !== child; up = up.parentElement) {
          const wrap = shell(up.parentElement);
          wrap.appendChild(copy);
          copy = wrap;
        }
        parent.appendChild(copy);
        continue;
      }
      parent.appendChild(shell(child));
    }
    node = parent;
  }
  return "<!DOCTYPE html>\n<!-- Captured from " + location.href + " by tools/capture-gitlab-fixtures.js (trimmed). -->\n" +
    "<html><body>" + node.outerHTML + "</body></html>\n";
}

async function api(route, raw) {
  const res = await fetch(`${BASE}/api/v4/projects/${encodeURIComponent(PROJECT)}${route}`, { headers: { "PRIVATE-TOKEN": env.GITLAB_TEST_TOKEN } });
  if (!res.ok) throw new Error(`${route}: HTTP ${res.status}`);
  return raw ? res.text() : res.json();
}

const user = (u) => u && { id: u.id, username: u.username, name: u.name };
const note = (n) => ({ id: n.id, type: n.type, body: n.body, author: user(n.author), created_at: n.created_at, system: n.system,
  ...(n.position ? { position: n.position } : {}) });

async function data() {
  const mr = await api(`/merge_requests/${MR}`);
  const notes = await api(`/merge_requests/${MR}/notes?sort=asc&order_by=created_at&per_page=100`);
  const members = await api(`/members/all?per_page=100`);
  const discussions = await api(`/merge_requests/${MR}/discussions?per_page=100`);
  const diff = await fetch(`${MR_URL}.diff`, { headers: { "PRIVATE-TOKEN": env.GITLAB_TEST_TOKEN } }).then((r) => r.text());
  return {
    mr: { id: mr.id, iid: mr.iid, project_id: mr.project_id, title: mr.title, description: mr.description, author: user(mr.author),
      target_branch: mr.target_branch, source_branch: mr.source_branch, sha: mr.sha, diff_refs: mr.diff_refs, created_at: mr.created_at, web_url: mr.web_url },
    notes: notes.map(note),
    members: members.map((m) => ({ id: m.id, username: m.username, access_level: m.access_level })),
    discussions: discussions.map((d) => ({ id: d.id, individual_note: d.individual_note, notes: d.notes.map(note) })),
    diff,
  };
}

async function signIn(page) {
  await page.goto(`${BASE}/users/sign_in`, { waitUntil: "load" });
  await page.type("#user_login", env.GITLAB_TEST_USER);
  await page.type("#user_password", env.GITLAB_TEST_PASSWORD);
  await Promise.all([page.waitForNavigation({ waitUntil: "load" }), page.click('button[type="submit"], input[type="submit"]')]);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const write = (file, text) => { fs.writeFileSync(path.join(OUT, file), text); console.log("wrote", file, text.length, "bytes"); };
  for (const signedIn of [true, false]) {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "gpt-capture-"));
    const browser = await puppeteer.launch({
      browser: "firefox",
      executablePath: process.env.FIREFOX || "/usr/bin/firefox",
      headless: true,
      userDataDir: temp,
      defaultViewport: { width: 1440, height: 1000 },
    });
    try {
      const page = await browser.newPage();
      if (signedIn) await signIn(page);
      await page.goto(MR_URL, { waitUntil: "load", timeout: 60000 });
      await page.waitForSelector("#notes li.note[id^='note_']", { timeout: 20000 });
      await new Promise((r) => setTimeout(r, 1500));
      write(`gitlab-${signedIn ? "overview" : "loggedout"}-mr3.html`, await page.evaluate(capture));
    } finally {
      await browser.close();
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
  const d = await data();
  for (const name of ["mr", "notes", "members", "discussions"]) write(`gitlab-${name}-mr3.json`, JSON.stringify(d[name], null, 1) + "\n");
  write("gitlab-mr3.diff", d.diff);
}
main().catch((e) => { console.error(e); process.exit(1); });
