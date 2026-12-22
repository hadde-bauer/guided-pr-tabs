/* The settings page (Firefox: Add-ons Manager › Guided PR Tabs ›
   Preferences; Chrome: the extension's Details › Extension options; both:
   the toolbar button's popup). It opens in a tab of its own.

   Vibe check: lamps for the local helper, git, gh and glab (with who they
   are signed in as), the browser's own sessions, the agent CLIs and the
   hosts. Host garden: github.com and gitlab.com, plus self-managed GitLab
   instances, stored as "hosts" ([{ url, platform }]); each is an optional
   host permission, asked for when it is added; background.js runs the
   content scripts on every granted one. Agent pals: the CLIs, models and
   efforts of Regenerate Guide, stored as "agentsConfig" (the user's own
   config/agents.json; background.js reads it) once they differ from the
   built-in one. Spellbook: all of it as one JSON document (schema in the
   README). */
(function (root) {
  "use strict";

  var ADDED = /^\*:\/\/[^*/]+\/\*$/; // what hostPattern asks for
  var SCRIPTS_ID = "gpr-hosts"; // background.js registers the hosts' content scripts under it
  var MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,99}$/; // as the helper checks them
  var BUILT_IN_HOSTS = [
    { url: "https://github.com", platform: "github", builtIn: true },
    { url: "https://gitlab.com", platform: "gitlab", builtIn: true },
  ];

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

  /* ---------- hosts ---------- */

  /* Hosts with one more: { hosts, pattern }; throws with the reason. */
  function planHostAdd(hosts, input, platform) {
    if (platform !== "gitlab") throw new Error("Only GitLab instances for now.");
    var pattern = hostPattern(input);
    var text = String(input).trim().replace(/\/+$/, "");
    var url = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : "https://" + text;
    var origin = new URL(url).origin;
    if (hosts.some(function (h) { return originOf(h.url) === origin; })) throw new Error(origin.replace(/^https?:\/\//, "") + " is already in the garden.");
    return { hosts: hosts.concat([{ url: origin, platform: platform }]), pattern: pattern };
  }

  /* Hosts without one: { hosts, drop } with the permissions no host
     needs any more. */
  function planHostRemove(hosts, url) {
    var left = hosts.filter(function (h) { return h.url !== url; });
    var keep = left.map(function (h) { return hostPattern(h.url); });
    var gone;
    try { gone = hostPattern(url); } catch (e) { gone = null; }
    return { hosts: left, drop: gone && keep.indexOf(gone) === -1 ? [gone] : [] };
  }

  function originOf(url) {
    var text = String(url || "").trim();
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = "https://" + text;
    try { return new URL(text).origin; } catch (e) { return null; }
  }

  function hostOf(url) {
    var origin = originOf(url);
    return origin ? new URL(origin).host : String(url);
  }

  /* ---------- agents ---------- */

  function copy(value) { return JSON.parse(JSON.stringify(value)); }
  function sameConfig(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

  function findModel(config, toolId, modelId) {
    var tool = (config.tools || []).find(function (t) { return t.id === toolId; });
    if (!tool) throw new Error("No such agent: " + toolId);
    var model = modelId == null ? null : (tool.models || []).find(function (m) { return m.id === modelId; });
    if (modelId != null && !model) throw new Error("No such model: " + modelId);
    return { tool: tool, model: model };
  }

  /* Each edit answers a changed copy of the config, or throws. */
  var edits = {
    defaultModel: function (config, toolId, modelId) {
      config = copy(config);
      findModel(config, toolId, modelId).tool.model = modelId;
      return config;
    },
    toggleEffort: function (config, toolId, modelId, effort, order) {
      config = copy(config);
      var model = findModel(config, toolId, modelId).model;
      var efforts = model.efforts || [];
      if (efforts.indexOf(effort) !== -1) {
        if (efforts.length === 1) throw new Error("A model needs at least one effort.");
        model.efforts = efforts.filter(function (e) { return e !== effort; });
        if (model.effort === effort) model.effort = model.efforts[Math.floor((model.efforts.length - 1) / 2)];
      } else {
        var rank = order || [];
        model.efforts = efforts.concat([effort]).sort(function (a, b) { return rank.indexOf(a) - rank.indexOf(b); });
        if (!model.effort) model.effort = effort;
      }
      return config;
    },
    defaultEffort: function (config, toolId, modelId, effort) {
      config = copy(config);
      var model = findModel(config, toolId, modelId).model;
      if ((model.efforts || []).indexOf(effort) === -1) throw new Error("Switch the effort on first.");
      model.effort = effort;
      return config;
    },
    rename: function (config, toolId, modelId, label) {
      config = copy(config);
      var text = String(label || "").trim();
      if (!text) throw new Error("A model needs a name.");
      findModel(config, toolId, modelId).model.label = text.slice(0, 60);
      return config;
    },
    target: function (config, toolId, modelId, target) {
      config = copy(config);
      var text = String(target || "").trim();
      if (!MODEL_RE.test(text)) throw new Error("A model id is letters, digits and . _ : / @ [ ] - (no spaces).");
      findModel(config, toolId, modelId).model.target = text;
      return config;
    },
    addModel: function (config, toolId, efforts) {
      config = copy(config);
      var tool = findModel(config, toolId).tool;
      var models = tool.models || (tool.models = []);
      var id = "new-model";
      for (var n = 2; models.some(function (m) { return m.id === id; }); n++) id = "new-model-" + n;
      var template = models.find(function (m) { return m.id === tool.model; }) || models[0];
      var list = template ? template.efforts.slice() : (efforts || ["medium"]).slice();
      models.push({ id: id, label: "New model", target: id, efforts: list,
        effort: template && list.indexOf(template.effort) !== -1 ? template.effort : list[Math.floor((list.length - 1) / 2)] });
      if (!tool.model) tool.model = id;
      return config;
    },
    removeModel: function (config, toolId, modelId) {
      config = copy(config);
      var tool = findModel(config, toolId, modelId).tool;
      tool.models = tool.models.filter(function (m) { return m.id !== modelId; });
      if (tool.model === modelId) {
        if (tool.models.length) tool.model = tool.models[0].id;
        else delete tool.model;
      }
      return config;
    },
  };

  /* ---------- what the lamps say ---------- */

  function accountFor(status, platform, host) {
    return status && status.accounts ? status.accounts.find(function (a) { return a.platform === platform && a.host === host; }) || null : null;
  }
  function cliFor(status, id) {
    return status && status.clis ? status.clis.find(function (c) { return c.id === id; }) || null : null;
  }
  function loginFix(platform, host) {
    if (platform === "github") return "gh auth login";
    return host === "gitlab.com" ? "glab auth login" : "glab auth login --hostname " + host.replace(/:\d+$/, "");
  }
  function plainError(error) {
    var text = String(error || "");
    if (/401|unauthori[sz]ed|not logged|no token|authenticat/i.test(text)) return "not signed in";
    if (/no such host|could not resolve|ENOTFOUND/i.test(text)) return "can't find that host";
    if (/refused|ECONNREFUSED/i.test(text)) return "connection refused";
    if (/timeout|timed out/i.test(text)) return "took too long";
    return text || "something went wrong";
  }

  function helperTile(state) {
    var tile = { key: "helper", source: "helper", icon: "🧚", title: "Local helper" };
    var s = state.helper;
    if (state.busy.helper || !s) return Object.assign(tile, { state: "busy", headline: "Knocking on the helper's door…" });
    if (!s.installed) {
      if (s.code === "timeout") return Object.assign(tile, { state: "warn", headline: "Fell asleep: no answer in time", detail: s.error });
      return Object.assign(tile, {
        state: "bad", headline: s.code === "forbidden" ? "Registered for another copy of the add-on" : "Not installed yet",
        detail: "Generate Guide and commenting from the Guide need it. Run this in the guided-pr-tabs checkout, then reload the add-on:",
        fix: "native/install.sh",
      });
    }
    if (s.outdated) {
      return Object.assign(tile, { state: "warn", headline: "Installed, but older than the add-on",
        detail: "It runs from your checkout: pull the latest guided-pr-tabs, then run", fix: "native/install.sh" });
    }
    return Object.assign(tile, { state: "ok", headline: "Ready to help!",
      detail: "helper " + (s.helper.version || "?") + " · node " + String(s.helper.node || "?").replace(/^v/, ""), path: s.helper.path });
  }

  function gitTile(state) {
    var tile = { key: "git", source: "helper", icon: "🌳", title: "git" };
    var s = state.helper;
    if (state.busy.helper || !s) return Object.assign(tile, { state: "busy", headline: "Looking for git…" });
    if (!s.installed) return Object.assign(tile, { state: "off", headline: "Asleep until the helper is installed" });
    if (s.outdated) return Object.assign(tile, { state: "off", headline: "This helper can't say", detail: "Update the helper to see git here." });
    if (!s.git || !s.git.path) return Object.assign(tile, { state: "bad", headline: "Not found", detail: "Install git, then run native/install.sh again: it keeps your PATH.", fix: "native/install.sh" });
    return Object.assign(tile, { state: "ok", headline: "git " + (s.git.version || ""), path: s.git.path });
  }

  function cliTile(state, platform) {
    var gh = platform === "github";
    var id = gh ? "gh" : "glab";
    var home = gh ? "github.com" : "gitlab.com";
    var tile = { key: id, source: "helper", icon: gh ? "🐙" : "🦊", title: (gh ? "GitHub" : "GitLab") + " CLI · " + id };
    var s = state.helper;
    if (state.busy.helper || !s) return Object.assign(tile, { state: "busy", headline: "Asking " + id + " who it is…" });
    if (!s.installed) return Object.assign(tile, { state: "off", headline: "Asleep until the helper is installed" });
    var cli = cliFor(s, id);
    if (!cli || !cli.path) {
      return Object.assign(tile, { state: "warn", headline: id + " is not installed",
        detail: "Posting Guides and comments on " + home + " needs it. Install it, then run native/install.sh again." });
    }
    var version = cli.version ? id + " " + cli.version : id;
    if (s.outdated) return Object.assign(tile, { state: "ok", headline: "Installed", detail: version });
    var account = accountFor(s, platform, home);
    var own = gh ? [] : state.hosts.map(function (h) { return accountFor(s, "gitlab", hostOf(h.url)); }).filter(Boolean);
    var ownOk = own.filter(function (a) { return a.user; }).length;
    var extra = own.length ? " · own hosts: " + ownOk + "/" + own.length + " signed in" : "";
    if (account && account.user) {
      return Object.assign(tile, { state: ownOk < own.length ? "warn" : "ok", headline: "Signed in as @" + account.user, detail: version + extra,
        fix: ownOk < own.length ? loginFix("gitlab", own.find(function (a) { return !a.user; }).host) : null, path: cli.path });
    }
    return Object.assign(tile, { state: "warn", headline: home + ": " + plainError(account && account.error), detail: version + extra,
      fix: loginFix(platform, home), path: cli.path });
  }

  function sessionTile(state, platform) {
    var gh = platform === "github";
    var home = gh ? "github.com" : "gitlab.com";
    var tile = { key: "session-" + platform, source: "sessions", icon: gh ? "🍪" : "🧁", title: "Browser · " + home };
    var found = state.sessions[home];
    if (state.busy.sessions || !found) return Object.assign(tile, { state: "busy", headline: "Peeking at the cookie jar…" });
    if (!found.reachable) return Object.assign(tile, { state: "bad", headline: "Can't reach " + home, detail: found.error || null });
    if (found.user) return Object.assign(tile, { state: "ok", headline: "Signed in as @" + found.user, detail: "Private " + (gh ? "pull" : "merge") + " requests work too" });
    return Object.assign(tile, { state: "warn", headline: "Signed out", detail: "Public " + (gh ? "pull" : "merge") + " requests still work. Sign in for private ones and to comment." });
  }

  function agentsTile(state) {
    var tile = { key: "agents", source: "helper", icon: "🤖", title: "Agent CLIs" };
    var s = state.helper;
    if (state.busy.helper || !s) return Object.assign(tile, { state: "busy", headline: "Rounding up the agents…" });
    if (!s.installed) return Object.assign(tile, { state: "off", headline: "Asleep until the helper is installed" });
    var config = effectiveAgents(state);
    var offered = (config ? config.tools : []).filter(function (t) { return t.tested !== false && (t.models || []).length; }).map(function (t) { return t.id; });
    var ready = (s.tools || []).filter(function (t) { return t.available && offered.indexOf(t.id) !== -1; });
    if (!ready.length) return Object.assign(tile, { state: "bad", headline: "No agent CLI found", detail: "Install Claude Code, agy or Muse, then run native/install.sh again.", fix: "native/install.sh" });
    return Object.assign(tile, { state: "ok", headline: ready.length + (ready.length === 1 ? " agent" : " agents") + " ready to write Guides",
      detail: ready.map(function (t) { return t.label.replace(/ CLI\b.*$/, ""); }).join(", ") });
  }

  function hostsTile(state) {
    var tile = { key: "hosts", source: "hosts", icon: "🌷", title: "Self-managed hosts" };
    if (!state.hosts.length) return Object.assign(tile, { state: "ok", headline: "github.com and gitlab.com work out of the box", detail: "Plant your own GitLab in the host garden." });
    var lamps = state.hosts.map(function (h) { return hostLamps(state, h); });
    if (lamps.some(function (l) { return l.some(function (x) { return x.state === "busy"; }); })) return Object.assign(tile, { state: "busy", headline: "Watering the garden…" });
    var inBloom = lamps.filter(blooming).length;
    var anyBad = lamps.some(function (l) { return l.some(function (x) { return x.state === "bad"; }); });
    return Object.assign(tile, { state: inBloom === lamps.length ? "ok" : anyBad ? "bad" : "warn",
      headline: inBloom + " of " + lamps.length + (lamps.length === 1 ? " host" : " hosts") + " in full bloom",
      detail: state.hosts.map(function (h) { return hostOf(h.url); }).join(", ") });
  }

  function vibeTiles(state) {
    return [helperTile(state), gitTile(state), cliTile(state, "github"), cliTile(state, "gitlab"),
      sessionTile(state, "github"), sessionTile(state, "gitlab"), agentsTile(state), hostsTile(state)];
  }

  /* A host card's lamps: [{ key, label, state, text, fix?, action? }]. */
  function hostLamps(state, entry) {
    var host = hostOf(entry.url);
    var builtIn = !!entry.builtIn;
    var pattern = builtIn ? null : safePattern(entry.url);
    var access = builtIn || state.granted.indexOf(pattern) !== -1;
    var on = builtIn || state.registered.indexOf(pattern) !== -1;
    var probe = state.sessions[host];
    var busyProbe = state.busy.sessions || state.busy.hosts[host] || !probe;
    var lamps = [];

    if (busyProbe) lamps.push({ key: "reach", label: "Reachable", state: "busy", text: "pinging…" });
    else if (!probe.reachable) lamps.push({ key: "reach", label: "Reachable", state: "bad", text: plainError(probe.error) });
    else if (access && entry.platform === "gitlab" && probe.gitlab === false) lamps.push({ key: "reach", label: "Reachable", state: "warn", text: "answers, but not like GitLab" + (probe.status ? " (" + probe.status + ")" : "") });
    else lamps.push({ key: "reach", label: "Reachable", state: "ok", text: "answers" });

    lamps.push(access ? { key: "access", label: "Browser access", state: "ok", text: builtIn ? "built in" : "granted" }
      : { key: "access", label: "Browser access", state: "bad", text: "not granted", action: "grant" });
    lamps.push(on ? { key: "tabs", label: "Tabs", state: "ok", text: builtIn ? "always on" : "switched on" }
      : { key: "tabs", label: "Tabs", state: access ? "warn" : "off", text: access ? "switching on…" : "need access" });

    var cli = entry.platform === "github" ? "gh" : "glab";
    var s = state.helper;
    if (state.busy.helper || state.busy.hosts[host] || !s) lamps.push({ key: "cli", label: cli + " login", state: "busy", text: "asking…" });
    else if (!s.installed || s.outdated) lamps.push({ key: "cli", label: cli + " login", state: "off", text: s.installed ? "update the helper" : "no helper" });
    else {
      var account = accountFor(s, entry.platform, host);
      if (account && account.user) lamps.push({ key: "cli", label: cli + " login", state: "ok", text: "@" + account.user });
      else lamps.push({ key: "cli", label: cli + " login", state: "warn", text: plainError(account && account.error), fix: loginFix(entry.platform, host) });
    }

    if (busyProbe) lamps.push({ key: "session", label: "Browser session", state: "busy", text: "peeking…" });
    else if (probe.user) lamps.push({ key: "session", label: "Browser session", state: "ok", text: "@" + probe.user });
    else if (probe.reachable && access && probe.gitlab !== false) lamps.push({ key: "session", label: "Browser session", state: "warn", text: "signed out" });
    else lamps.push({ key: "session", label: "Browser session", state: "off", text: "unknown" });
    return lamps;
  }

  function safePattern(url) { try { return hostPattern(url); } catch (e) { return null; } }

  /* A host is in full bloom when nothing is red or yellow, but for the
     browser session (signed out, public projects still work) and lamps
     that cannot say (an older helper). */
  function blooming(lamps) {
    return lamps.every(function (l) {
      return l.state === "ok" || (l.key === "cli" && l.state === "off") || (l.key === "session" && (l.state === "warn" || l.state === "off"));
    });
  }

  function effectiveAgents(state) { return state.ownAgents || state.builtInAgents || null; }

  /* The mood over every lamp that counts: { ok, total, mood }. */
  function moodOf(tiles) {
    var counted = tiles.filter(function (t) { return t.state !== "off"; });
    var ok = counted.filter(function (t) { return t.state === "ok"; }).length;
    var mood = counted.some(function (t) { return t.state === "busy"; }) ? "curious"
      : counted.some(function (t) { return t.state === "bad"; }) ? "worried"
        : counted.some(function (t) { return t.state === "warn"; }) ? "hopeful" : "happy";
    return { ok: ok, total: counted.length, mood: mood };
  }

  var SAYS = {
    curious: ["Peeking at your setup… 👀", "Counting lamps… one, two, ✨"],
    happy: ["Everything's glowing! Go review something wonderful 💚", "All lamps green. I could dance! 💃", "Perfect vibes. Your PRs are in good hands 🫶"],
    hopeful: ["Almost there! A few lamps want a little hug 🤗", "So close! Check the yellow lamps 🌼"],
    worried: ["Uh-oh, a lamp went dark. I left hints below 🔧", "Something's off, but we'll fix it together 💪"],
  };

  /* ---------- the page ---------- */

  function start(doc, api, Happy) {
    var h = Happy.h;
    var state = {
      hosts: [], granted: [], registered: [], ownAgents: null, builtInAgents: null,
      helper: null, sessions: {}, busy: { helper: false, sessions: false, hosts: {} }, lastMood: null,
    };
    var $ = function (id) { return doc.getElementById(id); };

    /* ---- toasts ---- */
    function toast(text, kind) {
      var box = $("toasts");
      [].slice.call(box.children).forEach(function (old) { if (old.textContent === text) old.remove(); });
      while (box.children.length >= 3) box.firstChild.remove();
      var node = h("div", { class: "toast toast-" + (kind || "yay"), role: kind === "oops" ? "alert" : "status" }, text);
      box.appendChild(node);
      setTimeout(function () { node.classList.add("toast-out"); }, 3200);
      setTimeout(function () { node.remove(); }, 3700);
    }
    function failed(e) { toast(String(e && e.message || e), "oops"); }

    /* Re-renders keep focus on the element with the same data-key. */
    function keepFocus(fn) {
      var active = doc.activeElement;
      var key = active && active.dataset ? active.dataset.key : null;
      var range = active && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
      fn();
      if (!key) return;
      var again = doc.querySelector('[data-key="' + key.replace(/"/g, '\\"') + '"]');
      if (!again || again === active) return;
      again.focus({ preventScroll: true });
      if (range && typeof again.setSelectionRange === "function") again.setSelectionRange(range[0], range[1]);
    }

    function shortPath(text) { return text.length > 40 ? "…" + text.slice(-39) : text; }

    function copyButton(text) {
      return h("button", { type: "button", class: "chip-btn", "data-key": "copy:" + text, title: "Copy to the clipboard",
        onclick: function (event) {
          var button = event.currentTarget;
          Promise.resolve(navigator.clipboard && navigator.clipboard.writeText(text)).then(function () {
            button.textContent = "Copied! 🎉";
            setTimeout(function () { button.textContent = "Copy"; }, 1400);
          }, failed);
        } }, "Copy");
    }

    function fixLine(text, detail) {
      return h("div", { class: "fix" }, [detail ? h("span", { class: "fix-text" }, detail) : null,
        h("code", { class: "cmd" }, text), copyButton(text)]);
    }

    /* ---- the vibe check ---- */

    function renderTiles() {
      var tiles = vibeTiles(state);
      keepFocus(function () {
        var list = $("tiles");
        list.textContent = "";
        tiles.forEach(function (tile, i) {
          var lampNode = Happy.lamp(tile.state, tile.title);
          list.appendChild(h("article", { class: "tile card tint-" + (i % 6), dataset: { state: tile.state, tile: tile.key } }, [
            h("div", { class: "tile-top" }, [lampNode, h("span", { class: "tile-icon", "aria-hidden": "true" }, tile.icon)]),
            h("h3", { class: "tile-title" }, tile.title),
            h("p", { class: "tile-headline" }, tile.headline),
            tile.detail ? h("p", { class: "tile-detail" }, tile.detail) : null,
            tile.fix ? fixLine(tile.fix) : null,
            tile.path ? h("p", { class: "tile-path", title: tile.path }, shortPath(tile.path)) : null,
            h("div", { class: "tile-actions" }, [
              h("button", { type: "button", class: "btn btn-small", "data-key": "test:" + tile.key, disabled: tile.state === "busy",
                onclick: function () { testTile(tile); } }, tile.state === "busy" ? "Checking…" : "Test"),
            ]),
          ]));
        });
      });
      renderMood(tiles);
    }

    function renderMood(tiles) {
      var mood = moodOf(tiles || vibeTiles(state));
      var percent = mood.total ? Math.round((mood.ok / mood.total) * 100) : 0;
      $("mood-fill").style.width = percent + "%";
      $("mood-count").textContent = mood.mood === "curious" ? "checking…" : mood.ok + " / " + mood.total + " lamps glowing";
      $("mood-bar").setAttribute("aria-valuenow", String(percent));
      var mascot = doc.querySelector(".mascot");
      if (mascot) mascot.setAttribute("data-mood", mood.mood === "hopeful" ? "curious" : mood.mood);
      if (state.lastMood !== mood.mood) {
        var lines = SAYS[mood.mood];
        $("mascot-says").textContent = lines[Math.floor(Math.random() * lines.length)];
        $("mascot-says").classList.remove("pop");
        void $("mascot-says").offsetWidth;
        $("mascot-says").classList.add("pop");
        if (mood.mood === "happy" && state.lastMood === "curious") {
          doc.body.classList.add("all-green");
          setTimeout(function () { doc.body.classList.remove("all-green"); }, 1600);
        }
        state.lastMood = mood.mood;
      }
    }

    function renderAll() {
      renderTiles();
      renderHosts();
      renderAgents();
      renderSpellbook();
    }

    /* ---- checks ---- */

    function accountsToAsk(onlyHost) {
      var list = BUILT_IN_HOSTS.concat(state.hosts).map(function (h) { return { platform: h.platform, host: hostOf(h.url) }; });
      return onlyHost ? list.filter(function (a) { return a.host === onlyHost; }) : list;
    }

    function checkHelper() {
      state.busy.helper = true;
      renderAll();
      return Happy.helperStatus(accountsToAsk()).then(function (status) {
        state.helper = status;
        state.busy.helper = false;
        renderAll();
      });
    }

    function probeHost(entry) {
      if (entry.platform === "github") return Happy.githubSession();
      var access = entry.builtIn || state.granted.indexOf(safePattern(entry.url)) !== -1;
      return Happy.gitlabProbe(originOf(entry.url), access);
    }

    function checkSessions() {
      state.busy.sessions = true;
      renderAll();
      var all = BUILT_IN_HOSTS.concat(state.hosts);
      return Promise.all(all.map(function (entry) {
        return probeHost(entry).then(function (found) { state.sessions[hostOf(entry.url)] = found; });
      })).then(function () {
        state.busy.sessions = false;
        renderAll();
      });
    }

    function readAccess() {
      return Promise.all([
        api.permissions.getAll(),
        api.scripting && api.scripting.getRegisteredContentScripts ? api.scripting.getRegisteredContentScripts({ ids: [SCRIPTS_ID] }) : Promise.resolve([]),
      ]).then(function (found) {
        state.granted = (found[0].origins || []).filter(function (o) { return ADDED.test(o); });
        state.registered = [].concat.apply([], (found[1] || []).map(function (s) { return s.matches || []; }));
      });
    }

    function checkAll() {
      return Promise.all([readAccess().then(renderAll), checkHelper(), checkSessions()]).catch(failed);
    }

    function testTile(tile) {
      var done = tile.source === "sessions" ? checkSessions() : tile.source === "hosts" ? Promise.all([readAccess(), checkSessions(), checkHelper()]) : checkHelper();
      done.then(function () {
        var now = vibeTiles(state).find(function (t) { return t.key === tile.key; });
        if (now && now.state === "ok") toast(now.title + ": " + now.headline + " ✨");
        else if (now) toast(now.title + ": " + now.headline, now.state === "bad" ? "oops" : "meh");
      }, failed);
    }

    function testHost(entry) {
      var host = hostOf(entry.url);
      state.busy.hosts[host] = true;
      renderHosts();
      renderTiles();
      Promise.all([
        readAccess(),
        probeHost(entry).then(function (found) { state.sessions[host] = found; }),
        state.helper && state.helper.installed && !state.helper.outdated
          ? Happy.helperStatus(accountsToAsk(host)).then(function (status) {
            if (!status.installed || !state.helper || !state.helper.accounts) { if (!status.installed) state.helper = status; return; }
            state.helper.accounts = state.helper.accounts.filter(function (a) { return a.host !== host; }).concat(status.accounts || []);
          })
          : Promise.resolve(),
      ]).then(function () {
        delete state.busy.hosts[host];
        renderAll();
        var lamps = hostLamps(state, entry);
        if (blooming(lamps)) toast(host + " is in full bloom! 🌸");
        else toast(host + ": " + lamps.filter(function (l) { return l.state !== "ok" && l.state !== "off"; }).map(function (l) { return l.label + " " + l.text; }).join(" · "), "meh");
      }, failed);
    }

    /* ---- the host garden ---- */

    var FLOWERS = ["🌷", "🌻", "🌼", "🌸", "🌺", "🪴", "🍄", "🌵"];
    function flowerFor(host) {
      var sum = 0;
      for (var i = 0; i < host.length; i++) sum = (sum * 31 + host.charCodeAt(i)) >>> 0;
      return FLOWERS[sum % FLOWERS.length];
    }

    var uprooting = null;

    function renderHosts() {
      keepFocus(function () {
        var list = $("host-list");
        list.textContent = "";
        BUILT_IN_HOSTS.concat(state.hosts).forEach(function (entry, i) {
          var host = hostOf(entry.url);
          var lamps = hostLamps(state, entry);
          var allOk = blooming(lamps);
          var busy = lamps.some(function (l) { return l.state === "busy"; });
          var grant = lamps.find(function (l) { return l.action === "grant"; });
          var fix = lamps.find(function (l) { return l.fix; });
          list.appendChild(h("article", { class: "host card tint-" + ((i + 2) % 6) + (allOk ? " blooming" : ""), dataset: { host: host } }, [
            h("div", { class: "host-head" }, [
              h("span", { class: "host-avatar", "aria-hidden": "true" }, entry.platform === "github" ? "🐙" : entry.builtIn ? "🦊" : flowerFor(host)),
              h("div", { class: "host-name" }, [
                h("h3", null, host),
                h("div", { class: "chips" }, [
                  h("span", { class: "chip" }, entry.platform === "github" ? "GitHub" : "GitLab"),
                  h("span", { class: "chip " + (entry.builtIn ? "chip-built-in" : "chip-own") }, entry.builtIn ? "built in" : "self-managed"),
                  allOk ? h("span", { class: "chip chip-bloom" }, "in full bloom ✿") : null,
                ]),
              ]),
            ]),
            h("ul", { class: "host-lamps" }, lamps.map(function (l) {
              return h("li", { class: "host-lamp", dataset: { lamp: l.key, state: l.state } }, [
                Happy.lamp(l.state, l.label), h("span", { class: "host-lamp-label" }, l.label), h("span", { class: "host-lamp-text" }, l.text),
              ]);
            })),
            fix ? fixLine(fix.fix, "Sign in:") : null,
            h("div", { class: "host-actions" }, [
              h("button", { type: "button", class: "btn btn-small btn-mint", "data-key": "host-test:" + host, disabled: busy,
                onclick: function () { testHost(entry); } }, busy ? "Testing…" : "⚡ Test connection"),
              grant ? h("button", { type: "button", class: "btn btn-small btn-lemon", "data-key": "host-grant:" + host,
                onclick: function () { grantHost(entry); } }, "🔑 Grant access") : null,
              entry.builtIn ? null : h("button", { type: "button", class: "btn btn-small btn-ghost" + (uprooting === host ? " btn-danger" : ""), "data-key": "host-remove:" + host,
                onclick: function () { removeHost(entry); } }, uprooting === host ? "Sure? 🥺 Uproot it" : "Remove"),
            ]),
          ]));
        });
      });
    }

    function grantHost(entry) {
      var pattern = safePattern(entry.url);
      api.permissions.request({ origins: [pattern] }).then(function (granted) {
        if (!granted) { toast("The browser said no 🙈", "meh"); return; }
        toast("Access granted! 🔑");
        return readAccess().then(function () { return testHost(entry); });
      }, failed);
    }

    function addHost(event) {
      event.preventDefault();
      var input = $("host-url");
      var error = $("host-error");
      var plan;
      try { plan = planHostAdd(state.hosts, input.value, $("host-platform").value); } catch (e) {
        error.textContent = e.message;
        input.setAttribute("aria-invalid", "true");
        $("host-form").classList.remove("wiggle");
        void $("host-form").offsetWidth;
        $("host-form").classList.add("wiggle");
        return;
      }
      error.textContent = "";
      input.removeAttribute("aria-invalid");
      // Right in the handler: Firefox only asks during user input.
      api.permissions.request({ origins: [plan.pattern] }).then(function (granted) {
        if (!granted) throw new Error("The browser did not give access to that host, so nothing was planted 🙈");
        return api.storage.local.set({ hosts: plan.hosts });
      }).then(function () {
        state.hosts = plan.hosts;
        input.value = "";
        var added = plan.hosts[plan.hosts.length - 1];
        toast("Planted " + hostOf(added.url) + "! 🌱 Reload its pages that were already open.");
        return readAccess().then(function () { renderAll(); testHost(added); });
      }).catch(failed);
    }

    function removeHost(entry) {
      var host = hostOf(entry.url);
      if (uprooting !== host) {
        uprooting = host;
        renderHosts();
        setTimeout(function () { if (uprooting === host) { uprooting = null; renderHosts(); } }, 3500);
        return;
      }
      uprooting = null;
      var plan = planHostRemove(state.hosts, entry.url);
      var drop = plan.drop.length ? Promise.resolve(api.permissions.remove({ origins: plan.drop })).catch(function () {}) : Promise.resolve();
      drop.then(function () { return api.storage.local.set({ hosts: plan.hosts }); }).then(function () {
        state.hosts = plan.hosts;
        delete state.sessions[host];
        toast("Uprooted " + host + ". Bye bye! 👋", "meh");
        return readAccess().then(renderAll);
      }).catch(failed);
    }

    /* ---- agent pals ---- */

    function saveAgents(config, message) {
      var own = state.builtInAgents && sameConfig(config, state.builtInAgents) ? null : config;
      var saving = own ? api.storage.local.set({ agentsConfig: own }) : api.storage.local.remove("agentsConfig");
      return Promise.resolve(saving).then(function () {
        state.ownAgents = own;
        renderAgents();
        renderTiles();
        renderSpellbook();
        toast(message || "Saved! Your agents are thrilled 🎈");
      }, failed);
    }

    function edit(name) {
      var args = [].slice.call(arguments, 1);
      return function (event) {
        var config;
        try { config = edits[name].apply(null, [effectiveAgents(state)].concat(args)); } catch (e) {
          toast(e.message, "meh");
          if (event && event.currentTarget) wiggle(event.currentTarget);
          return;
        }
        saveAgents(config);
      };
    }

    function wiggle(node) {
      node.classList.remove("wiggle");
      void node.offsetWidth;
      node.classList.add("wiggle");
    }

    function brandIcon(brand, label) {
      if (!brand) return h("span", { class: "brand brand-letter", "aria-hidden": "true" }, String(label || "?").charAt(0));
      return h("span", { class: "brand", "aria-hidden": "true" }, h("img", { src: "../icons/brands/" + brand + ".svg", alt: "" }));
    }

    function renderAgents() {
      var config = effectiveAgents(state);
      var list = $("agent-list");
      $("agents-badge").textContent = state.ownAgents ? "✏️ Customized by you" : "🍰 Built-in recipe";
      $("agents-badge").className = "chip " + (state.ownAgents ? "chip-own" : "chip-built-in");
      $("agents-reset").hidden = !state.ownAgents;
      if (!config) { list.textContent = "Loading the agents…"; return; }
      var effortOrder = Object.keys(config.efforts || {});
      keepFocus(function () {
        list.textContent = "";
        config.tools.forEach(function (tool, i) {
          var found = state.helper && state.helper.tools ? state.helper.tools.find(function (t) { return t.id === tool.id; }) : null;
          var lampState = state.busy.helper || !state.helper ? "busy" : found && found.available ? "ok" : "off";
          var lampText = lampState === "busy" ? "looking…" : found && found.available ? "installed" + (found.version ? " · v" + found.version : "")
            : found && found.path ? "installed, not offered yet" : found ? "not installed" : state.helper && !state.helper.installed ? "no helper to ask" : "unknown";
          var untested = tool.tested === false;
          list.appendChild(h("article", { class: "agent card tint-" + ((i + 4) % 6) + (untested ? " sleepy" : ""), dataset: { tool: tool.id } }, [
            h("div", { class: "agent-head" }, [
              brandIcon(tool.brand, tool.label),
              h("div", { class: "agent-name" }, [
                h("h3", null, tool.label),
                h("div", { class: "chips" }, (tool.isolation || []).map(function (x) { return h("span", { class: "chip", title: tool.detail || "" }, "🛡 " + x); })
                  .concat(untested ? [h("span", { class: "chip chip-warn", title: tool.detail || "" }, "untested · not offered")] : [])),
              ]),
              h("div", { class: "agent-lamp" }, [Happy.lamp(lampState, tool.label), h("span", { class: "agent-lamp-text" }, lampText)]),
            ]),
            untested ? h("p", { class: "agent-note" }, "💤 " + (tool.detail || "Not offered until its isolation is verified.")) : renderModels(tool, effortOrder, config),
          ]));
        });
      });
    }

    function renderModels(tool, effortOrder, config) {
      var rows = (tool.models || []).map(function (model) {
        var isDefault = tool.model === model.id;
        var efforts = effortOrder.concat((model.efforts || []).filter(function (e) { return effortOrder.indexOf(e) === -1; }));
        var key = tool.id + "/" + model.id;
        return h("li", { class: "model" + (isDefault ? " model-default" : ""), dataset: { model: model.id } }, [
          h("button", { type: "button", class: "star", "aria-pressed": String(isDefault), "data-key": "star:" + key,
            title: isDefault ? "The default model" : "Make it the default", "aria-label": "Default model: " + model.label,
            onclick: isDefault ? null : edit("defaultModel", tool.id, model.id) }, isDefault ? "★" : "☆"),
          h("div", { class: "model-names" }, [
            h("input", { class: "model-label", value: model.label || model.id, "aria-label": "Name of " + (model.label || model.id), "data-key": "label:" + key,
              spellcheck: "false", onchange: function (event) { edit("rename", tool.id, model.id, event.target.value)(event); } }),
            h("input", { class: "model-target", value: model.target || model.id, "aria-label": "Model id " + tool.label + " runs for " + (model.label || model.id), "data-key": "target:" + key,
              spellcheck: "false", onchange: function (event) { edit("target", tool.id, model.id, event.target.value)(event); } }),
          ]),
          h("div", { class: "efforts", role: "group", "aria-label": "Efforts of " + (model.label || model.id) }, efforts.map(function (effort) {
            var on = (model.efforts || []).indexOf(effort) !== -1;
            var star = model.effort === effort;
            return h("button", { type: "button", class: "effort" + (on ? " on" : "") + (star ? " default" : ""), "aria-pressed": String(on), "data-key": "effort:" + key + ":" + effort,
              title: on ? (star ? "Default effort. Click to switch it off." : "Click to switch it off") : "Click to offer it",
              onclick: edit("toggleEffort", tool.id, model.id, effort, effortOrder) }, (config.efforts && config.efforts[effort]) || effort);
          })),
          h("label", { class: "default-effort" }, [
            h("span", null, "default"),
            h("select", { "data-key": "default-effort:" + key, onchange: function (event) { edit("defaultEffort", tool.id, model.id, event.target.value)(event); } },
              (model.efforts || []).map(function (effort) {
                return h("option", { value: effort, selected: model.effort === effort }, (config.efforts && config.efforts[effort]) || effort);
              })),
          ]),
          h("button", { type: "button", class: "icon-btn", title: "Remove " + (model.label || model.id), "aria-label": "Remove " + (model.label || model.id),
            "data-key": "remove:" + key, onclick: edit("removeModel", tool.id, model.id) }, "🗑"),
        ]);
      });
      return h("div", { class: "models" }, [
        rows.length ? h("ul", { class: "model-list" }, rows) : h("p", { class: "agent-note" }, "No models yet. Add one!"),
        h("button", { type: "button", class: "btn btn-small btn-pink", "data-key": "add:" + tool.id,
          onclick: function () {
            var config = edits.addModel(effectiveAgents(state), tool.id, effortOrder);
            saveAgents(config, "A new model joined the team! 🎈").then(function () {
              var inputs = doc.querySelectorAll('[data-tool="' + tool.id + '"] .model-label');
              var last = inputs[inputs.length - 1];
              if (last) { last.focus(); last.select(); }
            });
          } }, "＋ Add a model"),
      ]);
    }

    /* ---- the spellbook ---- */

    function currentSettings() {
      var settings = { hosts: state.hosts.map(function (h) { return { url: h.url, platform: h.platform }; }) };
      if (state.ownAgents) settings.agents = state.ownAgents;
      return settings;
    }

    function renderSpellbook() {
      var area = $("settings");
      if (doc.activeElement !== area) area.value = JSON.stringify(currentSettings(), null, 2) + "\n";
    }

    function castSpell() {
      var status = $("status");
      function say(text, isError) { status.textContent = text; status.className = isError ? "oops" : "yay"; }
      var settings;
      try { settings = parseSettings($("settings").value); } catch (e) { say(e.message, true); wiggle($("spellbook-box")); return; }
      // Right in the click handler: Firefox only asks during user input.
      var asked = settings.patterns.length ? api.permissions.request({ origins: settings.patterns }) : Promise.resolve(true);
      asked.then(function (granted) {
        if (!granted) throw new Error("The browser did not give access to the hosts: nothing saved.");
        return api.permissions.getAll();
      }).then(function (all) {
        var dropped = (all.origins || []).filter(function (o) { return ADDED.test(o) && settings.patterns.indexOf(o) === -1; });
        return Promise.all([
          dropped.length ? Promise.resolve(api.permissions.remove({ origins: dropped })).catch(function () {}) : null,
          api.storage.local.set({ hosts: settings.hosts }),
          settings.agents ? api.storage.local.set({ agentsConfig: settings.agents }) : api.storage.local.remove("agentsConfig"),
        ]);
      }).then(function () {
        state.hosts = settings.hosts;
        state.ownAgents = settings.agents || null;
        $("settings").blur();
        say("Spell cast! ✨ Everything is saved.");
        return readAccess().then(function () { renderAll(); checkAll(); });
      }).catch(function (e) { say(String(e && e.message || e), true); });
    }

    /* ---- start ---- */

    $("mascot-wrap").insertBefore(Happy.mascot(), $("mascot-wrap").firstChild);
    $("version").textContent = "v" + api.runtime.getManifest().version;
    $("check-all").addEventListener("click", function () { checkAll(); });
    $("host-form").addEventListener("submit", addHost);
    $("host-url").addEventListener("input", function () { $("host-error").textContent = ""; $("host-url").removeAttribute("aria-invalid"); });
    $("agents-reset").addEventListener("click", function () {
      if (state.builtInAgents) saveAgents(copy(state.builtInAgents), "Back to the built-in recipe 🍰");
    });
    $("save").addEventListener("click", castSpell);
    $("copy-json").addEventListener("click", function () {
      Promise.resolve(navigator.clipboard.writeText($("settings").value)).then(function () { toast("Copied the spell 📜"); }, failed);
    });
    api.storage.onChanged.addListener(function (changes, area) {
      if (area && area !== "local") return;
      var hosts = changes.hosts ? changes.hosts.newValue || [] : state.hosts;
      var own = changes.agentsConfig ? changes.agentsConfig.newValue || null : state.ownAgents;
      if (sameConfig(hosts, state.hosts) && sameConfig(own, state.ownAgents)) return;
      state.hosts = hosts;
      state.ownAgents = own;
      readAccess().then(renderAll);
    });
    api.permissions.onAdded.addListener(function () { readAccess().then(renderAll); });
    api.permissions.onRemoved.addListener(function () { readAccess().then(renderAll); });

    Promise.all([
      api.storage.local.get(["hosts", "agentsConfig"]),
      fetch(api.runtime.getURL("config/agents.json")).then(function (res) { return res.json(); }),
      readAccess(),
    ]).then(function (found) {
      state.hosts = found[0].hosts || [];
      state.ownAgents = found[0].agentsConfig || null;
      state.builtInAgents = found[1];
      renderAll();
      if (/[#&]add-host\b/.test(root.location.hash)) $("host-url").focus();
      return checkAll();
    }).catch(failed);
  }

  var exported = {
    hostPattern: hostPattern, parseSettings: parseSettings, planHostAdd: planHostAdd, planHostRemove: planHostRemove,
    edits: edits, sameConfig: sameConfig, vibeTiles: vibeTiles, hostLamps: hostLamps, moodOf: moodOf, plainError: plainError,
    loginFix: loginFix, BUILT_IN_HOSTS: BUILT_IN_HOSTS, start: start,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  else {
    root.GuidedPROptions = exported;
    var Happy = root.GuidedPRHappy;
    if (root.document && root.document.getElementById("tiles") && Happy && Happy.api()) start(root.document, Happy.api(), Happy);
  }
})(typeof window !== "undefined" ? window : globalThis);
