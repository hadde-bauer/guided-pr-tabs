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

  function parseRangeFromLink(linkText, href) {
    var source = (linkText || "") + " " + decodeURIComponent(href || "");
    var match = source.match(/(?:lines?\s*)?(\d+)\s*[-\u2013]\s*(\d+)/i);
    if (match) return { start: parseInt(match[1], 10), end: parseInt(match[2], 10) };
    var single = source.match(/(?:line\s*)?(\d+)\b/i);
    if (single) return { start: parseInt(single[1], 10), end: parseInt(single[1], 10) };
    return null;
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
    var sawGuideHeading = false;
    var elements = body.querySelectorAll("h2, h3, h4, p, ul, ol");
    for (var k = 0; k < elements.length; k++) {
      var el = elements[k];
      if (el.closest("details")) continue;
      var tag = el.tagName.toLowerCase();
      if (tag === "h2" && normalizeTitle(text(el)) === "guide") sawGuideHeading = true;
      else if (tag === "h3") currentChapter = text(el);
      else if (tag === "h4") {
        current = {
          title: text(el),
          chapter: currentChapter,
          descriptionParts: [],
          refs: (metaByTitle[normalizeTitle(text(el))] || []).slice(),
        };
        blocks.push(current);
      } else if (tag === "p" && current) {
        if (text(el)) current.descriptionParts.push(text(el));
      } else if ((tag === "ul" || tag === "ol") && current) {
        var links = el.querySelectorAll("a[href]");
        for (var m = 0; m < links.length; m++) {
          if (current.refs.length) continue;
          var range = parseRangeFromLink(text(links[m]), links[m].getAttribute("href"));
          var label = text(links[m]).split("\u00B7")[0].split("\u00b7")[0].trim();
          if (range) {
            current.refs.push({ file: label, start: range.start, end: range.end, fromLink: true });
          }
        }
      }
    }
    if (!blocks.length && meta) {
      Object.keys(metaByTitle).forEach(function () {});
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
    var present = sawGuideHeading || !!meta || blocks.length > 0;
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
    var sawAssetsHeading = false;
    function addAsset(src, title, fromElement) {
      if (!src || seen[src]) return null;
      if (/^#/.test(src)) return null;
      var kind = inferAssetKind(src, null);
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
    var elements = body.querySelectorAll("h2, h3, img, video, source, a, p");
    for (var k = 0; k < elements.length; k++) {
      var el = elements[k];
      if (el.closest("details")) continue;
      var tag = el.tagName.toLowerCase();
      if (tag === "h2" && normalizeTitle(text(el)) === "assets") sawAssetsHeading = true;
      else if (tag === "h2" || tag === "h3") group = text(el);
      else if (tag === "img") addAsset(el.getAttribute("src"), el.getAttribute("alt"), "img");
      else if (tag === "video") addAsset(el.getAttribute("src"), el.getAttribute("title"), "video");
      else if (tag === "source") addAsset(el.getAttribute("src"), null, "video");
      else if (tag === "a") addAsset(el.getAttribute("href"), text(el), "a");
      else if (tag === "p") {
        if (!el.querySelector("img, video, a[href]") && assets.length) {
          var last = assets[assets.length - 1];
          if (last && !last.caption && text(el)) last.caption = text(el);
        }
      }
    }
    var present = sawAssetsHeading || metaTexts.length > 0 || assets.length > 0;
    // Assets are only a comment type when the post declares itself as one;
    // a stray image in a normal comment must not create a tab.
    if (!sawAssetsHeading && !metaTexts.length) return null;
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

  root.GPTCore = {
    TRUSTED_ASSOCIATIONS: TRUSTED_ASSOCIATIONS,
    isTrusted: isTrusted,
    inferAssetKind: inferAssetKind,
    parseGuideBody: parseGuideBody,
    parseAssetsBody: parseAssetsBody,
    parsePost: parsePost,
    selectVersion: selectVersion,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GPTCore;
})(typeof window !== "undefined" ? window : globalThis);
