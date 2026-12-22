/* Guided PR Tabs core: parsing, trust, and version selection.
   Platform independent — the GitHub adapter feeds it rendered comment
   bodies, and tests feed it jsdom bodies. */
(function (root) {
  "use strict";

  var TRUSTED_ASSOCIATIONS = ["AUTHOR", "OWNER", "MEMBER", "COLLABORATOR"];

  function isTrusted(association) {
    if (!association) return false;
    return TRUSTED_ASSOCIATIONS.indexOf(String(association).toUpperCase()) !== -1;
  }

  function normalizeTitle(value) {
    return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  }

  /* ---------- Markdown ----------
     Posts are read from their Markdown source (GitHub's comment JSON
     carries it), never from rendered HTML. Only what Guides and Assets use
     is understood: ATX headings, paragraphs, list items, links, images and
     <img>/<video> tags. Fenced code, HTML comments and <details> sections
     (collapsed extras, old metadata) are skipped. As on GitHub, such a
     section starts only at the beginning of a line: one mentioned in text
     or in `code` is text. */
  function markdownBlocks(markdown) {
    var lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
    var out = [];
    var current = null;
    var fence = null;
    var details = 0;
    var comment = false;
    function flush() { if (current) out.push(current); current = null; }
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (fence) {
        var close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
        if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
        continue;
      }
      if (comment) { comment = line.indexOf("-->") === -1; continue; }
      if (/^ {0,3}<!--/.test(line)) { flush(); comment = line.indexOf("-->") === -1; continue; }
      var open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (open) { flush(); fence = open[1]; continue; }
      if (details || /^ {0,3}<details\b/i.test(line)) {
        flush();
        // Nested sections count; tags in `code` do not.
        var tags = line.replace(/`+[^`]*`+/g, "");
        details = Math.max(0, details + (tags.match(/<details\b/gi) || []).length - (tags.match(/<\/details>/gi) || []).length);
        continue;
      }
      var heading = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/.exec(line);
      if (heading) { flush(); out.push({ type: "heading", level: heading[1].length, text: heading[2] || "" }); continue; }
      if (/^\s*$/.test(line) || /^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); continue; }
      var item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (item) { flush(); current = { type: "item", text: item[1] }; continue; }
      var content = line.replace(/^\s*>\s?/, "").trim();
      if (current) current.text += "\n" + content;
      else current = { type: "para", text: content };
    }
    flush();
    return out;
  }

  /* The blocks of a post's "## <title>" section, up to the next "##";
     the whole post when it has no such heading (.hasHeading says which). */
  function section(blocks, title) {
    var scoped = blocks.some(function (b) { return b.type === "heading" && b.level === 2 && normalizeTitle(plain(b.text)) === title; });
    var inside = false;
    var out = !scoped ? blocks.slice() : blocks.filter(function (b) {
      if (b.type === "heading" && b.level <= 2) inside = b.level === 2 && normalizeTitle(plain(b.text)) === title;
      return inside;
    });
    out.hasHeading = scoped;
    return out;
  }

  var ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: "\u00a0" };
  function decodeEntities(value) {
    return String(value || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (all, name) {
      if (name[0] === "#") {
        var code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return code ? String.fromCodePoint(code) : all;
      }
      return ENTITIES[name.toLowerCase()] || all;
    });
  }

  var IMAGE_RE = /!\[((?:\\.|[^\]\\])*)\]\(\s*<?([^\s)>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
  var LINK_RE = /\[((?:\\.|[^[\]\\]|\[(?:\\.|[^\]\\])*\])*)\]\(\s*<?([^\s)>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;

  /* Inline Markdown as plain text: link and image text, code without its
     backticks, no emphasis markers or tags. */
  function plain(value, keepSpaces) {
    var out = decodeEntities(String(value || "")
      .replace(IMAGE_RE, "$1")
      .replace(LINK_RE, "$1")
      .replace(/<\/?[a-z][^>]*>/gi, "")
      .replace(/(`+)([\s\S]*?)\1/g, "$2")
      .replace(/(\*\*|__|~~)(?=\S)([\s\S]*?\S)\1/g, "$2")
      .replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, "$1"));
    // keepSpaces: a piece of a longer text (its edges are word gaps).
    return keepSpaces ? out.replace(/\s+/g, " ") : out.replace(/\s+/g, " ").trim();
  }

  function attributes(tag) {
    var out = {};
    var re = /([a-z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
    var m;
    while ((m = re.exec(tag))) out[m[1].toLowerCase()] = decodeEntities(m[2] != null ? m[2] : m[3] != null ? m[3] : m[4]);
    return out;
  }

  /* Links, images and <img>/<video> tags of a block, in order. A link
     around an image is that image; a paragraph that is only a URL is a
     link to it (GitHub embeds such uploads), and so is one that is only a
     GitLab upload path (/uploads/<hash>/<name>, which GitLab shows as
     text). */
  function inlineItems(textValue) {
    var found = [];
    var m;
    // Own instances: plain() uses the shared ones (and resets them).
    var images = new RegExp(IMAGE_RE.source, "g");
    var links = new RegExp(LINK_RE.source, "g");
    while ((m = images.exec(textValue))) found.push({ at: m.index, kind: "img", src: m[2], title: plain(m[1]) });
    while ((m = links.exec(textValue))) {
      if (textValue[m.index - 1] === "!") continue;
      if (/!\[|<img\b|<video\b/i.test(m[1])) continue;
      found.push({ at: m.index, kind: "a", src: m[2], title: plain(m[1]) });
    }
    var tagRe = /<(img|video|source)\b[^>]*>/gi;
    while ((m = tagRe.exec(textValue))) {
      var attrs = attributes(m[0]);
      if (!attrs.src) continue;
      found.push({ at: m.index, kind: m[1].toLowerCase() === "img" ? "img" : "video", src: attrs.src, title: attrs.alt || attrs.title || "" });
    }
    var bare = /^<?(https?:\/\/[^\s<>]+?|\/uploads\/[0-9a-f]+\/[^\s<>]+?)>?$/.exec(textValue.trim());
    if (bare && !found.length) found.push({ at: 0, kind: "url", src: bare[1], title: "" });
    found.forEach(function (f) { f.src = decodeEntities(f.src); });
    return found.sort(function (x, y) { return x.at - y.at; });
  }

  /* ---------- Guide ----------
     ## Guide, ### chapters, #### blocks; a block's paragraphs describe it
     and its list of links ("Changes:") points into the diff. A link into
     the platform's diff names the file and range exactly (an anchor
     scheme, below); without one, the link text ("pricing.ts · lines
     8–20") does. A "Guide for commit <sha>" line records the commit the
     Guide was written for. */
  var COMMIT_RE = /^(?:<sub>\s*)?guide (?:for|written for) commit\s+`?([0-9a-f]{7,40})\b/i;

  /* An anchor scheme: how a platform's diff links name a file and lines.
     Adapters pass theirs to parsePost; GitHub's is the default.
       parse(href)   -> { anchor?, file?, range? { start, end, side } } | null
                        anchor: a hash of the path (whole, or a prefix of
                        it), file: the exact path
       textRange     true: "lines 8–20" in the link text wins over the
                        anchor's lines (anchors that name one line only)
       diffLink      links without lines that still point at a file
       algorithm     the hash anchorFiles gives each file */
  var ANCHOR_RE = /#diff-([0-9a-f]{64})(?:([LR])(\d+)(?:-([LR])(\d+))?)?$/i;
  var GITHUB_ANCHORS = {
    algorithm: "SHA-256",
    diffLink: /\/pull\/\d+\/(files|changes)\b|\/blob\//,
    /* #diff-<sha256 of the path>R8-R20 (GitHub's own Files changed link). */
    parse: function (href) {
      var anchor = ANCHOR_RE.exec(href);
      if (!anchor) return null;
      var range = null;
      if (anchor[3]) {
        var start = parseInt(anchor[3], 10);
        var end = anchor[5] ? parseInt(anchor[5], 10) : start;
        var old = anchor[2].toUpperCase() === "L" && (!anchor[4] || anchor[4].toUpperCase() === "L");
        range = { start: Math.min(start, end), end: Math.max(start, end), side: old ? "old" : "new" };
      }
      return { anchor: anchor[1].toLowerCase(), range: range };
    },
  };

  function textRange(linkText) {
    var textMatch = plain(linkText).match(/\blines?\s*(\d+)(?:\s*[-\u2013\u2014]\s*(\d+))?/i);
    if (!textMatch) return null;
    var from = parseInt(textMatch[1], 10);
    return { start: from, end: textMatch[2] ? parseInt(textMatch[2], 10) : from, side: "new" };
  }

  function refFromLink(linkText, href, scheme) {
    scheme = scheme || GITHUB_ANCHORS;
    var anchor = scheme.parse(href);
    var label = plain(linkText).split("\u00B7")[0].trim();
    var fromText = textRange(linkText);
    var range = anchor && anchor.range && !(scheme.textRange && fromText) ? anchor.range : fromText;
    if (!anchor) {
      // Without an anchor: a link without lines must point into the PR's
      // diff or at a file, and the text must name a file (pricing.ts,
      // src/x, Makefile), not prose like "see the docs".
      if (!range && !scheme.diffLink.test(href)) return null;
      if (!label || (/\s/.test(label) && !/\.[A-Za-z0-9]+$|\//.test(label))) return null;
    }
    var ref = range || { start: 1, end: Infinity, side: "new", wholeFile: true };
    ref.file = (anchor && anchor.file) || label;
    ref.anchor = anchor && anchor.anchor ? anchor.anchor : null;
    // The text gave the range; the anchor still marks a row, kept so the
    // range's side can follow it (see sideOf).
    if (range === fromText && anchor && anchor.range) ref.anchorRow = anchor.range;
    ref.fromLink = true;
    return ref;
  }

  function parseGuide(blocksAll, scheme) {
    var elements = section(blocksAll, "guide");
    var blocks = [];
    var chapter = "";
    var current = null;
    var commit = null;
    elements.forEach(function (b) {
      if (b.type === "heading") {
        if (b.level <= 2) { current = null; chapter = ""; }
        else if (b.level === 3) { chapter = plain(b.text); current = null; }
        else if (b.level === 4) {
          current = { title: plain(b.text), chapter: chapter, descriptionParts: [], refs: [] };
          blocks.push(current);
        }
        return;
      }
      var commitLine = COMMIT_RE.exec(b.text.trim());
      if (commitLine) { commit = commitLine[1].toLowerCase(); return; }
      if (!current) return;
      var links = inlineItems(b.text).filter(function (f) { return f.kind === "a"; });
      if (b.type === "item") {
        links.forEach(function (link) {
          var ref = refFromLink(link.title, link.src, scheme);
          if (ref) current.refs.push(ref);
        });
      } else {
        // Prose: its description; a link with a diff anchor counts too.
        links.forEach(function (link) {
          if (!(scheme || GITHUB_ANCHORS).parse(link.src)) return;
          var ref = refFromLink(link.title, link.src, scheme);
          if (ref) current.refs.push(ref);
        });
        var para = b.text.replace(/\s*\n\s*/g, " ").trim();
        if (para && !/^changes:?$/i.test(plain(para))) current.descriptionParts.push(para);
      }
    });
    blocks.forEach(function (block) {
      block.description = block.descriptionParts.join("\n\n");
      delete block.descriptionParts;
      block.refs = block.refs.filter(function (ref) {
        return (ref.file || ref.anchor) && ref.start >= 1 && ref.end >= ref.start;
      });
    });
    if (!elements.hasHeading && !blocks.length) return null;
    var errors = [];
    var valid = blocks.some(function (b) { return b.refs.length > 0; });
    if (!valid) errors.push(blocks.length ? "Guide has no block with a resolvable diff reference" : "Guide has no blocks");
    return { type: "guide", present: true, valid: valid, errors: errors, commit: commit, blocks: blocks };
  }

  /* ---------- Assets ----------
     ## Assets, ### groups; images, videos and links to files, each
     captioned by the paragraph after it. */
  var KIND_BY_EXT = {
    png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image",
    svg: "image", avif: "image", mp4: "video", webm: "video", mov: "video",
    html: "html", htm: "html", md: "markdown", markdown: "markdown",
    pdf: "pdf", txt: "text", log: "text", json: "text",
  };
  var FILE_RE = /\.(png|jpe?g|gif|webp|svg|avif|mp4|webm|mov|html?|md|markdown|pdf|txt|log|json|zip)([?#]|$)/i;
  var UPLOAD_RE = /^https:\/\/github\.com\/user-attachments\/assets\/[\w-]+$/;

  function inferAssetKind(src) {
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

  function parseAssets(blocksAll) {
    var elements = section(blocksAll, "assets");
    // Assets are only a comment type when the post declares itself as
    // one: a stray image in a normal comment must not create a tab.
    if (!elements.hasHeading) return null;
    var assets = [];
    var seen = {};
    var group = "";
    function add(found) {
      var src = found.src;
      if (!src || seen[src] || /^#/.test(src)) return;
      var kind = inferAssetKind(src);
      // An embedded image or video says what it is even when the URL has
      // no extension (camo proxies, user-attachments uploads); a bare
      // upload URL on its own line is a video (GitHub writes images as
      // <img> tags).
      if (kind === "other" && found.kind === "img") kind = "image";
      if (kind === "other" && (found.kind === "video" || (found.kind === "url" && UPLOAD_RE.test(src)))) kind = "video";
      // Ordinary links are assets only when the file type is known.
      if ((found.kind === "a" || found.kind === "url") && kind === "other" && !FILE_RE.test(src)) return;
      seen[src] = true;
      assets.push({ src: src, title: found.title || basename(src), caption: "", kind: kind, group: group, id: null, loop: false });
    }
    elements.forEach(function (b) {
      if (b.type === "heading") {
        if (b.level <= 2) group = "";
        else if (b.level === 3) group = plain(b.text);
        return;
      }
      var items = inlineItems(b.text);
      if (items.length) { items.forEach(add); return; }
      var last = assets[assets.length - 1];
      var caption = plain(b.text);
      if (last && !last.caption && caption) last.caption = caption;
    });
    var valid = assets.length > 0;
    return { type: "assets", present: true, valid: valid, errors: valid ? [] : ["Assets post contains no usable file reference"], assets: assets };
  }

  /* A post's Guide and Assets, from its Markdown source (scheme: the
     platform's anchor scheme, GitHub's by default). */
  function parsePost(markdown, scheme) {
    var blocks = markdownBlocks(markdown);
    return { guide: parseGuide(blocks, scheme), assets: parseAssets(blocks) };
  }

  /* A post's short name in URLs (#guide-<name>): its comment's number
     (issuecomment-123, note_123: "123"). */
  function postSlug(post) {
    var match = /(\d+)$/.exec(String(post.id || ""));
    return match ? match[1] : String(post.id || "");
  }

  /* A tab's URL hash: #guide is the latest valid post, #guide-123 the one
     in comment 123.
     Returns { tab, version } or null; whether tab names a tab is for the
     caller to check. */
  function parseTabHash(hash) {
    var match = /^#([a-z]+)(?:-(\d+))?$/.exec(String(hash || ""));
    return match ? { tab: match[1], version: match[2] || null } : null;
  }

  function tabHash(tab, version) {
    return "#" + tab + (version ? "-" + version : "");
  }

  /* posts: parsed posts in timeline order, each with trusted/order fields.
     Latest valid trusted version wins; a broken newer one keeps the last
     good version visible and reports a warning. version (a postSlug) asks
     for one post instead: if it is not a valid post of this type, the
     latest is shown and missing says why.
     Returns { active, latest, warning (only while the latest
     is shown), requested (version, or null),
     missing: { version, post (the broken one, or null) },
     versions: [{ post, version, valid }] (every trusted post of the type,
     oldest first) }. */
  function selectVersion(posts, type, version) {
    var candidates = posts.filter(function (post) {
      return post[type] && post[type].present && post.trusted;
    });
    var versions = candidates.map(function (post) {
      return { post: post, version: postSlug(post), valid: !!post[type].valid };
    });
    var valid = candidates.filter(function (post) { return post[type].valid; });
    var requested = version ? String(version) : null;
    var hit = requested && versions.filter(function (v) { return v.version === requested; })[0];
    // comment: the comment the requested id names, of any kind or author.
    var comment = requested ? posts.filter(function (post) { return postSlug(post) === requested; })[0] || null : null;
    var missing = requested && !(hit && hit.valid) ? { version: requested, post: hit ? hit.post : null, comment: comment } : null;
    // None usable: the newest broken one says why (for the empty state).
    if (!valid.length) {
      return { active: null, latest: null, requested: requested, missing: missing, versions: versions,
        warning: candidates[candidates.length - 1] || null };
    }
    var latest = valid[valid.length - 1];
    var active = missing || !hit ? latest : hit.post;
    var warning = null;
    if (active === latest) {
      candidates.forEach(function (post) {
        if (post.order > latest.order && !post[type].valid) warning = post;
      });
    }
    return {
      active: active,
      latest: latest,
      warning: warning,
      requested: requested,
      missing: missing,
      versions: versions,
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

  /* Changed lines a Guide need not cover: blank lines, whitespace-only
     changes (a deleted and an added line of one change that differ only in
     whitespace, in the same order) and imports. Same rules as the
     pr-review-guide skill's guide.js (ignoredLines); keep the two in step.
     lines: a diff file's lines; side(line): "-", "+" or " "; filePath: which
     multi-line imports apply, and whether indentation matters. Returns
     { index: true }. */
  var IMPORT_RE = [
    /^import\s+(?:type\s+)?(?:[\w$*{}\s,]+\s+from\s+)?['"][^'"]+['"];?$/,
    /^(?:const|let|var)\s+[\w${}\s,:]+=\s*require\(\s*['"][^'"]+['"]\s*\)(?:\.[\w$]+)*;?$/,
    /^import\s+(?:static\s+)?[\w.*]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*;?$/,
    /^import\s+[\w.]+\s+"[^"]+"$/,
    /^from\s+[\w.]+\s+import\s+[^(]+$/,
    /^from\s+[\w.]+\s+import\s*\(.*\)$/,
    /^(?:pub\s+)?use\s+[\w:\\{}*,\s]+;$/,
    /^using\s+(?:static\s+)?[\w.]+(?:\s*=\s*[\w.<>]+)?;$/,
    /^#\s*include\s*[<"][^>"]+[>"]$/,
    /^(?:require|require_relative|include|include_once|require_once)\s*\(?\s*['"][^'"]+['"]\s*\)?;?$/,
    /^@import\s.+;$/,
  ];
  // [start, end, files]: a multi-line import, only in files of its language.
  var IMPORT_BLOCKS = [
    [/^import\s+(?:type\s+)?\{[^}]*$/, /\}\s*from\s+['"][^'"]+['"];?$/, /\.(?:[cm]?[jt]sx?|vue|svelte)$/],
    [/^from\s+[\w.]+\s+import\s*\($/, /^\)$/, /\.pyi?$/],
    [/^import\s*\($/, /^\)$/, /\.go$/],
    [/^(?:pub\s+)?use\s+[\w:]+::\{[^}]*$/, /^\};$/, /\.rs$/],
  ];
  // A line inside an import block: names, paths, aliases and commas.
  var IMPORT_ENTRY_RE = /^[\w$*{}\s,"'.\/:@-]*$/;
  // Indentation is meaning here: only trailing whitespace is noise.
  var INDENTED_RE = /\.(?:py|pyi|ya?ml|coffee|pug|haml|sass|styl)$|(?:^|\/)(?:GNU)?[Mm]akefile$|\.mk$/;
  function ignoredLines(lines, side, filePath) {
    var ignored = {};
    var file = String(filePath || "");
    var blocks = IMPORT_BLOCKS.filter(function (b) { return b[2].test(file); });
    // Imports, read on each side of the diff (old: context and deletions;
    // new: context and additions). A block counts only once it ends, and
    // a line that is no import entry ends it as no import.
    ["-", "+"].forEach(function (mine) {
      var open = null;
      var hunk = null;
      function mark(k) { if (side(lines[k]) === mine) ignored[k] = true; }
      lines.forEach(function (line, k) {
        var s = side(line);
        if (s !== " " && s !== mine) return;
        if (line.hunk !== hunk) { hunk = line.hunk; open = null; }
        var text = line.text.trim();
        if (open) {
          if (open.end.test(text)) { open.lines.concat([k]).forEach(mark); open = null; return; }
          if (IMPORT_ENTRY_RE.test(text)) { open.lines.push(k); return; }
          open = null;
        }
        if (IMPORT_RE.some(function (re) { return re.test(text); })) { mark(k); return; }
        for (var b = 0; b < blocks.length; b++) {
          if (blocks[b][0].test(text)) { open = { end: blocks[b][1], lines: [k] }; return; }
        }
      });
    });
    // Blank lines; and in each run of changes, deleted and added lines
    // equal but for whitespace, matched in order (a swap is a change).
    var strict = INDENTED_RE.test(file);
    function squash(text) {
      return strict ? text.replace(/\s+$/, "").replace(/(\S)\s+/g, "$1 ") : text.trim().replace(/\s+/g, " ");
    }
    for (var i = 0; i < lines.length; i++) {
      if (side(lines[i]) === " ") continue;
      var start = i;
      while (i + 1 < lines.length && side(lines[i + 1]) !== " " && lines[i + 1].hunk === lines[start].hunk) i++;
      var del = [];
      var add = [];
      for (var k = start; k <= i; k++) {
        if (!lines[k].text.trim()) { ignored[k] = true; continue; }
        (side(lines[k]) === "-" ? del : add).push(k);
      }
      matchInOrder(del.map(function (d) { return squash(lines[d].text); }), add.map(function (a) { return squash(lines[a].text); }))
        .forEach(function (pair) { ignored[del[pair[0]]] = true; ignored[add[pair[1]]] = true; });
    }
    return ignored;
  }
  /* The longest matching of equal items of a and b that keeps both orders
     (a longest common subsequence), as [index in a, index in b] pairs.
     Equal ends are matched directly (a re-indented file is one long run);
     the table covers only the middle. Past MATCH_CELLS equal items pair up
     regardless of order (b's indexes may then go back): moved lines count
     as matched. */
  var MATCH_CELLS = 4000000;
  function matchInOrder(a, b) {
    var pairs = [];
    var lo = 0;
    var hiA = a.length;
    var hiB = b.length;
    while (lo < hiA && lo < hiB && a[lo] === b[lo]) { pairs.push([lo, lo]); lo++; }
    var tail = [];
    while (hiA > lo && hiB > lo && a[hiA - 1] === b[hiB - 1]) { hiA--; hiB--; tail.unshift([hiA, hiB]); }
    var n = hiA - lo;
    var m = hiB - lo;
    if (n && m) {
      if ((n + 1) * (m + 1) > MATCH_CELLS) {
        // Too large for the table: equal items pair up in order of
        // appearance, whatever moved (a moved line in a reformatted file
        // of thousands of lines counts as reformatted).
        var waiting = Object.create(null);
        for (var h = lo; h < hiB; h++) (waiting[b[h]] = waiting[b[h]] || []).push(h);
        for (var g = lo; g < hiA; g++) {
          var queue = waiting[a[g]];
          if (queue && queue.length) pairs.push([g, queue.shift()]);
        }
        pairs.sort(function (p, q) { return p[0] - q[0]; });
      } else {
        var table = [];
        for (var x = 0; x <= n; x++) table.push(new Int32Array(m + 1));
        for (x = n - 1; x >= 0; x--) {
          for (var y = m - 1; y >= 0; y--) {
            table[x][y] = a[lo + x] === b[lo + y] ? table[x + 1][y + 1] + 1 : Math.max(table[x + 1][y], table[x][y + 1]);
          }
        }
        x = 0; y = 0;
        while (x < n && y < m) {
          if (a[lo + x] === b[lo + y]) { pairs.push([lo + x, lo + y]); x++; y++; }
          else if (table[x + 1][y] >= table[x][y + 1]) x++;
          else y++;
        }
      }
    }
    return pairs.concat(tail);
  }
  function lineSide(line) {
    return line.kind === "addition" ? "+" : line.kind === "deletion" ? "-" : " ";
  }

  /* Match a Guide ref to a diff file: exact path, then unique suffix, then
     unique basename (Markdown links usually name just the file). */
  /* The diff file a reference names: by its anchor (the SHA-256 of the
     path, see anchorFiles), else by path, path suffix or unique name. */
  function resolveRefFile(files, ref) {
    if (ref.anchor) {
      // The whole hash, or a prefix of it (GitLab's line ids use 9 digits).
      var anchored = files.filter(function (f) { return f.anchor && f.anchor.slice(0, ref.anchor.length) === ref.anchor; });
      if (anchored.length === 1) return anchored[0];
    }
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
  /* The line indexes of file within start–end: new-file line numbers, or
     old ones (side "old", and always for a removed file). Lines without a
     number on that side (removed lines in a new-side range, and the other
     way round) take the nearest numbered line of their hunk. */
  function claimRange(file, start, end, side) {
    var lines = file.lines;
    var key = side === "old" || file.status === "removed" ? "oldLine" : "newLine";
    var picked = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var position = line[key];
      if (position == null) {
        for (var j = i + 1; j < lines.length && lines[j].hunk === line.hunk; j++) {
          if (lines[j][key] != null) { position = lines[j][key]; break; }
        }
      }
      if (position == null) {
        for (var k = i - 1; k >= 0 && lines[k].hunk === line.hunk; k--) {
          if (lines[k][key] != null) { position = lines[k][key]; break; }
        }
      }
      if (position == null) position = key === "oldLine" ? line.hunk.oldStart : line.hunk.newStart;
      if (position >= start && position <= end) picked.push(i);
    }
    return picked;
  }

  /* The side a ref's numbers count on. Link text uses new-file numbers
     (old ones in a removed file), like GitHub's R<n>. Where the text gave
     the range and the anchor marks an old-side row (GitLab: a removed or
     unchanged line, #line_<hash>_<old>), the text counts old lines when
     only the old-side range contains that row: "line 12" linking the
     deleted old line 12. */
  function sideOf(file, ref) {
    var row = ref.anchorRow;
    if (!row || row.side !== "old" || ref.side === "old" || file.status === "removed") return ref.side;
    var at = -1;
    for (var i = 0; i < file.lines.length; i++) if (file.lines[i].oldLine === row.start) { at = i; break; }
    if (at < 0) return ref.side;
    var holds = function (side) { return claimRange(file, ref.start, ref.end, side).indexOf(at) !== -1; };
    return !holds(ref.side) && holds("old") ? "old" : ref.side;
  }

  /* Gives each diff file its anchor: the hex hash of its path, SHA-256 by
     default (GitHub's #diff-<anchor>R8-R20; GitLab uses SHA-1). Resolves
     to files; without Web Crypto, files keep no anchor (names still
     resolve). */
  function anchorFiles(files, subtle, algorithm) {
    subtle = subtle || (root.crypto && root.crypto.subtle);
    if (!subtle || typeof TextEncoder === "undefined") return Promise.resolve(files);
    return Promise.all(files.map(function (file) {
      return subtle.digest(algorithm || "SHA-256", new TextEncoder().encode(file.path)).then(function (hash) {
        file.anchor = Array.prototype.map.call(new Uint8Array(hash), function (b) { return (b < 16 ? "0" : "") + b.toString(16); }).join("");
      });
    })).then(function () { return files; }, function () { return files; });
  }


  /* indexes plus up to `context` unchanged lines around each change in
     them, within its hunk, sorted. Context is unchanged lines only, as in
     Files changed: a change that is not in indexes (another block's) ends
     it. */
  function withContext(file, indexes, context) {
    var keep = {};
    indexes.forEach(function (i) { keep[i] = true; });
    indexes.forEach(function (i) {
      if (!isChange(file.lines[i])) return;
      [-1, 1].forEach(function (step) {
        for (var d = 1; d <= context; d++) {
          var k = i + step * d;
          var line = file.lines[k];
          if (!line || line.hunk !== file.lines[i].hunk || (isChange(line) && !keep[k])) break;
          keep[k] = true;
        }
      });
    });
    return Object.keys(keep).map(Number).sort(function (a, b) { return a - b; });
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
          var indexes = claimRange(file, ref.start, ref.end, sideOf(file, ref));
          indexes.forEach(function (i) { if (isChange(file.lines[i])) claimed[file.index][i] = true; });
          return { ref: ref, file: file, indexes: indexes };
        }),
      };
    });
    var total = 0;
    var covered = 0;
    var remaining = [];
    // Ignored lines no block shows: listed apart, so nothing is hidden.
    var ignoredLeft = [];
    var ignoredCount = 0;
    files.forEach(function (file) {
      var left = [];
      var skipped = [];
      var ignored = ignoredLines(file.lines, lineSide, file.path);
      file.lines.forEach(function (line, i) {
        if (!isChange(line)) return;
        if (ignored[i]) {
          if (!claimed[file.index][i]) skipped.push(i);
          return;
        }
        total++;
        if (claimed[file.index][i]) covered++;
        else left.push(i);
      });
      if (left.length || (file.binary && !referenced[file.index])) {
        remaining.push({ file: file, indexes: left });
      }
      if (skipped.length) {
        ignoredLeft.push({ file: file, indexes: skipped });
        ignoredCount += skipped.length;
      }
    });
    return { blocks: blocks, remaining: remaining, ignored: ignoredLeft, ignoredCount: ignoredCount, total: total, covered: covered };
  }

  root.GuidedPRCore = {
    isTrusted: isTrusted,
    parseUnifiedDiff: parseUnifiedDiff,
    resolveRefFile: resolveRefFile,
    claimRange: claimRange,
    sideOf: sideOf,
    withContext: withContext,
    fileGaps: fileGaps,
    planGuide: planGuide,
    ignoredLines: ignoredLines,
    lineSide: lineSide,
    plain: plain,
    refFromLink: refFromLink,
    textRange: textRange,
    anchorFiles: anchorFiles,
    GITHUB_ANCHORS: GITHUB_ANCHORS,
    parsePost: parsePost,
    selectVersion: selectVersion,
    postSlug: postSlug,
    parseTabHash: parseTabHash,
    tabHash: tabHash,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GuidedPRCore;
})(typeof window !== "undefined" ? window : globalThis);
