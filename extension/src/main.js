/* Guided PR Tabs bootstrap: finds sources, injects tabs, wires views.
   Runs on PR pages; re-runs on GitHub's soft navigation. */
(function (root) {
  "use strict";
  var Core = root.GPTCore;
  var GitHub = root.GPTGitHub;
  var Guide = root.GPTGuide;
  var Assets = root.GPTAssets;
  var state = { key: null, panels: {}, hidden: [], active: null };

  function resetView() {
    Object.keys(state.panels).forEach(function (name) {
      if (state.panels[name]) state.panels[name].remove();
    });
    state.panels = {};
    state.hidden.forEach(function (node) { node.style.display = ""; });
    state.hidden = [];
    state.active = null;
    document.querySelectorAll(".gpt-tab").forEach(function (tab) {
      tab.classList.remove("selected");
      tab.removeAttribute("aria-current");
    });
  }

  function hideBehind(panel, anchor) {
    if (!anchor || !anchor.parentElement) return;
    var parent = anchor.parentElement;
    Array.prototype.forEach.call(parent.children, function (child) {
      if (child !== panel && child.style.display !== "none") {
        state.hidden.push(child);
        child.style.display = "none";
      }
    });
  }

  function conversationAnchor() {
    return document.querySelector(".js-discussion") ||
      document.querySelector(".pull-discussion-timeline");
  }

  function filesAnchor() {
    return document.querySelector("#diff-comparison-viewer-container") ||
      document.querySelector("[data-testid='diff-comparison-viewer-container']") ||
      (document.querySelector(".js-file-content") &&
        document.querySelector(".js-file-content").closest("div"));
  }

  function showPanel(type, ctx) {
    resetView();
    var isFiles = ctx.pr.page === "files";
    var panel = null;
    var anchor = null;
    if (type === "guide") {
      var files = GitHub.findDiffFiles(document);
      panel = Guide.buildGuidePanel(document, ctx.guideSel, files, {
        headSha: ctx.headSha,
        prKey: ctx.pr.key,
      });
      anchor = isFiles ? filesAnchor() : conversationAnchor();
    } else {
      panel = Assets.buildAssetsPanel(document, ctx.assetsSel);
      anchor = isFiles ? filesAnchor() : conversationAnchor();
    }
    if (!panel || !anchor || !anchor.parentElement) return;
    anchor.parentElement.insertBefore(panel, anchor);
    if (isFiles) {
      state.hidden.push(anchor);
      anchor.style.display = "none";
    } else {
      hideBehind(panel, anchor);
      state.hidden.push(anchor);
      anchor.style.display = "none";
    }
    state.panels[type] = panel;
    state.active = type;
    document.querySelectorAll(".gpt-tab").forEach(function (tab) {
      var on = tab.getAttribute("data-gpt") === type;
      tab.classList.toggle("selected", on);
      if (on) tab.setAttribute("aria-current", "page");
    });
    panel.scrollIntoView({ block: "start" });
  }

  function addTab(nav, ctx, type, label, count) {
    if (nav.querySelector('[data-gpt="' + type + '"]')) return;
    var tab = document.createElement("a");
    var sample = nav.querySelector("a[href]");
    if (sample && /TabNavLink/.test(sample.className || "")) {
      tab.className = sample.className
        .split(/\s+/)
        .filter(function (cls) { return cls && cls.indexOf("selected") !== 0; })
        .join(" ") + " gpt-tab";
    } else {
      tab.className = "tabnav-tab flex-shrink-0 gpt-tab";
    }
    tab.setAttribute("data-gpt", type);
    tab.textContent = label + " ";
    var badge = document.createElement("span");
    var sampleBadge = sample && sample.querySelector("span");
    badge.className = sampleBadge && sampleBadge.className ? sampleBadge.className : "Counter";
    badge.textContent = String(count);
    tab.appendChild(badge);
    if (type === "guide" && ctx.pr.page !== "files") {
      tab.href = ctx.pr.base + "/files#gpt-guide";
    } else if (type === "assets" && ctx.pr.page === "checks") {
      tab.href = ctx.pr.base + "#gpt-assets";
    } else {
      tab.href = ctx.pr.base + (ctx.pr.page === "files" ? "/files" : "") + "#gpt-" + type;
      tab.addEventListener("click", function (event) {
        event.preventDefault();
        history.replaceState(null, "", tab.href);
        if (ctx.pr.page === "files" || ctx.pr.page === "conversation" || ctx.pr.page === "") {
          showPanel(type, ctx);
        }
      });
    }
    nav.appendChild(tab);
  }

  function placeholderFor(post, ctx) {
    if (!post.container || post.container.querySelector(".gpt-placeholder")) return;
    if (document.getElementById("gpt-ph-" + post.id)) return;
    var kinds = [];
    if (post.guide && post.guide.present) kinds.push({ type: "guide", model: post.guide });
    if (post.assets && post.assets.present) kinds.push({ type: "assets", model: post.assets });
    if (!kinds.length) return;
    var holder = document.createElement("div");
    holder.className = "gpt-placeholder";
    holder.id = "gpt-ph-" + post.id;
    kinds.forEach(function (kind) {
      var label = kind.type === "guide"
        ? "Guide \u00B7 " + (kind.model.blocks ? kind.model.blocks.length : 0) + " blocks"
        : "Assets \u00B7 " + (kind.model.assets ? kind.model.assets.length : 0) + " files";
      var button = document.createElement("button");
      button.type = "button";
      button.className = "gpt-btn";
      button.textContent = label + " \u2014 view in tab";
      button.addEventListener("click", function () {
        if (kind.type === "guide" && ctx.pr.page !== "files") {
          location.href = ctx.pr.base + "/files#gpt-guide";
        } else {
          showPanel(kind.type, ctx);
        }
      });
      holder.appendChild(button);
    });
    var sourceButton = document.createElement("button");
    sourceButton.type = "button";
    sourceButton.className = "gpt-btn gpt-btn-muted";
    sourceButton.textContent = "Show source post";
    sourceButton.addEventListener("click", function () {
      var hidden = post.container.style.display === "none";
      post.container.style.display = hidden ? "" : "none";
      sourceButton.textContent = hidden ? "Hide source post" : "Show source post";
    });
    holder.appendChild(sourceButton);
    post.container.parentElement.insertBefore(holder, post.container);
    post.container.style.display = "none";
  }

  async function fetchPosts(pr) {
    var response = await fetch(pr.base, { credentials: "include" });
    var html = await response.text();
    var doc = new DOMParser().parseFromString(html, "text/html");
    return GitHub.extractPosts(doc);
  }

  async function run() {
    var pr = GitHub.parsePrUrl(location);
    if (!pr) return;
    if (state.key === pr.key + "|" + pr.page && document.querySelector(".gpt-tab")) {
      maybeAutoOpen(pr);
      return;
    }
    var posts = [];
    try {
      posts = pr.page === "conversation" || pr.page === ""
        ? GitHub.extractPosts(document)
        : await fetchPosts(pr);
    } catch (e) {
      return;
    }
    var guideSel = Core.selectVersion(posts, "guide");
    var assetsSel = Core.selectVersion(posts, "assets");
    if (!guideSel.active && !assetsSel.active) return;
    var nav = GitHub.findTabNav(document);
    if (!nav) return;
    resetView();
    var ctx = {
      pr: pr,
      posts: posts,
      guideSel: guideSel,
      assetsSel: assetsSel,
      headSha: GitHub.headSha(document),
    };
    state.key = pr.key + "|" + pr.page;
    state.ctx = ctx;
    if (guideSel.active) addTab(nav, ctx, "guide", "Guide", guideSel.active.guide.blocks.length);
    if (assetsSel.active) addTab(nav, ctx, "assets", "Assets", assetsSel.active.assets.assets.length);
    if (pr.page === "conversation" || pr.page === "") {
      posts.forEach(function (post) {
        if (post.trusted && ((post.guide && post.guide.present) || (post.assets && post.assets.present))) {
          placeholderFor(post, ctx);
        }
      });
    }
    maybeAutoOpen(pr);
  }

  function maybeAutoOpen() {
    var pr = GitHub.parsePrUrl(location);
    if (!pr || !state.ctx) return;
    if (location.hash === "#gpt-guide" && pr.page === "files" && state.ctx.guideSel.active) {
      showPanel("guide", state.ctx);
    } else if (location.hash === "#gpt-assets" && state.ctx.assetsSel.active &&
               (pr.page === "conversation" || pr.page === "" || pr.page === "files")) {
      showPanel("assets", state.ctx);
    }
  }

  var scheduled = null;
  function schedule() {
    if (scheduled) return;
    scheduled = setTimeout(function () { scheduled = null; run(); }, 250);
  }

  document.addEventListener("click", function (event) {
    var link = event.target && event.target.closest && event.target.closest('a.tabnav-tab:not(.gpt-tab), a[data-telemetry-action*="navigation."]:not(.gpt-tab)');
    if (link && state.active) {
      var here = location.pathname.replace(/\/$/, "");
      var target = new URL(link.href, location.href).pathname.replace(/\/$/, "");
      if (here === target) {
        event.preventDefault();
        resetView();
      }
    }
  }, true);

  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("popstate", schedule);
  window.addEventListener("hashchange", function () { maybeAutoOpen(); });
  run();
})(typeof window !== "undefined" ? window : globalThis);
