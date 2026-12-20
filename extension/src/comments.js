/* Review comments in the Guide: the PR's inline review threads, shown
   under their diff lines, and new comments and replies written from the
   Guide. Reading: through the local helper (gh, works for private repos)
   or, without it, GitHub's public REST API. Writing needs the helper: it
   posts with the user's gh login, so no token passes through the page. */
(function (root) {
  "use strict";

  var nextId = 1;
  /* One request to the local helper through the background script. */
  function askHelper(message) {
    return new Promise(function (resolve, reject) {
      var api = root.GPTGitHub && root.GPTGitHub.extensionApi();
      var port;
      try { port = api && api.runtime.connect({ name: "gpt-agent" }); } catch (e) { port = null; }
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

  /* Public repos without the helper: GitHub's REST API, unauthenticated
     (60 requests an hour per address; one per Guide here). */
  function fetchPublic(pr) {
    var url = "https://api.github.com/repos/" + pr.owner + "/" + pr.repo + "/pulls/" + pr.number + "/comments?per_page=100";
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

  function trim(c) {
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

  /* The PR's comments as threads: { root, replies[] } keyed by
     path, side and line. Outdated threads (no current line) are left out:
     the Guide shows the current diff. */
  function threadKey(path, side, line) { return path + "\u0000" + side + "\u0000" + line; }
  function Threads(comments) {
    var byId = {};
    var threads = [];
    comments.slice().sort(function (a, b) { return String(a.createdAt).localeCompare(String(b.createdAt)) || a.id - b.id; })
      .forEach(function (c) {
        if (c.inReplyTo && byId[c.inReplyTo]) {
          byId[c.inReplyTo].replies.push(c);
          byId[c.id] = byId[c.inReplyTo];
          return;
        }
        var thread = { root: c, replies: [] };
        byId[c.id] = thread;
        threads.push(thread);
      });
    this.list = threads.filter(function (t) { return t.root.line != null; });
    var index = this.index = new Map();
    this.list.forEach(function (t) {
      var key = threadKey(t.root.path, t.root.side, t.root.line);
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(t);
    });
  }
  Threads.prototype.at = function (path, side, line) {
    return this.index.get(threadKey(path, side, line)) || [];
  };

  /* Per PR: loads once, notifies listeners when threads change (with the
     paths of the files concerned, or null for all). */
  function create(pr, options) {
    var repo = pr.owner + "/" + pr.repo;
    var listeners = [];
    var comments = [];
    var loading = null;
    var model = {
      headSha: (options && options.headSha) || null,
      threads: new Threads([]),
      helper: null, // true / false once known: posting needs it
      onChange: function (fn) {
        listeners.push(fn);
        return function () { listeners = listeners.filter(function (f) { return f !== fn; }); };
      },
      load: function () {
        if (!loading) {
          loading = askHelper({ type: "review-comments", repo: repo, number: pr.number })
            .then(function (reply) { model.helper = true; return reply.comments; }, function (error) {
              model.helper = !error.unavailable;
              return fetchPublic(pr);
            })
            .then(function (items) { comments = (items || []).map(trim); }, function () {})
            .then(function () { changed(null); return model; });
        }
        return loading;
      },
      post: function (target) {
        return send({ type: "comment", repo: repo, number: pr.number, commit: model.headSha,
          path: target.path, line: target.line, side: target.side, body: target.body });
      },
      reply: function (rootId, body) {
        return send({ type: "reply", repo: repo, number: pr.number, inReplyTo: rootId, body: body });
      },
    };

    function changed(paths) {
      model.threads = new Threads(comments);
      listeners.slice().forEach(function (fn) { try { fn(model, paths); } catch (e) {} });
    }

    function send(request) {
      return askHelper(request).then(function (reply) {
        model.helper = true;
        var comment = trim(reply.comment);
        comments = comments.concat([comment]);
        changed([comment.path]);
        return comment;
      }, function (error) {
        if (error.unavailable) model.helper = false;
        throw error;
      });
    }

    return model;
  }

  root.GPTComments = { create: create, Threads: Threads, trim: trim };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GPTComments;
})(typeof window !== "undefined" ? window : globalThis);
