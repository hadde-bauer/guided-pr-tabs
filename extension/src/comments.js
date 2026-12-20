/* Review comments in the Guide: the PR's inline review threads, shown
   under their diff lines, and new comments and replies written from the
   Guide. Reading: through the local helper (the platform's CLI, works for
   private repos) or, without it, the platform adapter's public API.
   Writing needs the helper: it posts with the user's CLI login, so no
   token passes through the page. */
(function (root) {
  "use strict";
  var Ext = root.GuidedPRExt;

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
  /* options: { headSha, platform (adapter; default: the PR's) } */
  function create(pr, options) {
    var platform = (options && options.platform) || Ext.platformOf(pr);
    var target = Ext.helperTarget(pr);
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
          var asked = Ext.helperServes(pr) ? Ext.askHelper(Object.assign({ type: "review-comments" }, target))
            : Promise.reject({ unavailable: true });
          loading = asked
            .then(function (reply) { model.helper = true; return reply.comments; }, function (error) {
              model.helper = !error.unavailable;
              return platform.reviewComments(pr);
            })
            .then(function (items) { comments = (items || []).map(platform.reviewComment); }, function () {})
            .then(function () {
              // Only cards with threads need to render again; all of them
              // without the helper (an open form becomes a note).
              if (model.helper === false) changed(null);
              else if (comments.length) changed(comments.map(function (c) { return c.path; }));
              return model;
            });
        }
        return loading;
      },
      post: function (line) {
        return send(Object.assign({ type: "comment", commit: model.headSha,
          path: line.path, line: line.line, side: line.side, body: line.body }, target));
      },
      reply: function (rootId, body) {
        return send(Object.assign({ type: "reply", inReplyTo: rootId, body: body }, target));
      },
    };

    function changed(paths) {
      model.threads = new Threads(comments);
      listeners.slice().forEach(function (fn) { try { fn(model, paths); } catch (e) {} });
    }

    function send(request) {
      return Ext.askHelper(request).then(function (reply) {
        model.helper = true;
        var comment = platform.reviewComment(reply.comment);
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

  root.GuidedPRComments = { create: create, Threads: Threads };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GuidedPRComments;
})(typeof window !== "undefined" ? window : globalThis);
