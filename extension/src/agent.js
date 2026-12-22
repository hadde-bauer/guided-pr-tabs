/* "Regenerate Guide" button and dialog. The work happens outside the
   browser: the background script relays to a native host
   (native/guided-pr-agent.js) that checks the PR out in a temp folder,
   runs the chosen agent CLI read-only, and posts the new Guide with the
   platform's CLI (gh or glab).
   When it is posted, the dialog closes and the Guide reloads in place. */
(function (root) {
  "use strict";
  var Ext = root.GuidedPRExt;
  var api = Ext.api();
  var el = Ext.el;
  var Icons = root.GuidedPRIcons;
  // Saved choice ({ tool, model }): per repository, and the last one used
  // as the default for repositories without one. browser.storage.local
  // belongs to the add-on (GitHub's own scripts cannot read it).
  var CHOICE_KEY = "agentChoice";
  // Icons that are black, with a white variant for dark themes.
  var DARK_VARIANTS = { openai: "openai-light" };
  // Jobs whose result this page has already acted on (the button and the
  // dialog both hear about it).
  var finished = {};

  function spinner(doc) {
    var ns = "http://www.w3.org/2000/svg";
    var svg = doc.createElementNS(ns, "svg");
    svg.setAttribute("class", "gpr-spinner");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("aria-hidden", "true");
    var track = doc.createElementNS(ns, "circle");
    track.setAttribute("cx", "8"); track.setAttribute("cy", "8"); track.setAttribute("r", "7");
    track.setAttribute("class", "gpr-spinner-track");
    var arc = doc.createElementNS(ns, "path");
    arc.setAttribute("d", "M15 8a7 7 0 0 0-7-7");
    arc.setAttribute("class", "gpr-spinner-arc");
    svg.appendChild(track);
    svg.appendChild(arc);
    return svg;
  }

  function elapsed(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    return Math.floor(s / 60) + ":" + ("0" + (s % 60)).slice(-2);
  }

  /* ---------- progress: steps and the agent's current action ---------- */

  /* Built when shown: after soft navigation the page may be another
     platform's. */
  function stepLabel(id) {
    var term = root.GuidedPRExt.term;
    var labels = {
      start: "Start the local helper", clone: "Clone the repository", checkout: "Check out the " + term("pr"),
      read: "Read the " + term("pr"), agent: "Write the Guide", validate: "Check that every line has a block",
      retry: "Place the leftover lines", post: "Post the comment",
    };
    return labels[id] || id;
  }
  function seconds(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? s + " s" : elapsed(ms);
  }

  /* The job's steps as a list: done ones with their time, the running one
     with the agent's current action, a failed one in red. Times of the
     running step update on tick(). */
  function progressView(doc, state) {
    var box = el(doc, "div", "gpr-progress");
    // Inside the dialog's live region: not read out on every update.
    box.setAttribute("aria-live", "off");
    var list = el(doc, "ol", "gpr-steps");
    (state.steps || []).forEach(function (step) {
      var kind = step.failed ? "failed" : step.endedAt ? "done" : "running";
      var item = el(doc, "li", "gpr-step gpr-step-" + kind);
      var mark = el(doc, "span", "gpr-step-mark", kind === "failed" ? "\u2715" : kind === "done" ? "\u2713" : "");
      if (kind === "running") mark.appendChild(spinner(doc));
      item.appendChild(mark);
      item.appendChild(el(doc, "span", "gpr-step-label", stepLabel(step.id)));
      var time = el(doc, "span", "gpr-step-time", step.endedAt ? seconds(step.endedAt - step.startedAt) : "");
      if (!step.endedAt) time.dataset.since = String(step.startedAt);
      item.appendChild(time);
      if (kind === "running" && state.activity) item.appendChild(el(doc, "div", "gpr-step-activity", state.activity));
      list.appendChild(item);
    });
    box.appendChild(list);
    return box;
  }

  /* Live time of the running step. */
  function tickProgress(root, now) {
    Array.prototype.forEach.call(root.querySelectorAll(".gpr-step-time[data-since]"), function (t) {
      t.textContent = seconds(now - Number(t.dataset.since));
    });
  }

  /* ---------- brand icons (extension/icons/brands, Dashboard Icons) ---------- */

  /* The agent config (config/agents.json, from the background script) as
     the menu's lists, with what the helper found installed (detected:
     { id: { available, note } }, null until it answered). */
  function menuTools(config, detected) {
    var labels = (config && config.efforts) || {};
    return ((config && config.tools) || []).map(function (tool) {
      var found = detected ? detected[tool.id] : null;
      var available = detected ? !!(found && found.available) && !!(tool.models && tool.models.length) : true;
      return {
        id: tool.id, label: tool.label, brand: tool.brand || null, model: tool.model || null,
        isolation: tool.isolation || [], detail: tool.detail || null, tested: tool.tested !== false,
        available: available,
        note: available ? null : (found && found.note) || (detected && !found ? "not supported" : null) || "no models configured",
        models: (tool.models || []).map(function (m) {
          return {
            id: m.id, label: m.label || m.id, brand: m.brand || tool.brand || null, effort: m.effort || null,
            efforts: (m.efforts || []).map(function (e) { return { id: e, label: labels[e] || e }; }),
          };
        }),
      };
    });
  }

  /* The brand's icon, or the terminal octicon without one. */
  function brandIcon(doc, name) {
    if (!name || !api || !api.runtime || !api.runtime.getURL) {
      var fallback = Icons ? Icons.icon(doc, "terminal") : el(doc, "span");
      fallback.classList.add("gpr-brand");
      return fallback;
    }
    var wrap = el(doc, "span", "gpr-brand");
    [[name, DARK_VARIANTS[name] ? "gpr-brand-on-light" : null], [DARK_VARIANTS[name], "gpr-brand-on-dark"]].forEach(function (pair) {
      if (!pair[0]) return;
      var img = el(doc, "img", pair[1]);
      img.src = api.runtime.getURL("icons/brands/" + pair[0] + ".svg");
      img.alt = "";
      img.width = 16;
      img.height = 16;
      wrap.appendChild(img);
    });
    return wrap;
  }

  /* ---------- saved choice ---------- */

  function storage() {
    return api && api.storage && api.storage.local ? api.storage.local : null;
  }
  function repoKey(pr) {
    return CHOICE_KEY + ":" + (pr.host + "/" + pr.project).toLowerCase();
  }
  function loadChoice(pr) {
    var area = storage();
    if (!area) return Promise.resolve(null);
    try {
      return Promise.resolve(area.get([repoKey(pr), CHOICE_KEY]))
        .then(function (items) { return (items && (items[repoKey(pr)] || items[CHOICE_KEY])) || null; }, function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }
  function saveChoice(pr, choice) {
    var area = storage();
    if (!area) return;
    var items = {};
    items[repoKey(pr)] = choice;
    items[CHOICE_KEY] = choice;
    try { Promise.resolve(area.set(items)).catch(function () {}); } catch (e) {}
  }

  /* The dialog says when it started a job, so toolbar buttons whose port
     Chrome dropped meanwhile attach again. */
  var STARTED = "gpr-agent-started";

  /* A job has posted its Guide: once per page, whoever hears it first
     (the dialog or the toolbar button) closes the dialog and reloads. */
  function finish(doc, pr, state, channel, onDone) {
    var key = pr.key + "@" + state.finishedAt;
    if (finished[key]) return;
    finished[key] = true;
    if (channel) channel.post({ type: "forget", prKey: pr.key });
    var overlay = doc.querySelector(".gpr-overlay");
    if (overlay && overlay.gprClose) overlay.gprClose();
    if (onDone) onDone(state);
  }

  /* Toolbar button. Shows a spinner while a job for this PR is running.
     first: the PR has no Guide yet ("Generate" instead of "Regenerate"). */
  function buildButton(doc, pr, onDone, first) {
    var button = el(doc, "button", "gpr-button gpr-button-sm gpr-button-primary gpr-regenerate");
    button.type = "button";
    var idle = first ? "Generate Guide locally" : "Regenerate Guide locally";
    var busy = first ? "Generating Guide\u2026" : "Regenerating Guide\u2026";
    var label = el(doc, "span", null, idle);
    button.appendChild(label);
    function show(state) {
      var running = state && state.status === "running";
      button.classList.toggle("gpr-busy", !!running);
      var spin = button.querySelector(".gpr-spinner");
      if (running && !spin) button.insertBefore(spinner(doc), label);
      if (!running && spin) spin.remove();
      label.textContent = running ? busy : idle;
    }
    var channel = Ext.helperChannel(function (message) {
      if (message.type !== "state") return;
      // The Guide view was rebuilt or closed: this button is gone.
      if (!button.isConnected && button.dataset.mounted) { dispose(); return; }
      if (button.isConnected) button.dataset.mounted = "1";
      show(message.state);
      if (message.state && message.state.status === "done") finish(doc, pr, message.state, channel, onDone);
    }, function () { return [{ type: "attach", prKey: pr.key }]; });
    var win = doc.defaultView;
    function reattach(event) {
      if (event.type === "visibilitychange" && doc.visibilityState !== "visible") return;
      if (event.type === STARTED && event.detail !== pr.key) return;
      channel.connect();
    }
    function dispose() {
      channel.close();
      doc.removeEventListener(STARTED, reattach);
      doc.removeEventListener("visibilitychange", reattach);
      if (win) win.removeEventListener("focus", reattach);
    }
    channel.connect();
    doc.addEventListener(STARTED, reattach);
    doc.addEventListener("visibilitychange", reattach);
    if (win) win.addEventListener("focus", reattach);
    button.addEventListener("click", function () { openDialog(doc, pr, onDone, first); });
    // The Guide view calls this when it goes away.
    button.gprDispose = dispose;
    return button;
  }

  /* ---------- agent picker: CLI › model › effort ---------- */

  /* A button that opens a cascading menu: the agent CLIs, then the chosen
     CLI's models, then the model's effort levels (menuTools). value:
     { tool, model, effort }, by the config's ids. */
  function Picker(doc, onChange) {
    this.doc = doc;
    this.onChange = onChange;
    this.tools = [];
    this.value = { tool: "claude", model: "", effort: "" }; // the config's defaults, once it is here
    this.disabled = false;
    this.levels = [];  // open menus: [{ menu, entries, parent }]
    this.trail = [];   // the pointer's last positions (menu aim)
    this.pending = null; // { level, item, timer }: a hover put off while aiming
    var self = this;

    this.root = el(doc, "div", "gpr-picker");
    this.button = el(doc, "button", "gpr-picker-button");
    this.button.type = "button";
    this.button.setAttribute("aria-haspopup", "menu");
    this.button.setAttribute("aria-expanded", "false");
    this.root.appendChild(this.button);
    this.button.addEventListener("click", function () { if (self.isOpen()) self.close(); else self.open(); });
    this.button.addEventListener("keydown", function (event) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); self.open(); }
    });
    this.outside = function (event) {
      if (!self.root.contains(event.target)) self.close();
    };
    // The menus float over the dialog (its body scrolls and would clip
    // them): placed when they open, closed when anything around them moves.
    this.moved = function (event) {
      if (!self.levels.some(function (l) { return l.menu.contains(event.target); })) self.close();
    };
    this.pointer = function (event) { self.track(event); };
  }

  /* ---------- menu aim ----------
     Moving diagonally from an item to its submenu crosses other items. As
     long as the pointer heads for the open submenu (it stays inside the
     triangle from where it was to the submenu's near top and bottom
     corners), crossing them changes nothing; the item under the pointer
     takes over when the pointer leaves that triangle or rests there. */
  Picker.AIM_REST = 500; // ms the pointer rests before the item under it wins
  var TRAIL = 4;         // positions kept; the oldest is the triangle's tip

  Picker.prototype.track = function (event) {
    this.trail.push({ x: event.clientX, y: event.clientY });
    if (this.trail.length > TRAIL) this.trail.shift();
    var pending = this.pending;
    if (!pending) return;
    if (!this.aiming(this.levels.indexOf(pending.level))) this.applyHover();
    else this.restHover();
  };

  /* Whether the pointer heads for the submenu that level depth has open. */
  Picker.prototype.aiming = function (depth) {
    var sub = depth >= 0 && this.levels[depth + 1];
    if (!sub || this.trail.length < 2) return false;
    var from = this.trail[0];
    var at = this.trail[this.trail.length - 1];
    var r = sub.menu.getBoundingClientRect();
    if (!r.width && !r.height) return false;
    // Already over the submenu (it overlaps its parent's edge a little).
    if (at.x >= r.left && at.x <= r.right && at.y >= r.top && at.y <= r.bottom) return true;
    // The submenu's edge nearest the pointer (it opens on either side).
    var edge = from.x <= r.left ? r.left : from.x >= r.right ? r.right : null;
    if (edge === null) return false;
    var slack = 4;
    return inTriangle(at, from, { x: edge, y: r.top - slack }, { x: edge, y: r.bottom + slack });
  };

  function inTriangle(p, a, b, c) {
    var cross = function (u, v, w) { return (v.x - u.x) * (w.y - u.y) - (v.y - u.y) * (w.x - u.x); };
    var d1 = cross(p, a, b);
    var d2 = cross(p, b, c);
    var d3 = cross(p, c, a);
    var negative = d1 < 0 || d2 < 0 || d3 < 0;
    var positive = d1 > 0 || d2 > 0 || d3 > 0;
    return !(negative && positive);
  }

  /* The pointer entered item (in level): open its submenu or close deeper
     ones, now or, while it aims at the open submenu, once it rests. */
  Picker.prototype.hover = function (level, item) {
    this.cancelHover();
    this.pending = { level: level, item: item, timer: null };
    var depth = this.levels.indexOf(level);
    var sub = this.levels[depth + 1];
    if (sub && sub.parentKey !== item.gprEntry.key && this.aiming(depth)) this.restHover();
    else this.applyHover();
  };
  Picker.prototype.restHover = function () {
    var self = this;
    var win = this.doc.defaultView;
    win.clearTimeout(this.pending.timer);
    this.pending.timer = win.setTimeout(function () { self.applyHover(); }, Picker.AIM_REST);
  };
  Picker.prototype.cancelHover = function () {
    if (this.pending) this.doc.defaultView.clearTimeout(this.pending.timer);
    this.pending = null;
  };
  Picker.prototype.applyHover = function () {
    var pending = this.pending;
    this.cancelHover();
    if (!pending) return;
    var at = this.levels.indexOf(pending.level);
    if (at === -1 || !pending.item.isConnected) return;
    this.focusItem(pending.item);
    if (pending.item.gprEntry.children) this.openSub(at, pending.item, false);
    else this.closeFrom(at + 1);
  };

  Picker.prototype.tool = function (id) {
    return this.tools.find(function (t) { return t.id === id; }) || null;
  };
  Picker.prototype.model = function (tool, id) {
    return tool && tool.models ? tool.models.find(function (m) { return m.id === id; }) || null : null;
  };
  Picker.prototype.effort = function (model, id) {
    return model && model.efforts ? model.efforts.find(function (e) { return e.id === id; }) || null : null;
  };

  /* Whether value names a CLI, model and effort that exist (as far as the
     lists are known). */
  Picker.prototype.valid = function (value) {
    var tool = this.tool(value.tool);
    if (!tool || tool.available === false) return false;
    if (!tool.models) return true; // not listed yet
    var model = this.model(tool, value.model);
    if (!model) return false;
    return !(model.efforts && model.efforts.length) || !!this.effort(model, value.effort);
  };

  /* The default model and effort of a CLI. */
  Picker.prototype.defaults = function (tool) {
    var models = (tool && tool.models) || [];
    var model = this.model(tool, tool && tool.model) || models[0] || null;
    var effort = model && model.efforts && model.efforts.length
      ? (this.effort(model, model.effort) || model.efforts[0]).id : "";
    return { tool: tool ? tool.id : "", model: model ? model.id : "", effort: effort };
  };

  /* Keep the choice usable: the current one if it is, else the CLI's
     defaults, else Claude's, else the first CLI that is there. */
  Picker.prototype.settle = function () {
    if (this.valid(this.value)) return;
    var self = this;
    var tool = this.tool(this.value.tool);
    if (tool && tool.available !== false && tool.models) {
      var model = this.model(tool, this.value.model);
      if (model) {
        this.value = { tool: tool.id, model: model.id, effort: (this.effort(model, model.effort) || model.efforts[0]).id };
        return;
      }
      this.value = this.defaults(tool);
      return;
    }
    var usable = function (t) { return t.available !== false; };
    var first = this.tools.find(function (t) { return t.id === "claude" && usable(t); }) || this.tools.find(usable);
    if (first) this.value = self.defaults(first);
  };

  Picker.prototype.setTools = function (tools) {
    this.tools = tools;
    this.settle();
    this.refresh();
  };

  Picker.prototype.set = function (value) {
    this.value = { tool: value.tool, model: value.model || "", effort: value.effort || "" };
    this.settle();
    this.render();
  };

  Picker.prototype.setDisabled = function (disabled) {
    this.disabled = disabled;
    this.button.disabled = disabled;
    if (disabled) this.close();
  };

  /* The button, and the open menus if their lists changed. */
  Picker.prototype.refresh = function () {
    this.render();
    if (!this.isOpen()) return;
    var path = this.levels.map(function (l) { return l.parentKey; });
    this.close(true);
    this.open(path);
  };

  Picker.prototype.render = function () {
    var doc = this.doc;
    var tool = this.tool(this.value.tool) || { id: this.value.tool, label: this.value.tool };
    var model = this.model(tool, this.value.model);
    var effort = this.effort(model, this.value.effort);
    var parts = [tool.label];
    this.button.textContent = "";
    this.button.appendChild(brandIcon(doc, tool.brand));
    this.button.appendChild(el(doc, "span", "gpr-picker-tool", tool.label));
    if (this.value.model) {
      var modelLabel = model ? model.label : this.value.model;
      parts.push(modelLabel);
      this.button.appendChild(el(doc, "span", "gpr-picker-sep", "\u203A"));
      this.button.appendChild(brandIcon(doc, model ? model.brand : tool.brand));
      this.button.appendChild(el(doc, "span", "gpr-picker-model", modelLabel));
    }
    if (effort) {
      parts.push(effort.label + " effort");
      this.button.appendChild(el(doc, "span", "gpr-picker-sep", "\u203A"));
      this.button.appendChild(el(doc, "span", "gpr-picker-effort", effort.label));
    }
    var caret = Icons ? Icons.icon(doc, "triangle-down") : el(doc, "span", null, "\u25BE");
    caret.classList.add("gpr-picker-caret");
    this.button.appendChild(caret);
    this.button.setAttribute("aria-label", "Agent: " + parts.join(", "));
  };

  /* ---- the cascading menus ---- */

  /* Entries of each level: { key, label, brand, note, disabled, current,
     children() (a deeper level) or pick() }. */
  Picker.prototype.toolEntries = function () {
    var self = this;
    return this.tools.map(function (tool) {
      return {
        key: tool.id, label: tool.label, brand: tool.brand, note: tool.available === false ? tool.note || "not installed" : null,
        chips: (tool.isolation || []).map(function (text) { return { text: text }; })
          .concat(tool.tested === false ? [{ text: "untested", warn: true }] : []),
        detail: tool.detail,
        disabled: tool.available === false, current: self.value.tool === tool.id,
        children: function () { return self.modelEntries(tool); },
      };
    });
  };

  Picker.prototype.modelEntries = function (tool) {
    var self = this;
    if (!tool.models || !tool.models.length) return [{ key: "none", label: "No models configured", disabled: true }];
    return tool.models.map(function (model) {
      var current = self.value.tool === tool.id && self.value.model === model.id;
      var entry = { key: model.id, label: model.label, brand: model.brand, current: current };
      if (model.efforts && model.efforts.length) entry.children = function () { return self.effortEntries(tool, model); };
      else entry.pick = function () { self.choose({ tool: tool.id, model: model.id, effort: "" }); };
      return entry;
    });
  };

  Picker.prototype.effortEntries = function (tool, model) {
    var self = this;
    return model.efforts.map(function (effort) {
      return {
        key: effort.id, label: effort.label + (effort.id === model.effort ? " (default)" : ""),
        current: self.value.tool === tool.id && self.value.model === model.id && self.value.effort === effort.id,
        pick: function () { self.choose({ tool: tool.id, model: model.id, effort: effort.id }); },
      };
    });
  };

  Picker.prototype.choose = function (value) {
    this.value = value;
    this.close();
    this.render();
    this.button.focus();
    this.onChange(this.value);
  };

  Picker.prototype.isOpen = function () { return this.levels.length > 0; };

  /* Opens the first menu; path: keys of the items to open again below it. */
  Picker.prototype.open = function (path) {
    if (this.disabled || this.isOpen()) return;
    this.button.setAttribute("aria-expanded", "true");
    var rect = this.button.getBoundingClientRect();
    var level = this.addLevel(this.toolEntries(), { left: rect.left, top: rect.bottom + 4, width: rect.width, below: rect });
    this.doc.addEventListener("mousedown", this.outside, true);
    this.doc.addEventListener("mousemove", this.pointer, true);
    this.doc.addEventListener("scroll", this.moved, true);
    this.doc.defaultView.addEventListener("resize", this.moved);
    // Reopen what was open, else down to the current choice.
    var keys = path && path.length ? path.slice(1) : null;
    var item = this.itemFor(level, keys ? keys[0] : this.value.tool);
    if (keys) {
      for (var i = 0; item && i < keys.length; i++) {
        var sub = this.openSub(this.levels.length - 1, item, false);
        item = sub && keys[i + 1] ? this.itemFor(sub, keys[i + 1]) : null;
      }
      var deepest = this.levels[this.levels.length - 1];
      this.focusItem(this.itemFor(deepest, this.currentKey(this.levels.length - 1)) || deepest.menu.querySelector('[role^="menuitem"]:not([aria-disabled="true"])'));
      return;
    }
    this.focusItem(item || level.menu.querySelector('[role^="menuitem"]:not([aria-disabled="true"])'));
  };

  Picker.prototype.currentKey = function (depth) {
    return [this.value.tool, this.value.model, this.value.effort][depth];
  };

  Picker.prototype.itemFor = function (level, key) {
    if (key == null) return null;
    return Array.prototype.find.call(level.menu.querySelectorAll('[role^="menuitem"]'), function (n) { return n.dataset.key === key; }) || null;
  };

  /* A menu of entries at a fixed position; returns its level. */
  Picker.prototype.addLevel = function (entries, at, parentKey) {
    var doc = this.doc;
    var self = this;
    var depth = this.levels.length;
    var menu = el(doc, "div", "gpr-picker-menu");
    menu.setAttribute("role", "menu");
    menu.dataset.depth = String(depth);
    var level = { menu: menu, entries: entries, parentKey: parentKey || null };
    entries.forEach(function (entry) {
      var item = el(doc, "div", "gpr-picker-option" + (entry.current ? " gpr-picker-current" : ""));
      item.setAttribute("role", entry.pick ? "menuitemradio" : "menuitem");
      if (entry.pick) item.setAttribute("aria-checked", entry.current ? "true" : "false");
      item.tabIndex = -1;
      item.dataset.key = entry.key;
      if (entry.disabled) item.setAttribute("aria-disabled", "true");
      if (entry.children) item.setAttribute("aria-haspopup", "menu");
      if (entry.brand !== undefined) item.appendChild(brandIcon(doc, entry.brand));
      item.appendChild(el(doc, "span", "gpr-picker-label", entry.label));
      if (entry.chips && entry.chips.length) {
        // How isolated the CLI runs (from the agent config).
        var chips = el(doc, "span", "gpr-picker-chips");
        if (entry.detail) chips.title = entry.detail;
        entry.chips.forEach(function (chip) {
          chips.appendChild(el(doc, "span", "gpr-chip" + (chip.warn ? " gpr-chip-warn" : ""), chip.text));
        });
        item.appendChild(chips);
      }
      if (entry.note) item.appendChild(el(doc, "span", "gpr-picker-note", entry.note));
      if (entry.current && entry.pick && Icons) {
        var check = Icons.icon(doc, "check");
        check.classList.add("gpr-picker-check");
        item.appendChild(check);
      }
      if (entry.children && !entry.disabled) {
        var chevron = el(doc, "span", "gpr-picker-chevron", "\u203A");
        chevron.setAttribute("aria-hidden", "true");
        item.appendChild(chevron);
      }
      item.gprEntry = entry;
      item.addEventListener("mouseenter", function () {
        if (!entry.disabled) self.hover(level, item);
      });
      item.addEventListener("click", function () { self.activate(level, item); });
      item.addEventListener("keydown", function (event) { self.onKey(event, level, item); });
      menu.appendChild(item);
    });
    this.root.appendChild(menu);
    this.levels.push(level);
    this.place(menu, at);
    return level;
  };

  /* Fixed position: below the button, or beside the parent item (left of
     it when there is no room on the right); inside the window. */
  Picker.prototype.place = function (menu, at) {
    var win = this.doc.defaultView;
    var width = at.width || Math.max(200, menu.offsetWidth || 0);
    menu.style.minWidth = width + "px";
    if (at.width) menu.style.width = width + "px";
    var left = at.left;
    if (at.beside) {
      var w = menu.offsetWidth || width;
      left = at.beside.right + w + 8 <= win.innerWidth ? at.beside.right + 2 : Math.max(8, at.beside.left - w - 2);
    }
    menu.style.left = left + "px";
    var height = menu.offsetHeight || 0;
    var top = at.top;
    var room = win.innerHeight - 8;
    if (at.below && top + Math.min(height, 200) > room) top = Math.max(8, at.below.top - 4 - height);
    if (height && top + height > room) top = Math.max(8, room - height);
    menu.style.top = top + "px";
    menu.style.maxHeight = Math.max(160, room - top) + "px";
  };

  /* Opens the submenu of item (in level depth). */
  Picker.prototype.openSub = function (depth, item, focus) {
    var entry = item.gprEntry;
    var next = this.levels[depth + 1];
    if (next && next.parentKey === entry.key) {
      if (focus) this.focusItem(next.menu.querySelector('[role^="menuitem"]:not([aria-disabled="true"])'));
      return next;
    }
    this.closeFrom(depth + 1);
    if (!entry.children || entry.disabled) return null;
    this.levels[depth].menu.querySelectorAll('[aria-expanded="true"]').forEach(function (n) { n.setAttribute("aria-expanded", "false"); });
    item.setAttribute("aria-expanded", "true");
    var rect = item.getBoundingClientRect();
    var level = this.addLevel(entry.children(), { beside: rect, top: rect.top - 5 }, entry.key);
    if (focus) {
      this.focusItem(this.itemFor(level, this.currentKey(depth + 1)) || level.menu.querySelector('[role^="menuitem"]:not([aria-disabled="true"])'));
    }
    return level;
  };

  Picker.prototype.closeFrom = function (depth) {
    while (this.levels.length > depth) this.levels.pop().menu.remove();
    var parent = this.levels[depth - 1];
    if (parent) parent.menu.querySelectorAll('[aria-expanded="true"]').forEach(function (n) { n.setAttribute("aria-expanded", "false"); });
  };

  Picker.prototype.activate = function (level, item) {
    var entry = item.gprEntry;
    if (entry.disabled) return;
    if (entry.pick) entry.pick();
    else this.openSub(this.levels.indexOf(level), item, true);
  };

  Picker.prototype.focusItem = function (item) {
    if (!item) return;
    item.focus({ preventScroll: true });
    var menu = item.parentNode;
    if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight;
    }
  };

  Picker.prototype.onKey = function (event, level, item) {
    this.cancelHover();
    var items = Array.prototype.filter.call(level.menu.querySelectorAll('[role^="menuitem"]'), function (n) {
      return n.getAttribute("aria-disabled") !== "true";
    });
    var index = items.indexOf(item);
    var depth = this.levels.indexOf(level);
    var target = null;
    if (event.key === "ArrowDown") target = items[Math.min(items.length - 1, index + 1)];
    else if (event.key === "ArrowUp") target = items[Math.max(0, index - 1)];
    else if (event.key === "Home") target = items[0];
    else if (event.key === "End") target = items[items.length - 1];
    if (target) {
      event.preventDefault();
      this.closeFrom(depth + 1);
      this.focusItem(target);
      return;
    }
    if (event.key === "ArrowRight" && item.gprEntry.children) {
      event.preventDefault();
      this.openSub(depth, item, true);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      this.activate(level, item);
    } else if (event.key === "ArrowLeft" && depth > 0) {
      event.preventDefault();
      this.back();
    } else if (event.key === "Tab") {
      this.close();
    }
  };

  /* Escape / ArrowLeft: closes the deepest menu (the last one: all). */
  Picker.prototype.back = function () {
    var depth = this.levels.length - 1;
    if (depth <= 0) { this.close(); this.button.focus(); return; }
    var parentKey = this.levels[depth].parentKey;
    this.closeFrom(depth);
    this.focusItem(this.itemFor(this.levels[depth - 1], parentKey));
  };

  Picker.prototype.close = function (keepListeners) {
    if (!this.isOpen()) return;
    this.cancelHover();
    this.trail = [];
    this.closeFrom(0);
    this.button.setAttribute("aria-expanded", "false");
    if (keepListeners) return;
    this.doc.removeEventListener("mousedown", this.outside, true);
    this.doc.removeEventListener("mousemove", this.pointer, true);
    this.doc.removeEventListener("scroll", this.moved, true);
    this.doc.defaultView.removeEventListener("resize", this.moved);
  };

  /* ---------- dialog ---------- */

  /* first: the PR has no Guide yet, so the dialog says "Generate". */
  function openDialog(doc, pr, onDone, first) {
    var action = first ? "Generate Guide" : "Regenerate Guide";
    var cli = Ext.platformOf(pr).cli;
    if (doc.querySelector(".gpr-overlay")) return;
    var overlay = el(doc, "div", "gpr-overlay");
    var dialog = el(doc, "div", "gpr-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "gpr-dialog-title");
    overlay.appendChild(dialog);

    var header = el(doc, "div", "gpr-dialog-header");
    var title = el(doc, "h2", "gpr-dialog-title", action);
    title.id = "gpr-dialog-title";
    var close = el(doc, "button", "gpr-dialog-close", "\u00D7");
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    header.appendChild(title);
    header.appendChild(close);
    dialog.appendChild(header);

    var body = el(doc, "div", "gpr-dialog-body");
    var warning = el(doc, "div", "gpr-dialog-warning");
    if (Icons) warning.appendChild(Icons.icon(doc, "alert"));
    warning.appendChild(el(doc, "p", null,
      (first ? "Generating" : "Regenerating") + " the Guide clones this " + root.GuidedPRExt.term("pr") + " into a temporary folder and summarizes its changes " +
      "with the agent CLI installed on your computer. The agent runs read-only, without shell access. " +
      "To be safe, only " + (first ? "generate" : "regenerate") + " Guides for repositories and " + root.GuidedPRExt.term("pr") + "s you trust."));
    body.appendChild(warning);
    body.appendChild(el(doc, "p", "gpr-dialog-text",
      "The new Guide for " + root.GuidedPRExt.term("pr") + " " + root.GuidedPRExt.term("ref") + pr.number + " is posted as your comment (via " + cli + " CLI), and the Guide tab updates."));

    var field = el(doc, "div", "gpr-field");
    var fieldLabel = el(doc, "span", "gpr-field-label", "Agent");
    fieldLabel.id = "gpr-agent-label";
    field.appendChild(fieldLabel);
    var picker = new Picker(doc, function (value) {
      if (picker.valid(value)) saveChoice(pr, { tool: value.tool, model: value.model, effort: value.effort });
      if (current && current.status === "error" && !current.type) render(null);
      else if (!current) render(null);
    });
    picker.button.setAttribute("aria-describedby", "gpr-agent-label");
    field.appendChild(picker.root);
    field.appendChild(el(doc, "p", "gpr-field-hint", "Remembered for this repository."));
    body.appendChild(field);

    var status = el(doc, "div", "gpr-dialog-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    body.appendChild(status);
    dialog.appendChild(body);

    var footer = el(doc, "div", "gpr-dialog-footer");
    var secondary = el(doc, "button", "gpr-button", "Cancel");
    secondary.type = "button";
    var primary = el(doc, "button", "gpr-button gpr-button-primary", action);
    primary.type = "button";
    footer.appendChild(secondary);
    footer.appendChild(primary);
    dialog.appendChild(footer);

    var current = null;  // latest job state
    var timer = null;

    function setStatus(kind, text, extra) {
      status.textContent = "";
      status.className = "gpr-dialog-status" + (kind ? " gpr-status-" + kind : "");
      if (!kind) return;
      var line = el(doc, "div", "gpr-status-line");
      if (kind === "running" || kind === "loading") line.appendChild(spinner(doc));
      line.appendChild(el(doc, "span", "gpr-status-text", text));
      if (kind === "running") line.appendChild(el(doc, "span", "gpr-status-time"));
      status.appendChild(line);
      if (extra) status.appendChild(extra);
    }
    function tick() {
      var timeEl = status.querySelector(".gpr-status-time");
      if (timeEl && current && current.startedAt) timeEl.textContent = elapsed(Date.now() - current.startedAt);
      tickProgress(status, Date.now());
    }

    function canStart() {
      var tool = picker.tool(picker.value.tool);
      return !!tool && !!tool.models && picker.valid(picker.value);
    }

    function render(state) {
      current = state;
      if (timer) { clearInterval(timer); timer = null; }
      picker.setDisabled(!!state && state.status === "running");
      if (!state) {
        primary.disabled = !canStart();
        primary.textContent = action;
        secondary.textContent = "Cancel";
        setStatus(null);
        return;
      }
      if (state.status === "running") {
        if (state.tool) picker.set({ tool: state.tool, model: state.model, effort: state.effort });
        primary.disabled = true;
        primary.textContent = first ? "Generating\u2026" : "Regenerating\u2026";
        secondary.textContent = "Stop";
        var running = el(doc, "div");
        running.appendChild(progressView(doc, state));
        running.appendChild(el(doc, "p", "gpr-status-note", "You can close this window: the agent keeps running, and the Guide updates when it is posted."));
        setStatus("running", state.message || "Working\u2026", running);
        tick();
        timer = setInterval(tick, 1000);
      } else if (state.status === "done") {
        finish(doc, pr, state, channel, onDone);
      } else if (state.cancelled) {
        primary.disabled = !canStart();
        primary.textContent = action;
        secondary.textContent = "Close";
        setStatus("stopped", "Stopped. Nothing was posted.");
      } else {
        primary.disabled = state.type === "unavailable" && !picker.tools.length;
        primary.textContent = state.type === "unavailable" ? "Check again" : "Try again";
        secondary.textContent = "Close";
        var more = el(doc, "div");
        if (state.steps && state.steps.length > 1) more.appendChild(progressView(doc, state));
        if (state.detail) more.appendChild(el(doc, "pre", "gpr-status-detail", state.detail));
        if (state.workdir) more.appendChild(el(doc, "p", "gpr-status-note", "The checkout, prompt and agent output are kept in " + state.workdir + "."));
        if (state.type === "unavailable") {
          var setup = el(doc, "p", "gpr-status-note", "The settings page has a lamp for every part of the setup. ");
          setup.appendChild(Ext.settingsLink(doc, "Open settings"));
          more.appendChild(setup);
        }
        setStatus("error", state.message || "Something went wrong.", more);
      }
    }

    function dismiss() {
      if (timer) clearInterval(timer);
      picker.close();
      overlay.remove();
      doc.removeEventListener("keydown", onKey, true);
      channel.close();
    }
    overlay.gprClose = dismiss;
    function onKey(event) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (picker.isOpen()) { picker.back(); return; }
      dismiss();
    }

    close.addEventListener("click", dismiss);
    overlay.addEventListener("mousedown", function (event) { if (event.target === overlay) dismiss(); });
    doc.addEventListener("keydown", onKey, true);
    secondary.addEventListener("click", function () {
      if (current && current.status === "running") {
        channel.post({ type: "cancel", prKey: pr.key });
        secondary.disabled = true;
        setTimeout(function () { secondary.disabled = false; }, 1500);
      } else {
        dismiss();
      }
    });
    primary.addEventListener("click", function () {
      if (current && current.type === "unavailable") { render(null); detect(); return; }
      var choice = picker.value;
      if (!canStart()) return;
      saveChoice(pr, { tool: choice.tool, model: choice.model, effort: choice.effort });
      channel.post(Object.assign({ type: "start", prKey: pr.key }, Ext.helperTarget(pr), {
        number: Number(pr.number), tool: choice.tool, model: choice.model, effort: choice.effort,
      }));
      var Custom = doc.defaultView && doc.defaultView.CustomEvent;
      if (Custom) doc.dispatchEvent(new Custom(STARTED, { detail: pr.key }));
    });

    function detect() {
      primary.disabled = true;
      setStatus("loading", "Looking for local agent CLIs\u2026");
      channel.post({ type: "detect" });
    }

    doc.body.appendChild(overlay);
    var config = null;
    var detected = null;
    function updateTools() { picker.setTools(menuTools(config, detected)); if (!current) render(null); }
    var channel = Ext.helperChannel(onMessage);
    if (!channel.connect()) {
      render({ status: "error", type: "unavailable", message: "The extension's background script is not reachable. Reload the add-on." });
      return;
    }
    loadChoice(pr).then(function (choice) {
      // A running job shows its own choice.
      if (choice && choice.tool && !(current && current.status === "running")) {
        picker.set(choice);
        if (!current) render(null);
      }
    });
    function onMessage(message) {
      if (message.type === "config") {
        if (!message.config) { render({ status: "error", type: "unavailable", message: "Could not read the agent config: " + message.error }); return; }
        config = message.config;
        updateTools();
      } else if (message.type === "tools") {
        detected = {};
        message.tools.forEach(function (t) { detected[t.id] = t; });
        updateTools();
        if (!message.clis || !message.clis[cli]) render({ status: "error", type: "unavailable", message: "The " + cli + " CLI was not found. Install it and run " + cli + " auth login." });
        else if (!current || current.status !== "running") render(current && current.status !== "error" ? current : null);
      } else if (message.type === "unavailable") {
        render({ status: "error", type: "unavailable", message: message.message, detail: message.detail });
      } else if (message.type === "state") {
        if (message.state) render(message.state);
        else detect();
      }
    }
    // The menu's lists; then whether a job is already running for this
    // PR (if not, which CLIs are installed).
    channel.post({ type: "config" });
    channel.post({ type: "attach", prKey: pr.key });
    picker.button.focus();
  }

  root.GuidedPRAgent = { buildButton: buildButton, openDialog: openDialog, Picker: Picker };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GuidedPRAgent;
})(typeof window !== "undefined" ? window : globalThis);
