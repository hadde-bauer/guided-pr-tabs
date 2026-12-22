/* Guide tab: the PR's changes regrouped into the author's semantic blocks.
   Renders from the parsed unified diff (GuidedPRCore.parseUnifiedDiff), so it
   works on every PR page and does not depend on the platform's diff DOM.
   Each block shows its explanation next to its slice of the diff.
   Registers the "guide" tab (tabs.js). */
(function (root) {
  "use strict";
  var Core = root.GuidedPRCore;
  var Ext = root.GuidedPRExt;
  var el = Ext.el;

  // Unchanged lines shown above and below each change, as in Files changed.
  var CONTEXT_LINES = 3;

  /* A description paragraph (inline Markdown) as nodes: `code`, **bold**
     and links (http(s) only); everything else as plain text. Never HTML. */
  var INLINE_RE = /(`+)([\s\S]*?)\1|\[((?:\\.|[^[\]\\])*)\]\(\s*<?([^\s)>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)|\*\*(?=\S)([\s\S]*?\S)\*\*/g;
  function inlineMarkdown(doc, parent, markdown) {
    var textOf = function (value) { return Core.plain(value, true); };
    var last = 0;
    var m;
    var re = new RegExp(INLINE_RE.source, "g");
    while ((m = re.exec(markdown))) {
      if (m.index > last) parent.appendChild(doc.createTextNode(textOf(markdown.slice(last, m.index))));
      if (m[1]) parent.appendChild(el(doc, "code", null, m[2].trim()));
      else if (m[5]) parent.appendChild(el(doc, "strong", null, textOf(m[5])));
      else if (/^https?:\/\//i.test(m[4])) {
        parent.appendChild(root.GuidedPRExt.externalLink(doc, null, textOf(m[3]), m[4]));
      } else parent.appendChild(doc.createTextNode(textOf(m[3])));
      last = re.lastIndex;
    }
    if (last < markdown.length) parent.appendChild(doc.createTextNode(textOf(markdown.slice(last))));
    return parent;
  }

  function slug(value) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }

  function rangeLabel(ref) {
    if (ref.wholeFile || ref.end === Infinity) return "All changes";
    return ref.start === ref.end ? "Line " + ref.start : "Lines " + ref.start + "\u2013" + ref.end;
  }

  function diffStat(doc, add, del) {
    var stat = el(doc, "span", "gpr-diffstat");
    stat.appendChild(el(doc, "span", "gpr-add", "+" + add));
    stat.appendChild(el(doc, "span", "gpr-del", "\u2212" + del));
    return stat;
  }

  var EXPAND_STEP = 20;
  var IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|ico|avif|tiff?)$/i;
  var LAYOUT_KEY = "gpr:diff-layout";

  function icon(doc, name) {
    return root.GuidedPRIcons ? root.GuidedPRIcons.icon(doc, name) : doc.createTextNode("");
  }

  function readLayout() {
    try { return root.localStorage.getItem(LAYOUT_KEY) === "split" ? "split" : "unified"; } catch (e) { return "unified"; }
  }

  /* ---------- rows ---------- */

  /* addButton: the "+" that opens a review comment on this line, or null.
     highlighted: the line's text with the platform's syntax highlighting
     (a fragment), or null for plain text. */
  function codeCell(doc, kind, text, addButton, highlighted) {
    var code = el(doc, "td", "gpr-code");
    if (addButton) code.appendChild(addButton);
    code.appendChild(el(doc, "span", "gpr-marker", Core.lineSide({ kind: kind })));
    code.appendChild(highlighted || doc.createTextNode(text));
    return code;
  }

  /* row: { kind, text, oldLine, newLine, expanded, highlight(row) } */
  function unifiedRow(doc, row, addButton, highlight) {
    var tr = el(doc, "tr", "gpr-line gpr-" + row.kind + (row.expanded ? " gpr-expanded" : ""));
    tr.appendChild(el(doc, "td", "gpr-num", row.oldLine != null ? String(row.oldLine) : ""));
    tr.appendChild(el(doc, "td", "gpr-num", row.newLine != null ? String(row.newLine) : ""));
    tr.appendChild(codeCell(doc, row.kind, row.text, addButton, highlight && highlight(row)));
    return tr;
  }

  function splitHalf(doc, tr, row, side, addButton, highlight) {
    if (!row) {
      tr.appendChild(el(doc, "td", "gpr-num gpr-empty"));
      tr.appendChild(el(doc, "td", "gpr-code gpr-empty"));
      return;
    }
    var num = side === "old" ? row.oldLine : row.newLine;
    var numCell = el(doc, "td", "gpr-num gpr-" + row.kind, num != null ? String(num) : "");
    var code = codeCell(doc, row.kind, row.text, addButton, highlight && highlight(row));
    code.className += " gpr-" + row.kind;
    tr.appendChild(numCell);
    tr.appendChild(code);
  }

  function splitRow(doc, left, right, expanded, buttons, highlight) {
    var tr = el(doc, "tr", "gpr-line gpr-split-row" + (expanded ? " gpr-expanded" : ""));
    splitHalf(doc, tr, left, "old", buttons && buttons.left, highlight);
    splitHalf(doc, tr, right, "new", buttons && buttons.right, highlight);
    return tr;
  }

  /* ---------- review comments ---------- */

  /* The platform's rendered comment HTML (from its API), minus anything
     active. Sanitised once per comment; renders clone it. */
  var renderedBodies = new WeakMap();
  function commentBody(doc, comment) {
    var box = el(doc, "div", "gpr-comment-body markdown-body");
    if (!comment.bodyHtml) {
      box.appendChild(el(doc, "p", null, comment.body || ""));
      return box;
    }
    if (!renderedBodies.has(comment)) renderedBodies.set(comment, Ext.sanitizeHtml(doc, comment.bodyHtml));
    Array.prototype.forEach.call(renderedBodies.get(comment).childNodes, function (node) { box.appendChild(node.cloneNode(true)); });
    return box;
  }

  function relativeTime(iso) {
    var t = Date.parse(iso || "");
    if (!t) return "";
    var s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago";
    if (s < 86400 * 30) return Math.floor(s / 86400) + "d ago";
    return new Date(t).toISOString().slice(0, 10);
  }

  /* A comment form: a text area with Cancel and a submit button. state:
     { draft, busy, error }, kept by the card so a re-render keeps it.
     send(body) -> Promise posts it; close() drops the form; rerender()
     shows the busy and error states. */
  function commentForm(doc, state, labels, send, close, rerender) {
    var form = el(doc, "div", "gpr-comment-form");
    var area = el(doc, "textarea", "gpr-input gpr-comment-input");
    area.rows = 4;
    area.placeholder = labels.placeholder;
    area.setAttribute("aria-label", labels.placeholder);
    area.value = state.draft || "";
    area.disabled = !!state.busy;
    area.addEventListener("input", function () { state.draft = area.value; });
    area.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(); }
      else if (event.key === "Escape") { event.preventDefault(); discard(); }
    });
    form.appendChild(area);
    var actions = el(doc, "div", "gpr-comment-actions");
    actions.appendChild(el(doc, "span", "gpr-comment-status" + (state.error ? " gpr-comment-error" : ""),
      state.busy ? labels.busy : state.error || ""));
    var cancel = el(doc, "button", "gpr-button gpr-button-sm", "Cancel");
    cancel.type = "button";
    cancel.disabled = !!state.busy;
    cancel.addEventListener("click", discard);
    actions.appendChild(cancel);
    var ok = el(doc, "button", "gpr-button gpr-button-sm gpr-button-primary gpr-comment-submit", labels.submit);
    ok.type = "button";
    ok.disabled = !!state.busy;
    ok.addEventListener("click", submit);
    actions.appendChild(ok);
    form.appendChild(actions);
    // Typed text goes only when the reviewer says so, as on GitHub.
    function discard() {
      var win = doc.defaultView;
      if (area.value.trim() && win && !win.confirm("Discard this comment?")) { area.focus(); return; }
      close();
    }
    function submit() {
      if (state.busy) return;
      if (!area.value.trim()) { area.focus(); return; }
      state.draft = area.value;
      state.busy = true;
      state.error = null;
      rerender();
      send(state.draft).then(close, function (error) {
        state.busy = false;
        state.error = error.message;
        rerender();
      });
    }
    return form;
  }

  /* Without the local helper: how to comment instead. */
  function helperNote(doc, ctx, file, target) {
    var note = el(doc, "div", "gpr-comment-note");
    note.appendChild(doc.createTextNode("Commenting from the Guide uses the local helper and your " +
      (ctx.platform ? ctx.platform.cli : "CLI") + " login: run native/install.sh once. Or "));
    var link = el(doc, "a", null, "comment in " + root.GuidedPRExt.term("files"));
    link.href = ctx.fileLink(file, target.side, target.line) || "#";
    note.appendChild(link);
    note.appendChild(doc.createTextNode(". "));
    note.appendChild(root.GuidedPRExt.settingsLink(doc, "Check your setup"));
    return note;
  }

  /* ---------- file card ---------- */

  /* One file of one block, GitHub style: header, then the block's lines
     with "expand" rows for everything in between, in unified or split
     layout. Unchanged lines outside the diff come from the file at the
     head commit, loaded on the first expand.
     ctx: { layout(), loadFile(file) -> Promise<string[]>, rawUrl(sha, path), blobUrl(sha, path), headSha, baseSha } */
  function DiffCard(doc, ctx, file, claimed, options) {
    this.doc = doc;
    this.ctx = ctx;
    this.file = file;
    this.claimed = claimed;
    this.options = options;
    this.gaps = Core.fileGaps(file);
    this.shownLines = {};
    this.shownGaps = {};
    this.content = null;
    this.contentFailed = false;
    this.form = null;       // open new-comment form: { key, draft, busy, error }
    this.replies = {};      // open reply forms by thread root id: { draft, busy, error }
    // What was expanded, kept across views of this diff (options.kept).
    var kept = this.kept = options.kept || null;
    if (kept) {
      this.shownLines = kept.shownLines || (kept.shownLines = {});
      this.shownGaps = kept.shownGaps || (kept.shownGaps = {});
      this.content = kept.content || null;
      this.showAll = !!kept.showAll;
    }
    var self = this;
    Core.withContext(file, claimed, CONTEXT_LINES).forEach(function (i) { self.shownLines[i] = true; });
    this.element = el(doc, "div", "gpr-file");
    this.element.appendChild(this.header());
    this.body = el(doc, "div", "gpr-file-body");
    this.element.appendChild(this.body);
    this.render();
  }

  /* A path that breaks only after its slashes. */
  function pathText(doc, path) {
    var span = el(doc, "span", "gpr-file-path");
    span.title = path;
    String(path).split("/").forEach(function (part, i, parts) {
      span.appendChild(doc.createTextNode(part + (i < parts.length - 1 ? "/" : "")));
      if (i < parts.length - 1) span.appendChild(doc.createElement("wbr"));
    });
    return span;
  }

  var STATUS_LABEL = { added: "Added", removed: "Deleted", renamed: "Renamed" };

  DiffCard.prototype.header = function () {
    var doc = this.doc;
    var file = this.file;
    var options = this.options;
    var header = el(doc, "div", "gpr-file-header");
    var lines = this.claimed.map(function (i) { return file.lines[i]; });
    if (file.status === "renamed" && file.oldPath && file.oldPath !== file.path) {
      var names = el(doc, "span", "gpr-file-names");
      names.appendChild(pathText(doc, file.oldPath));
      names.appendChild(el(doc, "span", "gpr-file-arrow", "\u2192"));
      names.appendChild(pathText(doc, file.path));
      header.appendChild(names);
    } else {
      header.appendChild(pathText(doc, file.path));
    }
    if (STATUS_LABEL[file.status]) header.appendChild(el(doc, "span", "gpr-range", STATUS_LABEL[file.status]));
    else if (file.binary) header.appendChild(el(doc, "span", "gpr-range", "Binary"));
    if (!file.binary) header.appendChild(diffStat(doc,
      lines.filter(function (l) { return l.kind === "addition"; }).length,
      lines.filter(function (l) { return l.kind === "deletion"; }).length));
    if (options.label) header.appendChild(el(doc, "span", "gpr-range", options.label));
    if (this.ctx.filesHref) {
      var link = el(doc, "a", "gpr-file-link", "View in " + root.GuidedPRExt.term("files"));
      var first = lines.filter(function (l) { return l.newLine != null; })[0];
      link.href = this.ctx.fileLink(file, "RIGHT", first ? first.newLine : null);
      header.appendChild(link);
    }
    return header;
  };

  /* Everything the card could show, in file order: diff lines ("l"),
     unchanged lines from the file ("g"), and an unknown-length tail ("u")
     until the file is loaded. */
  DiffCard.prototype.atoms = function () {
    var self = this;
    var list = [];
    var gaps = this.contentFailed ? [] : this.gaps;
    var gi = 0;
    function pushGap(gap) {
      var count = gap.count;
      if (count == null && self.content) count = Math.max(0, self.content.length - gap.newStart + 1);
      if (count == null) { list.push({ t: "u", gap: gap, key: "u" + gap.id }); return; }
      for (var k = 0; k < count; k++) list.push({ t: "g", gap: gap, k: k, key: "g" + gap.id + ":" + k });
    }
    this.file.lines.forEach(function (line, i) {
      while (gi < gaps.length && gaps[gi].before === i) pushGap(gaps[gi++]);
      list.push({ t: "l", i: i, key: "l" + i });
    });
    while (gi < gaps.length) pushGap(gaps[gi++]);
    return list;
  };

  DiffCard.prototype.shown = function (atom) {
    if (atom.t === "l") return !!this.shownLines[atom.i];
    if (atom.t === "g") return !!(this.shownGaps[atom.gap.id] && this.shownGaps[atom.gap.id][atom.k]);
    return false;
  };

  DiffCard.prototype.rowFor = function (atom) {
    if (atom.t === "l") {
      var line = this.file.lines[atom.i];
      return { kind: line.kind, text: line.text, oldLine: line.oldLine, newLine: line.newLine, hunk: line.hunk };
    }
    var newLine = atom.gap.newStart + atom.k;
    return { kind: "context", text: this.content ? (this.content[newLine - 1] || "") : "", oldLine: atom.gap.oldStart + atom.k, newLine: newLine, expanded: true };
  };

  /* Reveal hidden lines next to an anchor: "down" shows the first lines
     after `prevKey`, "up" the last lines before `nextKey`, "all" the whole
     hidden stretch. Loads the file first when the stretch needs it. */
  DiffCard.prototype.expand = function (dir, prevKey, nextKey) {
    var self = this;
    var atoms = this.atoms();
    var start = 0;
    var end = atoms.length;
    atoms.forEach(function (a, idx) {
      if (a.key === prevKey) start = idx + 1;
      if (a.key === nextKey) end = idx;
    });
    var run = atoms.slice(start, end).filter(function (a) { return !self.shown(a); });
    var needsFile = run.some(function (a) { return a.t !== "l"; });
    if (needsFile && !this.content && !this.contentFailed) {
      this.loading = true;
      this.render();
      this.ctx.loadFile(this.file).then(function (lines) {
        self.content = lines;
        if (self.kept) self.kept.content = lines;
      }, function () {
        self.contentFailed = true;
      }).then(function () {
        self.loading = false;
        self.expand(dir, prevKey, nextKey);
      });
      return;
    }
    run = run.filter(function (a) { return a.t !== "u"; });
    var pick = dir === "all" || run.length <= EXPAND_STEP ? run
      : dir === "down" ? run.slice(0, EXPAND_STEP) : run.slice(run.length - EXPAND_STEP);
    pick.forEach(function (a) {
      if (a.t === "l") self.shownLines[a.i] = true;
      else (self.shownGaps[a.gap.id] = self.shownGaps[a.gap.id] || {})[a.k] = true;
    });
    this.render();
  };

  DiffCard.prototype.expander = function (run, prev, next, split) {
    var doc = this.doc;
    var self = this;
    var known = run.filter(function (a) { return a.t !== "u"; }).length;
    var unknown = run.some(function (a) { return a.t === "u"; });
    var buttons = [];
    if (!prev) buttons.push(!unknown && known <= EXPAND_STEP ? "all" : "up");
    else if (!next) buttons.push(!unknown && known <= EXPAND_STEP ? "all" : "down");
    else if (known > EXPAND_STEP) buttons.push("down", "up");
    else buttons.push("all");
    var tr = el(doc, "tr", "gpr-expander");
    var nums = el(doc, "td", "gpr-num gpr-expander-buttons");
    nums.colSpan = split ? 1 : 2;
    var labels = { up: "Expand up", down: "Expand down", all: "Expand all" };
    var icons = { up: "fold-up", down: "fold-down", all: "unfold" };
    buttons.forEach(function (dir) {
      var b = el(doc, "button", "gpr-expand");
      b.type = "button";
      b.title = labels[dir] + (known && !unknown ? " (" + known + " hidden " + (known === 1 ? "line" : "lines") + ")" : "");
      b.setAttribute("aria-label", b.title);
      b.disabled = !!self.loading;
      b.appendChild(icon(doc, icons[dir]));
      b.addEventListener("click", function () { self.expand(dir, prev && prev.key, next && next.key); });
      nums.appendChild(b);
    });
    tr.appendChild(nums);
    var text = "";
    if (next && next.t === "l") {
      var hunk = self.file.lines[next.i].hunk;
      if (!prev || prev.t !== "l" || self.file.lines[prev.i].hunk !== hunk) text = hunk.text;
    }
    var code = el(doc, "td", "gpr-code gpr-expander-text", self.loading ? "Loading\u2026" : text);
    if (split) code.colSpan = 3;
    tr.appendChild(code);
    return tr;
  };

  /* The textarea being typed in, if it is in this card: renders rebuild
     the card (threads arrive, highlighting loads), so focus and caret are
     put back. */
  DiffCard.prototype.focusedDraft = function () {
    var active = this.doc.activeElement;
    if (!active || active.tagName !== "TEXTAREA" || !this.body.contains(active)) return null;
    var thread = active.closest("[data-thread]");
    return {
      selector: thread ? '[data-thread="' + thread.getAttribute("data-thread") + '"] textarea' : ".gpr-thread-new textarea",
      start: active.selectionStart, end: active.selectionEnd,
    };
  };

  DiffCard.prototype.render = function () {
    var focused = this.focusedDraft();
    this.draw();
    if (!focused) return;
    var area = this.body.querySelector(focused.selector);
    if (!area) return;
    area.focus();
    try { area.setSelectionRange(focused.start, focused.end); } catch (e) {}
  };

  DiffCard.prototype.draw = function () {
    var doc = this.doc;
    var self = this;
    this.body.textContent = "";
    if (this.file.binary) { this.body.appendChild(this.binaryPreview()); return; }
    if (!this.claimed.length) {
      var pureRename = this.file.status === "renamed" && !this.file.lines.length;
      this.body.appendChild(el(doc, "p", "gpr-file-note", pureRename ? "Renamed without changes." : "No changed lines fall in this range."));
      return;
    }
    var split = this.ctx.layout() === "split";
    var atoms = this.atoms();
    // Visible atoms and the hidden stretches between them, in order.
    var items = [];
    var run = [];
    var prev = null;
    // A single hidden line shows itself: its expand row would be as tall.
    function endRun(next) {
      if (run.length === 1 && run[0].t !== "u" && (run[0].t === "l" || self.content)) items.push({ atom: run[0] });
      else if (run.length) items.push({ run: run, prev: prev, next: next });
      run = [];
    }
    atoms.forEach(function (a) {
      if (self.shown(a)) {
        endRun(a);
        items.push({ atom: a });
        prev = a;
      } else {
        run.push(a);
      }
    });
    endRun(null);

    var scroller = el(doc, "div", "gpr-diff-scroll" + (this.ctx.platform && this.ctx.platform.diffClasses ? " " + this.ctx.platform.diffClasses : ""));
    var highlight = function (row) { return self.ctx.highlight ? self.ctx.highlight(self.file.path, row) : null; };
    var table = el(doc, "table", "gpr-diff" + (split ? " gpr-diff-split" : ""));
    if (split) {
      var cols = el(doc, "colgroup");
      ["gpr-col-num", "gpr-col-code", "gpr-col-num", "gpr-col-code"].forEach(function (c) { cols.appendChild(el(doc, "col", c)); });
      table.appendChild(cols);
    }
    var tbody = el(doc, "tbody");
    var pending = []; // split: a run of changed lines to pair up
    // Split: a row's left half comments on the base side, its right half
    // on the head side.
    function splitPair(left, right) {
      var lt = left ? self.targets(left).filter(function (t) { return t.side === "LEFT"; })[0] : null;
      var rt = right ? self.targets(right).filter(function (t) { return t.side === "RIGHT"; })[0] : null;
      tbody.appendChild(splitRow(doc, left, right, (left || right).expanded, { left: self.addButton(lt), right: self.addButton(rt) }, highlight));
      self.annotations(tbody, [lt, rt].filter(Boolean), 4);
    }
    function flush() {
      var dels = pending.filter(function (r) { return r.kind === "deletion"; });
      var adds = pending.filter(function (r) { return r.kind === "addition"; });
      for (var n = 0; n < Math.max(dels.length, adds.length); n++) splitPair(dels[n], adds[n]);
      pending = [];
    }
    items.forEach(function (item) {
      if (item.run) {
        if (split) flush();
        tbody.appendChild(self.expander(item.run, item.prev, item.next, split));
        return;
      }
      var row = self.rowFor(item.atom);
      if (!split) {
        var targets = self.targets(row);
        // One "+" per row: the head side, or the base side for deletions.
        tbody.appendChild(unifiedRow(doc, row, self.addButton(targets[targets.length - 1]), highlight));
        self.annotations(tbody, targets, 3);
        return;
      }
      if (row.kind === "addition" || row.kind === "deletion") { pending.push(row); return; }
      flush();
      splitPair(row, row);
    });
    if (split) flush();
    this.collapse(tbody, split ? 4 : 3);
    table.appendChild(tbody);
    scroller.appendChild(table);
    this.body.appendChild(scroller);
  };

  /* A very long excerpt (a generated file) shows its start and a button
     for the rest, unless a review thread is further down. */
  var COLLAPSE_ROWS = 400;
  var COLLAPSED_ROWS = 100;
  DiffCard.prototype.collapse = function (tbody, colspan) {
    var rows = Array.prototype.slice.call(tbody.rows);
    if (this.showAll || rows.length <= COLLAPSE_ROWS) return;
    var rest = rows.slice(COLLAPSED_ROWS);
    if (rest.some(function (r) { return r.classList.contains("gpr-annotation-row"); })) return;
    var self = this;
    var lines = rest.filter(function (r) { return r.classList.contains("gpr-line") || r.classList.contains("gpr-split-row"); }).length;
    rest.forEach(function (r) { r.remove(); });
    var tr = el(this.doc, "tr", "gpr-collapsed");
    var td = el(this.doc, "td");
    td.colSpan = colspan;
    var more = el(this.doc, "button", "gpr-button gpr-button-sm", "Show " + lines + " more lines");
    more.type = "button";
    more.addEventListener("click", function () {
      self.showAll = true;
      if (self.kept) self.kept.showAll = true;
      self.render();
    });
    td.appendChild(more);
    tr.appendChild(td);
    tbody.appendChild(tr);
  };

  /* Where a review comment on this row goes: GitHub's API takes a line of
     the diff on one side (LEFT: the base, RIGHT: the head). Only lines of
     the diff itself; expanded unchanged lines are not commentable. */
  DiffCard.prototype.targets = function (row) {
    if (row.expanded) return [];
    var path = this.file.path;
    var out = [];
    if (row.kind === "deletion" || row.kind === "context") {
      if (row.oldLine != null) out.push({ path: path, side: "LEFT", line: row.oldLine, key: "L" + row.oldLine });
    }
    if (row.kind === "addition" || row.kind === "context") {
      if (row.newLine != null) out.push({ path: path, side: "RIGHT", line: row.newLine, key: "R" + row.newLine });
    }
    return out;
  };

  DiffCard.prototype.addButton = function (target) {
    if (!target || !this.ctx.comments) return null;
    // Signed out, or the page and the CLI are different users: no "+".
    var posting = this.ctx.comments.posting ? this.ctx.comments.posting() : { ok: true };
    if (posting.reason === "signed-out" || posting.reason === "mismatch") return null;
    var self = this;
    var button = el(this.doc, "button", "gpr-add-comment");
    button.type = "button";
    button.title = "Comment on line " + target.line;
    button.setAttribute("aria-label", "Comment on line " + target.line + (target.side === "LEFT" ? " (before)" : ""));
    button.appendChild(icon(this.doc, "plus"));
    button.addEventListener("click", function (event) {
      event.preventDefault();
      if (!self.form || self.form.key !== target.key) self.form = { key: target.key, draft: "", busy: false, error: null };
      self.render();
      var area = self.body.querySelector(".gpr-thread-new textarea");
      if (area) area.focus();
    });
    return button;
  };

  /* Threads and the open form below a row: one full-width table row. */
  DiffCard.prototype.annotations = function (tbody, targets, colspan) {
    var comments = this.ctx.comments;
    if (!comments) return;
    var doc = this.doc;
    var self = this;
    var threads = [];
    targets.forEach(function (t) { threads = threads.concat(comments.threads.at(t.path, t.side, t.line)); });
    var open = this.form && targets.filter(function (t) { return t.key === self.form.key; })[0];
    if (!threads.length && !open) return;
    var tr = el(doc, "tr", "gpr-annotation-row");
    var td = el(doc, "td", "gpr-annotation");
    td.colSpan = colspan;
    threads.forEach(function (thread) { td.appendChild(self.thread(thread)); });
    if (open) td.appendChild(this.newCommentForm(open));
    tr.appendChild(td);
    tbody.appendChild(tr);
  };

  DiffCard.prototype.thread = function (thread) {
    var doc = this.doc;
    var self = this;
    var comments = this.ctx.comments;
    var box = el(doc, "div", "gpr-thread");
    box.setAttribute("data-thread", String(thread.root.id));
    [thread.root].concat(thread.replies).forEach(function (c) {
      var item = el(doc, "div", "gpr-comment" + (c.avatarUrl ? " gpr-comment-with-avatar" : ""));
      if (c.avatarUrl) {
        var avatar = el(doc, "img", "gpr-avatar");
        avatar.src = c.avatarUrl;
        avatar.alt = "";
        avatar.loading = "lazy";
        avatar.referrerPolicy = "no-referrer";
        item.appendChild(avatar);
      }
      var head = el(doc, "div", "gpr-comment-header");
      // The platform's own way of naming the author: GitLab shows the
      // name and @username, GitHub the login.
      head.appendChild(el(doc, "strong", "gpr-comment-author", c.authorName || c.author || "unknown"));
      if (c.authorName && c.author) head.appendChild(el(doc, "span", "gpr-muted gpr-comment-username", "@" + c.author));
      var when = c.url ? root.GuidedPRExt.externalLink(doc, "gpr-muted gpr-comment-time", relativeTime(c.createdAt), c.url)
        : el(doc, "span", "gpr-muted gpr-comment-time", relativeTime(c.createdAt));
      if (c.createdAt) when.title = c.createdAt;
      // Badges: GitLab's (Author, the role) after the time, at the end of
      // the line as GitLab puts them; GitHub's association before it.
      var badges = c.badges ? c.badges
        : (c.association && c.association !== "NONE" ? [c.association.charAt(0) + c.association.slice(1).toLowerCase()] : []);
      var badgeBox = el(doc, "span", "gpr-comment-badges");
      badges.forEach(function (b) { badgeBox.appendChild(el(doc, "span", "gpr-label", b)); });
      if (badges.length && !c.badges) head.appendChild(badgeBox);
      head.appendChild(when);
      if (badges.length && c.badges) head.appendChild(badgeBox);
      item.appendChild(head);
      item.appendChild(commentBody(doc, c));
      box.appendChild(item);
    });
    var id = thread.root.id;
    var footer = el(doc, "div", "gpr-thread-footer");
    var posting = comments.posting ? comments.posting() : (comments.helper === false ? { reason: "helper" } : { ok: true });
    if (posting.reason === "helper") {
      // Without the helper there is no way to post from here.
      if (thread.root.url) {
        footer.appendChild(root.GuidedPRExt.externalLink(doc, "gpr-button gpr-button-sm", "Reply on " + root.GuidedPRExt.term("site"), thread.root.url));
      }
    } else if (posting.reason === "signed-out") {
      // Like the platform's own threads: posting is for signed-in users.
      var signIn = el(doc, "p", "gpr-muted gpr-thread-signin");
      signIn.appendChild(doc.createTextNode("Please "));
      var link = el(doc, "a", null, "sign in");
      link.href = posting.signIn || "#";
      signIn.appendChild(link);
      signIn.appendChild(doc.createTextNode(" to reply"));
      footer.appendChild(signIn);
    } else if (posting.reason === "mismatch") {
      footer.appendChild(el(doc, "p", "gpr-muted gpr-thread-signin",
        posting.cli + " is signed in as @" + posting.viewer + ", this page as @" + posting.pageUser +
        ": replies from the Guide go out as the " + posting.cli + " user, so they are off. Sign in as the same user to reply here."));
    } else if (this.replies[id]) {
      footer.appendChild(commentForm(doc, this.replies[id], { placeholder: "Reply\u2026", submit: "Reply", busy: "Posting reply\u2026" },
        function (body) { return comments.reply(id, body); },
        function () { delete self.replies[id]; self.render(); },
        function () { self.render(); }));
    } else {
      var replyButton = el(doc, "button", "gpr-button gpr-button-sm gpr-reply", "Reply\u2026");
      replyButton.type = "button";
      replyButton.addEventListener("click", function () {
        self.replies[id] = { draft: "", busy: false, error: null };
        self.render();
        var area = self.body.querySelector('[data-thread="' + id + '"] textarea');
        if (area) area.focus();
      });
      footer.appendChild(replyButton);
    }
    box.appendChild(footer);
    return box;
  };

  DiffCard.prototype.newCommentForm = function (target) {
    var doc = this.doc;
    var self = this;
    var comments = this.ctx.comments;
    var wrap = el(doc, "div", "gpr-thread gpr-thread-new");
    wrap.appendChild(el(doc, "div", "gpr-comment-header gpr-muted",
      "Comment on " + (target.side === "LEFT" ? "the old " : "") + "line " + target.line));
    var close = function () { self.form = null; self.render(); };
    if (comments.helper === false) {
      wrap.appendChild(helperNote(doc, this.ctx, this.file, target));
      var closeButton = el(doc, "button", "gpr-button gpr-button-sm", "Close");
      closeButton.type = "button";
      closeButton.addEventListener("click", close);
      var footer = el(doc, "div", "gpr-comment-actions");
      footer.appendChild(closeButton);
      wrap.appendChild(footer);
      return wrap;
    }
    wrap.appendChild(commentForm(doc, this.form, { placeholder: "Leave a comment", submit: "Comment", busy: "Posting comment\u2026" },
      function (body) {
        if (!comments.headSha) return Promise.reject(new Error("The " + root.GuidedPRExt.term("pr") + "\u2019s head commit is unknown; reload the page."));
        return comments.post({ path: target.path, side: target.side, line: target.line, body: body });
      }, close, function () { self.render(); }));
    return wrap;
  };

  /* Binary files: images side by side (before / after), anything else a
     link to the file, like GitHub's "Binary file not shown". */
  DiffCard.prototype.binaryPreview = function () {
    var doc = this.doc;
    var ctx = this.ctx;
    var file = this.file;
    var wrap = el(doc, "div", "gpr-binary");
    var sides = [];
    if (file.status !== "added" && ctx.baseSha) sides.push({ label: "Before", sha: ctx.baseSha, path: file.oldPath || file.path });
    if (file.status !== "removed" && ctx.headSha) sides.push({ label: "After", sha: ctx.headSha, path: file.path });
    if (IMAGE_RE.test(file.path) && sides.length) {
      wrap.classList.add("gpr-binary-images");
      sides.forEach(function (side) {
        var figure = el(doc, "figure", "gpr-binary-side gpr-binary-" + side.label.toLowerCase());
        if (sides.length > 1) figure.appendChild(el(doc, "figcaption", null, side.label));
        var link = root.GuidedPRExt.externalLink(doc, "gpr-binary-frame", null, ctx.blobUrl(side.sha, side.path));
        var img = doc.createElement("img");
        img.alt = side.label + ": " + side.path;
        img.loading = "lazy";
        img.src = ctx.rawUrl(side.sha, side.path);
        img.addEventListener("error", function () {
          link.textContent = "";
          link.appendChild(el(doc, "span", "gpr-file-note", "Image could not be loaded \u2014 open the file."));
        });
        link.appendChild(img);
        figure.appendChild(link);
        wrap.appendChild(figure);
      });
      return wrap;
    }
    wrap.appendChild(icon(doc, "file"));
    wrap.appendChild(el(doc, "span", "gpr-file-note", "Binary file not shown."));
    var last = sides[sides.length - 1];
    if (last) {
      wrap.appendChild(root.GuidedPRExt.externalLink(doc, "gpr-file-link", "View file", ctx.blobUrl(last.sha, last.path)));
    }
    return wrap;
  };

  /* Several refs of one block that name the same file become one card. */
  function mergeRefs(refs) {
    var out = [];
    var byFile = {};
    refs.forEach(function (resolved) {
      if (!resolved.file) { out.push(resolved); return; }
      var entry = byFile[resolved.file.index];
      if (!entry) {
        entry = byFile[resolved.file.index] = { file: resolved.file, refs: [], indexes: {} };
        out.push(entry);
      }
      entry.refs.push(resolved.ref);
      resolved.indexes.forEach(function (i) { entry.indexes[i] = true; });
    });
    return out.map(function (entry) {
      if (!entry.refs) return entry;
      var whole = entry.refs.some(function (r) { return r.wholeFile || r.end === Infinity; });
      return {
        file: entry.file,
        indexes: Object.keys(entry.indexes).map(Number).sort(function (a, b) { return a - b; }),
        label: whole ? "All changes" : entry.refs.slice().sort(function (a, b) { return a.start - b.start; })
          .map(function (r, n) { return n ? rangeLabel(r).replace(/^Lines? /, "") : rangeLabel(r); }).join(", "),
      };
    });
  }

  /* Toolbar menu like the Files changed gear: Layout · Unified / Split. */
  function layoutMenu(doc, current, onChange) {
    var button = root.GuidedPRExt.button(doc, "gpr-button gpr-button-sm gpr-button-icon");
    button.title = "Diff view settings";
    button.setAttribute("aria-label", "Diff view settings");
    button.appendChild(icon(doc, "gear"));
    var menu = el(doc, "div", "gpr-menu");
    menu.appendChild(el(doc, "div", "gpr-menu-heading", "Layout"));
    var wrap = root.GuidedPRExt.dropdown(doc, null, button, menu);
    var items = {};
    ["unified", "split"].forEach(function (mode) {
      var item = root.GuidedPRExt.button(doc, "gpr-menu-item", null, function () {
        set(mode);
        onChange(mode);
        wrap.close();
      });
      item.setAttribute("role", "menuitemradio");
      var check = el(doc, "span", "gpr-menu-check");
      check.appendChild(icon(doc, "check"));
      item.appendChild(check);
      item.appendChild(el(doc, "span", null, mode === "unified" ? "Unified" : "Split"));
      items[mode] = item;
      menu.appendChild(item);
    });
    function set(mode) {
      Object.keys(items).forEach(function (m) { items[m].setAttribute("aria-checked", String(m === mode)); });
    }
    set(current);
    return wrap;
  }

  function reviewedKey(prKey, sha, blockTitle) {
    return "gpr:reviewed:" + prKey + ":" + (sha || "unknown") + ":" + blockTitle;
  }

  function readReviewed(key) {
    try { return root.localStorage.getItem(key) === "1"; } catch (e) { return false; }
  }

  function writeReviewed(key, on) {
    try { root.localStorage.setItem(key, on ? "1" : "0"); } catch (e) {}
  }

  /* Where a block's top lands when scrolled to: the top of the area that
     scrolls, plus the block's scroll-margin (room for sticky headers). */
  function blockLine(section) {
    var win = section.ownerDocument.defaultView;
    var box = root.GuidedPRExt.scrollParent(section);
    var margin = parseFloat(win.getComputedStyle(section).scrollMarginTop);
    return (box ? root.GuidedPRExt.scrollTopEdge(box) : 0) + (isNaN(margin) ? 0 : margin);
  }

  var LINE_SLACK = 12;

  /* The block at the top: the last one that starts above that line. */
  function currentBlock(blocks, line) {
    var current = 0;
    blocks.forEach(function (b, i) { if (b.section.getBoundingClientRect().top <= line + LINE_SLACK) current = i; });
    return current;
  }

  /* Keys while the Guide is open, like GitHub's file navigation: j / k for
     the next / previous block, x to mark the current block reviewed (and
     move on). The outline marks the block in view. Listeners go away with
     the view. */
  function keyboard(doc, view, blocks) {
    var win = doc.defaultView;
    if (!win) return function () {};
    function go(index) {
      var target = blocks[Math.max(0, Math.min(blocks.length - 1, index))];
      target.section.scrollIntoView({ block: "start", behavior: "smooth" });
      mark(blocks.indexOf(target));
    }
    var marked = -1;
    function mark(index) {
      if (index === marked) return;
      blocks.forEach(function (b, i) { b.item.classList.toggle("gpr-outline-current", i === index); });
      marked = index;
    }
    function stop() {
      doc.removeEventListener("keydown", onKey, true);
      doc.removeEventListener("scroll", onScroll, true);
    }
    function alive() {
      if (view.isConnected) return true;
      stop();
      return false;
    }
    function onKey(event) {
      if (!alive() || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      var target = event.target;
      // Text fields and our menus (version, layout) keep their keys.
      if (target && target.closest && target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], .gpr-menu-wrap")) return;
      var key = event.key;
      if (key !== "j" && key !== "k" && key !== "x") return;
      var line = blockLine(blocks[0].section);
      var current = currentBlock(blocks, line);
      var top = blocks[current].section.getBoundingClientRect().top;
      if (key === "j") go(top > line + LINE_SLACK ? current : current + 1);
      else if (key === "k") go(top < line - LINE_SLACK ? current : current - 1);
      else {
        var box = blocks[current].checkbox;
        box.checked = !box.checked;
        box.dispatchEvent(new win.Event("change", { bubbles: true }));
        if (box.checked && current + 1 < blocks.length) go(current + 1);
      }
      event.preventDefault();
      event.stopPropagation();
    }
    var pending = false;
    function onScroll() {
      if (pending || !alive()) return;
      pending = true;
      var update = function () { pending = false; mark(currentBlock(blocks, blockLine(blocks[0].section))); };
      // Called on win: unbound, Firefox throws (and pending would stay set).
      if (win.requestAnimationFrame) win.requestAnimationFrame(update);
      else win.setTimeout(update, 16);
    }
    doc.addEventListener("keydown", onKey, true);
    // Captured: the window's scroll and a panel's (GitLab) alike.
    doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return stop;
  }

  /* selection: Core.selectVersion result for "guide".
     files: Core.parseUnifiedDiff result for the PR.
     options: { pr, platform (adapter: links to Files changed, raw files),
                headSha, baseSha, prKey, filesHref, actions,
                comments (GuidedPRComments model: review threads, posting) } */
  function buildGuideView(doc, selection, files, options) {
    options = options || {};
    var guide = selection.active.guide;
    var plan = Core.planGuide(guide, files);
    var view = root.GuidedPRTabs.panel(doc, "guide");
    var layoutMode = readLayout();
    view.classList.toggle("gpr-layout-split", layoutMode === "split");
    var cards = [];
    var disposers = [];
    var fileCache = {};
    var platform = options.platform || null;
    var highlights = null; // the platform's highlighted diff lines, once loaded
    var parsed = {}; // their parsed lines (fragments, or null: text differs)
    var ctx = {
      headSha: options.headSha,
      baseSha: options.baseSha,
      comments: options.comments || null,
      platform: platform,
      filesHref: options.filesHref || null,
      layout: function () { return layoutMode; },
      // A diff line with the platform's syntax highlighting (a fragment),
      // or null: expanded lines, before they load, or when the text differs
      // from the diff's (another head).
      highlight: function (path, row) {
        if (!highlights || row.expanded || row.kind === "hunk") return null;
        var side = row.kind === "deletion" ? "old" : "new";
        var number = side === "old" ? row.oldLine : row.newLine;
        var key = path + "\n" + side + "\n" + number;
        if (!(key in parsed)) {
          var html = highlights[path] && highlights[path][side][number];
          var fragment = html == null ? null : root.GuidedPRExt.highlightedLine(doc, html, row.text);
          parsed[key] = fragment && fragment.textContent === row.text ? fragment : null;
        }
        return parsed[key] ? parsed[key].cloneNode(true) : null;
      },
      // A line in Files changed (side LEFT/RIGHT; no line: the file).
      fileLink: function (file, side, line) {
        if (!ctx.filesHref) return null;
        return platform ? platform.fileLink(ctx.filesHref, file, side, line) : ctx.filesHref;
      },
      rawUrl: function (sha, path) { return platform.rawUrl(options.pr, sha, path); },
      blobUrl: function (sha, path) { return platform.blobUrl(options.pr, sha, path); },
      // The file at the head commit, for expanding unchanged lines.
      loadFile: function (file) {
        if (!options.headSha || !platform || !options.pr) return Promise.reject(new Error("unknown commit"));
        if (!fileCache[file.path]) {
          fileCache[file.path] = fetch(ctx.rawUrl(options.headSha, file.path), { credentials: "same-origin" })
            .then(function (res) {
              if (!res.ok) throw new Error("HTTP " + res.status);
              return res.text();
            })
            .then(function (text) {
              var lines = text.split("\n");
              if (lines.length && lines[lines.length - 1] === "") lines.pop();
              return lines.map(function (l) { return l.replace(/\r$/, ""); });
            });
          fileCache[file.path].catch(function () { delete fileCache[file.path]; });
        }
        return fileCache[file.path];
      },
    };
    function card(file, indexes, cardOptions) {
      if (options.kept) {
        var keptKey = [options.headSha || "", file.path, cardOptions.label || "", indexes[0], indexes[indexes.length - 1]].join("|");
        cardOptions = Object.assign({ kept: options.kept[keptKey] || (options.kept[keptKey] = {}) }, cardOptions);
      }
      var c = new DiffCard(doc, ctx, file, indexes, cardOptions);
      cards.push(c);
      return c.element;
    }

    // Toolbar, like the Files changed toolbar: what this is and progress.
    var toolbar = el(doc, "div", "gpr-toolbar");
    var title = el(doc, "div", "gpr-toolbar-title");
    title.appendChild(el(doc, "strong", null, "Review Guide"));
    title.appendChild(el(doc, "span", "gpr-muted",
      plan.blocks.length + (plan.blocks.length === 1 ? " block" : " blocks") +
      " \u00B7 by @" + (selection.active.author || "unknown")));
    toolbar.appendChild(title);
    var progress = el(doc, "div", "gpr-toolbar-progress");
    if (plan.total) {
      var pct = Math.round((plan.covered / plan.total) * 100);
      var meter = el(doc, "span", "gpr-meter");
      var fill = el(doc, "span", "gpr-meter-fill");
      fill.style.width = pct + "%";
      meter.appendChild(fill);
      progress.appendChild(meter);
      progress.appendChild(el(doc, "span", "gpr-muted gpr-coverage",
        pct + "% of changed lines assigned (" + plan.covered + "/" + plan.total + ")"));
    }
    var reviewedCount = el(doc, "span", "gpr-muted gpr-reviewed-count");
    progress.appendChild(reviewedCount);
    var layoutPicker = layoutMenu(doc, layoutMode, function (mode) {
      layoutMode = mode;
      try { root.localStorage.setItem(LAYOUT_KEY, mode); } catch (e) {}
      view.classList.toggle("gpr-layout-split", mode === "split");
      cards.forEach(function (c) { c.render(); });
    });
    disposers.push(layoutPicker.gprDispose);
    progress.appendChild(layoutPicker);
    if (options.actions) progress.appendChild(options.actions);
    toolbar.appendChild(progress);
    view.appendChild(toolbar);
    // Why no line offers a "+" when the page and the CLI are different users.
    var commentNote = el(doc, "p", "gpr-muted gpr-posting-note");
    commentNote.hidden = true;
    view.appendChild(commentNote);
    function updateCommentNote() {
      var posting = ctx.comments && ctx.comments.posting ? ctx.comments.posting() : { ok: true };
      commentNote.hidden = posting.reason !== "mismatch";
      commentNote.textContent = commentNote.hidden ? "" : "Commenting from the Guide is off: " + posting.cli + " is signed in as @" + posting.viewer +
        ", this page as @" + posting.pageUser + ". Sign in as the same user to comment here.";
    }

    if (guide.commit && options.headSha && guide.commit !== options.headSha &&
        options.headSha.indexOf(guide.commit) !== 0) {
      view.appendChild(el(doc, "div", "gpr-flash gpr-flash-warn",
        "This Guide was written for commit " + guide.commit.slice(0, 7) +
        ", but the " + root.GuidedPRExt.term("pr") + " is now at " + options.headSha.slice(0, 7) +
        ". Line ranges may be out of date."));
    }

    var layout = el(doc, "div", "gpr-guide-layout");
    var outline = el(doc, "nav", "gpr-outline");
    outline.setAttribute("aria-label", "Guide outline");
    var main = el(doc, "div", "gpr-guide-main");
    layout.appendChild(outline);
    layout.appendChild(main);
    view.appendChild(layout);

    var checkboxes = [];
    var blockNav = []; // { section, item, checkbox } per block, for the keys
    function updateCount() {
      var done = checkboxes.filter(function (c) { return c.checked; }).length;
      reviewedCount.textContent = done + " / " + checkboxes.length + " reviewed";
    }

    function outlineItem(label, target, extraClass) {
      var item = el(doc, "a", "gpr-outline-item" + (extraClass ? " " + extraClass : ""));
      item.href = "#" + target;
      item.appendChild(el(doc, "span", "gpr-outline-check"));
      item.appendChild(el(doc, "span", "gpr-outline-label", label));
      item.addEventListener("click", function (event) {
        event.preventDefault();
        var section = doc.getElementById(target);
        if (section) section.scrollIntoView({ block: "start", behavior: "smooth" });
      });
      outline.appendChild(item);
      return item;
    }

    var lastChapter = null;
    plan.blocks.forEach(function (entry, index) {
      var block = entry.block;
      if (block.chapter && block.chapter !== lastChapter) {
        main.appendChild(el(doc, "h3", "gpr-chapter", block.chapter));
        outline.appendChild(el(doc, "div", "gpr-outline-chapter", block.chapter));
        lastChapter = block.chapter;
      }
      var id = "gpr-block-" + (index + 1) + "-" + slug(block.title);
      var section = el(doc, "section", "gpr-block");
      section.id = id;
      var note = el(doc, "div", "gpr-block-note");
      var noteInner = el(doc, "div", "gpr-block-note-inner");
      noteInner.appendChild(el(doc, "h4", "gpr-block-title", block.title));
      (block.description || "").split(/\n\n+/).forEach(function (para) {
        if (para) noteInner.appendChild(inlineMarkdown(doc, el(doc, "p", "gpr-block-desc"), para));
      });
      var toggle = el(doc, "label", "gpr-viewed");
      var checkbox = doc.createElement("input");
      checkbox.type = "checkbox";
      var key = reviewedKey(options.prKey, options.headSha, block.title);
      checkbox.checked = readReviewed(key);
      toggle.appendChild(checkbox);
      toggle.appendChild(el(doc, "span", null, "Reviewed"));
      noteInner.appendChild(toggle);
      note.appendChild(noteInner);
      section.appendChild(note);

      var diffs = el(doc, "div", "gpr-block-diffs");
      mergeRefs(entry.refs).forEach(function (resolved) {
        if (!resolved.file) {
          diffs.appendChild(el(doc, "div", "gpr-flash",
            "\u201C" + resolved.ref.file + "\u201D is not part of this " + root.GuidedPRExt.term("pr") + "\u2019s diff."));
          return;
        }
        diffs.appendChild(card(resolved.file, resolved.indexes, { label: resolved.label }));
      });
      section.appendChild(diffs);
      main.appendChild(section);

      var item = outlineItem(block.title, id);
      function sync() {
        section.classList.toggle("gpr-is-reviewed", checkbox.checked);
        item.classList.toggle("gpr-is-reviewed", checkbox.checked);
        updateCount();
      }
      checkbox.addEventListener("change", function () {
        writeReviewed(key, checkbox.checked);
        sync();
      });
      checkboxes.push(checkbox);
      blockNav.push({ section: section, item: item, checkbox: checkbox });
      sync();
    });

    /* Changes outside every block, as plain diffs: the unassigned ones,
       then the ignored ones (blank lines, whitespace-only changes and
       imports, which need no block but are never hidden). */
    function leftovers(id, title, text, items, label, outlineText, outlineClass) {
      // Both are outside the Guide's blocks (gpr-leftover); only the first is unassigned.
      var section = el(doc, "section", "gpr-block gpr-leftover " + id);
      section.id = id;
      var note = el(doc, "div", "gpr-block-note");
      var inner = el(doc, "div", "gpr-block-note-inner");
      inner.appendChild(el(doc, "h4", "gpr-block-title", title));
      inner.appendChild(el(doc, "p", "gpr-block-desc", text));
      note.appendChild(inner);
      section.appendChild(note);
      var diffs = el(doc, "div", "gpr-block-diffs");
      items.forEach(function (item) {
        diffs.appendChild(card(item.file, item.indexes, { label: label }));
      });
      section.appendChild(diffs);
      main.appendChild(section);
      outlineItem(outlineText, id, outlineClass);
    }
    function lines(n) { return n + " changed " + (n === 1 ? "line" : "lines"); }
    var ignoredItems = plan.ignored || [];
    if (plan.remaining.length || ignoredItems.length) {
      main.appendChild(el(doc, "h3", "gpr-chapter", "Remaining changes"));
      outline.appendChild(el(doc, "div", "gpr-outline-chapter", "Remaining"));
    }
    if (plan.remaining.length) {
      var count = plan.total - plan.covered;
      leftovers("gpr-remaining", "Not covered by the Guide",
        lines(count) + (count === 1 ? " is" : " are") + " not assigned to any block. Review them like a normal diff.",
        plan.remaining, "Unassigned", count + " unassigned " + (count === 1 ? "line" : "lines"), "gpr-outline-remaining");
    }
    if (ignoredItems.length) {
      leftovers("gpr-ignored", "Ignored changes",
        lines(plan.ignoredCount) + " in no block: blank lines, whitespace-only changes and imports. They don't count toward coverage.",
        ignoredItems, "Ignored", plan.ignoredCount + " ignored " + (plan.ignoredCount === 1 ? "line" : "lines"), "gpr-outline-remaining");
    }
    updateCount();
    if (blockNav.length) {
      outline.appendChild(el(doc, "p", "gpr-outline-keys", "j / k next / previous block \u00b7 x reviewed"));
      disposers.push(keyboard(doc, view, blockNav));
    }
    // The platform's syntax highlighting arrives after the view too.
    if (platform && platform.highlightedLines && options.pr) {
      var alive = true;
      disposers.push(function () { alive = false; });
      platform.highlightedLines(options.pr, options.headSha).then(function (lines) {
        if (!alive) return;
        highlights = lines;
        cards.forEach(function (c) { c.render(); });
      }, function () {});
    }
    // Review threads arrive after the view: show them when they do (only
    // the cards of the files that changed).
    if (ctx.comments) {
      disposers.push(ctx.comments.onChange(function (model, paths) {
        updateCommentNote();
        cards.forEach(function (c) { if (!paths || paths.indexOf(c.file.path) !== -1) c.render(); });
      }));
      updateCommentNote();
      ctx.comments.load();
    }
    if (options.actions && options.actions.gprDispose) disposers.push(options.actions.gprDispose);
    // Called when the view goes away: listeners, ports.
    view.gprDispose = function () {
      disposers.splice(0).forEach(function (dispose) { dispose(); });
    };
    return view;
  }

  /* ---------- the tab ---------- */

  /* The diff of the PR's current head, loaded once per head (also across
     refreshes after a new Guide). */
  function diffOf(ctx) {
    var key = (ctx.refs.baseSha || "") + ".." + (ctx.refs.headSha || "");
    if (ctx.cache.diffKey !== key || !ctx.cache.diff) {
      ctx.cache.diffKey = key;
      var loading = ctx.platform.fetchDiff(ctx.pr, ctx.refs);
      ctx.cache.diff = loading;
      loading.catch(function () { if (ctx.cache.diff === loading) ctx.cache.diff = null; });
    }
    return ctx.cache.diff;
  }

  /* Review threads: one model per PR and head commit, so reopening the
     Guide does not load them again. */
  function commentsOf(ctx) {
    if (!root.GuidedPRComments) return null;
    var key = ctx.refs.headSha || "";
    if (!ctx.cache.comments || ctx.cache.commentsKey !== key) {
      ctx.cache.commentsKey = key;
      ctx.cache.comments = root.GuidedPRComments.create(ctx.pr, { headSha: ctx.refs.headSha, platform: ctx.platform });
    }
    return ctx.cache.comments;
  }

  function render(ctx) {
    var doc = ctx.doc;
    // The review threads load alongside the diff.
    commentsOf(ctx).load();
    diffOf(ctx).then(function (files) {
      if (!ctx.isActive()) return;
      var view = buildGuideView(doc, ctx.sel, files, {
        pr: ctx.pr,
        platform: ctx.platform,
        headSha: ctx.refs.headSha,
        baseSha: ctx.refs.baseSha,
        prKey: ctx.pr.key,
        filesHref: ctx.platform.filesHref(ctx.nav, ctx.pr),
        actions: root.GuidedPRAgent ? root.GuidedPRAgent.buildButton(doc, ctx.pr, ctx.refresh) : null,
        comments: commentsOf(ctx),
        kept: ctx.cache.guideExpanded || (ctx.cache.guideExpanded = {}),
      });
      view.setAttribute("data-gpr-diff-source", files.source || "");
      ctx.replace(view);
    }).catch(function (error) {
      if (!ctx.isActive()) return;
      ctx.replace(root.GuidedPRTabs.message(doc, "guide", "Could not load this " + root.GuidedPRExt.term("pr") + "\u2019s diff (" + error.message + ").", ctx.reopen));
    });
    return root.GuidedPRTabs.message(doc, "guide", "Loading the " + root.GuidedPRExt.term("pr") + " diff\u2026");
  }

  root.GuidedPRTabs.register({
    id: "guide",
    label: "Review Guide",
    icon: "book",
    order: 10,
    noun: "Guide",
    count: function (sel) { return sel.latest ? sel.latest.guide.blocks.length : 0; },
    size: function (guide) { var n = guide.blocks ? guide.blocks.length : 0; return n + (n === 1 ? " block" : " blocks"); },
    describe: function (guide) {
      var count = guide.blocks ? guide.blocks.length : 0;
      return "a Guide (" + count + (count === 1 ? " block" : " blocks");
    },
    broken: "a Guide that could not be read",
    empty: function (ctx) {
      var generate = !!root.GuidedPRAgent;
      return {
        title: "No Review Guide yet",
        text: "A Review Guide walks through this " + root.GuidedPRExt.term("pr") + "\u2019s changes in meaningful blocks, each explained and shown " +
          "with its part of the diff." + (generate ? " Generate one with an agent CLI on your computer." : ""),
        action: generate ? root.GuidedPRAgent.buildButton(ctx.doc, ctx.pr, ctx.refresh, true) : null,
        hint: (generate ? "Or post" : "Post") + " a comment that starts with \u201C## Guide\u201D, with \u201C####\u201D blocks that link to their changes in " + root.GuidedPRExt.term("files") + ".",
      };
    },
    render: render,
  });

  root.GuidedPRGuide = { buildGuideView: buildGuideView };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GuidedPRGuide;
})(typeof window !== "undefined" ? window : globalThis);
