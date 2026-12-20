/* Guided PR Tabs bootstrap: finds the Guide/Assets posts, adds the tabs to
   the PR navigation, and shows a view in place of the current tab's content
   (PR header and tabs stay). Re-runs on GitHub's soft navigation and when
   React re-renders the page. */
(function (root) {
  "use strict";
  var Core = root.GPTCore;
  var GitHub = root.GPTGitHub;
  var Guide = root.GPTGuide;
  var Assets = root.GPTAssets;

  var state = {
    key: null,        // owner/repo/number of the PR the caches belong to
    path: null,       // pathname of the last run, to notice soft navigation
    ctx: null,        // { pr, guideSel, assetsSel, headSha, baseSha }
    // Caches for the current PR (see resetCaches):
    prPromise: null,       // the PR's author, refs and description (GitHub.fetchPr)
    commentsPromise: null, // its comments JSON
    metaPromise: null,     // { posts, refs } from both
    metaDelay: 0,          // backoff after a failed load, ms
    metaRetryAt: 0,
    liveSig: null,         // comment ids on the live page when last checked
    diffPromise: null,
    comments: null,        // GPTComments model for the Guide
    active: null,     // "guide" | "assets" | null
    view: null,       // mounted view element
    guideToken: null, // the Guide build in progress
    deselected: null, // { tab, cls } native tab we took the selection from
  };

  function resetCaches() {
    state.prPromise = null;
    state.commentsPromise = null;
    state.metaPromise = null;
    state.metaDelay = 0;
    state.metaRetryAt = 0;
    state.liveSig = null;
    state.diffPromise = null;
    state.comments = null;
  }

  /* ---------- data ---------- */

  /* The PR's posts and refs, from GitHub's JSON (whatever layout the page
     uses; never the page itself: after GitHub's soft navigation it can
     still show the previous PR). Cached per PR; new comments reload only
     the comments. */
  function loadMeta(pr) {
    if (state.metaPromise) return state.metaPromise;
    // After a failure, wait before asking GitHub again (DOM changes call
    // this many times a second): 5 s, doubling up to 2 minutes.
    if (state.metaRetryAt > Date.now()) return Promise.reject(new Error("waiting to retry"));
    if (!state.prPromise) state.prPromise = GitHub.fetchPr(pr);
    if (!state.commentsPromise) state.commentsPromise = GitHub.fetchIssueComments(pr);
    var attempt = Promise.all([state.prPromise, state.commentsPromise]).then(function (results) {
      return { posts: GitHub.collectPosts(results[0], results[1]), refs: results[0].refs };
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

  function liveCommentIds() {
    return Array.prototype.map.call(document.querySelectorAll('[id^="issuecomment-"]'), function (el) { return el.id; })
      .filter(function (id) { return /^issuecomment-\d+$/.test(id); });
  }

  function stillOn(pr) {
    var now = GitHub.parsePrUrl(location);
    return !!now && now.key === pr.key;
  }

  /* The PR diff. First the same-origin compare diff (needs no extra
     permission, works for private repos with the user's session), then
     /pull/N.diff through the background script. */
  function loadDiff(pr) {
    if (!state.diffPromise) {
      state.diffPromise = loadMeta(pr).then(function (meta) {
        var refs = meta.refs;
        var attempts = GitHub.diffUrls(pr, refs).map(function (url) {
          return { source: "compare", load: function () { return fetchSameOrigin(url); } };
        });
        attempts.push({ source: "pull-diff", load: function () { return GitHub.fetchText(pr.base + ".diff"); } });
        var errors = [];
        function next(i) {
          if (i >= attempts.length) return Promise.reject(new Error(errors.join("; ")));
          return attempts[i].load().then(function (textValue) {
            // An empty compare (a merged PR's head is already in its base
            // branch) is a failure too: the next source has the real diff.
            if (!/^diff --git /.test(textValue || "")) throw new Error(textValue && textValue.trim() ? "not a diff" : "empty diff");
            var files = Core.parseUnifiedDiff(textValue);
            files.source = attempts[i].source;
            // Anchors let Guide links name their file exactly.
            return Core.anchorFiles(files);
          }).catch(function (error) {
            errors.push(attempts[i].source + ": " + error.message);
            return next(i + 1);
          });
        }
        return next(0);
      });
      state.diffPromise.catch(function () { state.diffPromise = null; });
    }
    return state.diffPromise;
  }

  function fetchSameOrigin(url) {
    return fetch(url, { credentials: "include" }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.text();
    });
  }

  /* ---------- tabs ---------- */

  function nav() {
    return GitHub.findTabNav(document);
  }

  function filesHref(navEl, pr) {
    var link = navEl && navEl.querySelector('a[href$="/changes"]:not(.gpt-tab), a[href$="/files"]:not(.gpt-tab)');
    return link ? link.getAttribute("href") : pr.base + "/files";
  }

  /* Our tab, cloned from a native one (see GitHub.cloneTab), placed after
     the last native tab: an <li> of its own where the nav uses a list. */
  function ensureTab(navEl, type, label, count) {
    var tab = navEl.querySelector('[data-gpt="' + type + '"]');
    if (!tab) {
      var sample = GitHub.sampleTab(navEl);
      if (!sample) return null;
      tab = GitHub.cloneTab(document, sample, label, type === "guide" ? "book" : "image");
      tab.setAttribute("data-gpt", type);
      tab.addEventListener("click", function (event) {
        event.preventDefault();
        event.stopPropagation();
        if (state.active === type) return;
        activate(type, true);
      });
      var item = tab;
      var itemOf = function (a) { return a.parentElement && a.parentElement.tagName === "LI" ? a.parentElement : a; };
      if (sample.parentElement && sample.parentElement.tagName === "LI") {
        item = sample.parentElement.cloneNode(false);
        item.removeAttribute("id");
        item.classList.add("gpt-tab-item");
        item.appendChild(tab);
      }
      var ours = navEl.querySelectorAll(".gpt-tab");
      var natives = GitHub.nativeTabs(navEl);
      var after = ours.length ? itemOf(ours[ours.length - 1]) : natives.length ? itemOf(natives[natives.length - 1]) : null;
      if (after && after.parentElement) after.insertAdjacentElement("afterend", item);
      else navEl.appendChild(item);
    }
    tab.href = location.pathname + location.search + "#gpt-" + type;
    GitHub.setTabCount(tab, count);
    return tab;
  }

  function removeTabs() {
    document.querySelectorAll(".gpt-tab-item, .gpt-tab").forEach(function (tab) { tab.remove(); });
  }

  function markSelection() {
    var navEl = nav();
    if (!navEl) return;
    var cls = state.deselected ? state.deselected.cls : GitHub.selectedClass(navEl);
    if (state.active) {
      var current = navEl.querySelector('a[aria-current="page"]:not(.gpt-tab)') ||
        navEl.querySelector("a." + cls + ":not(.gpt-tab)");
      if (current) {
        state.deselected = { tab: current, cls: cls };
        current.classList.remove(cls);
        current.removeAttribute("aria-current");
      }
    }
    navEl.querySelectorAll(".gpt-tab").forEach(function (tab) {
      var on = tab.getAttribute("data-gpt") === state.active;
      tab.classList.toggle(cls, on);
      if (on) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    });
  }

  function restoreSelection() {
    if (state.deselected && state.deselected.tab.isConnected) {
      state.deselected.tab.classList.add(state.deselected.cls);
      state.deselected.tab.setAttribute("aria-current", "page");
    }
    var cls = state.deselected ? state.deselected.cls : "selected";
    document.querySelectorAll(".gpt-tab").forEach(function (tab) {
      tab.classList.remove(cls);
      tab.removeAttribute("aria-current");
    });
    state.deselected = null;
  }

  /* ---------- views ---------- */

  /* Remove a view and what it keeps alive (listeners, ports). */
  function discard(view) {
    if (!view) return;
    if (view.gptDispose) view.gptDispose();
    view.remove();
  }

  function mount(view) {
    var spot = GitHub.contentMount(nav());
    if (!spot) return false;
    if (state.view && state.view !== view) discard(state.view);
    spot.parent.insertBefore(view, spot.before);
    state.view = view;
    document.documentElement.classList.add("gpt-view-open");
    return true;
  }

  /* Why the newest post of a type did not count (no valid one exists). */
  function problemOf(sel, type) {
    var post = sel.warning;
    if (!post || !post[type]) return null;
    return "The latest " + (type === "guide" ? "Guide" : "Assets") + " post" + (post.author ? " by @" + post.author : "") +
      " could not be used: " + (post[type].errors || []).join("; ") + ".";
  }

  function buildView(type) {
    var ctx = state.ctx;
    if (type === "assets" && !ctx.assetsSel.active) {
      return Guide.buildEmptyState(document, "assets", {
        title: "No Review Assets yet",
        text: "Review Assets collect the screenshots, recordings, reports and other files that help review this pull request, " +
          "in a gallery with a viewer for each file type.",
        problem: problemOf(ctx.assetsSel, "assets"),
        hint: "Post a comment that starts with \u201C## Assets\u201D and add images, videos or links to files below it, " +
          "each with a short caption underneath.",
      });
    }
    if (type === "assets") return Assets.buildAssetsPanel(document, ctx.assetsSel);
    if (!ctx.guideSel.active) {
      return Guide.buildEmptyState(document, "guide", {
        title: "No Review Guide yet",
        text: "A Review Guide walks through this pull request\u2019s changes in meaningful blocks, each explained and shown " +
          "with its part of the diff. Generate one with an agent CLI on your computer.",
        problem: problemOf(ctx.guideSel, "guide"),
        action: root.GPTAgent ? root.GPTAgent.buildButton(document, ctx.pr, refresh, true) : null,
        hint: "Or post a comment that starts with \u201C## Guide\u201D, with \u201C####\u201D blocks that link to their changes in Files changed.",
      });
    }
    var navEl = nav();
    var loading = Guide.buildGuideMessage(document, "Loading the pull request diff\u2026");
    var token = {};
    state.guideToken = token;
    loadDiff(ctx.pr).then(function (files) {
      if (state.guideToken !== token || state.active !== "guide") return;
      var view = Guide.buildGuideView(document, ctx.guideSel, files, {
        headSha: ctx.headSha,
        baseSha: ctx.baseSha,
        repoPath: "/" + ctx.pr.owner + "/" + ctx.pr.repo,
        prKey: ctx.pr.key,
        filesHref: filesHref(navEl, ctx.pr),
        actions: root.GPTAgent ? root.GPTAgent.buildButton(document, ctx.pr, refresh) : null,
        comments: commentsFor(ctx),
      });
      view.setAttribute("data-gpt-diff-source", files.source || "");
      if (state.view && state.view.isConnected) state.view.replaceWith(view);
      state.view = view;
    }).catch(function (error) {
      if (state.guideToken !== token || state.active !== "guide") return;
      var failed = Guide.buildGuideMessage(document,
        "Could not load this pull request\u2019s diff (" + error.message + ").",
        function () { deactivate(false); activate("guide", false); });
      if (state.view && state.view.isConnected) state.view.replaceWith(failed);
      state.view = failed;
    });
    return loading;
  }

  /* Review threads for the Guide: one model per PR and head commit, so
     reopening the Guide does not load them again. */
  function commentsFor(ctx) {
    if (!root.GPTComments) return null;
    var key = ctx.pr.key + "@" + (ctx.headSha || "");
    if (!state.comments || state.comments.key !== key) {
      state.comments = root.GPTComments.create(ctx.pr, { headSha: ctx.headSha });
      state.comments.key = key;
    }
    return state.comments;
  }

  function activate(type, pushHash) {
    if (!state.ctx) return;
    if (state.active && state.active !== type) deactivate(false);
    state.active = type;
    if (!mount(buildView(type))) { state.active = null; return; }
    markSelection();
    if (pushHash && location.hash !== "#gpt-" + type) {
      history.pushState(history.state, "", location.pathname + location.search + "#gpt-" + type);
    }
    var navEl = nav();
    if (navEl && navEl.getBoundingClientRect().top < 0) navEl.scrollIntoView({ block: "start" });
  }

  function deactivate(clearHash) {
    discard(state.view);
    state.view = null;
    state.active = null;
    state.guideToken = null;
    document.documentElement.classList.remove("gpt-view-open");
    restoreSelection();
    if (clearHash && /^#gpt-/.test(location.hash)) {
      history.replaceState(history.state, "", location.pathname + location.search);
    }
  }

  /* After a new Guide was posted: drop every cache, read the PR again
     (fetched, since the live timeline may not show the comment yet) and
     reopen the current view. */
  /* Reload the PR's data and the open view in place (after a Guide was
     regenerated: job.commentUrl names the new comment). GitHub's comment
     data can lag a moment behind a new comment: try again until it is
     there, a few times. */
  function refresh(job, tries) {
    var type = state.active;
    resetCaches();
    if (type) deactivate(false);
    run();
    var id = job && /#issuecomment-(\d+)$/.exec(String(job.commentUrl || ""));
    var pr = GitHub.parsePrUrl(location);
    if (!id || !pr) return;
    tries = tries == null ? 5 : tries;
    loadMeta(pr).then(function (meta) {
      var there = meta.posts.some(function (post) { return post.id === "issuecomment-" + id[1]; });
      if (!there && tries > 0 && stillOn(pr)) setTimeout(function () { refresh(job, tries - 1); }, 2000);
    }, function () {});
  }

  /* ---------- conversation placeholders ---------- */

  function placeholderFor(post) {
    if (document.getElementById("gpt-ph-" + post.id)) return;
    var kinds = [];
    if (post.guide && post.guide.present) kinds.push({ type: "guide", model: post.guide });
    if (post.assets && post.assets.present) kinds.push({ type: "assets", model: post.assets });
    if (!kinds.length) return;
    var container = GitHub.liveContainer(document, post);
    if (!container || !container.parentElement) return;
    var holder = document.createElement("div");
    holder.className = "gpt-placeholder";
    holder.id = "gpt-ph-" + post.id;
    var textBox = document.createElement("span");
    textBox.className = "gpt-placeholder-text";
    var who = document.createElement("strong");
    who.textContent = post.author || "unknown";
    textBox.appendChild(who);
    textBox.appendChild(document.createTextNode(" posted " + kinds.map(function (kind) {
      return kind.type === "guide"
        ? "a Guide (" + (kind.model.blocks ? kind.model.blocks.length : 0) + " blocks)"
        : "Assets (" + (kind.model.assets ? kind.model.assets.length : 0) + " files)";
    }).join(" and ")));
    holder.appendChild(textBox);
    kinds.forEach(function (kind) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "gpt-button gpt-button-sm";
      button.textContent = kind.type === "guide" ? "Open Review Guide" : "Open Review Assets";
      button.addEventListener("click", function () { activate(kind.type, true); });
      holder.appendChild(button);
    });
    var sourceButton = document.createElement("button");
    sourceButton.type = "button";
    sourceButton.className = "gpt-button gpt-button-sm gpt-button-invisible";
    sourceButton.textContent = "Show source";
    sourceButton.addEventListener("click", function () {
      var hidden = container.classList.toggle("gpt-source-hidden");
      sourceButton.textContent = hidden ? "Show source" : "Hide source";
    });
    holder.appendChild(sourceButton);
    container.parentElement.insertBefore(holder, container);
    container.classList.add("gpt-source-hidden");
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
    var pr = GitHub.parsePrUrl(location);
    if (!pr) {
      if (state.active) deactivate(false);
      state.key = null;
      state.path = null;
      return;
    }
    if (state.key !== pr.key) {
      if (state.active) deactivate(false);
      removeTabs();
      state.key = pr.key;
      state.ctx = null;
      resetCaches();
    }
    if (state.path !== location.pathname) {
      // Soft navigation to another tab of the same PR: drop our view.
      if (state.active && state.path !== null) deactivate(false);
      state.path = location.pathname;
    }

    var meta;
    try { meta = await loadMeta(pr); } catch (e) { return; }
    if (pr.page === "conversation") {
      // The page shows comments the loaded data may lack (just posted, or
      // rendered late): when its set of comments changes, reload the
      // comments JSON. Only DOM changes trigger this, so it cannot loop.
      var sig = liveCommentIds().join(",");
      if (state.liveSig !== null && sig !== state.liveSig) {
        state.commentsPromise = null;
        state.metaPromise = null;
        state.liveSig = sig;
        try { meta = await loadMeta(pr); } catch (e) { return; }
      }
      state.liveSig = sig;
    }
    if (!stillOn(pr)) return;
    var posts = meta.posts;
    var guideSel = Core.selectVersion(posts, "guide");
    var assetsSel = Core.selectVersion(posts, "assets");
    state.ctx = { pr: pr, guideSel: guideSel, assetsSel: assetsSel, headSha: meta.refs.headSha, baseSha: meta.refs.baseSha };

    var navEl = nav();
    if (!navEl) return;
    // Both tabs on every PR (0 without a post; the tab shows how to get one).
    ensureTab(navEl, "guide", "Review Guide", guideSel.active ? guideSel.active.guide.blocks.length : 0);
    ensureTab(navEl, "assets", "Review Assets", assetsSel.active ? assetsSel.active.assets.assets.length : 0);

    if (pr.page === "conversation") {
      posts.forEach(function (post) { if (post.trusted) placeholderFor(post); });
    }

    var wanted = location.hash === "#gpt-guide" ? "guide" : location.hash === "#gpt-assets" ? "assets" : null;
    if (wanted && state.active !== wanted) {
      activate(wanted, false);
    } else if (!wanted && state.active) {
      deactivate(false);
    } else if (state.active && (!state.view || !state.view.isConnected)) {
      // React re-rendered the content area and dropped our view.
      var type = state.active;
      deactivate(false);
      activate(type, false);
    } else if (state.active) {
      markSelection();
    }
  }

  var scheduled = null;
  function schedule() {
    if (scheduled) return;
    scheduled = setTimeout(function () { scheduled = null; run(); }, 150);
  }

  // A click on a native PR tab while our view is open: close the view. For
  // the tab whose page is already showing, that is all (no navigation).
  document.addEventListener("click", function (event) {
    if (!state.active || !event.target || !event.target.closest) return;
    var link = event.target.closest("a[href]");
    var navEl = nav();
    if (!link || !navEl || !navEl.contains(link) || link.classList.contains("gpt-tab")) return;
    var target = new URL(link.href, location.href);
    var same = target.pathname.replace(/\/$/, "") === location.pathname.replace(/\/$/, "");
    // Leaving for another tab: hand the selection to that tab, not back to
    // the one we took it from (GitHub does not always clear it again).
    if (!same && state.deselected) state.deselected.tab = link;
    // Leaving for another page keeps #gpt-… on this history entry, so Back
    // returns to the view; staying on this page drops it.
    deactivate(same);
    if (same) event.preventDefault();
  }, true);

  new MutationObserver(function (records) {
    for (var i = 0; i < records.length; i++) {
      var target = records[i].target;
      // Ignore mutations inside our own views.
      if (target && target.closest && target.closest(".gpt-view")) continue;
      schedule();
      return;
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("popstate", schedule);
  window.addEventListener("hashchange", schedule);
  document.addEventListener("turbo:load", schedule);
  run();
})(typeof window !== "undefined" ? window : globalThis);
