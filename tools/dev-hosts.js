/* Self-managed GitLab hosts for a test or development Firefox, added the
   way a user adds them: on the settings page. The local GitLab
   (tools/gitlab-local, http://127.0.0.1:8929) is no host the add-on
   knows. Used by tools/dev-firefox.js and tools/e2e-gitlab.js.

   launchOptions(profile): what puppeteer.launch needs for that (merge it
   in): a fixed address for the add-on's pages (kept on reinstall),
   optional permissions granted without a prompt, and system access (else
   the remote protocol may not open moz-extension: pages).
   GPR_DEV_HOSTS (dev-firefox): comma-separated addresses, default
   http://127.0.0.1:8929; "none" for none. */
"use strict";
const fs = require("fs");
const path = require("path");
const ID = require("../extension/manifest.json").browser_specific_settings.gecko.id;
const UUID = "6f1c3a52-5b1e-4b8e-9a51-2c8d0e7a4f10";
const SETTINGS = "moz-extension://" + UUID + "/options/options.html";

/* The pref maps every add-on of the profile to its address: the
   profile's other add-ons keep theirs. */
function launchOptions(profile) {
  let uuids = {};
  try {
    const line = /user_pref\("extensions\.webextensions\.uuids", ("(?:[^"\\]|\\.)*")\);/.exec(fs.readFileSync(path.join(profile, "prefs.js"), "utf8"));
    if (line) uuids = JSON.parse(JSON.parse(line[1]));
  } catch (e) {}
  return {
    env: Object.assign({}, process.env, { MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" }),
    extraPrefsFirefox: {
      "extensions.webextensions.uuids": JSON.stringify(Object.assign(uuids, { [ID]: UUID })),
      // Also after dev-firefox reinstalls the add-on.
      "extensions.webextensions.keepUuidOnUninstall": true,
      "extensions.webextOptionalPermissionPrompts": false,
    },
  };
}

function devHosts() {
  const value = process.env.GPR_DEV_HOSTS;
  if (value === "none") return [];
  return (value || "http://127.0.0.1:8929").split(",").map((s) => s.trim()).filter(Boolean);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* fn's answer in the page once it is truthy; evaluation errors (the page
   still navigating) count as not yet. */
async function poll(page, what, fn, arg) {
  for (let i = 0; i < 75; i++) {
    const answer = await page.evaluate(fn, arg).catch(() => null);
    if (answer) return answer;
    await sleep(200);
  }
  throw new Error("settings page: " + what);
}

/* Adds hosts (addresses) on the settings page of the installed add-on and
   waits until the background script has registered the content scripts
   for them. */
async function addHosts(browser, hosts) {
  if (!hosts.length) return;
  const page = await browser.newPage();
  try {
    // An extension page's load event never reaches the remote protocol.
    page.goto(SETTINGS).catch(() => {});
    await poll(page, "did not open", () => !!document.getElementById("host-form"));
    for (const host of hosts) {
      await page.$eval("#host", (el, value) => { el.value = value; }, host);
      await page.click("#host-form button[type=submit]");
      // Done (the field empties) or refused (a message) before the next.
      await poll(page, "no answer for " + host, () => !document.getElementById("host").value || document.querySelector("#host-status.error"));
    }
    const patterns = hosts.map((h) => "*://" + new URL(/:\/\//.test(h) ? h : "https://" + h).hostname + "/*");
    await poll(page, "hosts not registered", async (wanted) => {
      const found = await browser.scripting.getRegisteredContentScripts();
      const matches = found.flatMap((s) => s.matches);
      return wanted.every((p) => matches.includes(p));
    }, patterns);
  } finally {
    await page.close();
  }
}

module.exports = { launchOptions, devHosts, addHosts };
