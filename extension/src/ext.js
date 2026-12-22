/* What every module shares, whatever the platform: the browser's extension
   API, the local helper, DOM helpers, fetching, and the platform registry.

   Platforms (github.js, gitlab.js) register an adapter with
   GuidedPRExt.registerPlatform; main.js uses the first whose parsePrUrl matches
   the page. An adapter has (see github.js for the reference):
     id, name, cli                       "github", "GitHub", "gh"
     anchors                             how its diff links name lines (Core.parsePost's scheme)
     parsePrUrl(location)                -> pr { platform, host, project, number, page, key, base } | null
     fetchPr(pr)                         -> { author, association, refs { baseBranch, baseSha, headSha } }
     fetchComments(pr), collectPosts(info, comments)
     fetchDiff(pr, refs)                 -> Core.parseUnifiedDiff files (anchored), files.source
     reviewComments(pr), reviewComment(raw)   threads without the helper; one comment in the Guide's shape
     findTabNav(doc), contentMount(nav), liveCommentIds(doc), postIdOf(commentUrl)
     addTab(nav, id, label, icon), setTabCount(tab, n), select(nav, tab), unselect(doc, handTo)
     filesHref(nav, pr), fileLink(filesHref, file, side, line), rawUrl(pr, sha, path), blobUrl(pr, sha, path)
     isOwnHost(hostname)                 assets there load without asking
     terms                               { pr, files, site, ref }: "pull request", "Files changed", "GitHub", "#" */
