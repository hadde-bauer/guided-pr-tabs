/* GitLab adapter: everything that knows GitLab (its URLs, REST API and
   merge request page markup) lives here. Same interface as github.js (see
   ext.js). Works on gitlab.com and on the self-managed instances added on
   the settings page (the local test instance on 127.0.0.1:8929).

   Data comes from the page's own origin with the browser session, so
   private projects work for a signed-in user and public ones signed out:
   the MR and its diff from the REST API and the .diff URL, comments and
   review threads from discussions.json (what GitLab's MR page loads).
   Nothing is read from the rendered page except where the tabs and
   placeholders go. */
(function (root) {
  "use strict";
  var Core = root.GuidedPRCore;
  var Ext = root.GuidedPRExt;

  /* Developer (30) and above can push: they count like GitHub's owners,
     members and collaborators. The MR author counts too, whatever their
     role. */
  var TRUSTED_ACCESS = 30;
  var ACCESS_LEVELS = { GUEST: 10, PLANNER: 15, REPORTER: 20, DEVELOPER: 30, MAINTAINER: 40, OWNER: 50 };

  /* /<group/sub/project>/-/merge_requests/<iid>[/diffs|/commits|/pipelines|/reports],
     on any host the content script runs on but github.com: GitLab is
     self-hosted under many names (the settings page adds them). */
  function parsePrUrl(location) {
    var hostname = location.hostname || String(location.host || "").replace(/:\d+$/, "");
    if (/(^|\.)github\.com$/.test(hostname)) return null;
    var match = (location.pathname || "").match(/^\/((?:[^/]+\/)+?[^/]+)\/-\/merge_requests\/(\d+)(?:\/(diffs|commits|pipelines|reports))?\/?$/);
    if (!match) return null;
    var project = match[1];
    return {
      platform: "gitlab",
      project: project,
      number: match[2],
      page: match[3] === "diffs" ? "files" : (match[3] || "conversation"),
      key: "gitlab:" + (location.host || "") + "/" + project + "!" + match[2],
      host: location.host || hostname,
      base: "/" + project + "/-/merge_requests/" + match[2],
    };
  }

  /* ---------- links into the Changes tab ----------
     GitLab's line links: diffs?file_path=<path>#line_<sha1(path)[:9]>_A<n>
     for an added line, _<n> (the old line number) for other lines (Rapid
     Diffs, GitLab 18+); the older diff view used #<sha1(path)>_<old>_<new>.
     Neither names a range, so a Guide link's text gives the lines
     ("history.ts · lines 21–27") and the link the exact file. */
  var RAPID_RE = /#line_([0-9a-f]{6,40})_(A?)(\d+)$/i;
  var CLASSIC_RE = /#([0-9a-f]{40})(?:_(\d*)_(\d*))?$/i;
  var DIFFS_RE = /\/-\/merge_requests\/\d+\/diffs\b/;
  var ANCHORS = {
    algorithm: "SHA-1",
    textRange: true,
    diffLink: /\/-\/merge_requests\/\d+\/diffs\b|\/-\/blob\//,
    parse: function (href) {
      href = String(href || "");
      if (!DIFFS_RE.test(href) && !CLASSIC_RE.test(href)) return null;
      var query = /[?&]file_path=([^&#]+)/.exec(href);
      var file = null;
      if (query) { try { file = decodeURIComponent(query[1].replace(/\+/g, " ")); } catch (e) { file = null; } }
      var rapid = RAPID_RE.exec(href);
      var classic = !rapid && CLASSIC_RE.exec(href);
      var anchor = rapid ? rapid[1].toLowerCase() : classic ? classic[1].toLowerCase() : null;
      var range = null;
      if (rapid) {
        var n = parseInt(rapid[3], 10);
        range = { start: n, end: n, side: rapid[2] ? "new" : "old" };
      } else if (classic && (classic[2] || classic[3]) && !(classic[2] && classic[3])) {
        // Only one counter: the side is known. Both (the usual case, also
        // for deletions) do not tell the side: the link text gives the range.
        var line = parseInt(classic[3] || classic[2], 10);
        range = { start: line, end: line, side: classic[3] ? "new" : "old" };
      }
      if (!file && !anchor) return null;
      return { anchor: anchor, file: file, range: range };
    },
  };

  var parsePost = Ext.postParser(ANCHORS);

  /* GitLab writes uploads as /uploads/<hash>/<name>, relative to the
     project, and serves them at /-/project/<id>/uploads/…: make them
     absolute so the Assets tab loads them. */
  function uploadUrl(where, src) {
    if (!/^\/uploads\/[0-9a-f]+\//.test(src)) return src;
    return root.location.origin + (where.projectId ? "/-/project/" + where.projectId : "/" + where.project) + src;
  }

  function makePost(where, fields, markdown) {
    var parsed = parsePost(markdown);
    if (parsed.assets) {
      parsed = Object.assign({}, parsed, {
        assets: Object.assign({}, parsed.assets, {
          assets: parsed.assets.assets.map(function (a) { return Object.assign({}, a, { src: uploadUrl(where, a.src) }); }),
        }),
      });
    }
    return Ext.makePost(fields, parsed);
  }

  /* ---------- REST API, same origin, with the session ---------- */

  function apiBase(pr) {
    return "/api/v4/projects/" + encodeURIComponent(pr.project);
  }

  function getJson(url) {
    return fetch(url, { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } })
      .then(function (res) {
        if (!res.ok) throw new Error("GitLab API: HTTP " + res.status);
        return res.json().then(function (data) { return { data: data, next: res.headers.get("X-Next-Page") }; });
      });
  }

  /* Every page of a list endpoint (up to MAX_DIFF_PAGES of 100, else an
     error). */
  function getAll(url) {
    var all = [];
    var sep = url.indexOf("?") === -1 ? "?" : "&";
    function page(n) {
      return getJson(url + sep + "per_page=100&page=" + n).then(function (res) {
        if (!Array.isArray(res.data)) throw new Error("unexpected GitLab data");
        all = all.concat(res.data);
        if (!res.next) return all;
        // Never a diff cut short: the Guide would count missing files as
        // not part of the merge request.
        if (n >= MAX_DIFF_PAGES) throw new Error("more than " + MAX_DIFF_PAGES * 100 + " changed files, not all read");
        return page(Number(res.next));
      });
    }
    return page(1);
  }

  /* The MR: author and refs (REST merge_requests/:iid). */
  function prData(mr) {
    if (!mr || typeof mr !== "object" || !mr.iid) throw new Error("unexpected MR data");
    var refs = mr.diff_refs || {};
    return {
      author: (mr.author && mr.author.username) || null,
      association: "AUTHOR",
      refs: { baseBranch: mr.target_branch || null, baseSha: refs.base_sha || null, headSha: refs.head_sha || mr.sha || null, startSha: refs.start_sha || null },
      projectId: mr.project_id || null,
    };
  }
  function fetchPr(pr) {
    return getJson(apiBase(pr) + "/merge_requests/" + pr.number).then(function (res) { return prData(res.data); });
  }

  /* The MR's discussions as GitLab's own page loads them
     (/-/merge_requests/N/discussions.json): also signed out on public
     projects, where the notes API answers 401. Each note has its Markdown
     source (note), its HTML (note_html) and its author's role in the
     project (human_access, the badge GitLab shows on the comment).
     notes_filter=0 asks for every note without changing the user's saved
     filter. Paged by cursor, up to 20 pages of 100. */
  var MAX_DISCUSSION_PAGES = 50;
  var MAX_DIFF_PAGES = 30;

  function fetchDiscussions(pr) {
    var url = pr.base + "/discussions.json?notes_filter=0&persist_filter=false&per_page=100";
    var all = [];
    function page(cursor, n) {
      return fetch(url + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""), {
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
      }).then(function (res) {
        if (!res.ok) throw new Error("discussions: HTTP " + res.status);
        var next = res.headers.get("X-Next-Page-Cursor");
        return res.json().then(function (items) {
          if (!Array.isArray(items)) throw new Error("unexpected discussions data");
          all = all.concat(items);
          if (!next) return all;
          // Oldest first: a cut list would lose the newest posts, so no
          // partial answer.
          if (n >= MAX_DISCUSSION_PAGES) throw new Error("more than " + MAX_DISCUSSION_PAGES * 100 + " discussions, not all read");
          return page(next, n + 1);
        });
      });
    }
    return page(null, 1);
  }

  /* The last discussions read, for the Guide's review threads: the same
     list, so it is not fetched twice. main.js asks again whenever the page
     shows comments the data lacks. */
  var lastDiscussions = null;
  function fetchComments(pr) {
    var loading = fetchDiscussions(pr);
    lastDiscussions = { key: pr.key, promise: loading };
    loading.catch(function () { if (lastDiscussions && lastDiscussions.promise === loading) lastDiscussions = null; });
    return loading.then(function (discussions) { return { pr: pr, discussions: discussions }; });
  }

  /* Overview comments: every note of a discussion that is not on a diff
     line (those are review threads), no system notes. */
  // Notes the page shows that are no posts (system notes, notes in diff
  // threads): liveCommentIds leaves them out, so they never look new.
  var notPosts = {};

  function overviewNotes(discussions) {
    notPosts = {};
    var out = [];
    (discussions || []).forEach(function (d) {
      var notes = (d && d.notes) || [];
      var diffThread = notes.length && (notes[0].type === "DiffNote" || notes[0].position);
      notes.forEach(function (n) {
        if (!n) return;
        if (!diffThread && !n.system && typeof n.note === "string") out.push(n);
        else if (n.id != null) notPosts["note_" + n.id] = true;
      });
    });
    return out;
  }

  /* All posts of an MR: its Overview notes in time order (the description
     is no post). A note is trusted when its author is the MR author or has
     Developer access or more. */
  function collectPosts(info, comments) {
    var pr = (comments && comments.pr) || parsePrUrl(root.location) || { project: "" };
    var where = { project: pr.project, projectId: info.projectId };
    var time = function (p) { return Date.parse(p.updatedAt || "") || 0; };
    var posts = overviewNotes(comments && comments.discussions).map(function (note) {
      var login = (note.author && note.author.username) || "";
      var role = String(note.human_access || "").toUpperCase();
      var isAuthor = (!!info.author && login === info.author) || note.is_noteable_author === true;
      return makePost(where, {
        id: "note_" + note.id,
        author: login,
        association: isAuthor ? "AUTHOR" : (role || null),
        trusted: isAuthor || (ACCESS_LEVELS[role] || 0) >= TRUSTED_ACCESS,
        updatedAt: note.created_at,
      }, note.note);
    }).sort(function (a, b) { return time(a) - time(b); });
    return posts.map(function (post, i) { post.order = i; return post; });
  }

  /* ---------- the diff ---------- */

  /* A unified diff from the changes API (merge_requests/:iid/diffs), for
     when the .diff URL fails. */
  function diffFromChanges(changes) {
    return changes.map(function (c) {
      var oldPath = c.old_path || c.new_path;
      var newPath = c.new_path || c.old_path;
      var head = ["diff --git a/" + oldPath + " b/" + newPath];
      if (c.new_file) head.push("new file mode " + (c.b_mode || "100644"));
      if (c.deleted_file) head.push("deleted file mode " + (c.a_mode || "100644"));
      if (c.renamed_file) head.push("rename from " + oldPath, "rename to " + newPath);
      var body = String(c.diff || "");
      if (body && !/^Binary files /.test(body)) {
        head.push("--- " + (c.new_file ? "/dev/null" : "a/" + oldPath));
        head.push("+++ " + (c.deleted_file ? "/dev/null" : "b/" + newPath));
      }
      return head.join("\n") + "\n" + body + (body && !/\n$/.test(body) ? "\n" : "");
    }).join("");
  }

  /* The MR's diff, parsed: /-/merge_requests/N.diff (the latest version,
     from the merge base, like the Changes tab), else the changes API. */
  function fetchDiff(pr) {
    // Both are this page's origin: fetched here, with the page's session
    // (also in containers), not through the background script.
    var attempts = [
      { source: "mr-diff", load: function () { return Ext.fetchSameOrigin(pr.base + ".diff"); } },
      { source: "changes-api", load: function () { return getAll(apiBase(pr) + "/merge_requests/" + pr.number + "/diffs").then(diffFromChanges); } },
    ];
    return Ext.loadDiff(attempts, ANCHORS.algorithm);
  }

  /* ---------- the page ---------- */

  /* The MR's tab list in the page (not the copy in the sticky header). */
  function findTabNav(doc) {
    return doc.querySelector(".merge-request-tabs-container ul.merge-request-tabs") ||
      doc.querySelector(".merge-request-details ul.merge-request-tabs") || null;
  }

  /* The tab panes' container: the view goes first, CSS hides the panes
     after it. */
  function contentMount(nav) {
    if (!nav) return null;
    var doc = nav.ownerDocument;
    var content = doc.getElementById("diff-notes-app") || doc.querySelector(".merge-request-details .tab-content");
    if (!content) return null;
    return { parent: content, before: content.firstChild };
  }

  /* Overview comment ids the page shows. */
  function liveCommentIds(doc) {
    return Array.prototype.map.call(doc.querySelectorAll('#notes li[id^="note_"], #notes [id^="note_"].note'), function (node) { return node.id; })
      .filter(function (id, i, all) { return /^note_\d+$/.test(id) && !notPosts[id] && all.indexOf(id) === i; });
  }

  function postIdOf(url) {
    var match = /#(note_\d+)$/.exec(String(url || ""));
    return match ? match[1] : null;
  }

  /* The MR's own tabs (their links), excluding ours. */
  function nativeTabs(nav) {
    return Array.prototype.filter.call(nav.querySelectorAll("li > a[href]"), function (a) {
      return !a.classList.contains("gpr-tab");
    });
  }

  /* A tab: a copy of a native <li><a>Name <badge/></a></li>, without
     GitLab's tab wiring (data-action, data-target, data-toggle). */
  function addTab(nav, id, label) {
    var natives = nativeTabs(nav);
    var sample = natives[0];
    if (!sample) return null;
    var doc = nav.ownerDocument;
    var item = sample.parentElement.cloneNode(false);
    Array.prototype.slice.call(item.attributes).forEach(function (attr) { item.removeAttribute(attr.name); });
    item.className = "gpr-tab-item";
    var tab = doc.createElement("a");
    tab.className = ((sample.getAttribute("class") || "") + " gpr-tab").trim();
    tab.appendChild(doc.createTextNode(label + " "));
    var badge = sample.querySelector(".gl-badge");
    var counter;
    if (badge) {
      badge = badge.cloneNode(true);
      Array.prototype.forEach.call(badge.querySelectorAll("[id]"), function (node) { node.removeAttribute("id"); });
      counter = badge.querySelector(".gl-badge-content") || badge;
      counter.textContent = "";
      badge.classList.add("gpr-badge");
      tab.appendChild(badge);
    } else {
      counter = doc.createElement("span");
      tab.appendChild(counter);
    }
    counter.classList.add("gpr-counter");
    item.appendChild(tab);
    var ours = nav.querySelectorAll(".gpr-tab-item");
    var after = ours.length ? ours[ours.length - 1] : natives[natives.length - 1].parentElement;
    after.insertAdjacentElement("afterend", item);
    return tab;
  }

  function setTabLabel(tab, label) {
    var id = tab.getAttribute("data-gpr");
    var mirror = id ? tab.ownerDocument.querySelector('.gpr-tab-mirror[data-gpr-mirror="' + id + '"]') : null;
    [tab, mirror].forEach(function (a) {
      var node = a && a.firstChild;
      if (node && node.nodeType === 3 && node.textContent !== label + " ") node.textContent = label + " ";
    });
  }

  /* GitLab shows a copy of the tabs in a sticky header once the page
     scrolls (a Vue component that may re-render): ours get a mirror there
     that forwards clicks, kept in step on every count update. */
  function stickyNav(doc) {
    return doc.querySelector(".issue-sticky-header ul.merge-request-tabs");
  }
  function mirrorOf(tab) {
    var sticky = stickyNav(tab.ownerDocument);
    if (!sticky) return null;
    var id = tab.getAttribute("data-gpr");
    var mirror = id ? sticky.querySelector('.gpr-tab-mirror[data-gpr-mirror="' + id + '"]') : null;
    if (!mirror && id) {
      var item = tab.parentElement.cloneNode(true);
      mirror = item.querySelector("a");
      mirror.classList.remove("gpr-tab");
      mirror.classList.add("gpr-tab-mirror");
      mirror.removeAttribute("data-gpr");
      mirror.setAttribute("data-gpr-mirror", id);
      // The tab of this moment: GitLab may have rebuilt the main list
      // since the mirror was made.
      mirror.addEventListener("click", function (event) {
        event.stopPropagation();
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        var nav = findTabNav(mirror.ownerDocument);
        var current = nav && nav.querySelector('[data-gpr="' + id + '"]');
        if (current) current.click();
      });
      sticky.appendChild(item);
    }
    if (mirror && mirror.getAttribute("href") !== tab.getAttribute("href")) mirror.setAttribute("href", tab.getAttribute("href") || "#");
    return mirror;
  }

  function setCount(tab, count) {
    var value = count == null ? "" : String(count);
    var counter = tab.querySelector(".gpr-counter");
    var badge = tab.querySelector(".gpr-badge") || counter;
    if (badge && badge.hidden !== (count == null)) badge.hidden = count == null;
    if (counter && counter.textContent !== value) counter.textContent = value;
  }
  function setTabCount(tab, count) {
    setCount(tab, count);
    var mirror = mirrorOf(tab);
    if (mirror) {
      setCount(mirror, count);
      syncSticky(tab.ownerDocument);
    }
  }

  /* While a view is open, a native tab in the sticky copy acts like the
     same tab in the real nav (main.js closes the view on that one). */
  function forwardStickyClicks(doc) {
    if (!doc || doc.gprGitLabSticky) return;
    doc.gprGitLabSticky = true;
    doc.addEventListener("click", function (event) {
      var link = event.target && event.target.closest && event.target.closest(".issue-sticky-header ul.merge-request-tabs a[href]");
      if (!link || link.classList.contains("gpr-tab-mirror") || !doc.documentElement.classList.contains("gpr-view-open")) return;
      var nav = findTabNav(doc);
      var twin = nav && nativeTabs(nav).filter(function (a) { return a.getAttribute("href") === link.getAttribute("href"); })[0];
      if (!twin) return;
      event.preventDefault();
      event.stopPropagation();
      twin.click();
    }, true);
  }

  /* Selection lives on the <li> (class "active") and the link
     (aria-current). */
  var deselected = null; // the native <a> we took it from
  function setSelected(a, on) {
    var item = a.parentElement;
    if (item && item.tagName === "LI") item.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  function select(nav, tab) {
    forwardStickyClicks(nav.ownerDocument);
    var current = nativeTabs(nav).filter(function (a) {
      return (a.parentElement && a.parentElement.classList.contains("active")) || a.getAttribute("aria-current") === "page";
    })[0];
    if (current) {
      deselected = current;
      setSelected(current, false);
    }
    nav.querySelectorAll(".gpr-tab").forEach(function (other) { setSelected(other, other === tab); });
    syncSticky(nav.ownerDocument);
  }
  /* The sticky copy shows the same selection as the real nav. */
  function syncSticky(doc) {
    var sticky = stickyNav(doc);
    var nav = findTabNav(doc);
    if (!sticky || !nav) return;
    var active = nav.querySelector("li.active > a");
    var key = active ? (active.getAttribute("data-gpr") || active.getAttribute("href")) : null;
    sticky.querySelectorAll("li > a[href]").forEach(function (a) {
      var mine = a.getAttribute("data-gpr-mirror") || a.getAttribute("href");
      var on = mine === key;
      if (a.parentElement.classList.contains("active") !== on) setSelected(a, on);
    });
  }
  /* The selection goes to handTo (the tab being opened), else to the tab
     of the page now showing (after Back/Forward GitLab has switched tabs
     itself), else back to the one we took it from. */
  function unselect(doc, handTo) {
    var nav = findTabNav(doc);
    var natives = nav ? nativeTabs(nav) : [];
    var here = natives.filter(function (a) {
      return new URL(a.getAttribute("href"), root.location.href).pathname === root.location.pathname;
    })[0];
    var target = handTo || here || deselected;
    natives.forEach(function (a) { if (a !== target) setSelected(a, false); });
    if (target && target.isConnected) setSelected(target, true);
    doc.querySelectorAll(".gpr-tab").forEach(function (tab) { setSelected(tab, false); });
    deselected = null;
    syncSticky(doc);
  }

  function filesHref(nav, pr) { return pr.base + "/diffs"; }

  /* Which Changes view this GitLab serves: Rapid Diffs (GitLab 18+, the
     only one from 19) renders .rd-app into the page, the older view a
     #js-diffs-app. Both exist on every MR tab, Overview included. */
  function usesRapidDiffs(doc) {
    doc = doc || root.document;
    if (!doc) return true;
    if (doc.querySelector(".rd-app, [data-rapid-diffs]")) return true;
    return !doc.getElementById("js-diffs-app");
  }

  /* GitLab's line position of each diff line, [old, new]: the counters
     as the diff is read (an added line keeps the next old number, a
     removed one the next new number). The older view's line ids use
     both. */
  function positions(file) {
    var out = [];
    var hunk = null;
    var o = 0;
    var n = 0;
    (file.lines || []).forEach(function (l) {
      if (l.hunk !== hunk) { hunk = l.hunk; o = hunk.oldStart; n = hunk.newStart; }
      out.push([o, n]);
      if (l.kind !== "addition") o++;
      if (l.kind !== "deletion") n++;
    });
    return out;
  }

  /* A line in the Changes tab, as GitLab's own line links write it.
     Rapid Diffs: ?file_path=<path>#line_<sha1[:9]>_A<new> for an added
     line, else _<old line>. The older view: #<sha1>_<old>_<new>. */
  function fileLink(href, file, side, line, doc) {
    var rapid = usesRapidDiffs(doc);
    var link = rapid ? href + "?file_path=" + encodeURIComponent(file.path) : href;
    if (!file.anchor) return link;
    if (!line) return rapid ? link : link + "#" + file.anchor;
    var lines = file.lines || [];
    var at = -1;
    for (var i = 0; i < lines.length && at < 0; i++) {
      if (side === "LEFT" ? lines[i].oldLine === line : lines[i].newLine === line) at = i;
    }
    if (!rapid) {
      if (at < 0) return link + "#" + file.anchor;
      var pos = positions(file)[at];
      return link + "#" + file.anchor + "_" + pos[0] + "_" + pos[1];
    }
    var id;
    if (at < 0) id = (side === "LEFT" ? "" : "A") + line;
    else {
      var l = lines[at];
      id = l.kind === "addition" ? "A" + l.newLine : String(l.oldLine);
    }
    return link + "#line_" + file.anchor.slice(0, 9) + "_" + id;
  }

  function rawUrl(pr, sha, path) { return root.location.origin + "/" + pr.project + "/-/raw/" + sha + "/" + Ext.encodePath(path); }
  function blobUrl(pr, sha, path) { return root.location.origin + "/" + pr.project + "/-/blob/" + sha + "/" + Ext.encodePath(path); }

  /* Assets on this instance (uploads, raw files) load without asking. */
  function isOwnHost(hostname) {
    return hostname === root.location.hostname || /(^|\.)gitlab\.com$/.test(hostname) && /(^|\.)gitlab\.com$/.test(root.location.hostname);
  }

  /* ---------- review threads without the helper ----------
     Discussions on diff lines, from discussions.json like the comments.
     Each note remembers its discussion's first note, so replies group
     under it. */
  /* fresh: read again (after posting), not the list the posts came from. */
  function reviewComments(pr, fresh) {
    var loaded = !fresh && lastDiscussions && lastDiscussions.key === pr.key ? lastDiscussions.promise : fetchDiscussions(pr);
    return loaded.then(function (discussions) {
      var out = [];
      discussions.forEach(function (d) {
        var notes = (d && d.notes) || [];
        var first = notes[0];
        if (!first || first.type !== "DiffNote" || !first.position) return;
        // Outdated: its line is gone from the current diff. Like GitHub's
        // outdated comments (line null), it shows under no line.
        if (d.active === false) return;
        notes.forEach(function (n, i) {
          if (n.system) return;
          out.push(Object.assign({}, n, {
            position: n.position || first.position,
            gpr_reply_to: i ? first.id : null,
            gpr_url: n.noteable_note_url || (root.location.origin + pr.base + "#note_" + n.id),
          }));
        });
      });
      return out;
    });
  }

  /* GitLab's own syntax highlighting of the diff, as its Changes tab loads
     it (diffs_batch.json; page is a file offset, total_pages the number of
     files): { path: { old: { line: html }, new: { line: html } } }. The
     HTML is GitLab's (token spans, idiff marks); the Guide sanitises it.
     Up to MAX_HIGHLIGHT_FILES files; past that the rest stay plain. */
  var HIGHLIGHT_BATCH = 30;
  var MAX_HIGHLIGHT_FILES = 300;
  var highlightCache = {};
  /* headSha: the diff these lines are for (a new push reads them again). */
  function highlightedLines(pr, headSha) {
    var key = pr.key + "@" + (headSha || "");
    if (highlightCache[key]) return highlightCache[key];
    var out = {};
    function add(file) {
      var lines = file.highlighted_diff_lines;
      if (!Array.isArray(lines)) return;
      var entry = { old: {}, new: {} };
      lines.forEach(function (l) {
        if (!l || typeof l.rich_text !== "string") return;
        if (l.type === "new") entry.new[l.new_line] = l.rich_text;
        else if (l.type === "old") entry.old[l.old_line] = l.rich_text;
        else if (!l.type) {
          if (l.new_line != null) entry.new[l.new_line] = l.rich_text;
          if (l.old_line != null) entry.old[l.old_line] = l.rich_text;
        }
      });
      out[file.new_path || file.old_path] = entry;
    }
    function batch(offset) {
      // view=inline: with the side-by-side preference (diff_view cookie)
      // GitLab sends parallel lines without highlighted_diff_lines.
      return getJsonSameOrigin(pr.base + "/diffs_batch.json?view=inline&diff_view=inline&w=0&page=" + offset + "&per_page=" + HIGHLIGHT_BATCH).then(function (data) {
        var files = (data && data.diff_files) || [];
        files.forEach(add);
        var total = (data && data.pagination && data.pagination.total_pages) || 0;
        var next = offset + files.length;
        if (!files.length || next >= total || next >= MAX_HIGHLIGHT_FILES) return out;
        return batch(next);
      });
    }
    highlightCache[key] = batch(0);
    highlightCache[key].catch(function () { delete highlightCache[key]; });
    return highlightCache[key];
  }
  function getJsonSameOrigin(url) {
    return fetch(url, { credentials: "same-origin", headers: { Accept: "application/json" } }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    });
  }

  /* A note author's avatar: https, the page's own origin (self-managed
     GitLab over http too), or a path on it; nothing else. */
  function avatarUrl(url) {
    url = String(url || "");
    if (/^\/[^/]/.test(url)) return root.location.origin + url;
    if (/^https:\/\//.test(url)) return url;
    if (url.indexOf(root.location.origin + "/") === 0) return url;
    return null;
  }

  /* Who the page is signed in as: GitLab's page data (gon, an inline
     script on every page) names the signed-in user and leaves it out when
     signed out. Without it, the API answers for the session (401 signed
     out). */
  function pageUser() {
    var doc = root.document;
    var scripts = doc ? doc.querySelectorAll("script:not([src])") : [];
    for (var i = 0; i < scripts.length; i++) {
      var text = scripts[i].textContent || "";
      if (!/\bgon\.api_version\b/.test(text)) continue;
      var match = /\bgon\.current_username\s*=\s*"([A-Za-z0-9_.-]+)"/.exec(text);
      return Promise.resolve(match ? match[1] : null);
    }
    return getJsonSameOrigin(root.location.origin + "/api/v4/user").then(function (user) {
      return (user && user.username) || null;
    }, function () { return null; });
  }
  function signInUrl() { return root.location.origin + "/users/sign_in?redirect_to_referer=yes"; }

  /* One GitLab note in the Guide's comment shape: from discussions.json
     (note, note_html) or the REST API (body), e.g. what the helper posted. */
  function reviewComment(n) {
    var pos = n.position || {};
    var onNew = pos.new_line != null;
    // discussions.json writes ids as strings, the REST API as numbers.
    return {
      id: String(n.id),
      inReplyTo: n.gpr_reply_to ? String(n.gpr_reply_to) : null,
      path: pos.new_path || pos.old_path || null,
      line: onNew ? pos.new_line : (pos.old_line == null ? null : pos.old_line),
      side: onNew ? "RIGHT" : "LEFT",
      author: (n.author && n.author.username) || "",
      association: n.human_access ? String(n.human_access).toUpperCase() : null,
      // As GitLab shows a note: name, avatar, and its Author / role badges.
      authorName: (n.author && n.author.name) || null,
      avatarUrl: avatarUrl(n.author && n.author.avatar_url),
      badges: [n.is_noteable_author ? "Author" : null, n.human_access || null].filter(Boolean),
      body: typeof n.note === "string" ? n.note : (n.body || ""),
      bodyHtml: n.note_html || n.body_html || null,
      url: n.gpr_url || n.noteable_note_url || n.web_url || null,
      createdAt: n.created_at || null,
    };
  }

  root.GuidedPRGitLab = {
    id: "gitlab",
    name: "GitLab",
    cli: "glab",
    // Its tab code takes every popstate for a tab switch and scrolls the
    // panel to the tab bar, also when only our #guide changes.
    ownsHashPopstate: true,
    terms: { pr: "merge request", files: "Changes", site: "GitLab", ref: "!" },
    anchors: ANCHORS,
    parsePrUrl: parsePrUrl,
    fetchPr: fetchPr,
    fetchComments: fetchComments,
    collectPosts: collectPosts,
    fetchDiff: fetchDiff,
    reviewComments: reviewComments,
    reviewComment: reviewComment,
    // Threads are read from the page's own data (discussions.json: names,
    // avatars, role badges), also when the helper is there to post.
    readsPageComments: true,
    pageUser: pageUser,
    signInUrl: signInUrl,
    highlightedLines: highlightedLines,
    // GitLab's own diff classes on the Guide's diff: its theme's colours
    // and syntax colours (code-syntax-highlight-theme) and the Rapid Diffs
    // line variables (rd-text-view-content) apply (styles.css).
    diffClasses: "code-syntax-highlight-theme rd-text-view-content",
    findTabNav: findTabNav,
    contentMount: contentMount,
    liveCommentIds: liveCommentIds,
    postIdOf: postIdOf,
    addTab: addTab,
    setTabLabel: setTabLabel,
    setTabCount: setTabCount,
    select: select,
    unselect: unselect,
    filesHref: filesHref,
    fileLink: fileLink,
    rawUrl: rawUrl,
    blobUrl: blobUrl,
    isOwnHost: isOwnHost,
    // For tests: the parts behind the interface.
    prData: prData,
    fetchDiscussions: fetchDiscussions,
    diffFromChanges: diffFromChanges,
    nativeTabs: nativeTabs,
    usesRapidDiffs: usesRapidDiffs,
  };
  Ext.registerPlatform(root.GuidedPRGitLab);
  if (typeof module !== "undefined" && module.exports) module.exports = root.GuidedPRGitLab;
})(typeof window !== "undefined" ? window : globalThis);
