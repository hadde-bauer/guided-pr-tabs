/* The browser the test and screenshot tools drive: Firefox (default) or
   Google Chrome (GPR_BROWSER=chrome), with the extension installed.
   FIREFOX / CHROME name the binaries.

   Chrome asks before it grants an optional host permission, and a test
   cannot answer that prompt, so for self-managed hosts it gets a copy of
   the extension that already holds them (in host_permissions); the
   settings page's Save then registers them without asking. */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const puppeteer = require("puppeteer-core");

const NAME = process.env.GPR_BROWSER === "chrome" ? "chrome" : "firefox";

function launch(options) {
  const o = Object.assign({ headless: !process.env.HEADFUL }, options);
  if (NAME === "chrome") {
    return puppeteer.launch({
      browser: "chrome",
      executablePath: process.env.CHROME || "/opt/google/chrome/chrome",
      enableExtensions: true,
      pipe: true,
      headless: o.headless,
      userDataDir: o.profile,
      defaultViewport: o.viewport,
      args: o.dark ? ["--force-dark-mode", "--blink-settings=preferredColorScheme=0"] : [],
    });
  }
  return puppeteer.launch(Object.assign({
    browser: "firefox",
    executablePath: process.env.FIREFOX || "/usr/bin/firefox",
    headless: o.headless,
    userDataDir: o.profile,
    defaultViewport: o.viewport,
  }, o.firefox || {}));
}

function hostPattern(host) {
  return "*://" + new URL(/:\/\//.test(host) ? host : "https://" + host).hostname + "/*";
}

/* Chrome reads native-messaging hosts from the profile folder, so the
   throwaway profile gets the helper that native/install.sh set up (Firefox
   finds it in the home folder). */
function registerHelper(profile, id) {
  const launcher = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "guided-pr-tabs", "guided-pr-agent");
  if (!profile || !fs.existsSync(launcher)) return;
  const dir = path.join(profile, "NativeMessagingHosts");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "guided_pr_tabs_agent.json"), JSON.stringify({
    name: "guided_pr_tabs_agent", description: "Guided PR Tabs (tests)", path: launcher, type: "stdio",
    allowed_origins: ["chrome-extension://" + id + "/"],
  }, null, 2));
}

/* Installs the extension (a copy holding `hosts` in Chrome) and answers
   { id, settings, cleanUp }: settings is the settings page's address.
   profile: Chrome's profile folder, for the helper. */
async function install(browser, ext, hosts, firefoxUuid, profile) {
  let source = ext;
  let copy = null;
  if (NAME === "chrome" && hosts && hosts.length) {
    copy = fs.mkdtempSync(path.join(os.tmpdir(), "gpr-ext-"));
    fs.cpSync(ext, copy, { recursive: true });
    const file = path.join(copy, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    manifest.host_permissions = manifest.host_permissions.concat(hosts.map(hostPattern));
    fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
    source = copy;
  }
  const installed = await browser.installExtension(source);
  const id = typeof installed === "string" ? installed : installed.id;
  if (NAME === "chrome") registerHelper(profile, id);
  const base = NAME === "chrome" ? "chrome-extension://" + id : "moz-extension://" + firefoxUuid;
  return {
    id,
    settings: base + "/options/options.html",
    cleanUp: () => { if (copy) fs.rmSync(copy, { recursive: true, force: true }); },
  };
}

module.exports = { NAME, launch, install, hostPattern };
