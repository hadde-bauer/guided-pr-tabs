/* Background fetcher. Some platform hosts send no CORS headers (GitHub's
   /pull/N.diff redirects to patch-diff.githubusercontent.com), so a
   content script cannot read them. Only the manifest's host permissions
   are fetched, with cookies only for the page's own origin. */
(function () {
  "use strict";
  var api = typeof browser !== "undefined" ? browser : chrome;
  var patterns = (api.runtime.getManifest().host_permissions || []).map(function (p) {
    return "^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  });
  var ALLOWED = patterns.length ? new RegExp(patterns.join("|")) : /$^/;

  function originOf(url) { try { return new URL(url).origin; } catch (e) { return null; } }

  api.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    // "Open settings" in the pages: content scripts cannot open it themselves.
    if (message && message.type === "gpr-open-settings") { api.runtime.openOptionsPage(); return false; }
    if (!message || message.type !== "gpr-fetch-text" || !/^https:/.test(String(message.url)) || !ALLOWED.test(String(message.url))) return false;
    var sameSite = !!sender && !!sender.url && originOf(sender.url) === originOf(message.url);
    fetch(message.url, { credentials: sameSite ? "include" : "omit" })
      .then(function (res) {
        return res.text().then(function (text) {
          sendResponse({ ok: res.ok, status: res.status, text: text });
        });
      })
      .catch(function (error) {
        sendResponse({ ok: false, status: 0, error: String(error && error.message || error) });
      });
    return true;
  });
})();

/* Self-managed GitLab hosts. The manifest's content scripts run on
   github.com and gitlab.com; every host in the settings' "hosts" (an
   optional host permission "*://<host>/*", asked for by the settings
   page) gets the same scripts and CSS, registered here. The granted
   permissions count, so a host revoked in the Add-ons Manager drops out.
   Access to all websites, which the Add-ons Manager can grant, is no
   host: the scripts would run twice on github.com. */
