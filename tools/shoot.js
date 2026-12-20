#!/usr/bin/env node
/* Real-Firefox screenshots with the extension loaded as a temporary add-on.
   Usage: node tools/shoot.js <outdir> <url> [url...]
   Each URL may carry "|action" suffixes: |click:guide, |click:assets, |wait:ms, |full,
   |eval:<js>, |moveto:<steps>:<js giving {x, y}> (a real mouse move, in steps) */
const path = require("path");
require("./legacy-env.js");
const fs = require("fs");
const os = require("os");
const puppeteer = require("puppeteer-core");

const EXT = process.env.GPR_EXT || path.resolve(__dirname, "..", "extension");

async function main() {
  const [outdir, ...specs] = process.argv.slice(2);
  if (!outdir || (!specs.length && outdir !== "login")) { console.error("usage: shoot.js <outdir> <url|actions>..."); process.exit(2); }
  if (outdir !== "login") fs.mkdirSync(outdir, { recursive: true });
  // GPR_PROFILE keeps a persistent (e.g. signed-in) profile between runs.
  const persistent = !!process.env.GPR_PROFILE;
  const profile = persistent ? path.resolve(process.env.GPR_PROFILE) : fs.mkdtempSync(path.join(os.tmpdir(), "gpr-ff-"));
  fs.mkdirSync(profile, { recursive: true });
  const browser = await puppeteer.launch({
    browser: "firefox",
    executablePath: process.env.FIREFOX || "/usr/bin/firefox",
    headless: process.env.HEADFUL ? false : true,
    userDataDir: profile,
    defaultViewport: { width: Number(process.env.W || 1440), height: Number(process.env.H || 1000) },
    extraPrefsFirefox: Object.assign({ "xpinstall.signatures.required": false },
      // DARK=1: pages see prefers-color-scheme: dark (0 = dark, 1 = light).
      process.env.DARK ? { "layout.css.prefers-color-scheme.content-override": 0 } : {}),
  });
  try {
    const id = await browser.installExtension(EXT);
    console.log("installed", id);
    const page = await browser.newPage();
    page.on("console", (m) => { if (/gpr|GuidedPR|Guided/.test(m.text())) console.log("console:", m.text()); });
    page.on("pageerror", (e) => console.log("pageerror:", e.message));
    if (outdir === "login") {
      await page.goto("https://github.com/login");
      console.log("waiting for sign-in…");
      for (let i = 0; i < 600; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const user = await page.evaluate(() => document.querySelector('meta[name="user-login"]')?.content || "").catch(() => "");
        if (user) { console.log("signed in"); return; }
      }
      throw new Error("timed out waiting for sign-in");
    }
    let n = 0;
    for (const spec of specs) {
      const [url, ...actions] = spec.split("|");
      if (url) await page.goto(url, { waitUntil: "load", timeout: 60000 });
      let full = false;
      await new Promise((r) => setTimeout(r, 2500));
      for (const action of actions) {
        const [verb, arg] = action.split(":");
        if (verb === "wait") await new Promise((r) => setTimeout(r, Number(arg)));
        else if (verb === "full") full = true;
        else if (verb === "click") {
          const sel = arg === "guide" || arg === "assets" ? `[data-gpr="${arg}"]` : arg;
          const el = await page.$(sel);
          if (!el) console.log("missing for click:", sel);
          else { await el.evaluate((e) => e.click()); await new Promise((r) => setTimeout(r, 2500)); }
        } else if (verb === "clicktext") {
          const text = action.slice(10);
          const ok = await page.evaluate((t) => {
            const el = Array.from(document.querySelectorAll("a, button, summary")).find((e) => e.textContent.replace(/\s+/g, " ").includes(t) && e.getClientRects().length);
            if (el) el.click();
            return !!el;
          }, text);
          if (!ok) console.log("missing for clicktext:", text);
          await new Promise((r) => setTimeout(r, 2500));
        } else if (verb === "back") {
          await page.goBack().catch(() => {});
          await new Promise((r) => setTimeout(r, 2500));
        } else if (verb === "reload") {
          await page.reload({ waitUntil: "load" });
          await new Promise((r) => setTimeout(r, 2500));
        } else if (verb === "scroll") {
          await page.evaluate((y) => window.scrollTo(0, Number(y)), arg);
          await new Promise((r) => setTimeout(r, 800));
        } else if (verb === "evalfile") {
          console.log("eval:", JSON.stringify(await page.evaluate(fs.readFileSync(action.slice(9), "utf8"))));
        } else if (verb === "moveto") {
          const rest = action.slice(7);
          const to = await page.evaluate(rest.slice(rest.indexOf(":") + 1));
          if (!to) console.log("missing for moveto:", rest);
          else await page.mouse.move(to.x, to.y, { steps: Number(rest.slice(0, rest.indexOf(":"))) || 1 });
        } else if (verb === "eval") {
          console.log("eval:", JSON.stringify(await page.evaluate(action.slice(5))));
        } else if (verb === "shot") {
          const file = path.join(outdir, String(++n).padStart(2, "0") + ".png");
          await page.screenshot({ path: file });
          console.log(file);
        }
      }
      const info = await page.evaluate(() => ({
        url: location.href,
        tabs: Array.from(document.querySelectorAll(".gpr-tab")).map((t) => t.textContent.trim() + (t.closest("form,.CommentBox,[class*=Editor]") ? " (IN EDITOR!)" : "")),
        panels: Array.from(document.querySelectorAll("[id^=gpr-][id$=-panel]")).map((p) => p.id),
        placeholders: document.querySelectorAll(".gpr-placeholder").length,
      }));
      const file = path.join(outdir, String(++n).padStart(2, "0") + ".png");
      await page.screenshot({ path: file, fullPage: full });
      console.log(file, JSON.stringify(info));
    }
  } finally {
    await browser.close();
    if (!persistent) fs.rmSync(profile, { recursive: true, force: true });
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
