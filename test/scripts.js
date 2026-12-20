/* The content scripts in the manifest's order, for tests that run them in
   a jsdom window: new modules need no test changes. */
const fs = require("node:fs");
const path = require("node:path");

const EXTENSION = path.join(__dirname, "..", "extension");
const MANIFEST = JSON.parse(fs.readFileSync(path.join(EXTENSION, "manifest.json"), "utf8"));

/* Paths of the content scripts, without the named files (e.g. main.js). */
function contentScripts(without = []) {
  return MANIFEST.content_scripts[0].js.filter((f) => !without.includes(path.basename(f))).map((f) => path.join(EXTENSION, f));
}

/* Runs them in window w (jsdom, runScripts: "outside-only"). */
function loadScripts(w, without = []) {
  for (const file of contentScripts(without)) w.eval(fs.readFileSync(file, "utf8"));
}

module.exports = { contentScripts, loadScripts, MANIFEST };
