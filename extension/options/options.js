/* The settings page (Firefox: Add-ons Manager › Guided PR Tabs › Preferences;
   Chrome: the extension's Details › Extension options): one
   JSON document, its schema in the README.
   hosts: self-managed GitLab instances, stored as "hosts". Each is an
   optional host permission, asked for on Save; background.js runs the
   content scripts on every granted one.
   agents: the user's own config/agents.json, stored as "agentsConfig"
   (background.js reads it). */
(function (root) {
  "use strict";

  /* An instance's address ("gitlab.example.com", "http://127.0.0.1:8929")
     -> the match pattern to ask for ("*://127.0.0.1/*"); throws with the
     reason when there is none. The pattern covers http and https, and
     every port: Firefox takes a port in a pattern but then matches
     nothing. */
  function hostPattern(input) {
    var text = String(input || "").trim();
    if (!text) throw new Error("\"url\" must be the instance's address, e.g. https://gitlab.example.com.");
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = "https://" + text;
    var url;
    try { url = new URL(text); } catch (e) { throw new Error(input + " is not a web address."); }
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http and https addresses work.");
    if (!url.hostname || url.hostname.indexOf("*") !== -1) throw new Error("Enter one host, without wildcards.");
    if (/^(github|gitlab)\.com$/.test(url.hostname)) throw new Error(url.hostname + " works without an entry.");
    return "*://" + url.hostname + "/*";
  }

  /* The settings JSON, checked: { hosts, patterns, agents }; throws with
     what is wrong. */
  function parseSettings(text) {
    var settings;
    try { settings = JSON.parse(text); } catch (e) { throw new Error("Not valid JSON: " + e.message); }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("The settings must be a JSON object.");
    var unknown = Object.keys(settings).filter(function (key) { return key !== "hosts" && key !== "agents"; });
    if (unknown.length) throw new Error("Unknown setting: " + unknown.join(", ") + ".");
    var hosts = settings.hosts || [];
    if (!Array.isArray(hosts)) throw new Error("\"hosts\" must be a list.");
    var patterns = hosts.map(function (host, i) {
      if (!host || host.platform !== "gitlab") throw new Error("hosts[" + i + "]: \"platform\" must be \"gitlab\".");
      try { return hostPattern(host.url); } catch (e) { throw new Error("hosts[" + i + "]: " + e.message); }
    });
    var agents = settings.agents;
    if (agents !== undefined && !(agents && Array.isArray(agents.tools))) throw new Error("\"agents\" must be an object with a \"tools\" list.");
    return { hosts: hosts, patterns: patterns, agents: agents };
  }

  /* ---------- the page ---------- */

  var ADDED = /^\*:\/\/[^*/]+\/\*$/; // what hostPattern asks for

  function start(doc, api) {
    var area = doc.getElementById("settings");
    var status = doc.getElementById("status");
    function say(text, isError) {
      status.textContent = text;
      status.className = isError ? "error" : "";
    }
    function failed(e) { say(String(e && e.message || e), true); }

    function show() {
      return Promise.all([api.storage.local.get(["hosts", "agentsConfig"]), api.permissions.getAll()]).then(function (found) {
        var settings = { hosts: found[0].hosts || [] };
        if (found[0].agentsConfig) settings.agents = found[0].agentsConfig;
        area.value = JSON.stringify(settings, null, 2) + "\n";
        // Access taken away in the Add-ons Manager.
        var granted = found[1].origins || [];
        var missing = settings.hosts.filter(function (h) { return granted.indexOf(hostPattern(h.url)) === -1; });
        if (missing.length) say("No access to " + missing.map(function (h) { return h.url; }).join(", ") + ": Save asks the browser again.", true);
      }).catch(failed);
    }

    doc.getElementById("save").addEventListener("click", function () {
      var settings;
      try { settings = parseSettings(area.value); } catch (e) { failed(e); return; }
      // Right in the click handler: Firefox only asks during user input.
      var asked = settings.patterns.length ? api.permissions.request({ origins: settings.patterns }) : Promise.resolve(true);
      asked.then(function (granted) {
        if (!granted) throw new Error("The browser did not give access to the hosts: nothing saved.");
        return api.permissions.getAll();
      }).then(function (all) {
        var dropped = (all.origins || []).filter(function (o) { return ADDED.test(o) && settings.patterns.indexOf(o) === -1; });
        return Promise.all([
          dropped.length ? api.permissions.remove({ origins: dropped }) : null,
          api.storage.local.set({ hosts: settings.hosts }),
          settings.agents ? api.storage.local.set({ agentsConfig: settings.agents }) : api.storage.local.remove("agentsConfig"),
        ]);
      }).then(function () {
        say("Saved.");
        return show();
      }, failed);
    });
    show();
  }

  if (typeof module !== "undefined" && module.exports) module.exports = { hostPattern: hostPattern, parseSettings: parseSettings };
  else if (root.document && typeof browser !== "undefined") start(root.document, browser);
})(typeof window !== "undefined" ? window : globalThis);
