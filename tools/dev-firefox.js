#!/usr/bin/env node
/* A visible Firefox for developing the extension together with an agent:
   it loads extension/ as a temporary add-on, reloads it (and the page)
   whenever a file under extension/ changes, and takes commands on
   127.0.0.1:9333 so an agent can drive and inspect the same window.

     npm run dev                        (GPR_PROFILE=<dir> keeps a sign-in)

   A second instance beside the first needs its own port and directory:
     GPR_DEV_PORT=9334 GPR_DEV_DIR=<dir> npm run dev
   GPR_DEV_DIR holds the token file, the extension copy and (unless
   GPR_PROFILE says otherwise) the profile.

   Commands: POST a JSON object with the token from
   ~/.cache/guided-pr-tabs/dev-token (or GPR_DEV_DIR/dev-token; new on
   every start), e.g.
     curl -s 127.0.0.1:9333 -H "x-dev-token: $(cat ~/.cache/guided-pr-tabs/dev-token)" \
       -d '{"op":"goto","url":"https://github.com/o/r/pull/1#guide"}'
   ops: goto {url, wait?} · url · click {selector | text} · key {key}
        tabs · tab {index | match} (drive another tab)
        eval {js} · text {selector?} · shot {file, selector?, full?}
        reload-ext · log (console lines and page errors since last call)

   Closing the window ends the process. */
"use strict";
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const puppeteer = require("puppeteer-core");
const { launchOptions, devHosts, addHosts } = require("./dev-hosts.js");

const REPO = path.resolve(__dirname, "..");
const SOURCE = path.join(REPO, "extension");
const PORT = Number(process.env.GPR_DEV_PORT || 9333);
const DIR = process.env.GPR_DEV_DIR ? path.resolve(process.env.GPR_DEV_DIR) : null;
const PROFILE = path.resolve(process.env.GPR_PROFILE || path.join(DIR || path.join(os.homedir(), ".cache", "guided-pr-tabs"), "firefox-profile"));
const COPY = DIR ? path.join(DIR, "extension") : path.join(os.tmpdir(), "guided-pr-tabs-dev-extension");
// Every command needs this token (header x-dev-token): the server drives a
// signed-in browser, so no web page may reach it.
const TOKEN_FILE = path.join(DIR || path.join(os.homedir(), ".cache", "guided-pr-tabs"), "dev-token");
const TOKEN = require("crypto").randomBytes(24).toString("hex");
// Editors write a file in several steps: wait for them to settle.
const RELOAD_DELAY_MS = 400;

function copyExtension() {
  fs.rmSync(COPY, { recursive: true, force: true });
  fs.cpSync(SOURCE, COPY, { recursive: true });
}

