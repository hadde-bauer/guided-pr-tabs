/* The tabs the extension adds to a pull request. Each tab module
   (guide.js, assets.js) registers one; main.js adds a nav tab per entry,
   routes #gpr-<id> to it, shows its view and its placeholders. A new tab
   is one more module that registers here (and a manifest line).
   #<id> opens a tab on its latest valid post, #<id>-<comment number> (or
   #<id>-description) on one post (Core.parseTabHash).

   A tab:
     id                 "guide": also its post type (post[id], Core.selectVersion) and #<id>
     label, icon, order "Review Guide", an icons.js name, its place in the nav
     noun               "Guide": in "The latest Guide post … could not be used"
     count(sel)         the nav counter, sel from Core.selectVersion
     describe(model)    a post's part, for the conversation placeholder: "a Guide (3 blocks)"
     size(model)        its size, in the version menu: "3 blocks"
     empty(ctx)         { title, text, hint, action? } when there is no valid post
     render(ctx)        the view element; may return a loading view and
                        later ctx.replace(view) while ctx.isActive()
   ctx: { doc, pr, platform, sel, refs, nav, cache (per PR), refresh, reopen,
          replace(view), isActive(),
          versions: versionUi(…), for the view's toolbar and top } */
(function (root) {
  "use strict";
  var el = root.GuidedPRExt.el;
  var tabs = [];

  function register(tab) {
    tabs = tabs.filter(function (t) { return t.id !== tab.id; }).concat([tab])
      .sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
  }
  function list() { return tabs.slice(); }
  function get(id) { return tabs.filter(function (t) { return t.id === id; })[0] || null; }

  /* The element every view of a tab starts from. */
  function panel(doc, id) {
    var view = el(doc, "div", "gpr-view gpr-" + id + "-view");
    view.id = "gpr-" + id + "-panel";
    return view;
  }

  /* A view with one message (loading, or a failure with Try again). */
  function message(doc, id, text, retry) {
    var view = panel(doc, id);
    var box = el(doc, "div", "gpr-blankslate");
    box.appendChild(el(doc, "p", null, text));
    if (retry) box.appendChild(root.GuidedPRExt.button(doc, "gpr-button", "Try again", retry));
    view.appendChild(box);
    return view;
  }

  /* A tab without a post: what it is, how to get one (options.action: a
     button), and why the latest post did not count (options.problem). */
  function emptyState(doc, tab, options) {
    var view = panel(doc, tab.id);
    var box = el(doc, "div", "gpr-blankslate gpr-empty-state");
    if (root.GuidedPRIcons) {
      var icon = root.GuidedPRIcons.icon(doc, tab.icon);
      icon.classList.add("gpr-empty-icon");
      box.appendChild(icon);
    }
    box.appendChild(el(doc, "h3", "gpr-empty-title", options.title));
    box.appendChild(el(doc, "p", "gpr-empty-text", options.text));
    if (options.problem) box.appendChild(el(doc, "p", "gpr-flash gpr-flash-warn", options.problem));
    if (options.action) {
      var actions = el(doc, "div", "gpr-empty-actions");
      actions.appendChild(options.action);
      box.appendChild(actions);
    }
    if (options.hint) box.appendChild(el(doc, "p", "gpr-empty-hint", options.hint));
    view.appendChild(box);
    view.gprDispose = function () { if (options.action && options.action.gprDispose) options.action.gprDispose(); };
    return view;
  }

  /* When a post was made, short: "Dec 18, 14:05" (with the year if it
     is not this one). */
  function when(post) {
    var date = new Date(post.updatedAt || "");
    if (isNaN(date.getTime())) return "";
    var options = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" };
    if (date.getFullYear() !== new Date().getFullYear()) options.year = "numeric";
    return date.toLocaleString(undefined, options);
  }

  function byline(post) {
    var parts = ["@" + (post.author || "unknown")];
    if (post.isDescription) parts.push("description");
    else if (when(post)) parts.push(when(post));
    return parts.join(", ");
  }

  /* A notice above a view, like the warnings: text and a button. */
  function notice(doc, text, label, onClick) {
    var box = el(doc, "div", "gpr-flash gpr-flash-warn gpr-version-notice");
    box.appendChild(el(doc, "span", null, text));
    if (label) box.appendChild(root.GuidedPRExt.button(doc, "gpr-button gpr-button-sm", label, onClick));
    return box;
  }

  /* The menu of a tab's versions (newest first; broken ones greyed out).
     A version is a link to its hash, so it can be copied. */
  function versionMenu(doc, tab, sel, numbers, choose) {
    var Icons = root.GuidedPRIcons;
    var current = sel.active;
    var wrap = el(doc, "div", "gpr-menu-wrap gpr-version-picker");
    var button = el(doc, "button", "gpr-button gpr-button-sm gpr-version-button");
    button.type = "button";
    button.setAttribute("aria-haspopup", "true");
    button.setAttribute("aria-expanded", "false");
    var valid = sel.versions.filter(function (v) { return v.valid; });
    button.appendChild(el(doc, "span", null, "Version " + numbers.get(current) + " of " + valid.length +
      (current === sel.latest ? " (latest)" : "")));
    if (Icons) button.appendChild(Icons.icon(doc, "triangle-down"));
    var menu = el(doc, "div", "gpr-menu gpr-menu-left gpr-version-menu");
    menu.setAttribute("role", "menu");
    menu.hidden = true;
    menu.appendChild(el(doc, "div", "gpr-menu-heading", tab.noun + " versions"));
    var first = null;
    sel.versions.slice().reverse().forEach(function (v) {
      var item = el(doc, v.valid ? "a" : "span", "gpr-menu-item gpr-version-item");
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", String(v.post === current));
      item.setAttribute("data-gpr-version", v.version);
      var check = el(doc, "span", "gpr-menu-check");
      if (Icons) check.appendChild(Icons.icon(doc, "check"));
      item.appendChild(check);
      var text = el(doc, "span", "gpr-version-text");
      var line = el(doc, "span", "gpr-version-title", v.valid ? "Version " + numbers.get(v.post) : "Not readable");
      if (v.post === sel.latest) line.appendChild(el(doc, "span", "gpr-version-latest", "Latest"));
      text.appendChild(line);
      text.appendChild(el(doc, "span", "gpr-muted gpr-version-meta",
        byline(v.post) + " \u00B7 " + (v.valid ? (tab.size ? tab.size(v.post[tab.id]) : "") : ((v.post[tab.id].errors || [])[0] || "could not be read"))));
      item.appendChild(text);
      if (v.valid) {
        var target = v.post === sel.latest ? null : v.version;
        item.href = root.location.pathname + root.location.search + root.GuidedPRCore.tabHash(tab.id, target);
        item.addEventListener("click", function (event) {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault();
          close();
          // Also when the URL names another post than the one shown
          // (a missing one, or the latest by its number).
          if (v.post !== current || sel.requested !== target) choose(target);
        });
        if (!first || v.post === current) first = item;
      } else {
        item.setAttribute("aria-disabled", "true");
        item.classList.add("gpr-version-broken");
      }
      menu.appendChild(item);
    });
    function close() {
      menu.hidden = true;
      button.setAttribute("aria-expanded", "false");
      doc.removeEventListener("mousedown", outside, true);
      doc.removeEventListener("keydown", onKey, true);
    }
    function outside(event) { if (!wrap.contains(event.target)) close(); }
    function onKey(event) {
      if (event.key === "Escape") { close(); button.focus(); return; }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      // Up and down between the versions that open.
      var items = Array.prototype.slice.call(menu.querySelectorAll("a.gpr-version-item"));
      var at = items.indexOf(doc.activeElement);
      var next = items[Math.max(0, Math.min(items.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))];
      if (next) next.focus();
      event.preventDefault();
    }
    button.addEventListener("click", function () {
      if (!menu.hidden) { close(); return; }
      menu.hidden = false;
      button.setAttribute("aria-expanded", "true");
      doc.addEventListener("mousedown", outside, true);
      doc.addEventListener("keydown", onKey, true);
      if (first) first.focus();
    });
    wrap.appendChild(button);
    wrap.appendChild(menu);
    wrap.gprDispose = close;
    return wrap;
  }

  /* What a view shows about the versions of its post (sel: Core.
     selectVersion): picker, a menu to switch (with two or more valid
     versions), and notices: an older version is open, or the one the URL
     names is not there. choose(version or null for the latest). */
  function versionUi(doc, tab, sel, choose) {
    var out = { picker: null, notices: [] };
    if (!sel || !sel.active || !sel.versions) return out;
    var term = root.GuidedPRExt.term("pr");
    var numbers = new Map();
    sel.versions.filter(function (v) { return v.valid; }).forEach(function (v, i) { numbers.set(v.post, i + 1); });
    if (numbers.size > 1) out.picker = versionMenu(doc, tab, sel, numbers, choose);
    var latest = function () { choose(null); };
    if (sel.missing) {
      var broken = sel.missing.post;
      var which = sel.missing.version === "description" ? "in the " + term + " description" : "in comment " + sel.missing.version;
      out.notices.push(notice(doc, broken
        ? "The " + tab.noun + " post " + which + " could not be read (" + ((broken[tab.id].errors || [])[0] || "invalid") + "), so the latest version is shown."
        : "There is no " + tab.noun + " post from a trusted author " + which + " on this " + term + ", so the latest version is shown.",
      "Show latest", latest));
    } else if (sel.active !== sel.latest) {
      out.notices.push(notice(doc, "You\u2019re viewing an older " + tab.noun + " post (version " + numbers.get(sel.active) +
        " of " + numbers.size + ", by " + byline(sel.active) + ").", "Show latest", latest));
    }
    return out;
  }

  /* Puts versionUi's parts into a view: the picker after the toolbar
     title, the notices below the toolbar. */
  function placeVersions(view, versions) {
    if (!versions) return;
    var title = view.querySelector(".gpr-toolbar-title");
    if (versions.picker && title) title.appendChild(versions.picker);
    var toolbar = view.querySelector(".gpr-toolbar");
    var after = toolbar ? toolbar.nextSibling : view.firstChild;
    versions.notices.forEach(function (box) { view.insertBefore(box, after); });
  }

  root.GuidedPRTabs = { register: register, list: list, get: get, panel: panel, message: message, emptyState: emptyState,
    versionUi: versionUi, placeVersions: placeVersions };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GuidedPRTabs;
})(typeof window !== "undefined" ? window : globalThis);
