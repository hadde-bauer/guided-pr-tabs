/* Guide tab: re-groups GitHub's own diff rows into semantic blocks.
   Rows are cloned, never moved, so Files changed stays untouched. */
(function (root) {
  "use strict";
  var GitHub = root.GPTGitHub;

  function el(doc, tag, cls, textValue) {
    var node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (textValue != null) node.textContent = textValue;
    return node;
  }

  function stripClone(clone) {
    clone.removeAttribute("id");
    var nodes = clone.querySelectorAll("*");
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].removeAttribute("id");
      if (nodes[i].tagName === "BUTTON") nodes[i].remove();
    }
    return clone;
  }

  function rowsForRange(file, start, end) {
    var picked = [];
    var rows = file.rows;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var include = false;
      if (row.newLine != null && row.newLine >= start && row.newLine <= end) include = true;
      else if (row.kind === "deletion") {
        for (var j = i + 1; j < rows.length; j++) {
          if (rows[j].newLine != null) {
            if (rows[j].newLine >= start && rows[j].newLine <= end && picked.length) include = true;
            break;
          }
        }
      }
      if (include) picked.push(row);
    }
    return picked;
  }

  function counts(rows) {
    return {
      add: rows.filter(function (r) { return r.kind === "addition"; }).length,
      del: rows.filter(function (r) { return r.kind === "deletion"; }).length,
    };
  }

  function excerpt(doc, file, rows, label) {
    var wrap = el(doc, "div", "gpt-excerpt");
    var header = el(doc, "div", "gpt-excerpt-header");
    var c = counts(rows);
    header.appendChild(el(doc, "span", "gpt-file-name", file.path));
    header.appendChild(el(doc, "span", "gpt-lines", label + "  +" + c.add + " \u2212" + c.del));
    if (file.anchor && rows.length) {
      var first = rows.find(function (r) { return r.newLine != null; });
      if (first) {
        var link = el(doc, "a", "gpt-jump", "Open in Files changed");
        link.href = location.pathname + "#" + file.anchor + "R" + first.newLine;
        header.appendChild(link);
      }
    }
    wrap.appendChild(header);
    if (!rows.length) {
      wrap.appendChild(el(doc, "p", "gpt-empty", "No diff lines are loaded for this range yet. Open Files changed, expand the file, and return."));
      return wrap;
    }
    var table = el(doc, "table", "diff-table gpt-diff-table");
    var bodyEl = el(doc, "tbody");
    var lastHunk = null;
    rows.forEach(function (row) {
      if (row.hunkEl && row.hunkEl !== lastHunk) {
        bodyEl.appendChild(stripClone(row.hunkEl.cloneNode(true)));
        lastHunk = row.hunkEl;
      }
      bodyEl.appendChild(stripClone(row.el.cloneNode(true)));
    });
    table.appendChild(bodyEl);
    wrap.appendChild(table);
    return wrap;
  }

  function reviewedKey(prKey, sha, blockTitle) {
    return "gpt:reviewed:" + prKey + ":" + (sha || "unknown") + ":" + blockTitle;
  }

  function buildGuidePanel(doc, selection, files, options) {
    var guide = selection.active.guide;
    var panel = el(doc, "div", "gpt-panel");
    panel.id = "gpt-guide-panel";
    var header = el(doc, "div", "gpt-panel-header");
    header.appendChild(el(doc, "h2", null, "Guide"));
    header.appendChild(el(doc, "span", "gpt-source", "by @" + (selection.active.author || "unknown")));
    panel.appendChild(header);

    var claimed = new Set();
    guide.blocks.forEach(function (block) {
      block.refs.forEach(function (ref) {
        var file = GitHub.resolveRefFile(files, ref);
        if (file) ref._file = file;
      });
    });
    var totalChanged = 0;
    var claimedChanged = 0;
    files.forEach(function (file) { totalChanged += file.changedRows.length; });
    guide.blocks.forEach(function (block) {
      block.refs.forEach(function (ref) {
        if (!ref._file) return;
        rowsForRange(ref._file, ref.start, ref.end).forEach(function (row) {
          if ((row.kind === "addition" || row.kind === "deletion") && !claimed.has(row.el)) {
            claimed.add(row.el);
            claimedChanged++;
          }
        });
      });
    });
    if (guide.commit && options.headSha && guide.commit !== options.headSha &&
        !options.headSha.startsWith(guide.commit)) {
      panel.appendChild(el(doc, "p", "gpt-banner gpt-banner-warn",
        "This Guide was written against commit " + guide.commit.slice(0, 7) +
        " and may be stale; the PR head has moved."));
    }
    if (selection.warning) {
      panel.appendChild(el(doc, "p", "gpt-banner gpt-banner-warn",
        "A newer Guide by @" + (selection.warning.author || "unknown") +
        " could not be parsed, so the last valid version is shown."));
    }
    if (totalChanged) {
      panel.appendChild(el(doc, "p", "gpt-coverage",
        Math.round((claimedChanged / totalChanged) * 100) + "% of changed lines are assigned to a block."));
    }

    var lastChapter = null;
    guide.blocks.forEach(function (block) {
      if (block.chapter && block.chapter !== lastChapter) {
        panel.appendChild(el(doc, "h3", "gpt-chapter", block.chapter));
        lastChapter = block.chapter;
      }
      var section = el(doc, "section", "gpt-block");
      var titleRow = el(doc, "div", "gpt-block-title");
      titleRow.appendChild(el(doc, "h4", null, block.title));
      var label = el(doc, "label", "gpt-reviewed");
      var checkbox = doc.createElement("input");
      checkbox.type = "checkbox";
      var key = reviewedKey(options.prKey, options.headSha, block.title);
      try { checkbox.checked = localStorage.getItem(key) === "1"; } catch (e) {}
      checkbox.addEventListener("change", function () {
        try { localStorage.setItem(key, checkbox.checked ? "1" : "0"); } catch (e) {}
      });
      label.appendChild(checkbox);
      label.appendChild(el(doc, "span", null, "Reviewed"));
      titleRow.appendChild(label);
      section.appendChild(titleRow);
      (block.description || "").split(/\n\n+/).forEach(function (para) {
        if (para) section.appendChild(el(doc, "p", "gpt-desc", para));
      });
      block.refs.forEach(function (ref) {
        if (!ref._file) {
          section.appendChild(el(doc, "p", "gpt-empty", "Referenced file not in this diff: " + ref.file));
          return;
        }
        var rows = rowsForRange(ref._file, ref.start, ref.end);
        section.appendChild(excerpt(doc, ref._file, rows, "Lines " + ref.start + "\u2013" + ref.end));
      });
      panel.appendChild(section);
    });

    var remaining = [];
    files.forEach(function (file) {
      var rows = file.changedRows.filter(function (row) { return !claimed.has(row.el); });
      if (rows.length) remaining.push({ file: file, rows: rows });
    });
    if (remaining.length) {
      var section = el(doc, "section", "gpt-block gpt-remaining");
      section.appendChild(el(doc, "h4", null, "Remaining changes"));
      section.appendChild(el(doc, "p", "gpt-desc",
        "Changed lines that no Guide block claims. They still need review."));
      remaining.forEach(function (item) {
        section.appendChild(excerpt(doc, item.file, item.rows, "Unassigned"));
      });
      panel.appendChild(section);
    }
    return panel;
  }

  root.GPTGuide = { buildGuidePanel: buildGuidePanel, rowsForRange: rowsForRange };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GPTGuide;
})(typeof window !== "undefined" ? window : globalThis);