(function () {
  "use strict";
  var api = typeof browser !== "undefined" ? browser : chrome;
  if (!api.scripting || !api.permissions) return;
  var ID = "gpr-hosts";
  var ADDED = /^\*:\/\/[^*/]+\/\*$/;
  var manifest = api.runtime.getManifest();
  var scripts = manifest.content_scripts[0];
  // getManifest() has them as full moz-extension: URLs; registering takes paths.
  function paths(files) { return (files || []).map(function (f) { return f.replace(/^[\w-]+:\/\/[^/]+\//, ""); }); }

  function sync() {
    return Promise.all([api.permissions.getAll(), api.scripting.getRegisteredContentScripts({ ids: [ID] })]).then(function (found) {
      var origins = (found[0].origins || []).filter(function (o) { return ADDED.test(o); });
      var unregister = found[1].length ? api.scripting.unregisterContentScripts({ ids: [ID] }) : Promise.resolve();
      return unregister.then(function () {
        if (!origins.length) return;
        return api.scripting.registerContentScripts([{ id: ID, matches: origins, js: paths(scripts.js), css: paths(scripts.css), runAt: scripts.run_at }]);
      });
    });
  }

  // One sync at a time: events can come in quick succession.
  var queue = Promise.resolve();
  function schedule() {
    queue = queue.then(sync).catch(function (e) { console.error("Guided PR Tabs: could not register the content scripts:", e); });
  }
  schedule();
  api.permissions.onAdded.addListener(schedule);
  api.permissions.onRemoved.addListener(schedule);
  // Wakes the background script on browser start and add-on updates.
  api.runtime.onStartup.addListener(schedule);
  api.runtime.onInstalled.addListener(schedule);
})();

/* Local agent relay. Content scripts cannot use native messaging, so the
   Guide's "Regenerate Guide" dialog talks to this script over a port named
   "gpr-agent", and this script talks to the native host
   (native/guided-pr-agent.js, registered by native/install.sh).
   Jobs are kept per PR, so a regeneration keeps running when the dialog
   closes or the page navigates, and a reopened dialog picks it up again. */
(function () {
  "use strict";
  var api = typeof browser !== "undefined" ? browser : chrome;
  var HOST = "guided_pr_tabs_agent";
  var jobs = {};     // prKey -> { native, state }
  var watchers = {}; // prKey -> ports of open Guide toolbars and dialogs

  function nativeError(port) {
    var error = (port && port.error) || (api.runtime.lastError);
    return error ? String(error.message || error) : "";
  }

  function connectNative() {
    if (!api.runtime.connectNative) {
      throw new Error("This browser has not granted the add-on native messaging. Remove and re-add the add-on.");
    }
    return api.runtime.connectNative(HOST);
  }

  function notInstalled(detail) {
    return {
      type: "unavailable",
      message: "The local agent helper is not installed. Run native/install.sh from the guided-pr-tabs repository, then try again.",
      detail: detail || null,
    };
  }

  /* The agent CLIs and models the dialog offers: config/agents.json, or
     the user's own version of it (storage key "agentsConfig", edited on
     the settings page, options/options.js). */
  var configPromise = null;
  function loadConfig() {
    if (!configPromise) {
      var stored = api.storage && api.storage.local
        ? Promise.resolve(api.storage.local.get("agentsConfig")).then(function (items) { return items && items.agentsConfig; }, function () { return null; })
        : Promise.resolve(null);
      configPromise = stored.then(function (own) {
        if (own && Array.isArray(own.tools)) return own;
        return fetch(api.runtime.getURL("config/agents.json")).then(function (res) { return res.json(); });
      });
      configPromise.catch(function () { configPromise = null; });
    }
    return configPromise;
  }
  if (api.storage && api.storage.onChanged) {
    api.storage.onChanged.addListener(function (changes) { if (changes.agentsConfig) configPromise = null; });
  }

  /* A choice from the dialog ({ tool, model, effort }) as the CLI needs
     it, from the config: the model's target id. */
  function resolveChoice(config, message) {
    var tool = (config.tools || []).find(function (t) { return t.id === message.tool; });
    var model = tool && (tool.models || []).find(function (m) { return m.id === message.model; });
    if (!model) return null;
    var effort = (model.efforts || []).indexOf(message.effort) !== -1 ? message.effort : model.effort;
    return { tool: tool.id, model: model.target || model.id, label: model.label, effort: effort };
  }

  function watch(port, key) {
    var list = watchers[key] || (watchers[key] = []);
    if (list.indexOf(port) === -1) list.push(port);
  }

  function broadcast(key) {
    var job = jobs[key];
    (watchers[key] || []).forEach(function (port) {
      try { port.postMessage({ type: "state", state: job ? job.state : null }); } catch (e) {}
    });
  }

  /* A question with one answer (detect, models, review comments): start
     the helper, ask, forward the answer, and let the helper exit. The
     answer carries the question's requestId, if it had one. */
  function ask(port, request, requestId) {
    var native;
    var answered = false;
    function reply(message) {
      try { port.postMessage(requestId ? Object.assign({}, message, { requestId: requestId }) : message); } catch (e) {}
    }
    try { native = connectNative(); } catch (e) { reply(notInstalled(e.message)); return; }
    native.onMessage.addListener(function (message) {
      answered = true;
      reply(message);
      native.disconnect();
    });
    native.onDisconnect.addListener(function (p) {
      if (!answered) reply(notInstalled(nativeError(p)));
    });
    native.postMessage(request);
  }

  /* Review comment requests from the Guide. The helper validates every
     field (reviewArgs); here only the type is checked. */
  var REVIEW_TYPES = ["review-comments", "comment", "reply"];
  function reviewRequest(message) {
    var request = Object.assign({}, message);
    delete request.requestId;
    return request;
  }

  function start(port, message) {
    loadConfig().then(function (config) {
      var choice = resolveChoice(config, message);
      if (!choice) {
        jobs[message.prKey] = { native: null, state: { status: "error", message: "That model is not in the agent config.", startedAt: Date.now() } };
        watch(port, message.prKey);
        broadcast(message.prKey);
        return;
      }
      launch(port, message, choice);
    }, function (e) {
      try { port.postMessage({ type: "unavailable", message: "Could not read the agent config: " + e.message }); } catch (x) {}
    });
  }

  function launch(port, message, choice) {
    var key = message.prKey;
    var existing = jobs[key];
    watch(port, key);
    if (existing && existing.state.status === "running") { broadcast(key); return; }
    var job = {
      native: null,
      state: { status: "running", step: "start", message: "Starting the local agent\u2026", startedAt: Date.now(), tool: message.tool, model: message.model, effort: message.effort,
        steps: [{ id: "start", startedAt: Date.now() }] },
    };
    jobs[key] = job;
    try { job.native = connectNative(); } catch (e) {
      job.state = Object.assign({}, job.state, notInstalled(e.message), { status: "error" });
      broadcast(key);
      return;
    }
    job.native.onMessage.addListener(function (reply) {
      if (reply.type === "progress") {
        job.state = Object.assign({}, job.state, {
          step: reply.step, message: reply.message, steps: stepsWith(job.state.steps, reply.step),
          activity: reply.step === job.state.step ? reply.activity || job.state.activity : reply.activity || null,
        });
      } else if (reply.type === "done") {
        end(job, { status: "done", finishedAt: Date.now(), commentUrl: reply.commentUrl, warnings: reply.warnings || [], blocks: reply.blocks });
      } else if (reply.type === "error") {
        end(job, { status: "error", finishedAt: Date.now(), message: reply.message, detail: reply.detail, workdir: reply.workdir, cancelled: !!reply.cancelled });
      }
      broadcast(key);
      if (job.state.status !== "running") job.native.disconnect();
    });
    job.native.onDisconnect.addListener(function (p) {
      if (job.state.status !== "running") return;
      var error = nativeError(p);
      end(job, error && /no such|not found|No such native application/i.test(error)
        ? Object.assign(notInstalled(error), { status: "error" })
        : { status: "error", message: "The local agent stopped unexpectedly.", detail: error || null });
      broadcast(key);
    });
    job.native.postMessage({ type: "regenerate", platform: message.platform, host: message.host, repo: message.repo, number: message.number,
      tool: choice.tool, model: choice.model, effort: choice.effort, label: choice.label });
    broadcast(key);
  }

  /* A job ends (fields: its final state): the running step ends with it,
     marked failed if the job failed. */
  function end(job, fields) {
    job.state = Object.assign({}, job.state, fields,
      { steps: stepsWith(job.state.steps, null, fields.status === "error" && !fields.cancelled), activity: null });
  }

  /* The job's steps with step id now running: the one before it ends
     (failed, if the job failed). id null: the last one ends. */
  function stepsWith(steps, id, failed) {
    steps = (steps || []).map(function (s) { return Object.assign({}, s); });
    var last = steps[steps.length - 1];
    if (last && last.id === id) return steps;
    var now = Date.now();
    if (last && !last.endedAt) { last.endedAt = now; if (failed) last.failed = true; }
    if (id) steps.push({ id: id, startedAt: now });
    return steps;
  }

  function attach(port, key) {
    watch(port, key);
    port.postMessage({ type: "state", state: jobs[key] ? jobs[key].state : null });
  }

  function cancel(key) {
    var job = jobs[key];
    if (job && job.state.status === "running" && job.native) job.native.postMessage({ type: "cancel" });
  }

  /* The helper runs gh or glab, with the user's login, against the host
     a request names: only the sending tab's own host may be named. */
  function hostAllowed(port, message) {
    try { return String(message.host) === new URL(port.sender.url).host; } catch (e) { return false; }
  }

  api.runtime.onConnect.addListener(function (port) {
    if (port.name !== "gpr-agent") return;
    port.onMessage.addListener(function (message) {
      if (!message || typeof message !== "object") return;
      if ((message.type === "start" || REVIEW_TYPES.indexOf(message.type) !== -1) && !hostAllowed(port, message)) {
        var refused = "This page cannot name another host.";
        try {
          port.postMessage(message.type === "start" ? { type: "state", state: { status: "error", message: refused } }
            : { type: "error", requestId: String(message.requestId || "") || undefined, message: refused });
        } catch (e) {}
        return;
      }
      if (message.type === "detect") ask(port, { type: "detect" });
      else if (message.type === "config") {
        loadConfig().then(function (config) { try { port.postMessage({ type: "config", config: config }); } catch (e) {} },
          function (e) { try { port.postMessage({ type: "config", config: null, error: e.message }); } catch (x) {} });
      }
      else if (REVIEW_TYPES.indexOf(message.type) !== -1) ask(port, reviewRequest(message), String(message.requestId || ""));
      else if (message.type === "attach") attach(port, message.prKey);
      else if (message.type === "start") start(port, message);
      else if (message.type === "cancel") cancel(message.prKey);
      else if (message.type === "forget") {
        if (jobs[message.prKey] && jobs[message.prKey].state.status !== "running") delete jobs[message.prKey];
        broadcast(message.prKey);
      }
    });
    port.onDisconnect.addListener(function () {
      Object.keys(watchers).forEach(function (key) {
        watchers[key] = watchers[key].filter(function (p) { return p !== port; });
        if (!watchers[key].length) delete watchers[key];
      });
    });
  });
})();
