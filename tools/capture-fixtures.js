#!/usr/bin/env node
/* Captures test/fixtures/*: PR 9 of hadde-bauer/guided-pr-tabs in each of
   GitHub's PR layouts, trimmed to what the extension reads. From the PR
   navigation up to <body> every ancestor is kept, its other children as
   empty shells (so mount points match the real page); the content area
   holds the PR's timeline items (where placeholders go). The PR's data
   (page_data/header, description, issue_comments) is saved as JSON, the
   header trimmed to what the extension reads. The extension is not loaded.
   Usage: GPR_PROFILE=<signed-in profile> node tools/capture-fixtures.js */
const path = require("path");
require("./legacy-env.js");
const fs = require("fs");
const os = require("os");
const puppeteer = require("puppeteer-core");

const PR = "https://github.com/hadde-bauer/guided-pr-tabs/pull/9";
const OUT = path.resolve(__dirname, "..", "test", "fixtures");

const TARGETS = [
  { file: "overview-pr9.html", url: PR, signedIn: true },
  { file: "react-pr9.html", url: PR + "?overview=false", signedIn: true },
  { file: "loggedout-pr9.html", url: PR, signedIn: false },
  { file: "classic-files-pr9.html", url: PR + "/files", signedIn: false },
];

/* Runs in the page. */
async function capture() {
  const SKIP = /^(SCRIPT|TEMPLATE|STYLE|LINK|META|NOSCRIPT|INCLUDE-FRAGMENT)$/;
  const clean = (root) => {
    root.querySelectorAll("script, template, style, include-fragment, noscript").forEach((e) => e.remove());
    for (const el of [root, ...root.querySelectorAll("*")]) {
      el.removeAttribute("style");
      // Session-bound form tokens never go into a fixture.
      if (el.getAttribute("name") === "authenticity_token") el.setAttribute("value", "redacted");
      if (el.tagName.toLowerCase() === "path") el.setAttribute("d", "");
    }
    return root;
  };
  const shell = (el) => { const c = el.cloneNode(false); c.removeAttribute("style"); return c; };
  const nav = document.querySelector('nav[aria-label="Pull request"], nav[aria-label="Pull request navigation"], nav.tabnav-tabs[aria-label="Pull request tabs"]');
  if (!nav) throw new Error("no PR navigation on " + location.href);
  const timeline = [];
  const descriptionItem = document.querySelector('[id^="pullrequest-"]');
  if (descriptionItem) timeline.push(descriptionItem);
  const comment = document.querySelector('[id^="issuecomment-"]');
  if (comment) timeline.push(comment);

  let node = clean(nav.cloneNode(true));
  for (let el = nav; el.parentElement && el.parentElement !== document.body; el = el.parentElement) {
    const parent = shell(el.parentElement);
    for (const child of el.parentElement.children) {
      if (SKIP.test(child.tagName)) continue;
      if (child === el) { parent.appendChild(node); continue; }
      const stub = shell(child);
      if (/PageLayout-PageLayoutContent/.test(child.className || "")) {
        const main = document.createElement("main");
        timeline.forEach((item) => main.appendChild(clean(item.cloneNode(true))));
        stub.appendChild(main);
      }
      parent.appendChild(stub);
    }
    node = parent;
  }
  // No React content area (classic pages): the timeline after the nav.
  if (!/PageLayout-PageLayoutContent/.test(node.innerHTML) && timeline.length) {
    const main = document.createElement("div");
    main.className = "gpr-fixture-timeline";
    timeline.forEach((item) => main.appendChild(clean(item.cloneNode(true))));
    node.appendChild(main);
  }

  const data = async (name) => {
    const res = await fetch(location.pathname.replace(/\/(files|changes|commits|checks)$/, "") + "/page_data/" + name,
      { headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" } });
    return res.ok ? res.json() : null;
  };
  const header = await data("header");
  const description = await data("description");
  const pr = header && header.pullRequest;
  return {
    html: "<!DOCTYPE html>\n<!-- Captured from " + location.href + " by tools/capture-fixtures.js (trimmed). -->\n" +
      "<html><body>" + node.outerHTML + "</body></html>\n",
    header: pr && { pullRequest: { number: pr.number, author: pr.author && { login: pr.author.login, authorAssociation: pr.author.authorAssociation },
      baseBranch: pr.baseBranch, baseSha: pr.baseSha, headSha: pr.headSha } },
    description: description && { body: description.body, editInformation: { lastEditedAt: (description.editInformation || {}).lastEditedAt || null } },
    comments: await data("issue_comments"),
  };
}

async function main() {
  if (!process.env.GPR_PROFILE) throw new Error("GPR_PROFILE (a Firefox profile signed in to GitHub) is required");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "gpr-capture-"));
  fs.mkdirSync(OUT, { recursive: true });
  try {
    for (const signedIn of [true, false]) {
      const browser = await puppeteer.launch({
        browser: "firefox",
        executablePath: process.env.FIREFOX || "/usr/bin/firefox",
        headless: true,
        userDataDir: signedIn ? path.resolve(process.env.GPR_PROFILE) : temp,
        defaultViewport: { width: 1440, height: 1000 },
      });
      try {
        const page = await browser.newPage();
        for (const target of TARGETS.filter((t) => t.signedIn === signedIn)) {
          await page.goto(target.url, { waitUntil: "load", timeout: 60000 });
          await page.waitForSelector('[id^="issuecomment-"], nav.tabnav-tabs', { timeout: 15000 }).catch(() => {});
          await new Promise((r) => setTimeout(r, 1500));
          const result = await page.evaluate(capture);
          fs.writeFileSync(path.join(OUT, target.file), result.html);
          if (target.file === "overview-pr9.html") {
            for (const [name, value] of [["issue-comments", result.comments], ["header", result.header], ["description", result.description]]) {
              if (value) fs.writeFileSync(path.join(OUT, name + "-pr9.json"), JSON.stringify(value, null, 1) + "\n");
            }
          }
          console.log("wrote", target.file, result.html.length, "bytes");
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
