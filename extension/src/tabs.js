/* The tabs the extension adds to a pull request. Each tab module
   (guide.js, assets.js) registers one; main.js adds a nav tab per entry,
   routes #gpr-<id> to it, shows its view and its placeholders. A new tab
   is one more module that registers here (and a manifest line).

   A tab:
     id                 "guide": also its post type (post[id], Core.selectVersion) and #gpr-<id>
     label, icon, order "Review Guide", an icons.js name, its place in the nav
     noun               "Guide": in "The latest Guide post … could not be used"
     count(sel)         the nav counter, sel from Core.selectVersion
     describe(model)    a post's part, for the conversation placeholder: "a Guide (3 blocks)"
     empty(ctx)         { title, text, hint, action? } when there is no valid post
     render(ctx)        the view element; may return a loading view and
                        later ctx.replace(view) while ctx.isActive()
   ctx: { doc, pr, platform, sel, refs, nav, cache (per PR), refresh, reopen,
          replace(view), isActive() } */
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

  root.GuidedPRTabs = { register: register, list: list, get: get, panel: panel, message: message, emptyState: emptyState };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GuidedPRTabs;
})(typeof window !== "undefined" ? window : globalThis);
