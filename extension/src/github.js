/* GitHub adapter: everything that knows GitHub (its URLs, JSON, page
   markup and REST API) lives here. The interface is listed in ext.js; a
   GitLab adapter implements the same one. */
(function (root) {
  "use strict";
  var Core = root.GuidedPRCore;
  var Ext = root.GuidedPRExt;

  function parsePrUrl(location) {
    if (location.hostname && location.hostname !== "github.com") return null;
    var match = (location.pathname || "").match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/(files|changes|commits|checks))?/);
    if (!match) return null;
    return {
      platform: "github",
      host: "github.com",
      project: match[1] + "/" + match[2],
      owner: match[1],
      repo: match[2],
      number: match[3],
      page: match[4] === "changes" ? "files" : (match[4] || "conversation"),
      key: match[1] + "/" + match[2] + "/" + match[3],
      base: "/" + match[1] + "/" + match[2] + "/pull/" + match[3],
    };
  }

  var parsePost = Ext.postParser(Core.GITHUB_ANCHORS);

  /* Who counts: an owner, member or collaborator, or the PR's author. */
  function isTrustedPost(association, author, prAuthor) {
    return Core.isTrusted(association) || (!!prAuthor && !!author && author === prAuthor);
  }

  /* ---------- the PR's data, independent of the page layout ----------
     GitHub serves three PR layouts: the classic timeline (logged out),
     the React conversation page, and the React "Overview" preview. Their
     markup differs, so nothing is read from it: everything comes from the
     JSON GitHub's own pages load (page_data/header and issue_comments: all layouts, also logged out, private repositories with
     the user's session). */

  /* A post from GitHub's JSON: its fields, and its Guide and Assets read
     from its Markdown source. */
  function makePost(fields, markdown) { return Ext.makePost(fields, parsePost(markdown)); }

  /* Comments from page_data/issue_comments, oldest first. The PR author is
     trusted like on the timeline ("Author"), whatever their repo role. */
  function commentPosts(items, prAuthor) {
    return (items || []).filter(function (item) { return item && !item.isHidden; })
      .map(function (item) {
        return makePost({
          id: "issuecomment-" + item.id,
          author: item.authorLogin,
          association: item.authorAssociation,
          trusted: isTrustedPost(item.authorAssociation, item.authorLogin, prAuthor),
          updatedAt: item.createdAt,
        }, item.body);
      });
  }

  function fetchPageData(pr, name) {
    return fetch(pr.base + "/page_data/" + name, {
      credentials: "include",
      cache: "no-store",
      headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
    }).then(function (res) {
      if (!res.ok) throw new Error(name + ": HTTP " + res.status);
      return res.json();
    });
  }

  /* The PR: author and refs, from page_data/header. */
  function prData(header) {
    var pr = header && header.pullRequest;
    if (!pr) throw new Error("unexpected PR data");
    var author = pr.author || {};
    return {
      author: author.login || null,
      association: author.authorAssociation || null,
      refs: { baseBranch: pr.baseBranch || null, baseSha: pr.baseSha || null, headSha: pr.headSha || null },
    };
  }
  function fetchPr(pr) {
    return fetchPageData(pr, "header").then(prData);
  }

  function fetchComments(pr) {
    return fetchPageData(pr, "issue_comments").then(function (items) {
      if (!Array.isArray(items)) throw new Error("unexpected comments data");
      return items;
    });
  }

  /* All posts of a PR (info: prData; commentItems: the issue_comments
     JSON, each with its Markdown "body"): the conversation comments in
     timeline order. The description is no post. */
  function collectPosts(info, commentItems) {
    var time = function (p) { return Date.parse(p.updatedAt || "") || 0; };
    return commentPosts(commentItems, info.author).sort(function (a, b) { return time(a) - time(b); })
      .map(function (post, i) { post.order = i; return post; });
  }

  /* Same-origin URLs for the PR's diff, best first. github.com serves
     /compare/<base>...<head>.diff itself (three dots: from the merge base,
     like the PR), while /pull/N.diff redirects to another host that needs
     extra permissions. */
  function diffUrls(pr, refs) {
    var compare = "/" + pr.owner + "/" + pr.repo + "/compare/";
    var urls = [];
    if (refs && refs.headSha) {
      if (refs.baseBranch) urls.push(compare + encodeURI(refs.baseBranch) + "..." + refs.headSha + ".diff");
      if (refs.baseSha) urls.push(compare + refs.baseSha + "..." + refs.headSha + ".diff");
    }
    return urls;
  }

  /* The PR diff, parsed. First the same-origin compare diff (fetched with
     the page's session, so it works for private repos), then /pull/N.diff,
     which redirects to another host: through the background script. */
  function fetchDiff(pr, refs) {
    var attempts = diffUrls(pr, refs).map(function (url) {
      return { source: "compare", load: function () { return Ext.fetchSameOrigin(url); } };
    });
    attempts.push({ source: "pull-diff", load: function () { return Ext.fetchText(pr.base + ".diff"); } });
    return Ext.loadDiff(attempts);
  }

  /* Comment ids the live page shows (all layouts use issuecomment-N), to
     notice comments the loaded data lacks. */
  function liveCommentIds(doc) {
    return Array.prototype.map.call(doc.querySelectorAll('[id^="issuecomment-"]'), function (node) { return node.id; })
      .filter(function (id) { return /^issuecomment-\d+$/.test(id); });
  }

  /* The post id of a comment URL (…#issuecomment-N), as collectPosts
     names it. */
  function postIdOf(url) {
    var match = /#(issuecomment-\d+)$/.exec(String(url || ""));
    return match ? match[1] : null;
  }

  function findTabNav(doc) {
    // The PR's own navigation links are the only reliable anchor: the
    // comment editor also has a .tabnav-tabs (Write/Preview), and a
    // generic class match once sent our tabs there.
    var anchor = doc.querySelector(
      'a[data-telemetry-action*="navigation.files"], a[data-telemetry-action*="navigation.conversation"], ' +
      'a[data-dd-action-name="pr.navigation.files"], a[data-dd-action-name="pr.navigation.conversation"]'
    );
    if (anchor) {
      var list = anchor.closest("nav") || anchor.parentElement;
      var container = (list && list.querySelector("div")) || list;
      // Only accept a container that holds PR navigation, not editor tabs.
      if (container && container.querySelector('a[href*="/pull/"]')) return container;
      if (list && list.querySelector('a[href*="/pull/"]')) return list;
    }
    var reactNav = doc.querySelector('nav[aria-label="Pull request navigation"]');
    if (reactNav) return reactNav.querySelector("div") || reactNav;
    var classic = doc.querySelector('nav.tabnav-tabs[aria-label="Pull request tabs"]');
    if (classic) return classic;
    return null;
  }

  /* Where a Guide/Assets view goes: in place of the current tab's content,
     below the PR header and tabs. React pages: first child of the
     PageLayoutContent next to the header that holds the nav. Classic pages:
     directly after the nav's wrapper. CSS hides everything after the view. */
  function contentMount(nav) {
    if (!nav) return null;
    var header = nav.closest('header[class*="PageLayout-Header"]');
    if (header) {
      var content = header.nextElementSibling;
      while (content && !/PageLayout-PageLayoutContent/.test(content.className || "")) content = content.nextElementSibling;
      if (content) return { parent: content, before: content.firstChild };
    }
    var wrap = nav;
    while (wrap.parentElement && wrap.parentElement.children.length === 1 && wrap.parentElement !== nav.ownerDocument.body) {
      wrap = wrap.parentElement;
    }
    if (!wrap.parentElement) return null;
    return { parent: wrap.parentElement, before: wrap.nextSibling };
  }

  /* The PR's own tabs, excluding ours. */
  function nativeTabs(nav) {
    return Array.prototype.filter.call(nav.querySelectorAll("a[href]"), function (a) {
      return !a.classList.contains("gpr-tab");
    });
  }

  /* The class a native tab carries while selected (React hashes it, e.g.
     selected__NLIm71; classic uses "selected"). */
  function selectedClass(nav) {
    var current = nav.querySelector('a[aria-current="page"]:not(.gpr-tab)') || nav.querySelector("a.selected:not(.gpr-tab)");
    if (!current) return "selected";
    var cls = (current.className || "").split(/\s+/).filter(function (c) { return /^selected/.test(c); })[0];
    return cls || "selected";
  }

  /* Files changed, from the PR's own tab (its URL differs by layout). */
  function filesHref(nav, pr) {
    var link = nav && nav.querySelector('a[href$="/changes"]:not(.gpr-tab), a[href$="/files"]:not(.gpr-tab)');
    return link ? link.getAttribute("href") : pr.base + "/files";
  }

  /* A line in Files changed: #diff-<sha256 of the path> plus L/R and the
     line (file.anchor from Core.anchorFiles). */
  function fileLink(href, file, side, line) {
    if (!file.anchor) return href;
    return href + "#diff-" + file.anchor + (line ? (side === "LEFT" ? "L" : "R") + line : "");
  }

  function rawUrl(pr, sha, path) { return root.location.origin + "/" + pr.project + "/raw/" + sha + "/" + Ext.encodePath(path); }
  function blobUrl(pr, sha, path) { return root.location.origin + "/" + pr.project + "/blob/" + sha + "/" + Ext.encodePath(path); }

  /* Hosts whose assets load without asking (GitHub's own). */
  function isOwnHost(hostname) {
    return /(^|\.)(github\.com|githubusercontent\.com|githubassets\.com)$/.test(hostname);
  }

  /* ---------- review comments without the local helper ---------- */

  /* Public repos: GitHub's REST API, unauthenticated (60 requests an hour
     per address; one per Guide here). */
  function reviewComments(pr) {
    var url = "https://api.github.com/repos/" + pr.project + "/pulls/" + pr.number + "/comments?per_page=100";
    var all = [];
    function page(next, count) {
      return fetch(next, { credentials: "omit", headers: { Accept: "application/vnd.github.full+json" } }).then(function (res) {
        if (!res.ok) throw new Error("GitHub API: HTTP " + res.status);
        var link = res.headers.get("Link") || "";
        return res.json().then(function (items) {
          all = all.concat(items);
          var more = link.match(/<([^>]+)>;\s*rel="next"/);
          return more && count < 10 ? page(more[1], count + 1) : all;
        });
      });
    }
    return page(url, 1);
  }

  /* Who the page is signed in as (GitHub's user-login meta), or null. */
  function pageUser() {
    var meta = root.document && root.document.querySelector('meta[name="user-login"]');
    var login = meta && meta.getAttribute("content");
    return Promise.resolve(login || null);
  }
  function signInUrl() {
    return "https://github.com/login?return_to=" + encodeURIComponent(root.location.pathname + root.location.search);
  }

  /* One review comment (GitHub REST, from the API or the helper) in the
     Guide's shape. */
  function reviewComment(c) {
    return {
      id: c.id,
      inReplyTo: c.in_reply_to_id || null,
      path: c.path,
      line: c.line == null ? null : c.line,
      side: c.side || "RIGHT",
      author: (c.user && c.user.login) || "",
      association: c.author_association || null,
      body: c.body || "",
      bodyHtml: c.body_html || null,
      url: c.html_url || null,
      createdAt: c.created_at || null,
    };
  }

  /* A tab for the PR navigation, cloned from a native one so it matches
     every layout: classic (text nodes + .Counter), React (CounterLabel),
     Overview (UnderlineNav: data-component spans inside an <li>). */
  var COUNTER = '[data-component="CounterLabel"], [class*="CounterLabel"], .Counter';
  function cloneTab(doc, sample, label, iconName) {
    var tab = sample.cloneNode(true);
    // Only the look carries over: ids, aria-current, hotkeys, telemetry
    // and router attributes stay with GitHub's tab.
    Array.prototype.slice.call(tab.attributes).forEach(function (attr) {
      if (attr.name !== "class") tab.removeAttribute(attr.name);
    });
    tab.setAttribute("class", (tab.getAttribute("class") || "").split(/\s+/)
      .filter(function (c) { return c && !/^selected/.test(c); }).concat("gpr-tab").join(" "));
    var svg = tab.querySelector("svg.octicon");
    if (svg && root.GuidedPRIcons) svg.parentNode.replaceChild(root.GuidedPRIcons.icon(doc, iconName, svg), svg);
    var textEl = tab.querySelector('[data-component="text"]');
    if (textEl) {
      textEl.textContent = label;
      if (textEl.hasAttribute("data-content")) textEl.setAttribute("data-content", label);
    } else {
      var replaced = false;
      Array.prototype.slice.call(tab.childNodes).forEach(function (node) {
        if (node.nodeType !== 3 || !node.textContent.trim()) return;
        if (replaced) { node.parentNode.removeChild(node); return; }
        node.textContent = node.textContent.replace(/\S(?:[\s\S]*\S)?/, label);
        replaced = true;
      });
      if (!replaced) tab.insertBefore(doc.createTextNode(" " + label + " "), tab.querySelector(COUNTER));
    }
    var counter = tab.querySelector(COUNTER);
    if (!counter) {
      // No native counter rendered yet: a plain one until there is.
      counter = doc.createElement("span");
      counter.className = "Counter";
      counter.setAttribute("data-gpr-plain", "");
      tab.appendChild(counter);
    }
    counter.classList.add("gpr-counter");
    Array.prototype.forEach.call(tab.querySelectorAll("[id]"), function (node) { node.removeAttribute("id"); });
    return tab;
  }

  function setTabLabel(tab, label) {
    var textEl = tab.querySelector('[data-component="text"]');
    if (textEl) {
      if (textEl.textContent !== label) textEl.textContent = label;
      if (textEl.hasAttribute("data-content")) textEl.setAttribute("data-content", label);
      return;
    }
    var node = Array.prototype.filter.call(tab.childNodes, function (n) { return n.nodeType === 3 && n.textContent.trim(); })[0];
    if (node) node.textContent = node.textContent.replace(/\S(?:[\s\S]*\S)?/, label);
  }

  /* The tab's counter; none (hidden) when count is null. */
  /* A plain counter (made before GitHub rendered its own) takes the
     markup of a native one once there is one: spacing, screen-reader text. */
  function upgradeCounter(tab) {
    var plain = tab.querySelector(".gpr-counter[data-gpr-plain]");
    var nav = plain && findTabNav(tab.ownerDocument);
    var sample = nav && nativeTabs(nav).filter(function (a) { return a.querySelector(COUNTER); })[0];
    if (!sample) return;
    var native = sample.querySelector(COUNTER);
    var wrapper = native.closest('[data-component="counter"]');
    var copy = (wrapper && sample.contains(wrapper) ? wrapper : native).cloneNode(true);
    Array.prototype.forEach.call(copy.querySelectorAll("[id]"), function (node) { node.removeAttribute("id"); });
    copy.removeAttribute("id");
    var counter = copy.matches(COUNTER) ? copy : copy.querySelector(COUNTER);
    counter.classList.add("gpr-counter");
    plain.replaceWith(copy);
  }

  function setTabCount(tab, count) {
    upgradeCounter(tab);
    var value = count == null ? "" : String(count);
    var counter = tab.querySelector(".gpr-counter");
    if (counter) counter.hidden = count == null;
    if (counter && counter.textContent !== value) {
      counter.textContent = value;
      if (counter.hasAttribute("title")) counter.setAttribute("title", value);
    }
    var hidden = tab.querySelector('[class*="VisuallyHidden"]');
    var spoken = count == null ? "" : "\u00a0(" + value + ")";
    if (hidden && hidden.textContent !== spoken) hidden.textContent = spoken;
  }

  /* The native tab to clone: one with a counter, so ours gets one too. */
  function sampleTab(nav) {
    var tabs = nativeTabs(nav);
    return tabs.filter(function (a) { return a.querySelector(COUNTER); })[0] || tabs[0] || null;
  }

  /* Our tab, cloned from a native one, after the last native (or our
     last) tab: an <li> of its own where the nav uses a list. */
  function addTab(nav, id, label, icon) {
    var sample = sampleTab(nav);
    if (!sample) return null;
    var doc = nav.ownerDocument;
    var tab = cloneTab(doc, sample, label, icon);
    var item = tab;
    var itemOf = function (a) { return a.parentElement && a.parentElement.tagName === "LI" ? a.parentElement : a; };
    if (sample.parentElement && sample.parentElement.tagName === "LI") {
      item = sample.parentElement.cloneNode(false);
      item.removeAttribute("id");
      item.classList.add("gpr-tab-item");
      item.appendChild(tab);
    }
    var ours = nav.querySelectorAll(".gpr-tab");
    var natives = nativeTabs(nav);
    var after = ours.length ? itemOf(ours[ours.length - 1]) : natives.length ? itemOf(natives[natives.length - 1]) : null;
    if (after && after.parentElement) after.insertAdjacentElement("afterend", item);
    else nav.appendChild(item);
    return tab;
  }

  /* The native tab of a path (the longest tab path it starts with). */
  function tabForPath(nav, pathname) {
    var path = String(pathname).replace(/\/$/, "");
    var best = null;
    var bestLength = -1;
    nativeTabs(nav).forEach(function (a) {
      var p = new URL(a.getAttribute("href"), root.location.href).pathname.replace(/\/$/, "");
      if ((path === p || path.indexOf(p + "/") === 0) && p.length > bestLength) { best = a; bestLength = p.length; }
    });
    return best;
  }

  /* Selection: our tab looks selected, the native one it took the
     selection from does not; unselect gives it to handTo (the native tab
     being opened), else to the tab of the page now showing (GitHub may
     have selected it already, on Back/Forward), else back. */
  var deselected = null; // { tab, cls }
  function select(nav, tab) {
    var cls = deselected ? deselected.cls : selectedClass(nav);
    var current = nav.querySelector('a[aria-current="page"]:not(.gpr-tab)') || nav.querySelector("a." + cls + ":not(.gpr-tab)");
    if (current) {
      deselected = { tab: current, cls: cls };
      current.classList.remove(cls);
      current.removeAttribute("aria-current");
    }
    nav.querySelectorAll(".gpr-tab").forEach(function (other) {
      other.classList.toggle(cls, other === tab);
      if (other === tab) other.setAttribute("aria-current", "page");
      else other.removeAttribute("aria-current");
    });
  }
  function unselect(doc, handTo) {
    var cls = deselected ? deselected.cls : "selected";
    doc.querySelectorAll(".gpr-tab").forEach(function (tab) {
      tab.classList.remove(cls);
      tab.removeAttribute("aria-current");
    });
    var nav = findTabNav(doc);
    var back = handTo || (nav && tabForPath(nav, root.location.pathname)) || (deselected && deselected.tab);
    if (deselected && back && back.isConnected) {
      if (nav) nativeTabs(nav).forEach(function (other) {
        if (other === back) return;
        other.classList.remove(cls);
        other.removeAttribute("aria-current");
      });
      back.classList.add(cls);
      back.setAttribute("aria-current", "page");
    }
    deselected = null;
  }

  root.GuidedPRGitHub = {
    id: "github",
    name: "GitHub",
    cli: "gh",
    terms: { pr: "pull request", files: "Files changed", site: "GitHub", ref: "#" },
    anchors: Core.GITHUB_ANCHORS,
    parsePrUrl: parsePrUrl,
    fetchPr: fetchPr,
    fetchComments: fetchComments,
    collectPosts: collectPosts,
    fetchDiff: fetchDiff,
    reviewComments: reviewComments,
    pageUser: pageUser,
    signInUrl: signInUrl,
    reviewComment: reviewComment,
    findTabNav: findTabNav,
    contentMount: contentMount,
    liveCommentIds: liveCommentIds,
    postIdOf: postIdOf,
    addTab: addTab,
    setTabCount: setTabCount,
    setTabLabel: setTabLabel,
    select: select,
    unselect: unselect,
    filesHref: filesHref,
    fileLink: fileLink,
    rawUrl: rawUrl,
    blobUrl: blobUrl,
    isOwnHost: isOwnHost,
    // For tests: the parts behind the interface.
    prData: prData,
    diffUrls: diffUrls,
    nativeTabs: nativeTabs,
    selectedClass: selectedClass,
  };
  Ext.registerPlatform(root.GuidedPRGitHub);
  if (typeof module !== "undefined" && module.exports) module.exports = root.GuidedPRGitHub;
})(typeof window !== "undefined" ? window : globalThis);
