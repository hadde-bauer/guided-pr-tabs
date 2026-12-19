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

  function associationOf(container) {
    if (!container) return null;
    var nodes = container.querySelectorAll("span, a");
    for (var i = 0; i < nodes.length; i++) {
      var label = (nodes[i].textContent || "").trim();
      if (Core.TRUSTED_ASSOCIATIONS.indexOf(label.toUpperCase()) !== -1 ||
          ["CONTRIBUTOR", "FIRST-TIME CONTRIBUTOR"].indexOf(label.toUpperCase()) !== -1) {
        return label;
      }
    }
    return null;
  }

  function authorOf(container, doc) {
    var el = container && container.querySelector('a[data-hovercard-type="user"], a.author, a[data-testid="avatar-link"]');
    if (!el && doc) el = doc.querySelector('a[data-hovercard-type="user"]');
    if (!el) return "";
    var href = el.getAttribute("href") || "";
    return (el.textContent || href.split("/").pop() || "").trim();
  }

  function containerOf(body) {
    var el = body;
    var fallback = null;
    for (var depth = 0; depth < 24 && el; depth++) {
      if (el.id && /^(issue|issuecomment)-/.test(el.id)) return el;
      if (el.classList && (el.classList.contains("timeline-comment") || el.classList.contains("js-comment"))) return el;
      if (!fallback && associationOf(el) &&
          el.querySelectorAll(".comment-body").length === 1) {
        fallback = el;
      }
      el = el.parentElement;
    }
    return fallback || body.parentElement;
  }

  function extractPosts(doc) {
    var bodies = doc.querySelectorAll(".comment-body");
    var posts = [];
    for (var i = 0; i < bodies.length; i++) {
      var parsed = Core.parsePost(bodies[i]);
      if (!parsed.guide && !parsed.assets) continue;
      var container = containerOf(bodies[i]);
      var association = associationOf(container);
      var timeEl = container && container.querySelector("relative-time, time-ago, time");
      posts.push({
        id: (container && container.id) || "post-" + i,
        order: i,
        author: authorOf(container, doc),
        association: association,
        trusted: Core.isTrusted(association),
        updatedAt: timeEl ? timeEl.getAttribute("datetime") : null,
        body: bodies[i],
        container: container,
        guide: parsed.guide,
        assets: parsed.assets,
      });
    }
    return posts;
  }

  function headSha(doc) {
    var links = doc.querySelectorAll('a[href*="/commits/"]');
    for (var i = 0; i < links.length; i++) {
      var match = (links[i].getAttribute("href") || "").match(/\/commits\/([0-9a-f]{40})/);
      if (match) return match[1];
    }
    return null;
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

  function rowKind(codeCell) {
    if (!codeCell) return "context";
    var cls = codeCell.className || "";
    if (cls.indexOf("blob-code-addition") !== -1) return "addition";
    if (cls.indexOf("blob-code-deletion") !== -1) return "deletion";
    if (cls.indexOf("blob-code-hunk") !== -1) return "hunk";
    return "context";
  }

  function findDiffFiles(doc) {
    var files = [];
    var seen = {};
    var wrappers = doc.querySelectorAll("[data-path]");
    for (var i = 0; i < wrappers.length; i++) {
      var path = wrappers[i].getAttribute("data-path");
      if (!path || path.indexOf("{{") !== -1 || seen[path]) continue;
      var container = wrappers[i];
      for (var depth = 0; depth < 8 && container && !container.querySelector("table.diff-table, table"); depth++) {
        container = container.parentElement;
      }
      if (!container) continue;
      var table = container.querySelector("table.diff-table, table");
      if (!table) continue;
      seen[path] = true;
      var header = wrappers[i].querySelector(".file-header") || wrappers[i].closest(".file-header") || wrappers[i];
      var rows = [];
      var lastHunk = null;
      var trs = table.querySelectorAll("tr");
      for (var r = 0; r < trs.length; r++) {
        var nums = trs[r].querySelectorAll("td[data-line-number]");
        var code = trs[r].querySelector("td.blob-code");
        var kind = rowKind(code);
        if (!nums.length) {
          if (kind === "hunk") lastHunk = trs[r];
          continue;
        }
        var newCell = null;
        var oldCell = null;
        for (var c = 0; c < nums.length; c++) {
          var cell = nums[c];
          if ((cell.className || "").indexOf("js-blob-rnum") !== -1 || /R\d+$/.test(cell.id || "")) newCell = cell;
          else oldCell = cell;
        }
        if (!newCell && nums.length) newCell = nums[nums.length - 1];
        rows.push({
          el: trs[r],
          hunkEl: lastHunk,
          file: path,
          newLine: newCell ? parseInt(newCell.getAttribute("data-line-number"), 10) || null : null,
          oldLine: oldCell ? parseInt(oldCell.getAttribute("data-line-number"), 10) || null : null,
          kind: kind,
        });
      }
      files.push({
        path: path,
        anchor: header.getAttribute("data-anchor") || null,
        container: container,
        rows: rows,
        changedRows: rows.filter(function (row) {
          return row.kind === "addition" || row.kind === "deletion";
        }),
      });
    }
    return files;
  }

  function resolveRefFile(files, ref) {
    var exact = files.filter(function (f) { return f.path === ref.file; });
    if (exact.length) return exact[0];
    var base = String(ref.file || "").split("/").pop();
    var byBase = files.filter(function (f) { return f.path.split("/").pop() === base; });
    return byBase.length === 1 ? byBase[0] : null;
  }

  root.GPTGitHub = {
    parsePrUrl: parsePrUrl,
    extractPosts: extractPosts,
    headSha: headSha,
    findTabNav: findTabNav,
    findDiffFiles: findDiffFiles,
    resolveRefFile: resolveRefFile,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GPTGitHub;
})(typeof window !== "undefined" ? window : globalThis);
