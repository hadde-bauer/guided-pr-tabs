/* The settings page (Add-ons Manager › Guided PR Tabs › Preferences).
   GitLab hosts: each is a granted optional host permission, and the
   background script runs the content scripts on every granted host.
   Agents: the user's own config/agents.json, saved under the storage key
   "agentsConfig" (background.js reads it). */
(function (root) {
  "use strict";

  /* A host as typed ("gitlab.example.com", "http://127.0.0.1:8929/x") ->
     the match pattern to ask for ("http://127.0.0.1/*"); throws with the
     reason when there is none. Firefox takes a port in a pattern but then
     matches nothing, so access covers every port of the host. */
  function hostPattern(input) {
    var text = String(input || "").trim();
    if (!text) throw new Error("Enter your GitLab's address, e.g. https://gitlab.example.com.");
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = "https://" + text;
    var url;
    try { url = new URL(text); } catch (e) { throw new Error("That is not a web address."); }
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http and https addresses work.");
    if (!url.hostname || url.hostname.indexOf("*") !== -1) throw new Error("Enter one host, without wildcards.");
    if (/^(github|gitlab)\.com$/.test(url.hostname)) throw new Error(url.hostname + " works without adding it.");
    return url.protocol + "//" + url.hostname + "/*";
  }

  function isText(value) { return typeof value === "string" && value.trim() !== ""; }
  function isObject(value) { return !!value && typeof value === "object" && !Array.isArray(value); }

  /* What is wrong with an agent config (what background.js and the
     Regenerate dialog rely on), as sentences; none when it is fine. */
  function agentsProblems(config) {
    if (!isObject(config)) return ["The config must be a JSON object."];
    if (!Array.isArray(config.tools) || !config.tools.length) return ["\"tools\" must be a list of at least one CLI."];
    var problems = [];
    if (config.efforts != null && !isObject(config.efforts)) problems.push("\"efforts\" must be an object (effort id: label).");
    var toolIds = {};
    config.tools.forEach(function (tool, i) {
      var where = "tools[" + i + "]";
      if (!isObject(tool)) { problems.push(where + " must be an object."); return; }
      if (!isText(tool.id)) problems.push(where + ": \"id\" must be a non-empty string.");
      else if (toolIds[tool.id]) problems.push(where + ": the id \"" + tool.id + "\" is used twice.");
      else { toolIds[tool.id] = true; where += " (" + tool.id + ")"; }
      if (!isText(tool.label)) problems.push(where + ": \"label\" must be a non-empty string.");
      if (!Array.isArray(tool.models)) { problems.push(where + ": \"models\" must be a list (empty for none)."); return; }
      var modelIds = {};
      tool.models.forEach(function (model, j) {
        var at = where + ".models[" + j + "]";
        if (!isObject(model)) { problems.push(at + " must be an object."); return; }
        if (!isText(model.id)) problems.push(at + ": \"id\" must be a non-empty string.");
        else if (modelIds[model.id]) problems.push(at + ": the id \"" + model.id + "\" is used twice.");
        else { modelIds[model.id] = true; at += " (" + model.id + ")"; }
        ["label", "target"].forEach(function (key) {
          if (model[key] != null && !isText(model[key])) problems.push(at + ": \"" + key + "\" must be a non-empty string.");
        });
        if (model.efforts != null && !(Array.isArray(model.efforts) && model.efforts.every(isText))) {
          problems.push(at + ": \"efforts\" must be a list of effort ids.");
        } else if (model.effort != null && (model.efforts || []).indexOf(model.effort) === -1) {
          problems.push(at + ": \"effort\" must be one of its efforts.");
        }
      });
      if (tool.model != null && !modelIds[tool.model]) problems.push(where + ": \"model\" must name one of its models.");
    });
    return problems;
  }

  /* ---------- the page ---------- */

  function start(doc, api) {
    function $(id) { return doc.getElementById(id); }
    function say(id, text, isError) {
      $(id).textContent = text || "";
      $(id).classList.toggle("error", !!isError);
    }
    function failed(id) { return function (e) { say(id, String(e && e.message || e), true); }; }

    var builtIn = api.runtime.getManifest().host_permissions || [];
    function showHosts() {
      return Promise.resolve(api.permissions.getAll()).then(function (all) {
        var origins = (all.origins || []).filter(function (o) { return builtIn.indexOf(o) === -1; });
        var list = $("hosts");
        list.textContent = "";
        origins.forEach(function (origin) {
          var item = doc.createElement("li");
          var name = doc.createElement("span");
          name.textContent = origin.replace(/\/\*$/, "");
          var remove = doc.createElement("button");
          remove.type = "button";
          remove.textContent = "Remove";
          remove.addEventListener("click", function () {
            api.permissions.remove({ origins: [origin] }).then(function () {
              say("host-status", "Removed " + name.textContent + ".");
            }, failed("host-status"));
          });
          item.appendChild(name);
          item.appendChild(remove);
          list.appendChild(item);
        });
        $("hosts-empty").hidden = origins.length > 0;
      }).catch(failed("host-status"));
    }

    $("host-form").addEventListener("submit", function (event) {
      event.preventDefault();
      var pattern;
      try { pattern = hostPattern($("host").value); } catch (e) { say("host-status", e.message, true); return; }
      var name = pattern.replace(/\/\*$/, "");
      // Right in the event handler: Firefox only asks during user input.
      api.permissions.request({ origins: [pattern] }).then(function (granted) {
        if (!granted) { say("host-status", "Firefox was not allowed to give access to " + name + ".", true); return; }
        $("host").value = "";
        say("host-status", "Added " + name + ".");
      }, failed("host-status"));
    });
    // Also when access changes in the Add-ons Manager.
    api.permissions.onAdded.addListener(showHosts);
    api.permissions.onRemoved.addListener(showHosts);
    showHosts();

    var defaultsText = fetch(api.runtime.getURL("config/agents.json")).then(function (res) { return res.text(); });
    function showAgents() {
      return Promise.all([api.storage.local.get("agentsConfig"), defaultsText]).then(function (found) {
        var own = found[0] && found[0].agentsConfig;
        $("agents").value = own ? JSON.stringify(own, null, 2) + "\n" : found[1];
        $("agents-source").textContent = own ? "Your own config." : "The built-in config.";
        $("agents-reset").disabled = !own;
      }).catch(failed("agents-status"));
    }

    $("agents-save").addEventListener("click", function () {
      var config;
      try { config = JSON.parse($("agents").value); } catch (e) { say("agents-status", "Not valid JSON: " + e.message, true); return; }
      var problems = agentsProblems(config);
      if (problems.length) { say("agents-status", problems.join("\n"), true); return; }
      defaultsText.then(function (text) {
        // The built-in config, unchanged: nothing of the user's to keep.
        if (JSON.stringify(config) === JSON.stringify(JSON.parse(text))) return api.storage.local.remove("agentsConfig").then(function () { return "built-in"; });
        return api.storage.local.set({ agentsConfig: config });
      }).then(function (which) {
        say("agents-status", which === "built-in" ? "That is the built-in config: nothing saved." : "Saved. The dialog uses it the next time it opens.");
        return showAgents();
      }, failed("agents-status"));
    });

    $("agents-reset").addEventListener("click", function () {
      api.storage.local.remove("agentsConfig").then(function () {
        say("agents-status", "Back to the built-in config.");
        return showAgents();
      }, failed("agents-status"));
    });
    showAgents();
  }

  var exported = { hostPattern: hostPattern, agentsProblems: agentsProblems, start: start };
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  else if (root.document && typeof browser !== "undefined") start(root.document, browser);
})(typeof window !== "undefined" ? window : globalThis);
