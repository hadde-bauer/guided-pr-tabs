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
      viewer: null,   // the user the helper's CLI is signed in as, once known
      pageUser: null, // the user the page is signed in as (null: signed out)
      pageUserKnown: false, // pageUser is read; until then posting stays offered
      /* Whether the Guide may post: through the helper, and only as the
         user the page is signed in as. { ok } or { reason: "helper" |
         "signed-out" | "mismatch" }. Unknown yet counts as ok: a post
         waits for the page's user, and the helper checks it. */
      posting: function () {
        if (model.pageUserKnown && !model.pageUser) return { reason: "signed-out", signIn: platform.signInUrl ? platform.signInUrl(pr) : null };
        if (model.helper === false) return { reason: "helper" };
        if (!model.pageUserKnown) return { ok: true };
        if (model.viewer && model.viewer.toLowerCase() !== model.pageUser.toLowerCase()) {
          return { reason: "mismatch", cli: platform.cli, viewer: model.viewer, pageUser: model.pageUser };
        }
        return { ok: true };
      },
      onChange: function (fn) {
        listeners.push(fn);
        return function () { listeners = listeners.filter(function (f) { return f !== fn; }); };
      },
      load: function () {
        if (!loading) {
          // Who the page is signed in as: on its own, so the "+" and the
          // reply boxes follow it without waiting for the comments.
          var user = pageUser().then(function () { changed(null); });
          // On a platform whose threads come from the page, they show as
          // soon as the page's data is read; the helper says only whether
          // it can post, and as whom.
          var page = platform.readsPageComments
            ? platform.reviewComments(pr).then(function (items) { setComments(items); changed(null); return true; }, function () { return false; })
            : Promise.resolve(false);
          var helper = Ext.askHelper(Object.assign({ type: "review-comments" }, target))
            .then(function (reply) {
              model.helper = true;
              model.viewer = reply.viewer || null;
              return page.then(function (read) { if (!read) setComments(reply.comments); });
            }, function (error) {
              model.helper = !error.unavailable;
              return page.then(function (read) { if (!read) return platform.reviewComments(pr).then(setComments); });
            })
            .then(null, function () {});
          loading = Promise.all([user, helper]).then(function () {
            changed(null);
            return model;
          });
        }
        return loading;
      },
      post: function (line) {
        return send({ type: "comment", commit: model.headSha, path: line.path, line: line.line, side: line.side, body: line.body });
      },
      reply: function (rootId, body) {
        return send({ type: "reply", inReplyTo: rootId, body: body });
      },
    };

    var userRead = null;
    function pageUser() {
      if (!userRead) {
        userRead = (platform.pageUser ? platform.pageUser(pr) : Promise.resolve(null))
          .then(null, function () { return null; })
          .then(function (login) { model.pageUser = login; model.pageUserKnown = true; return login; });
      }
      return userRead;
    }
    // Comments posted from here: a read of the page may lag behind them,
    // so they stay until a read has them.
    var posted = [];
    function setComments(items) {
      var fresh = (items || []).map(platform.reviewComment);
      posted = posted.filter(function (c) { return !has(fresh, c.id); });
      comments = fresh.concat(posted);
    }
    function has(list, id) {
      return list.some(function (c) { return String(c.id) === String(id); });
    }

    var refreshes = 0;
    function changed(paths) {
      model.threads = new Threads(comments);
      listeners.slice().forEach(function (fn) { try { fn(model, paths); } catch (e) {} });
    }

    function send(fields) {
      // Posts name the page's user; the helper refuses them for another.
      return pageUser().then(function (login) {
        return Ext.askHelper(Object.assign({ asUser: login }, fields, target));
      }).then(function (reply) {
        model.helper = true;
        var comment = platform.reviewComment(reply.comment);
        posted.push(comment);
        if (!has(comments, comment.id)) comments = comments.concat([comment]);
        changed([comment.path]);
        // Read from the page: show the new comment as the page does. Only
        // the newest read counts; comments posted from here that it lacks
        // yet (a lagging read) stay.
        if (platform.readsPageComments) {
          var read = ++refreshes;
          platform.reviewComments(pr, true).then(function (items) {
            if (read !== refreshes) return;
            setComments(items);
            changed([comment.path]);
          }, function () {});
        }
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
