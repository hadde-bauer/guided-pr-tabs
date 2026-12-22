/* Self-managed GitLab hosts for a test or development Firefox, set the
   way a user sets them: on the settings page. The local GitLab
   (tools/gitlab-local, http://127.0.0.1:8929) is no host the add-on
   knows. Used by tools/dev-firefox.js and tools/e2e-gitlab.js.

   LAUNCH: what puppeteer.launch needs for that (merge it in): a fixed
   address for the add-on's pages (kept on reinstall), optional
   permissions granted without a prompt, and system access (else the
   remote protocol may not open moz-extension: pages).
   GPR_DEV_HOSTS (dev-firefox): comma-separated addresses, default
   http://127.0.0.1:8929; "none" for none. */
"use strict";
const ID = require("../extension/manifest.json").browser_specific_settings.gecko.id;
const UUID = "6f1c3a52-5b1e-4b8e-9a51-2c8d0e7a4f10";
const SETTINGS = "moz-extension://" + UUID + "/options/options.html";

const LAUNCH = {
  env: Object.assign({}, process.env, { MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" }),
  extraPrefsFirefox: {
    "extensions.webextensions.uuids": JSON.stringify({ [ID]: UUID }),
    "extensions.webextensions.keepUuidOnUninstall": true,
    "extensions.webextOptionalPermissionPrompts": false,
  },
};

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

/* Saves hosts (addresses) as the settings' hosts and waits until the
   background script has registered the content scripts for them. */
async function addHosts(browser, hosts, settingsUrl) {
  if (!hosts.length) return;
  const page = await browser.newPage();
  try {
    // An extension page's load event never reaches the remote protocol.
    page.goto(settingsUrl || SETTINGS).catch(() => {});
    await poll(page, "did not open", () => !!document.getElementById("host-add") && document.querySelectorAll("#host-list .host").length >= 2);
    for (const url of hosts) {
      const shown = await page.$$eval("#host-list .host", (cards) => cards.map((c) => c.dataset.host));
      if (shown.includes(new URL(/:\/\//.test(url) ? url : "https://" + url).host)) continue;
      await page.$eval("#host-url", (el, text) => { el.value = text; }, url);
      await page.click("#host-add");
      await poll(page, url + " not planted", (wanted) => !document.getElementById("host-url").value
        && [...document.querySelectorAll("#host-list .host")].some((c) => c.dataset.host === wanted), new URL(/:\/\//.test(url) ? url : "https://" + url).host);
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

module.exports = { LAUNCH, UUID, devHosts, addHosts };
