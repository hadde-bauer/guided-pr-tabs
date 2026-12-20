/* Guided PR Tabs core: parsing, trust, and version selection.
   Platform independent — the GitHub adapter feeds it rendered comment
   bodies, and tests feed it jsdom bodies. */
(function (root) {
  "use strict";

  var TRUSTED_ASSOCIATIONS = ["AUTHOR", "OWNER", "MEMBER", "COLLABORATOR"];

  /* The elements (matching selector, plus h2s) of a post's "## <title>"
     section, from its heading to the next h2; the whole post when it has
     no such section. Metadata in <details> is never part of it. */
  function sectionElements(body, title, selector) {
    var all = Array.prototype.filter.call(body.querySelectorAll("h2, " + selector), function (el) {
      return !el.closest("details");
    });
    var scoped = all.some(function (el) { return el.tagName === "H2" && normalizeTitle(text(el)) === title; });
    var inside = false;
    var out = !scoped ? all : all.filter(function (el) {
      if (el.tagName === "H2") inside = normalizeTitle(text(el)) === title;
      return inside;
    });
    out.hasHeading = scoped; // the post has a "## <title>" heading
    return out;
  }

  function isTrusted(association) {
    if (!association) return false;
    return TRUSTED_ASSOCIATIONS.indexOf(String(association).toUpperCase()) !== -1;
  }

  function text(el) {
    return (el && el.textContent ? el.textContent : "").replace(/\s+/g, " ").trim();
  }

  function normalizeTitle(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }

  function parseXml(textContent, rootName) {
    var Parser = root.DOMParser || (typeof DOMParser !== "undefined" ? DOMParser : null);
    if (!Parser) return { error: "DOMParser unavailable" };
    var doc = new Parser().parseFromString(textContent, "text/xml");
    if (doc.querySelector("parsererror")) return { error: "Malformed XML metadata block" };
    var rootEl = doc.querySelector(rootName);
    if (!rootEl) return { error: "Missing <" + rootName + "> root element" };
    return { root: rootEl };
  }

  function metadataBlocks(body, rootName) {
    var found = [];
    var pres = body.querySelectorAll("pre");
    for (var i = 0; i < pres.length; i++) {
      var content = pres[i].textContent || "";
      if (content.indexOf("<" + rootName) !== -1) found.push(content);
    }
    return found;
  }

  /* Line range of a "Changes:" link. Only the link text ("lines 16–28",
     "line 5") and GitHub's diff anchors (#diff-…R16-R28) count: other digits
     in the URL, like the PR number, are not line numbers. No range means the
     whole file's changes. */
  function parseRangeFromLink(linkText, href) {
    var textMatch = String(linkText || "").match(/\blines?\s*(\d+)(?:\s*[-\u2013\u2014]\s*(\d+))?/i);
    if (textMatch) {
      var start = parseInt(textMatch[1], 10);
      return { start: start, end: textMatch[2] ? parseInt(textMatch[2], 10) : start };
    }
    var hash = String(href || "").split("#")[1] || "";
    var anchor = hash.match(/R(\d+)(?:-R(\d+))?$/);
    if (anchor) {
      var from = parseInt(anchor[1], 10);
      return { start: from, end: anchor[2] ? parseInt(anchor[2], 10) : from };
    }
    return { start: 1, end: Infinity, wholeFile: true };
  }

  function parseGuideBody(body) {
    var metaTexts = metadataBlocks(body, "semantic-analysis");
    var meta = null;
    var errors = [];
    if (metaTexts.length > 1) errors.push("Multiple Guide metadata blocks in one post");
    if (metaTexts.length) {
      var parsed = parseXml(metaTexts[0], "semantic-analysis");
      if (parsed.error) errors.push(parsed.error);
      else meta = parsed.root;
    }
    var metaByTitle = {};
    var commit = null;
    if (meta) {
      commit = meta.getAttribute("commit");
      var metaBlocks = meta.querySelectorAll("block");
      for (var i = 0; i < metaBlocks.length; i++) {
        var refs = [];
        var diffs = metaBlocks[i].querySelectorAll("diff");
        for (var j = 0; j < diffs.length; j++) {
          refs.push({
            file: diffs[j].getAttribute("file"),
            start: parseInt(diffs[j].getAttribute("start"), 10),
            end: parseInt(diffs[j].getAttribute("end"), 10),
          });
        }
        metaByTitle[normalizeTitle(metaBlocks[i].getAttribute("title"))] = refs;
      }
    }
    var blocks = [];
    var currentChapter = "";
    var current = null;
    var elements = sectionElements(body, "guide", "h3, h4, p, ul, ol");
    for (var k = 0; k < elements.length; k++) {
      var el = elements[k];
      var tag = el.tagName.toLowerCase();
      if (tag === "h2") { current = null; continue; }
      if (tag === "h3") { currentChapter = text(el); current = null; }
      else if (tag === "h4") {
        current = {
          title: text(el),
          chapter: currentChapter,
          descriptionParts: [],
          refs: (metaByTitle[normalizeTitle(text(el))] || []).slice(),
        };
        blocks.push(current);
      } else if (tag === "p" && current) {
        if (el.closest("li")) continue;
        var para = text(el);
        if (para && !/^changes:?$/i.test(para)) current.descriptionParts.push(para);
      } else if ((tag === "ul" || tag === "ol") && current) {
        var links = el.querySelectorAll("a[href]");
        for (var m = 0; m < links.length; m++) {
          if (current.refs.length) continue;
          var href = links[m].getAttribute("href") || "";
          var range = parseRangeFromLink(text(links[m]), href);
          // A link without lines is a whole-file reference only when it
          // points into the PR's diff or at a file: not "[docs](https://…)".
          if (range.wholeFile && !/\/pull\/\d+\/(files|changes)\b|\/blob\//.test(href)) continue;
          var label = text(links[m]).split("\u00B7")[0].trim();
          // A file name (pricing.ts, src/x, Makefile), not prose like "see the docs".
          if (!label || (/\s/.test(label) && !/\.[A-Za-z0-9]+$|\//.test(label))) continue;
          current.refs.push({ file: label, start: range.start, end: range.end, fromLink: true });
        }
      }
    }
    if (!blocks.length && meta) {
      var allMeta = meta.querySelectorAll("block");
      for (var n = 0; n < allMeta.length; n++) {
        blocks.push({
          title: allMeta[n].getAttribute("title") || "Untitled block",
          chapter: "",
          descriptionParts: [],
          refs: metaByTitle[normalizeTitle(allMeta[n].getAttribute("title"))] || [],
        });
      }
    }
    blocks.forEach(function (block) {
      block.description = block.descriptionParts.join("\n\n");
      delete block.descriptionParts;
      block.refs = block.refs.filter(function (ref) {
        return ref.file && ref.start >= 1 && ref.end >= ref.start;
      });
    });
    var present = elements.hasHeading || !!meta || blocks.length > 0;
    if (!present) return null;
    var valid = blocks.length > 0 && blocks.some(function (b) { return b.refs.length > 0; });
    if (errors.length) valid = false;
    if (!valid && !errors.length) errors.push("Guide has no block with a resolvable diff reference");
    return { type: "guide", present: true, valid: valid, errors: errors, commit: commit, blocks: blocks };
  }
  var KIND_BY_EXT = {
    png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image",
    svg: "image", avif: "image", mp4: "video", webm: "video", mov: "video",
    html: "html", htm: "html", md: "markdown", markdown: "markdown",
    pdf: "pdf", txt: "text", log: "text", json: "text",
  };

  function inferAssetKind(src, explicit) {
    if (explicit && explicit !== "file") return String(explicit).toLowerCase();
    var clean = String(src || "").split(/[?#]/)[0];
    var match = clean.match(/\.([a-z0-9]+)$/i);
    if (match && KIND_BY_EXT[match[1].toLowerCase()]) return KIND_BY_EXT[match[1].toLowerCase()];
    return "other";
  }

  function basename(src) {
    var clean = String(src || "").split(/[?#]/)[0];
    var parts = clean.split("/");
    return parts[parts.length - 1] || src;
  }

  function parseAssetsBody(body) {
    var metaTexts = metadataBlocks(body, "assets");
    var errors = [];
    var metaBySrc = {};
    if (metaTexts.length > 1) errors.push("Multiple Assets metadata blocks in one post");
    if (metaTexts.length) {
      var parsed = parseXml(metaTexts[0], "assets");
      if (parsed.error) errors.push(parsed.error);
      else {
        var nodes = parsed.root.querySelectorAll("asset");
        for (var i = 0; i < nodes.length; i++) {
          metaBySrc[nodes[i].getAttribute("src")] = {
            type: nodes[i].getAttribute("type"),
            title: nodes[i].getAttribute("title"),
            caption: nodes[i].getAttribute("caption"),
            loop: nodes[i].getAttribute("loop") === "true",
            id: nodes[i].getAttribute("id"),
          };
        }
      }
    }
    var assets = [];
    var seen = {};
    var group = "";
    function addAsset(src, title, fromElement) {
      if (!src || seen[src]) return null;
      if (/^#/.test(src)) return null;
      var kind = inferAssetKind(src, null);
      // An embedded <img>/<video> says what it is even when the URL has no
      // extension (camo proxies, user-attachments uploads).
      if (kind === "other" && fromElement === "img") kind = "image";
      if (kind === "other" && fromElement === "video") kind = "video";
      var meta = metaBySrc[src];
      if (meta && meta.type) kind = inferAssetKind(src, meta.type);
      if (fromElement === "a" && kind === "other" && !meta) {
        // Ordinary prose links are not assets unless the file type is known
        // or metadata names them.
        if (!/\.(png|jpe?g|gif|webp|svg|avif|mp4|webm|mov|html?|md|markdown|pdf|txt|log|json|zip)([?#]|$)/i.test(src)) return null;
      }
      seen[src] = true;
      var asset = {
        src: src,
        title: (meta && meta.title) || title || basename(src),
        caption: (meta && meta.caption) || "",
        kind: kind,
        group: group,
        id: (meta && meta.id) || null,
        loop: !!(meta && meta.loop),
      };
      assets.push(asset);
      return asset;
    }
    var elements = sectionElements(body, "assets", "h3, img, video, source, a, p");
    for (var k = 0; k < elements.length; k++) {
      var el = elements[k];
      var tag = el.tagName.toLowerCase();
      if (tag === "h2") { group = ""; continue; }
      if (tag === "h3") group = text(el);
      else if (tag === "img") {
        // Metadata may name the original URL GitHub rewrote to camo.
        var canonical = el.getAttribute("data-canonical-src");
        if (canonical && metaBySrc[canonical] && !metaBySrc[el.getAttribute("src")]) metaBySrc[el.getAttribute("src")] = metaBySrc[canonical];
        addAsset(el.getAttribute("src"), el.getAttribute("alt"), "img");
      }
      else if (tag === "video") addAsset(el.getAttribute("src"), el.getAttribute("title"), "video");
      else if (tag === "source") addAsset(el.getAttribute("src"), null, "video");
      // A link around an image or video is that media (GitHub wraps
      // images in a link to their blob page): the media itself counts.
      else if (tag === "a" && !el.querySelector("img, video")) addAsset(el.getAttribute("href"), text(el), "a");
      else if (tag === "p") {
        if (!el.querySelector("img, video, a[href]") && assets.length) {
          var last = assets[assets.length - 1];
          if (last && !last.caption && text(el)) last.caption = text(el);
        }
      }
    }
    var present = elements.hasHeading || metaTexts.length > 0 || assets.length > 0;
    // Assets are only a comment type when the post declares itself as one;
    // a stray image in a normal comment must not create a tab.
    if (!elements.hasHeading && !metaTexts.length) return null;
    if (!present) return null;
    var valid = assets.length > 0;
    if (errors.length) valid = false;
    if (!valid && !errors.length) errors.push("Assets post contains no usable file reference");
    return { type: "assets", present: true, valid: valid, errors: errors, assets: assets };
  }

  function parsePost(body) {
    if (!body) return { guide: null, assets: null };
    return { guide: parseGuideBody(body), assets: parseAssetsBody(body) };
  }

  /* posts: parsed posts in timeline order, each with trusted/order fields.
     Latest valid trusted version wins; a broken newer one keeps the last
     good version visible and reports a warning. */
  function selectVersion(posts, type) {
    var candidates = posts.filter(function (post) {
      return post[type] && post[type].present && post.trusted;
    });
    var valid = candidates.filter(function (post) { return post[type].valid; });
    if (!valid.length) return { active: null, superseded: [], warning: null };
    var active = valid[valid.length - 1];
    var warning = null;
    candidates.forEach(function (post) {
      if (post.order > active.order && !post[type].valid) warning = post;
    });
    return {
      active: active,
      superseded: valid.filter(function (post) { return post !== active; }),
      warning: warning,
    };
  }

  /* Git quotes paths with special or non-ASCII characters in diff headers:
     "a/\303\274.md". Returns the path without quotes and escapes. */
  function unquotePath(value) {
    if (value.charAt(0) !== '"' || value.charAt(value.length - 1) !== '"') return value;
    var bytes = [];
    var simple = { n: 10, t: 9, r: 13, b: 8, f: 12, a: 7, v: 11, "\\": 92, '"': 34 };
    var inner = value.slice(1, -1);
    for (var i = 0; i < inner.length; i++) {
      var ch = inner.charAt(i);
      if (ch !== "\\") {
        var code = inner.charCodeAt(i);
        if (code < 128) bytes.push(code);
        else bytes.push.apply(bytes, Array.prototype.slice.call(new TextEncoder().encode(ch)));
        continue;
      }
      var next = inner.charAt(++i);
      var octal = inner.slice(i).match(/^[0-7]{1,3}/);
      if (octal) { bytes.push(parseInt(octal[0], 8)); i += octal[0].length - 1; }
      else bytes.push(simple[next] != null ? simple[next] : next.charCodeAt(0));
    }
    return new TextDecoder().decode(new Uint8Array(bytes));
  }

  /* "a/x b/x" (unquoted, may contain spaces) or with quoted halves. */
  function diffGitPaths(line) {
    var rest = line.slice("diff --git ".length);
    var quoted = rest.match(/^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/);
    if (rest.indexOf('"') !== -1 && quoted) {
      return { oldPath: unquotePath(quoted[1]).replace(/^a\//, ""), path: unquotePath(quoted[2]).replace(/^b\//, "") };
    }
    var plain = rest.match(/^a\/(.*) b\/(.*)$/);
    return plain ? { oldPath: plain[1], path: plain[2] } : null;
  }

  /* Parse a unified diff (GitHub's /pull/N.diff) into files with per-line
     records. The Guide renders from this, never from GitHub's diff DOM: the
     React Files page virtualises it, so most lines are not in the DOM. */
  /* The path of a "--- "/"+++ " line. git ends it with a tab when the
     path has a space (so a trailing timestamp could follow). */
  function headerPath(line) {
    return unquotePath(line.slice(4).replace(/\t.*$/, ""));
  }

  function parseUnifiedDiff(diffText) {
    var files = [];
    var file = null;
    var hunk = null;
    var oldLine = 0;
    var newLine = 0;
    var lines = String(diffText || "").split("\n");
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.indexOf("diff --git ") === 0) {
        var match = diffGitPaths(line);
        file = { path: match ? match.path : "unknown", oldPath: match ? match.oldPath : null,
                 status: "modified", binary: false, lines: [] };
        hunk = null;
        files.push(file);
        continue;
      }
      if (!file) continue;
      var header = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/);
      if (header) {
        oldLine = parseInt(header[1], 10);
        newLine = parseInt(header[2], 10);
        hunk = { text: line, context: header[3] || "", oldStart: oldLine, newStart: newLine };
        continue;
      }
      if (!hunk) {
        if (line.indexOf("+++ ") === 0 && line !== "+++ /dev/null") file.path = headerPath(line).replace(/^b\//, "");
        else if (line.indexOf("--- ") === 0 && line !== "--- /dev/null") file.oldPath = headerPath(line).replace(/^a\//, "");
        else if (line.indexOf("new file mode") === 0) file.status = "added";
        else if (line.indexOf("deleted file mode") === 0) file.status = "removed";
        else if (line.indexOf("rename from ") === 0) file.status = "renamed";
        else if (line.indexOf("Binary files ") === 0) file.binary = true;
        continue;
      }
      if (line.indexOf("\\ ") === 0) continue;
      var prefix = line.charAt(0);
      if (prefix === "+") file.lines.push({ kind: "addition", text: line.slice(1), oldLine: null, newLine: newLine++, hunk: hunk });
      else if (prefix === "-") file.lines.push({ kind: "deletion", text: line.slice(1), oldLine: oldLine++, newLine: null, hunk: hunk });
      else if (prefix === " ") file.lines.push({ kind: "context", text: line.slice(1), oldLine: oldLine++, newLine: newLine++, hunk: hunk });
    }
    files.forEach(function (f, index) {
      f.index = index;
      f.additions = 0;
      f.deletions = 0;
      f.lines.forEach(function (l, idx) {
        l.index = idx;
        if (l.kind === "addition") f.additions++;
        if (l.kind === "deletion") f.deletions++;
      });
    });
    return files;
  }

  function isChange(line) {
    return line.kind === "addition" || line.kind === "deletion";
  }

  /* Match a Guide ref to a diff file: exact path, then unique suffix, then
     unique basename (Markdown links usually name just the file). */
  function resolveRefFile(files, ref) {
    var want = String(ref.file || "").replace(/^\.?\//, "");
    var exact = files.filter(function (f) { return f.path === want; });
    if (exact.length) return exact[0];
    var suffix = files.filter(function (f) { return ("/" + f.path).slice(-want.length - 1) === "/" + want; });
    if (suffix.length === 1) return suffix[0];
    var base = want.split("/").pop();
    var byBase = files.filter(function (f) { return f.path.split("/").pop() === base; });
    return byBase.length === 1 ? byBase[0] : null;
  }

  /* Indexes of the lines a ref claims. A deletion has no new-side number,
     so it takes the number of the next line in its hunk (or the previous one
     at a hunk's end): "-old / +new" at line 22 both belong to line 22.
     A removed file is addressed by its old-side numbers. */
  function claimRange(file, start, end) {
    var lines = file.lines;
    var removed = file.status === "removed";
    var picked = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var position = removed ? line.oldLine : line.newLine;
      if (position == null) {
        for (var j = i + 1; j < lines.length && lines[j].hunk === line.hunk; j++) {
          if (lines[j].newLine != null) { position = lines[j].newLine; break; }
        }
      }
      if (position == null) {
        for (var k = i - 1; k >= 0 && lines[k].hunk === line.hunk; k--) {
          if (lines[k].newLine != null) { position = lines[k].newLine; break; }
        }
      }
      if (position == null) position = line.hunk.newStart;
      if (position >= start && position <= end) picked.push(i);
    }
    return picked;
  }

  /* Group line indexes into display segments, padding changed lines with
     `context` unchanged lines inside the same hunk. */
  function segments(file, indexes, context) {
    var keep = {};
    indexes.forEach(function (i) { keep[i] = true; });
    if (context) {
      indexes.forEach(function (i) {
        if (!isChange(file.lines[i])) return;
        for (var d = 1; d <= context; d++) {
          [i - d, i + d].forEach(function (k) {
            if (k >= 0 && k < file.lines.length && file.lines[k].hunk === file.lines[i].hunk) keep[k] = true;
          });
        }
      });
    }
    var sorted = Object.keys(keep).map(Number).sort(function (a, b) { return a - b; });
    var out = [];
    var current = null;
    sorted.forEach(function (i) {
      var line = file.lines[i];
      if (!current || i !== current.last + 1 || line.hunk !== file.lines[current.last].hunk) {
        current = { hunk: line.hunk, lines: [], last: i };
        out.push(current);
      }
      current.lines.push(line);
      current.last = i;
    });
    return out;
  }

  /* The unchanged stretches of a file that the diff leaves out, for
     GitHub-style "expand" buttons. One gap before each hunk (gap.before is
     the index of the hunk's first line) and one after the last hunk
     (before: null, count: null until the file's length is known). Their
     lines come from the file itself: new line gap.newStart + k is old line
     gap.oldStart + k. Added and removed files have no gaps. */
  function fileGaps(file) {
    var spans = [];
    file.lines.forEach(function (line, i) {
      var span = spans[spans.length - 1];
      if (!span || span.hunk !== line.hunk) {
        span = { hunk: line.hunk, first: i, newCount: 0, oldCount: 0 };
        spans.push(span);
      }
      if (line.kind !== "deletion") span.newCount++;
      if (line.kind !== "addition") span.oldCount++;
    });
    if (!spans.length || file.binary || file.status === "added" || file.status === "removed") return [];
    var gaps = [];
    var prevNew = 0;
    var prevOld = 0;
    spans.forEach(function (span, k) {
      // A hunk with no lines on one side names the line *before* it.
      var newFirst = span.newCount ? span.hunk.newStart : span.hunk.newStart + 1;
      var oldFirst = span.oldCount ? span.hunk.oldStart : span.hunk.oldStart + 1;
      var count = newFirst - prevNew - 1;
      if (count > 0) gaps.push({ id: k, before: span.first, newStart: prevNew + 1, oldStart: prevOld + 1, count: count });
      prevNew = newFirst + span.newCount - 1;
      prevOld = oldFirst + span.oldCount - 1;
    });
    gaps.push({ id: spans.length, before: null, newStart: prevNew + 1, oldStart: prevOld + 1, count: null });
    return gaps;
  }

  /* Resolve every block ref against the parsed diff and compute what is
     claimed, what remains, and coverage of changed lines. */
  function planGuide(guide, files) {
    var claimed = files.map(function () { return {}; });
    var referenced = {}; // file index -> true when a block names the file
    var blocks = guide.blocks.map(function (block) {
      return {
        block: block,
        refs: block.refs.map(function (ref) {
          var file = resolveRefFile(files, ref);
          if (!file) return { ref: ref, file: null, indexes: [] };
          referenced[file.index] = true;
          var indexes = claimRange(file, ref.start, ref.end);
          indexes.forEach(function (i) { if (isChange(file.lines[i])) claimed[file.index][i] = true; });
          return { ref: ref, file: file, indexes: indexes };
        }),
      };
    });
    var total = 0;
    var covered = 0;
    var remaining = [];
    files.forEach(function (file) {
      var left = [];
      file.lines.forEach(function (line, i) {
        if (!isChange(line)) return;
        total++;
        if (claimed[file.index][i]) covered++;
        else left.push(i);
      });
      if (left.length || (file.binary && !referenced[file.index])) {
        remaining.push({ file: file, indexes: left });
      }
    });
    return { blocks: blocks, remaining: remaining, total: total, covered: covered };
  }

  root.GPTCore = {
    TRUSTED_ASSOCIATIONS: TRUSTED_ASSOCIATIONS,
    isTrusted: isTrusted,
    parseUnifiedDiff: parseUnifiedDiff,
    resolveRefFile: resolveRefFile,
    claimRange: claimRange,
    segments: segments,
    fileGaps: fileGaps,
    planGuide: planGuide,
    parseRangeFromLink: parseRangeFromLink,
    inferAssetKind: inferAssetKind,
    parseGuideBody: parseGuideBody,
    parseAssetsBody: parseAssetsBody,
    parsePost: parsePost,
    selectVersion: selectVersion,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GPTCore;
})(typeof window !== "undefined" ? window : globalThis);