(function (root) {
  "use strict";

  function api() {
    if (typeof browser !== "undefined" && browser.runtime) return browser;
    if (typeof chrome !== "undefined" && chrome.runtime) return chrome;
    return null;
  }

  /* ---------- platforms ---------- */

  var platforms = [];
  function registerPlatform(adapter) {
    platforms = platforms.filter(function (p) { return p.id !== adapter.id; }).concat([adapter]);
  }
  /* { platform, pr } for the page at location, or null. */
  function platformFor(location) {
    for (var i = 0; i < platforms.length; i++) {
      var pr = platforms[i].parsePrUrl(location);
      if (pr) return { platform: platforms[i], pr: pr };
    }
    return null;
  }
  /* Words for the page's platform (the PR, its diff tab), GitHub's when
     there is none: "merge request" and "Changes" on GitLab. */
  var DEFAULT_TERMS = { pr: "pull request", files: "Files changed", site: "GitHub", ref: "#" };
  function term(key) {
    var found = root.location ? platformFor(root.location) : null;
    var terms = (found && found.platform.terms) || DEFAULT_TERMS;
    return terms[key] || DEFAULT_TERMS[key];
  }

  function platformOf(pr) {
    return platforms.filter(function (p) { return p.id === (pr && pr.platform); })[0] || platforms[0] || null;
  }

  /* ---------- DOM ---------- */

  function el(doc, tag, cls, textValue) {
    var node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (textValue != null) node.textContent = textValue;
    return node;
  }

  function button(doc, cls, textValue, onClick) {
    var node = el(doc, "button", cls, textValue);
    node.type = "button";
    if (onClick) node.addEventListener("click", onClick);
    return node;
  }

  /* A dropdown: button opens menu (its items: role menuitem…, those
     without aria-disabled reachable with the arrow keys); a click
     outside or Escape closes it. Returns the wrapper; wrap.close() closes
     the menu, wrap.gprDispose too (for the view that holds it). */
  function dropdown(doc, cls, button, menu) {
    var wrap = el(doc, "div", "gpr-menu-wrap" + (cls ? " " + cls : ""));
    button.setAttribute("aria-haspopup", "true");
    button.setAttribute("aria-expanded", "false");
    menu.setAttribute("role", "menu");
    menu.hidden = true;
    function items() {
      return Array.prototype.slice.call(menu.querySelectorAll('[role^="menuitem"]:not([aria-disabled="true"])'));
    }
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
      var list = items();
      var at = list.indexOf(doc.activeElement);
      var next = list[Math.max(0, Math.min(list.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))];
      if (next) next.focus();
      event.preventDefault();
    }
    button.addEventListener("click", function () {
      if (!menu.hidden) { close(); return; }
      menu.hidden = false;
      button.setAttribute("aria-expanded", "true");
      doc.addEventListener("mousedown", outside, true);
      doc.addEventListener("keydown", onKey, true);
      var list = items();
      var checked = list.filter(function (item) { return item.getAttribute("aria-checked") === "true"; })[0];
      if (checked || list[0]) (checked || list[0]).focus();
    });
    wrap.appendChild(button);
    wrap.appendChild(menu);
    wrap.close = close;
    wrap.gprDispose = close;
    return wrap;
  }

  /* A link that opens in a new tab. */
  function externalLink(doc, cls, textValue, href) {
    var node = el(doc, "a", cls, textValue);
    node.href = href;
    node.target = "_blank";
    node.rel = "noopener noreferrer";
    return node;
  }

  /* A platform's highlighted diff line (token spans, word-diff marks) as
     a fragment of doc: only spans and their class names, and text; any
     other element gives just its text. The leading +/-/space sign and the
     line break GitLab adds are dropped; a span.line wrapper is unwrapped. */
  /* text: the diff line's text; a leading +, - or space is the line's
     sign only when the HTML's text is one longer than it. */
  function highlightedLine(doc, html, text) {
    var body = new DOMParser().parseFromString(String(html || ""), "text/html").body;
    var line = body.querySelector("span.line");
    var source = line ? line.childNodes : body.childNodes;
    var out = doc.createDocumentFragment();
    function copy(node, into) {
      if (node.nodeType === 3) { into.appendChild(doc.createTextNode(node.nodeValue)); return; }
      if (node.nodeType !== 1) return;
      var target = into;
      if (node.tagName === "SPAN") {
        target = doc.createElement("span");
        var classes = String(node.getAttribute("class") || "").split(/\s+/).filter(function (c) { return /^[A-Za-z0-9_-]+$/.test(c); });
        if (classes.length) target.className = classes.join(" ");
        into.appendChild(target);
      }
      Array.prototype.forEach.call(node.childNodes, function (child) { copy(child, target); });
    }
    Array.prototype.forEach.call(source, function (node) { copy(node, out); });
    if (out.lastChild && out.lastChild.nodeType === 3) out.lastChild.nodeValue = out.lastChild.nodeValue.replace(/\r?\n$/, "");
    var signed = text == null || out.textContent.length === String(text).length + 1;
    if (!line && signed && out.firstChild && out.firstChild.nodeType === 3) out.firstChild.nodeValue = out.firstChild.nodeValue.replace(/^[+\- ]/, "");
    return out;
  }

  /* Rendered HTML from a platform's JSON as an element of doc, in a
     <div>, minus anything active. DOMParser never runs scripts or loads
     resources. */
  function sanitizeHtml(doc, html) {
    var box = new DOMParser().parseFromString("<div>" + (html || "") + "</div>", "text/html").body.firstChild;
    box.querySelectorAll("script, style, iframe, object, embed, form, input, button, textarea, select, link, meta, base")
      .forEach(function (node) { node.remove(); });
    box.querySelectorAll("*").forEach(function (node) {
      Array.prototype.slice.call(node.attributes).forEach(function (attr) {
        // URL parsing ignores tabs, newlines and leading control
        // characters ("java\tscript:"), so the check does too.
        var url = attr.value.replace(/[\u0000- \u007f]+/g, "");
        if (/^on/i.test(attr.name) || (/^(href|src|action|formaction|xlink:href)$/i.test(attr.name) && /^(javascript|data|vbscript):/i.test(url))) {
          node.removeAttribute(attr.name);
        }
      });
    });
    return doc.importNode(box, true);
  }

  /* ---------- fetching ---------- */

  /* The manifest's host permissions as one test: the background script
     fetches these for us (no CORS limits there). */
  var hostTest = null;
  function backgroundHost(url) {
    if (!hostTest) {
      var extension = api();
      var manifest = extension && extension.runtime.getManifest ? extension.runtime.getManifest() : {};
      var patterns = (manifest.host_permissions || []).map(function (p) {
        return "^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
      });
      hostTest = patterns.length ? new RegExp(patterns.join("|")) : /$^/;
    }
    return hostTest.test(url);
  }

  /* Text from url: through the background script for the extension's own
     hosts, else directly (with cookies only on this page's origin). */
  function fetchText(url) {
    var absolute = new URL(url, root.location.origin).href;
    var extension = api();
    if (extension && extension.runtime.sendMessage && backgroundHost(absolute)) {
      return Promise.resolve(extension.runtime.sendMessage({ type: "gpr-fetch-text", url: absolute }))
        .then(function (res) {
          if (!res) throw new Error("no response from background");
          if (!res.ok) throw new Error("HTTP " + res.status + (res.error ? " " + res.error : ""));
          return res.text;
        });
    }
    var sameOrigin = new URL(absolute).origin === root.location.origin;
    return fetch(absolute, { credentials: sameOrigin ? "include" : "omit" }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.text();
    });
  }

  /* URL of the extension's own viewer page for an asset, or null outside
     the extension (tests). */
  /* The extension's viewer page for an asset (viewer/frame.js); options:
     { dark, loop }. */
  function viewerUrl(src, kind, options) {
    var extension = api();
    if (!extension || !extension.runtime.getURL) return null;
    var params = { src: new URL(src, root.location.href).href, kind: kind };
    if (options && options.dark) params.theme = "dark";
    if (options && options.loop) params.loop = "1";
    return extension.runtime.getURL("viewer/frame.html") + "#" + new URLSearchParams(params).toString();
  }

  /* Whether the page has a dark background (either platform's dark theme). */
  /* The element that scrolls `el`: the nearest ancestor that scrolls
     vertically and has more to show (GitLab scrolls a panel, not the
     window), else the document's. */
  function scrollParent(el) {
    var doc = el && el.ownerDocument;
    if (!doc) return null;
    var win = doc.defaultView;
    for (var node = el.parentElement; node && node !== doc.body && node !== doc.documentElement; node = node.parentElement) {
      var overflow = win.getComputedStyle(node).overflowY;
      if ((overflow === "auto" || overflow === "scroll" || overflow === "overlay") && node.scrollHeight > node.clientHeight) return node;
    }
    return doc.scrollingElement || doc.documentElement;
  }

  /* At once, also where the page asks for smooth scrolling (GitHub): a
     smooth scroll is cut short when the view below it changes. */
  function scrollBoxTo(box, top) {
    if (typeof box.scrollTo === "function") box.scrollTo({ top: top, behavior: "instant" });
    else box.scrollTop = top;
  }

  /* Where a scroll container's visible area starts on screen. */
  function scrollTopEdge(box) {
    var doc = box.ownerDocument;
    if (box === doc.scrollingElement || box === doc.documentElement || box === doc.body) return 0;
    return Math.max(0, box.getBoundingClientRect().top);
  }

  function pageIsDark(doc) {
    var node = doc.body;
    while (node && node.nodeType === 1) {
      var m = /rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/.exec(doc.defaultView.getComputedStyle(node).backgroundColor || "");
      if (m && (m[4] === undefined || Number(m[4]) > 0.5)) return 0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3] < 128;
      node = node.parentElement;
    }
    var html = doc.documentElement;
    return html.getAttribute("data-color-mode") === "dark" || html.classList.contains("gl-dark");
  }

  /* From the content script itself, with the page's own session (also in
     a container or private window, which the background script lacks). */
  function fetchSameOrigin(url) {
    return fetch(new URL(url, root.location.origin).href, { credentials: "include" }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.text();
    });
  }

  /* The first of attempts ([{ source, load() -> text }]) that gives a
     diff, parsed and anchored (algorithm: how the platform hashes paths
     in its links); files.source names it. An empty diff (a merged PR's
     head already in its base branch) does not count. */
  function loadDiff(attempts, algorithm) {
    var Core = root.GuidedPRCore;
    var errors = [];
    function next(i) {
      if (i >= attempts.length) return Promise.reject(new Error(errors.join("; ")));
      var skip = function (why) { errors.push(attempts[i].source + ": " + why); return next(i + 1); };
      return attempts[i].load().then(function (textValue) {
        if (!/^diff --git /.test(textValue || "")) return skip(textValue && textValue.trim() ? "not a diff" : "empty diff");
        var files;
        try { files = Core.parseUnifiedDiff(textValue); } catch (e) { return skip(e.message); }
        files.source = attempts[i].source;
        return Core.anchorFiles(files, null, algorithm);
      }, function (error) { return skip(error.message); });
    }
    return next(0);
  }

  function encodePath(path) { return path.split("/").map(encodeURIComponent).join("/"); }

  /* ---------- posts ---------- */

  /* A parser for one platform's posts (Core.parsePost with its anchor
     scheme), cached by Markdown: comments are read again whenever the
     page changes. The least recently used entries go first. */
  function postParser(anchors) {
    var cache = new Map();
    return function (markdown) {
      markdown = String(markdown || "");
      var parsed = cache.get(markdown);
      if (parsed) cache.delete(markdown);
      else parsed = root.GuidedPRCore.parsePost(markdown, anchors);
      cache.set(markdown, parsed);
      if (cache.size > 500) cache.delete(cache.keys().next().value);
      return parsed;
    };
  }

  /* A post: who wrote it and whether they count, plus its parsed Guide
     and Assets (one field per post type). */
  function makePost(fields, parsed) {
    return Object.assign({
      id: fields.id,
      author: fields.author || "",
      association: fields.association || null,
      trusted: !!fields.trusted,
      updatedAt: fields.updatedAt || null,
    }, parsed);
  }

  /* ---------- the local helper (through the background script) ---------- */

  function connectHelper() {
    var extension = api();
    if (!extension || !extension.runtime.connect) return null;
    try { return extension.runtime.connect({ name: "gpr-agent" }); } catch (e) { return null; }
  }

  /* A port to the background script that outlives it: Chrome stops an
     idle extension service worker after about 30 s and drops its ports.
     post() and connect() reconnect, and a new connection first posts
     hello()'s messages (what the background must know again, e.g. attach). */
  function helperChannel(onMessage, hello) {
    var port = null;
    var closed = false;
    function live() {
      if (closed) return null;
      if (port) return port;
      var p = connectHelper();
      if (!p) return null;
      port = p;
      p.onMessage.addListener(onMessage);
      if (p.onDisconnect) p.onDisconnect.addListener(function () { if (port === p) port = null; });
      (hello ? hello() : []).forEach(function (m) { try { p.postMessage(m); } catch (e) {} });
      return p;
    }
    function post(message) {
      for (var i = 0; i < 2; i++) {
        var p = live();
        if (!p) return false;
        try { p.postMessage(message); return true; } catch (e) { if (port === p) port = null; }
      }
      return false;
    }
    return {
      post: post,
      connect: function () { return !!live(); },
      close: function () {
        closed = true;
        if (port) try { port.disconnect(); } catch (e) {}
        port = null;
      },
    };
  }

  var nextId = 1;
  /* One request to the local helper; rejects with .unavailable when there
     is none. */
  function askHelper(message) {
    return new Promise(function (resolve, reject) {
      var port = connectHelper();
      if (!port) { reject(Object.assign(new Error("The extension cannot reach its background script."), { unavailable: true })); return; }
      var id = "c" + nextId++;
      var done = false;
      port.onMessage.addListener(function (reply) {
        if (!reply || reply.requestId !== id || done) return;
        done = true;
        try { port.disconnect(); } catch (e) {}
        if (reply.type === "unavailable") reject(Object.assign(new Error(reply.message), { unavailable: true }));
        else if (reply.type === "error") reject(new Error(reply.message || "The local helper failed."));
        else resolve(reply);
      });
      port.onDisconnect.addListener(function () {
        if (!done) { done = true; reject(new Error("The local helper stopped unexpectedly.")); }
      });
      port.postMessage(Object.assign({ requestId: id }, message));
    });
  }

  /* What the helper needs to find a PR: its platform, host, project and
     number. */
  function helperTarget(pr) {
    return { platform: pr.platform, host: pr.host, repo: pr.project, number: pr.number };
  }

  /* A link-styled button to the settings page, whose lamps show what the
     helper, the CLIs or the logins are missing. */
  function settingsLink(doc, label) {
    return button(doc, "gpr-settings-link", label, function (event) {
      event.preventDefault();
      var extension = api();
      if (extension && extension.runtime.sendMessage) Promise.resolve(extension.runtime.sendMessage({ type: "gpr-open-settings" })).catch(function () {});
    });
  }

  root.GuidedPRExt = {
    api: api,
    settingsLink: settingsLink,
    registerPlatform: registerPlatform,
    platformFor: platformFor,
    platformOf: platformOf,
    term: term,
    el: el,
    button: button,
    dropdown: dropdown,
    externalLink: externalLink,
    sanitizeHtml: sanitizeHtml,
    highlightedLine: highlightedLine,
    fetchText: fetchText,
    fetchSameOrigin: fetchSameOrigin,
    loadDiff: loadDiff,
    encodePath: encodePath,
    postParser: postParser,
    makePost: makePost,
    viewerUrl: viewerUrl,
    pageIsDark: pageIsDark,
    scrollParent: scrollParent,
    scrollTopEdge: scrollTopEdge,
    scrollBoxTo: scrollBoxTo,
    connectHelper: connectHelper,
    helperChannel: helperChannel,
    askHelper: askHelper,
    helperTarget: helperTarget,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GuidedPRExt;
})(typeof window !== "undefined" ? window : globalThis);
