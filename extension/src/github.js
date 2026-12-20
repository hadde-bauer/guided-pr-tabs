/* GitHub adapter: everything that knows GitHub's DOM lives here.
   A GitLab adapter later implements the same surface. */
(function (root) {
  "use strict";
  var Core = root.GPTCore;

  function parsePrUrl(location) {
    var match = (location.pathname || "").match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/(files|changes|commits|checks))?/);
    if (!match) return null;
    return {
      owner: match[1],
      repo: match[2],
      number: match[3],
      page: match[4] === "changes" ? "files" : (match[4] || "conversation"),
      key: match[1] + "/" + match[2] + "/" + match[3],
      base: "/" + match[1] + "/" + match[2] + "/pull/" + match[3],
    };
  }

  /* Parsing is cached by the post's Markdown: comments are reloaded
     whenever the conversation changes. */
  var parseCache = new Map();
  function parseCached(markdown) {
    if (parseCache.has(markdown)) return parseCache.get(markdown);
    var parsed = Core.parsePost(markdown);
    if (parseCache.size > 200) parseCache.clear();
    parseCache.set(markdown, parsed);
    return parsed;
  }

  /* Who counts: an owner, member or collaborator, or the PR's author. */
  function isTrustedPost(association, author, prAuthor) {
    return Core.isTrusted(association) || (!!prAuthor && !!author && author === prAuthor);
  }

  /* ---------- the PR's data, independent of the page layout ----------
     GitHub serves three PR layouts: the classic timeline (logged out),
     the React conversation page, and the React "Overview" preview. Their
     markup differs, so nothing is read from it: everything comes from the
     JSON GitHub's own pages load (page_data/header, description and
     issue_comments: all layouts, also logged out, private repositories with
     the user's session). */

  /* GitHub's rendered HTML (from its JSON) as an element of doc, in a
     <div>. DOMParser never runs scripts or loads resources; with
     sanitize, anything active is dropped too, for HTML we display. */
  function htmlBody(doc, html, sanitize) {
    var root = new DOMParser().parseFromString("<div>" + (html || "") + "</div>", "text/html").body.firstChild;
    if (sanitize) {
      root.querySelectorAll("script, style, iframe, object, embed, form, input, button, textarea, select, link, meta, base")
        .forEach(function (node) { node.remove(); });
      root.querySelectorAll("*").forEach(function (node) {
        Array.prototype.slice.call(node.attributes).forEach(function (attr) {
          // URL parsing ignores tabs, newlines and leading control
          // characters ("java\tscript:"), so the check does too.
          var url = attr.value.replace(/[\u0000-\u0020\u007f]+/g, "");
          if (/^on/i.test(attr.name) || (/^(href|src|action|formaction|xlink:href)$/i.test(attr.name) && /^(javascript|data|vbscript):/i.test(url))) {
            node.removeAttribute(attr.name);
          }
        });
      });
    }
    return doc.importNode(root, true);
  }

  /* A post from GitHub's JSON: its fields, and its Guide and Assets read
     from its Markdown source. */
  function makePost(fields, markdown) {
    var parsed = parseCached(String(markdown || ""));
    return {
      id: fields.id,
      author: fields.author || "",
      association: fields.association || null,
      trusted: !!fields.trusted,
      updatedAt: fields.updatedAt || null,
      isDescription: !!fields.isDescription,
      guide: parsed.guide,
      assets: parsed.assets,
    };
  }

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

  /* The PR: author, refs and description, from page_data/header and
     page_data/description. */
  function prData(header, description) {
    var pr = header && header.pullRequest;
    if (!pr || !description || typeof description.body !== "string") throw new Error("unexpected PR data");
    var author = pr.author || {};
    var edit = description.editInformation;
    return {
      author: author.login || null,
      association: author.authorAssociation || null,
      refs: { baseBranch: pr.baseBranch || null, baseSha: pr.baseSha || null, headSha: pr.headSha || null },
      description: description.body,
      descriptionUpdatedAt: (edit && edit.lastEditedAt) || null,
    };
  }
  function fetchPr(pr) {
    return Promise.all([fetchPageData(pr, "header"), fetchPageData(pr, "description")])
      .then(function (results) { return prData(results[0], results[1]); });
  }

  function fetchIssueComments(pr) {
    return fetchPageData(pr, "issue_comments").then(function (items) {
      if (!Array.isArray(items)) throw new Error("unexpected comments data");
      return items;
    });
  }

  /* All posts of a PR (info: prData; commentItems: the issue_comments
     JSON, each with its Markdown "body"). The description comes first and is trusted (it is the PR
     author's); comments keep timeline order. */
  function collectPosts(info, commentItems) {
    var description = makePost({ id: "pr-description", isDescription: true, author: info.author,
      association: info.association, trusted: true, updatedAt: info.descriptionUpdatedAt }, info.description);
    var time = function (p) { return Date.parse(p.updatedAt || "") || 0; };
    var comments = commentPosts(commentItems, info.author).sort(function (a, b) { return time(a) - time(b); });
    return [description].concat(comments).map(function (post, i) { post.order = i; return post; });
  }

  /* Where a post lives on the live conversation page, for placeholders:
     comments by their timeline id (all layouts use issuecomment-N), the
     description by its card (Overview) or its timeline item. */
  function liveContainer(doc, post) {
    if (!post.isDescription) return post.id ? doc.getElementById(post.id) : null;
    var headings = doc.querySelectorAll("section h2");
    for (var i = 0; i < headings.length; i++) {
      if ((headings[i].textContent || "").trim() !== "Description") continue;
      var section = headings[i].closest("section");
      if (section && section.querySelector(".markdown-body")) return section;
    }
    return doc.querySelector('[id^="pullrequest-"]');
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
      return !a.classList.contains("gpt-tab");
    });
  }

  /* The class a native tab carries while selected (React hashes it, e.g.
     selected__NLIm71; classic uses "selected"). */
  function selectedClass(nav) {
    var current = nav.querySelector('a[aria-current="page"]:not(.gpt-tab)') || nav.querySelector("a.selected:not(.gpt-tab)");
    if (!current) return "selected";
    var cls = (current.className || "").split(/\s+/).filter(function (c) { return /^selected/.test(c); })[0];
    return cls || "selected";
  }

  /* GitHub's anchor for a file in Files changed: "diff-" + sha256(path). */
  async function fileAnchor(path) {
    if (!root.crypto || !root.crypto.subtle) return null;
    var bytes = new TextEncoder().encode(path);
    var digest = await root.crypto.subtle.digest("SHA-256", bytes);
    return "diff-" + Array.prototype.map.call(new Uint8Array(digest), function (b) {
      return ("0" + b.toString(16)).slice(-2);
    }).join("");
  }

  function extensionApi() {
    if (typeof browser !== "undefined" && browser.runtime) return browser;
    if (typeof chrome !== "undefined" && chrome.runtime) return chrome;
    return null;
  }

  var BACKGROUND_HOSTS = /^https:\/\/(github\.com|(patch-diff|raw|objects|private-user-images|user-images)\.githubusercontent\.com)\//;

  /* Fetch text from GitHub hosts through the background script (no CORS
     limits there); anything else is fetched directly, without cookies. */
  function fetchText(url) {
    var absolute = new URL(url, root.location.origin).href;
    var api = extensionApi();
    if (api && api.runtime.sendMessage && BACKGROUND_HOSTS.test(absolute)) {
      return Promise.resolve(api.runtime.sendMessage({ type: "gpt-fetch-text", url: absolute }))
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
  function viewerUrl(src, kind) {
    var api = extensionApi();
    if (!api || !api.runtime.getURL) return null;
    return api.runtime.getURL("viewer/frame.html") + "#" +
      new URLSearchParams({ src: new URL(src, root.location.href).href, kind: kind }).toString();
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
      .filter(function (c) { return c && !/^selected/.test(c); }).concat("gpt-tab").join(" "));
    var svg = tab.querySelector("svg.octicon");
    if (svg && root.GPTIcons) svg.parentNode.replaceChild(root.GPTIcons.icon(doc, iconName, svg), svg);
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
      counter = doc.createElement("span");
      counter.className = "Counter";
      tab.appendChild(counter);
    }
    counter.classList.add("gpt-counter");
    Array.prototype.forEach.call(tab.querySelectorAll("[id]"), function (node) { node.removeAttribute("id"); });
    return tab;
  }

  /* The tab's counter; none (hidden) when count is null. */
  function setTabCount(tab, count) {
    var value = count == null ? "" : String(count);
    var counter = tab.querySelector(".gpt-counter");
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

  root.GPTGitHub = {
    fetchText: fetchText,
    diffUrls: diffUrls,
    viewerUrl: viewerUrl,
    parsePrUrl: parsePrUrl,
    htmlBody: htmlBody,
    extensionApi: extensionApi,
    collectPosts: collectPosts,
    fetchIssueComments: fetchIssueComments,
    fetchPr: fetchPr,
    prData: prData,
    liveContainer: liveContainer,
    cloneTab: cloneTab,
    setTabCount: setTabCount,
    sampleTab: sampleTab,
    findTabNav: findTabNav,
    contentMount: contentMount,
    nativeTabs: nativeTabs,
    selectedClass: selectedClass,
    fileAnchor: fileAnchor,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GPTGitHub;
})(typeof window !== "undefined" ? window : globalThis);