// The local GitLab, added on the settings page after every install
// (tools/dev-hosts.js): a reinstall drops the add-on's permissions.
async function install(browser) {
  const extension = await browser.installExtension(COPY);
  await addHosts(browser, devHosts());
  return extension;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  fs.mkdirSync(PROFILE, { recursive: true });
  copyExtension();
  const launch = launchOptions(PROFILE);
  const browser = await puppeteer.launch({
    browser: "firefox",
    executablePath: process.env.FIREFOX || "/usr/bin/firefox",
    headless: false,
    userDataDir: PROFILE,
    defaultViewport: null,
    args: ["--width=1400", "--height=1000"],
    env: launch.env,
    extraPrefsFirefox: Object.assign({ "xpinstall.signatures.required": false }, launch.extraPrefsFirefox),
  });
  browser.on("disconnected", () => { console.log("Firefox closed"); process.exit(0); });
  let extension = await install(browser);
  let page = (await browser.pages())[0] || (await browser.newPage());
  const log = [];
  const watched = new WeakSet();
  const watch = (p) => {
    if (watched.has(p)) return;
    watched.add(p);
    p.on("console", (m) => log.push("console." + m.type() + ": " + m.text()));
    p.on("pageerror", (e) => log.push("pageerror: " + e.message));
  };
  watch(page);

  // One command at a time, reloads included.
  let queue = Promise.resolve();
  const serial = (fn) => (queue = queue.then(fn, fn));

  async function reloadExtension(reason) {
    await browser.uninstallExtension(extension);
    copyExtension();
    extension = await install(browser);
    await page.reload({ waitUntil: "load" }).catch(() => {});
    await sleep(2000);
    console.log(new Date().toLocaleTimeString() + " reloaded (" + reason + ")");
    return "reloaded";
  }

  let pending = null;
  let changed = new Set();
  fs.watch(SOURCE, { recursive: true }, (event, file) => {
    if (file) changed.add(file);
    clearTimeout(pending);
    pending = setTimeout(() => {
      const files = Array.from(changed).join(", ");
      changed = new Set();
      serial(() => reloadExtension(files)).catch((e) => console.error("reload failed:", e.message));
    }, RELOAD_DELAY_MS);
  });

  async function run(c) {
    const pages = await browser.pages();
    if (!pages.includes(page)) page = pages[pages.length - 1];
    watch(page);
    switch (c.op) {
      case "goto":
        await page.goto(c.url, { waitUntil: "load", timeout: 60000 });
        await sleep(c.wait || 2500);
        return page.url();
      case "url": return page.url();
      case "click":
        if (c.selector) await page.click(c.selector);
        else {
          const ok = await page.evaluate((t) => {
            const el = Array.from(document.querySelectorAll("a, button, [role=tab], summary, label, [data-gpr]"))
              .find((e) => e.getClientRects().length && e.textContent.replace(/\s+/g, " ").trim().includes(t));
            if (el) el.click();
            return !!el;
          }, c.text);
          if (!ok) throw new Error("nothing clickable with text: " + c.text);
        }
        await sleep(c.wait || 1500);
        return page.url();
      case "key": await page.keyboard.press(c.key); return "ok";
      case "eval": return page.evaluate(c.js);
      case "text": return page.evaluate((s) => ((s ? document.querySelector(s) : document.body) || {}).innerText || "", c.selector || null);
      case "shot":
        if (c.selector) await (await page.$(c.selector)).screenshot({ path: c.file });
        else await page.screenshot({ path: c.file, fullPage: !!c.full });
        return c.file;
      case "tabs": {
        const all = await browser.pages();
        return Promise.all(all.map(async (p, i) => ({ index: i, url: p.url(), title: await p.title().catch(() => ""), driven: p === page })));
      }
      case "tab": {
        const all = await browser.pages();
        const next = c.index != null ? all[c.index] : all.find((p) => p.url().includes(c.match || "\u0000"));
        if (!next) throw new Error("no such tab");
        page = next;
        watch(page);
        await page.bringToFront();
        return page.url();
      }
      case "reload-ext": return reloadExtension("requested");
      case "log": return log.splice(0);
      default: throw new Error("unknown op " + c.op);
    }
  }

  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
  fs.writeFileSync(TOKEN_FILE, TOKEN, { mode: 0o600 });
  http.createServer((req, res) => {
    // Browsers send an Origin with cross-site requests; tools don't.
    if (req.headers.origin || req.headers["x-dev-token"] !== TOKEN) {
      res.statusCode = 403;
      res.end(JSON.stringify({ ok: false, error: "forbidden" }));
      req.resume();
      return;
    }
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      serial(async () => {
        try {
          res.end(JSON.stringify({ ok: true, out: await run(JSON.parse(body || "{}")) }));
        } catch (e) {
          res.end(JSON.stringify({ ok: false, error: e.message }));
        }
      });
    });
  }).listen(PORT, "127.0.0.1", () => {
    console.log("Firefox is up with extension/ loaded; it reloads on every change.");
    console.log("Commands on 127.0.0.1:" + PORT + " (header x-dev-token from " + TOKEN_FILE + "), profile " + PROFILE);
  });
}

main().catch((e) => { console.error(e); process.exit(1); });
