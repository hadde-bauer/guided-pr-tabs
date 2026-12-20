/* Development hosts for a copy of the extension: the local GitLab
   (tools/gitlab-local, http://127.0.0.1:8929) is no host the released
   add-on asks for — match patterns take no port, so it would be every
   local server. tools/dev-firefox.js (and e2e runs against the local
   GitLab) copy extension/ and add these hosts to the copy's manifest.
   GPR_DEV_HOSTS: comma-separated match patterns (default http://127.0.0.1/*;
   "none" for none). */
"use strict";
const fs = require("fs");
const path = require("path");

function devHosts() {
  const value = process.env.GPR_DEV_HOSTS;
  if (value === "none") return [];
  return (value || "http://127.0.0.1/*").split(",").map((s) => s.trim()).filter(Boolean);
}

/* Adds hosts where the manifest lists gitlab.com: host permissions,
   web-accessible resources and content scripts. */
function addDevHosts(dir, hosts) {
  hosts = hosts || devHosts();
  if (!hosts.length) return;
  const file = path.join(dir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  const add = (list) => (list.includes("https://gitlab.com/*") ? list.concat(hosts.filter((h) => !list.includes(h))) : list);
  manifest.host_permissions = add(manifest.host_permissions || []);
  for (const entry of manifest.web_accessible_resources || []) entry.matches = add(entry.matches || []);
  for (const entry of manifest.content_scripts || []) entry.matches = add(entry.matches || []);
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
}

module.exports = { addDevHosts, devHosts };
