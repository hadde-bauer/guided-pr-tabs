/* Guided PR Tabs bootstrap: picks the platform adapter for the page
   (ext.js), loads the PR's posts, adds a nav tab per registered tab
   (tabs.js) and shows a tab's view in place of the current tab's content
   (PR header and tabs stay). Re-runs on soft navigation and when the page
   re-renders. Knows nothing about a particular platform or tab. */
(function (root) {
  "use strict";
  var Core = root.GuidedPRCore;
  var Ext = root.GuidedPRExt;
  var Tabs = root.GuidedPRTabs;

  var state = {
    key: null,        // the PR the caches belong to (pr.key)
    path: null,       // pathname of the last run, to notice soft navigation
    platform: null,   // the page's adapter
    ctx: null,        // { pr, posts, refs }
    // Caches for the current PR (see resetMeta):
    prPromise: null,       // the PR's author and refs (platform.fetchPr)
    commentsPromise: null, // its comments JSON
    metaPromise: null,     // { posts, refs } from both
    metaDelay: 0,          // backoff after a failed load, ms
    metaRetryAt: 0,
    liveSig: null,         // comment ids on the live page when last checked
    cache: {},        // per PR, for the tabs (ctx.cache): diff, review threads
    active: null,     // id of the open tab, or null
    version: null,    // the post it shows (Core.postSlug), or null for the latest
    view: null,       // mounted view element
    navWasAbove: false, // the tab bar was scrolled away when the view opened
    permalink: null,  // the address whose placeholder was scrolled to
    token: null,      // the open view's render (async views check it)
    leftFor: null,    // path of the native tab clicked while a view was open
  };

  /* The PR's data; refreshes keep state.cache (keyed by head where it matters). */
  function resetMeta() {
    state.prPromise = null;
    state.commentsPromise = null;
    state.metaPromise = null;
    state.metaDelay = 0;
    state.metaRetryAt = 0;
    state.liveSig = null;
  }

  /* ---------- data ---------- */

  /* The PR's posts and refs, from the platform's JSON (whatever layout
     the page uses; never the page itself: after soft navigation it can
     still show the previous PR). Cached per PR; new comments reload only
     the comments. */
  function loadMeta(pr) {
    if (state.metaPromise) return state.metaPromise;
    // After a failure, wait before asking again (DOM changes call this
    // many times a second): 5 s, doubling up to 2 minutes.
    if (state.metaRetryAt > Date.now()) return Promise.reject(new Error("waiting to retry"));
    var platform = state.platform;
    if (!state.prPromise) state.prPromise = platform.fetchPr(pr);
    if (!state.commentsPromise) state.commentsPromise = platform.fetchComments(pr);
    var attempt = Promise.all([state.prPromise, state.commentsPromise]).then(function (results) {
      return { posts: platform.collectPosts(results[0], results[1]), refs: results[0].refs };
    });
    state.metaPromise = attempt;
    attempt.then(function () { state.metaDelay = 0; }, function () {
      if (state.metaPromise !== attempt) return;
      state.metaPromise = null;
      state.prPromise = null;
      state.commentsPromise = null;
      state.metaDelay = Math.min(120000, (state.metaDelay || 2500) * 2);
      state.metaRetryAt = Date.now() + state.metaDelay;
      setTimeout(schedule, state.metaDelay + 50);
    });
    return attempt;
  }

  function stillOn(pr) {
    var now = Ext.platformFor(location);
    return !!now && now.pr.key === pr.key;
  }

  /* ---------- tabs ---------- */

  function nav() {
    return state.platform ? state.platform.findTabNav(document) : null;
  }

  function ensureTab(navEl, tab, count) {
    var el = navEl.querySelector('[data-gpr="' + tab.id + '"]');
    if (!el) {
      el = state.platform.addTab(navEl, tab.id, tab.label, tab.icon);
      if (!el) return null;
      el.setAttribute("data-gpr", tab.id);
      el.addEventListener("click", function (event) {
        event.stopPropagation();
        // Ctrl/Cmd/Shift+click: the browser opens #guide in a new tab or window.
        if (opensElsewhere(event)) return;
        event.preventDefault();
        // On an older version, the tab goes back to the latest.
        if (state.active !== tab.id || state.version) activate(tab.id, true, null);
      });
    }
    el.href = location.pathname + location.search + Core.tabHash(tab.id);
    state.platform.setTabCount(el, count);
    return el;
  }

  function opensElsewhere(event) {
    return event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;
  }

  /* The native tab of a path (the longest tab path it starts with). */
  function navLinkTo(navEl, pathname) {
    var path = pathname.replace(/\/$/, "");
    var best = null;
    var bestLength = -1;
    Array.prototype.forEach.call(navEl.querySelectorAll("a[href]:not(.gpr-tab)"), function (a) {
      var p = new URL(a.href, location.href).pathname.replace(/\/$/, "");
      if ((path === p || path.indexOf(p + "/") === 0) && p.length > bestLength) { best = a; bestLength = p.length; }
    });
    return best;
  }

  /* A tab bar too narrow for our tabs: step by step their nouns ("Guide",
     "Assets") as labels, no icons, no counters; back once there is room. */
  function contentWidth(el) {
    var range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().width;
  }

  function setTabLabels(navEl, short) {
    Tabs.list().forEach(function (tab) {
      var el = navEl.querySelector('[data-gpr="' + tab.id + '"]');
      if (!el) return;
      state.platform.setTabLabel(el, short ? tab.noun : tab.label);
      if (short) { el.setAttribute("data-gpr-short", ""); el.title = tab.label; }
      else { el.removeAttribute("data-gpr-short"); el.removeAttribute("title"); }
    });
  }

  var FIT_STEPS = 3;
  function applyFit(navEl, step) {
    setTabLabels(navEl, step >= 1);
    navEl.querySelectorAll(".gpr-tab").forEach(function (el) {
      if (step) el.setAttribute("data-gpr-fit", String(step));
      else el.removeAttribute("data-gpr-fit");
    });
  }

  function fitTabs(navEl) {
    var tabs = Array.prototype.slice.call(navEl.querySelectorAll(".gpr-tab"));
    var room = navEl.clientWidth;
    if (!state.platform.setTabLabel || !tabs.length || !room) return;
    var steps = tabs.map(function (el) { return +(el.getAttribute("data-gpr-fit") || 0); });
    var step = Math.max.apply(null, steps);
    if (steps.some(function (s) { return s !== step; })) applyFit(navEl, step);
    var saved = navEl.gprFitSaved || (navEl.gprFitSaved = []);
    while (step < FIT_STEPS && navEl.scrollWidth > room + 1) {
      var before = contentWidth(navEl);
      applyFit(navEl, ++step);
      saved[step] = Math.max(0, before - contentWidth(navEl));
    }
    while (step > 0 && navEl.scrollWidth <= room + 1 && contentWidth(navEl) + (saved[step] || 0) <= room) {
      applyFit(navEl, --step);
    }
  }

  /* The hash names one of our tabs: { tab, version } or null. */
  function ourHash(hash) {
    var parsed = Core.parseTabHash(hash);
    return parsed && Tabs.get(parsed.tab) ? parsed : null;
  }

  function removeTabs() {
    document.querySelectorAll(".gpr-tab-item, .gpr-tab").forEach(function (tab) { tab.remove(); });
  }

  function markSelection() {
    var navEl = nav();
    if (navEl && state.active) state.platform.select(navEl, navEl.querySelector('[data-gpr="' + state.active + '"]'));
  }

  /* ---------- views ---------- */

  /* Remove a view and what it keeps alive (listeners, ports). */
  function discard(view) {
    if (!view) return;
    if (view.gprDispose) view.gprDispose();
    view.remove();
  }

  function mount(view) {
    var spot = state.platform.contentMount(nav());
    if (!spot) return false;
    var before = spot.before;
    if (state.view && state.view !== view) {
      // Another version of the open tab replaces its view: in its place.
      if (before === state.view) before = state.view.nextSibling;
      discard(state.view);
    }
    spot.parent.insertBefore(view, before);
    state.view = view;
    document.documentElement.classList.add("gpr-view-open");
    return true;
  }

  /* Why the newest post of a tab's type did not count (no valid one
     exists), or the one the URL names (#guide-123). */
  function problemOf(sel, tab) {
    var named = sel.missing && sel.missing.post;
    var post = named || sel.warning;
    if (!post || !post[tab.id]) return null;
    return "The " + (named ? "" : "latest ") + tab.noun + " post" + (post.author ? " by @" + post.author : "") +
      " could not be used: " + (post[tab.id].errors || []).join("; ") + ".";
  }

  function buildView(tab) {
    var data = state.ctx;
    var token = {};
    state.token = token;
    var sel = Core.selectVersion(data.posts, tab.id, state.version);
    var ctx = {
      doc: document,
      pr: data.pr,
      platform: state.platform,
      sel: sel,
      versions: Tabs.versionUi(document, tab, sel, function (version) {
        if (!ctx.isActive()) return;
        activate(tab.id, true, version);
        // The menu went with the old view: focus to the new one's.
        var active = document.activeElement;
        var button = state.view && state.view.querySelector(".gpr-version-button");
        if (button && (!active || active === document.body || !active.isConnected)) button.focus({ preventScroll: true });
      }),
      refs: data.refs,
      nav: nav(),
      cache: state.cache,
      refresh: refresh,
      reopen: function () { reopen(tab.id); },
      isActive: function () { return state.token === token && state.active === tab.id; },
      replace: function (view) {
        if (!ctx.isActive()) { discard(view); return; }
        Tabs.placeVersions(view, ctx.versions);
        if (state.view && state.view.isConnected) {
          if (state.view.gprDispose) state.view.gprDispose();
          state.view.replaceWith(view);
        }
        state.view = view;
        if (state.navWasAbove) reveal(view, true);
        state.navWasAbove = false;
      },
    };
    if (!ctx.sel.active) {
      return Tabs.emptyState(document, tab, Object.assign({ problem: problemOf(ctx.sel, tab) }, tab.empty(ctx)));
    }
    var view = tab.render(ctx);
    Tabs.placeVersions(view, ctx.versions);
    return view;
  }

  /* Scroll positions per history entry, for Back and Forward: GitLab
     scrolls a panel, which the browser does not restore, and the view is
     built anew. */
  function saveScroll() {
    var box = Ext.scrollParent(state.view || nav() || document.body);
    if (!box) return;
    var shown = state.view && state.view.gprEntry ? state.view.gprEntry() : null;
    try { history.replaceState(Object.assign({}, history.state, shown, { gprScroll: box.scrollTop }), ""); } catch (e) {}
  }

  function restoreScroll() {
    var top = history.state && history.state.gprScroll;
    if (typeof top !== "number") return;
    var href = location.href;
    var tries = 0;
    (function attempt() {
      if (location.href !== href) return;
      var box = Ext.scrollParent(state.view || nav() || document.body);
      // The view may still be loading: wait until the page is that long.
      if (box && (box.scrollHeight - box.clientHeight >= top - 1 || tries >= 20)) { Ext.scrollBoxTo(box, top); return; }
      tries++;
      setTimeout(attempt, 150);
    })();
  }

  /* A new entry's state: the page's, without what belongs to this one. */
  function withoutScroll(entry) {
    if (!entry || typeof entry !== "object") return entry;
    var copy = Object.assign({}, entry);
    delete copy.gprScroll;
    delete copy.gprAsset;
    return copy;
  }

  /* #issuecomment-N / #note_N of a post behind its placeholder: the
     placeholder, once per address. */
  function revealPermalink() {
    var hash = location.hash.slice(1);
    if (!hash || ourHash(location.hash) || state.permalink === location.href) return;
    var holder = document.getElementById("gpr-ph-" + hash);
    var source = document.getElementById(hash);
    if (!holder || !source || !source.classList.contains("gpr-source-hidden")) return;
    state.permalink = location.href;
    holder.scrollIntoView({ block: "start", behavior: "instant" });
  }

  /* The view's top in sight: scrolled to the tab bar when that was out
     of sight before the view opened (a short loading view can pull the
     page up for a moment), or below the bar when it sticks over the view
     (GitLab). */
  function reveal(view, navWasAbove) {
    var navEl = nav();
    if (!navEl || !view || !view.isConnected) return;
    var navBox = navEl.getBoundingClientRect();
    if (navWasAbove || navBox.top < 0) { navEl.scrollIntoView({ block: "start", behavior: "instant" }); return; }
    var hidden = navBox.bottom - view.getBoundingClientRect().top;
    var box = Ext.scrollParent(view);
    if (hidden > 0) Ext.scrollBoxTo(box, box.scrollTop - hidden);
  }

  /* version: the post to show (Core.postSlug), or null for the latest. */
  function activate(id, pushHash, version) {
    var tab = Tabs.get(id);
    if (!state.ctx || !tab) return;
    if (pushHash) saveScroll();
    if (state.active && state.active !== id) deactivate(false);
    var navEl = nav();
    state.navWasAbove = !!navEl && navEl.getBoundingClientRect().top < 0;
    state.active = id;
    state.version = version || null;
    // No place for it: also drop the view of the version that was open.
    if (!mount(buildView(tab))) { deactivate(false); return; }
    markSelection();
    var hash = Core.tabHash(id, state.version);
    if (pushHash && location.hash !== hash) {
      history.pushState(withoutScroll(history.state), "", location.pathname + location.search + hash);
    }
    reveal(state.view, state.navWasAbove);
  }

  /* handTo: the native tab being opened, which gets the selection. */
  function deactivate(clearHash, handTo) {
    discard(state.view);
    state.view = null;
    state.active = null;
    state.version = null;
    state.token = null;
    document.documentElement.classList.remove("gpr-view-open");
    if (state.platform) state.platform.unselect(document, handTo);
    if (clearHash && ourHash(location.hash)) {
      history.replaceState(history.state, "", location.pathname + location.search);
    }
  }

  function reopen(id) {
    var version = state.version;
    deactivate(false);
    activate(id, false, version);
  }

  /* Reload the PR's data and the open view in place (after a Guide was
     regenerated: job.commentUrl names the new comment). The platform's
     comment data can lag a moment behind a new comment: try again until
     it is there, a few times. The diff stays cached (per head commit). */
  function refresh(job, tries) {
    var type = state.active;
    resetMeta();
    if (type) deactivate(false);
    // A new post: show the latest, not the older version that was open
    // (only on the first call: a version picked during the retries stays).
    var hashed = tries == null && ourHash(location.hash);
    if (hashed && hashed.version) {
      history.replaceState(history.state, "", location.pathname + location.search + Core.tabHash(hashed.tab));
    }
    run();
    var found = Ext.platformFor(location);
    var id = found && job && found.platform.postIdOf(job.commentUrl);
    if (!id) return;
    tries = tries == null ? 5 : tries;
    loadMeta(found.pr).then(function (meta) {
      var there = meta.posts.some(function (post) { return post.id === id; });
      if (!there && tries > 0 && stillOn(found.pr)) setTimeout(function () { refresh(job, tries - 1); }, 2000);
    }, function () {});
  }

  /* ---------- conversation placeholders ---------- */

  /* What a post holds, for its placeholder: "a Guide (21 blocks; version
     2 of 3)", or that it could not be read. */
  function describePost(post, tab, posts) {
    var part = post[tab.id];
    if (!part.valid) return tab.broken + " (" + ((part.errors || [])[0] || "invalid") + ")";
    var valid = Core.selectVersion(posts, tab.id).versions.filter(function (v) { return v.valid; });
    var index = valid.map(function (v) { return v.post; }).indexOf(post);
    var version = valid.length > 1 && index >= 0
      ? "; " + (index === valid.length - 1 ? "latest of " + valid.length : "version " + (index + 1) + " of " + valid.length)
      : "";
    return tab.describe(part) + version + ")";
  }

  function placeholderFor(post, posts) {
    var kinds = Tabs.list().filter(function (tab) { return post[tab.id] && post[tab.id].present; });
    if (!kinds.length) return;
    // The comment on the page (issuecomment-N, note_N).
    var container = document.getElementById(post.id);
    if (!container || !container.parentElement) return;
    var text = " posted " + kinds.map(function (tab) { return describePost(post, tab, posts); }).join(" and ");
    var existing = document.getElementById("gpr-ph-" + post.id);
    if (existing) {
      var line = existing.querySelector(".gpr-placeholder-line");
      if (line && line.textContent !== text) line.textContent = text;
      return;
    }
    var readable = kinds.filter(function (tab) { return post[tab.id].valid; });
    var holder = document.createElement("div");
    holder.className = "gpr-placeholder";
    holder.id = "gpr-ph-" + post.id;
    var textBox = document.createElement("span");
    textBox.className = "gpr-placeholder-text";
    var who = document.createElement("strong");
    who.textContent = post.author || "unknown";
    textBox.appendChild(who);
    var line = document.createElement("span");
    line.className = "gpr-placeholder-line";
    line.textContent = text;
    textBox.appendChild(line);
    holder.appendChild(textBox);
    readable.forEach(function (tab) {
      // Opens this post's own version (#guide-123).
      var open = Ext.button(document, "gpr-button gpr-button-sm", "Open " + tab.label,
        function () { activate(tab.id, true, Core.postSlug(post)); });
      open.setAttribute("data-gpr-open", tab.id);
      holder.appendChild(open);
    });
    container.parentElement.insertBefore(holder, container);
    // Nothing readable: the comment itself stays in sight.
    if (!readable.length) return;
    var sourceButton = Ext.button(document, "gpr-button gpr-button-sm gpr-button-invisible", "Show source", function () {
      var hidden = container.classList.toggle("gpr-source-hidden");
      sourceButton.textContent = hidden ? "Show source" : "Hide source";
    });
    holder.appendChild(sourceButton);
    container.classList.add("gpr-source-hidden");
  }

  /* ---------- main loop ---------- */

  var running = false;
  var again = false;

  async function run() {
    if (running) { again = true; return; }
    running = true;
    try { await runOnce(); } finally {
      running = false;
      if (again) { again = false; schedule(); }
    }
  }

  async function runOnce() {
    var found = Ext.platformFor(location);
    if (!found) {
      if (state.active) deactivate(false);
      // Off a PR: drop what was loaded for the last one.
      state.key = null;
      state.path = null;
      state.ctx = null;
      state.cache = {};
      resetMeta();
      return;
    }
    var pr = found.pr;
    if (state.key !== pr.key) {
      if (state.active) deactivate(false);
      removeTabs();
      state.key = pr.key;
      state.platform = found.platform;
      // Lets the stylesheet follow the platform's theme tokens.
      document.documentElement.classList.add("gpr-on-" + found.platform.id);
      state.ctx = null;
      state.cache = {};
      resetMeta();
    }
    if (state.path !== location.pathname) {
      // Soft navigation to another tab of the same PR: drop our view.
      if (state.active && state.path !== null) deactivate(false);
      // Some platforms (GitLab) carry the hash over to the tab they open:
      // #guide there would open our view again.
      if (state.leftFor === location.pathname && ourHash(location.hash)) {
        history.replaceState(history.state, "", location.pathname + location.search);
      }
      state.leftFor = null;
      state.path = location.pathname;
    }

    var meta;
    try { meta = await loadMeta(pr); } catch (e) { return; }
    if (pr.page === "conversation") {
      // The page shows comments the loaded data may lack (just posted, or
      // rendered late) or no longer has one it had (deleted): then reload
      // the comments JSON. Only DOM changes trigger this, so it cannot loop.
      var ids = state.platform.liveCommentIds(document);
      var sig = ids.join(",");
      var known = {};
      meta.posts.forEach(function (post) { known[post.id] = true; });
      var before = state.liveSig ? state.liveSig.split(",") : [];
      var changed = ids.some(function (id) { return !known[id]; }) ||
        before.some(function (id) { return known[id] && ids.indexOf(id) === -1; });
      if (state.liveSig !== null && sig !== state.liveSig && changed) {
        state.commentsPromise = null;
        state.metaPromise = null;
        state.liveSig = sig;
        try { meta = await loadMeta(pr); } catch (e) { return; }
      }
      state.liveSig = sig;
    }
    if (!stillOn(pr)) return;
    var posts = meta.posts;
    state.ctx = { pr: pr, posts: posts, refs: meta.refs };

    var navEl = nav();
    if (!navEl) return;
    // Every tab on every PR (0 without a post; the tab shows how to get one).
    Tabs.list().forEach(function (tab) { ensureTab(navEl, tab, tab.count(Core.selectVersion(posts, tab.id))); });
    fitTabs(navEl);

    if (pr.page === "conversation") {
      posts.forEach(function (post) { if (post.trusted) placeholderFor(post, posts); });
    }

    var wanted = ourHash(location.hash);
    if (wanted && (state.active !== wanted.tab || state.version !== wanted.version)) {
      activate(wanted.tab, false, wanted.version);
      restoreScroll();
    } else if (!wanted && state.active) {
      deactivate(false);
      restoreScroll();
    } else if (state.active && (!state.view || !state.view.isConnected)) {
      // The page re-rendered its content area and dropped our view.
      reopen(state.active);
    } else if (state.active) {
      markSelection();
    }
    if (!state.active) revealPermalink();
  }

  var scheduled = null;
  function schedule() {
    if (scheduled) return;
    scheduled = setTimeout(function () { scheduled = null; run(); }, 150);
  }

  // A click on a native PR tab while our view is open: close the view. For
  // the tab whose page is already showing, that is all (no navigation).
  document.addEventListener("click", function (event) {
    if (!state.active || !event.target || !event.target.closest || opensElsewhere(event)) return;
    var link = event.target.closest("a[href]");
    var navEl = nav();
    if (!link || !navEl || link.classList.contains("gpr-tab") || link.target === "_blank") return;
    var target = new URL(link.href, location.href);
    var same = target.pathname.replace(/\/$/, "") === location.pathname.replace(/\/$/, "");
    if (state.view && state.view.contains(link)) {
      // A link out of the view (View in Files changed): close the view
      // before the page shows the target, or it scrolls to a line that is
      // hidden behind the view. Elsewhere on this page: at once, for the
      // browser's own scroll to the #anchor; on another page, once the
      // page's router has seen the click on the still attached link.
      if (target.origin !== location.origin || link.hasAttribute("download") || (same && (!target.hash || ourHash(target.hash)))) return;
      saveScroll();
      var leave = function () {
        if (!state.active) return;
        deactivate(false, same ? null : navLinkTo(navEl, target.pathname));
        state.leftFor = same ? null : target.pathname;
      };
      if (same) leave();
      else setTimeout(leave, 0);
      return;
    }
    if (!navEl.contains(link)) return;
    // Leaving for another tab: hand the selection to that tab, not back to
    // the one we took it from (the page does not always clear it again).
    // Leaving for another page keeps #guide on this history entry, so Back
    // returns to the view; staying on this page drops it.
    if (!same) saveScroll();
    // The page's own tab code stays out when nothing navigates: GitLab's
    // scrolls the panel to its tab bar.
    if (same) {
      event.preventDefault();
      event.stopPropagation();
    }
    deactivate(same, same ? null : link);
    state.leftFor = same ? null : target.pathname;
  }, true);

  new MutationObserver(function (records) {
    for (var i = 0; i < records.length; i++) {
      var target = records[i].target;
      // Ignore mutations inside our own views.
      if (target && target.closest && target.closest(".gpr-view")) continue;
      schedule();
      return;
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  // A popstate that only moves between our hashes on one page is not for
  // the page's tab code: kept from its listeners when this one runs first,
  // and the smooth scroll they started stopped when it runs after them.
  window.addEventListener("popstate", function (event) {
    var samePage = state.path === location.pathname;
    if (state.platform && state.platform.ownsHashPopstate && samePage && (state.active || ourHash(location.hash))) {
      event.stopImmediatePropagation();
      var box = Ext.scrollParent(state.view || nav() || document.body);
      if (box) Ext.scrollBoxTo(box, box.scrollTop);
    }
    schedule();
  }, true);
  window.addEventListener("hashchange", schedule);
  window.addEventListener("resize", schedule);
  document.addEventListener("turbo:load", schedule);
  run();
})(typeof window !== "undefined" ? window : globalThis);
