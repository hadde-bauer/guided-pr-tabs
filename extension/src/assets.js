/* Assets tab: gallery + per-type viewers.
   HTML assets run only in a sandboxed iframe without same-origin access;
   SVGs render through <img>; hosts other than the platform's own load
   only after a click. Registers the "assets" tab (tabs.js). */
(function (root) {
  "use strict";
  var Ext = root.GuidedPRExt;
  var el = Ext.el;

  /* GitHub's Turbo replaces the history entry's state on load, so after a
     reload the file that was showing comes from sessionStorage. */
  var SHOWN_KEY = "gpr:asset-shown";
  var shownBeforeReload = (function () {
    try {
      var shown = JSON.parse(root.sessionStorage.getItem(SHOWN_KEY));
      var reload = root.performance.getEntriesByType("navigation")[0].type === "reload";
      return reload && shown.page === location.pathname + location.hash ? shown.src : null;
    } catch (e) {
      return null;
    }
  })();

  function isExternal(src, platform) {
    try {
      var url = new URL(src, location.href);
      return /^https?:$/.test(url.protocol) && url.origin !== location.origin && !(platform && platform.isOwnHost(url.hostname));
    } catch (e) {
      return false;
    }
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function inline(textValue) {
    return escapeHtml(textValue)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  }

  /* Small line-based Markdown renderer. Every piece of text is escaped
     before markup is added, so raw HTML in a Markdown asset never reaches
     the DOM; links are limited to http(s). */
  function renderMarkdown(markdown) {
    var out = [];
    var para = [];
    var list = null;
    var quote = [];
    var fence = null;
    function flush() {
      if (para.length) { out.push("<p>" + inline(para.join(" ")) + "</p>"); para = []; }
      if (list) { out.push("<" + list.tag + ">" + list.items.map(function (i) { return "<li>" + inline(i) + "</li>"; }).join("") + "</" + list.tag + ">"); list = null; }
      if (quote.length) { out.push("<blockquote><p>" + inline(quote.join(" ")) + "</p></blockquote>"); quote = []; }
    }
    String(markdown || "").replace(/\r\n?/g, "\n").split("\n").forEach(function (line) {
      if (fence !== null) {
        if (/^\s*```/.test(line)) { out.push("<pre><code>" + escapeHtml(fence.join("\n")) + "</code></pre>"); fence = null; }
        else fence.push(line);
        return;
      }
      var m;
      if (/^\s*```/.test(line)) { flush(); fence = []; }
      else if (!line.trim()) flush();
      else if ((m = line.match(/^(#{1,6})\s+(.*)$/))) { flush(); out.push("<h" + m[1].length + ">" + inline(m[2]) + "</h" + m[1].length + ">"); }
      else if ((m = line.match(/^\s*[-*+]\s+(.*)$/))) {
        if (para.length || quote.length || (list && list.tag !== "ul")) flush();
        if (!list) list = { tag: "ul", items: [] };
        list.items.push(m[1]);
      } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
        if (para.length || quote.length || (list && list.tag !== "ol")) flush();
        if (!list) list = { tag: "ol", items: [] };
        list.items.push(m[1]);
      } else if ((m = line.match(/^>\s?(.*)$/))) {
        if (para.length || list) flush();
        quote.push(m[1]);
      } else if (/^(-{3,}|\*{3,})\s*$/.test(line)) { flush(); out.push("<hr>"); }
      else if (list) list.items[list.items.length - 1] += " " + line.trim();
      else para.push(line.trim());
    });
    if (fence !== null) out.push("<pre><code>" + escapeHtml(fence.join("\n")) + "</code></pre>");
    flush();
    return out.join("\n");
  }

  function filenameFor(asset) {
    var base = (asset.title || "download").replace(/[^\w.\-]+/g, "-").replace(/^-+|-+$/g, "");
    var ext = (asset.src.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i) || [])[1];
    if (ext && base.toLowerCase().indexOf("." + ext.toLowerCase()) === -1) base += "." + ext;
    return base || "download";
  }

  function download(asset) {
    var sameOrigin = new URL(asset.src, location.href).origin === location.origin;
    fetch(asset.src, { credentials: sameOrigin ? "include" : "omit" })
      .then(function (res) { if (!res.ok) throw new Error("fetch failed"); return res.blob(); })
      .then(function (blob) {
        var a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = filenameFor(asset);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
      })
      .catch(function () { window.open(asset.src, "_blank", "noreferrer"); });
  }

  function viewerFor(doc, asset, confirmedExternal, platform) {
    var viewer = el(doc, "div", "gpr-file gpr-viewer");
    var bar = el(doc, "div", "gpr-file-header");
    var title = el(doc, "span", "gpr-file-path gpr-viewer-title", asset.title);
    title.title = asset.title;
    bar.appendChild(title);
    bar.appendChild(el(doc, "span", "gpr-label", KIND_LABEL[asset.kind] || asset.kind));
    if (asset.kind === "html") {
      var noScripts = el(doc, "span", "gpr-muted", "Sandboxed · scripts disabled");
      noScripts.title = "HTML assets are shown in a sandbox. The browser's extension security policy keeps their scripts from running.";
      bar.appendChild(noScripts);
    }
    var spacer = el(doc, "span", "gpr-spacer");
    bar.appendChild(spacer);
    bar.appendChild(Ext.externalLink(doc, "gpr-button gpr-button-sm", "Open", asset.src));
    var dl = el(doc, "button", "gpr-button gpr-button-sm", "Download");
    dl.type = "button";
    dl.addEventListener("click", function () { download(asset); });
    bar.appendChild(dl);
    viewer.appendChild(bar);
    var stageBody = el(doc, "div", "gpr-viewer-body");
    viewer.appendChild(stageBody);

    if (isExternal(asset.src, platform) && !confirmedExternal[asset.src]) {
      var host = new URL(asset.src, location.href).hostname;
      var gate = el(doc, "div", "gpr-blankslate");
      gate.appendChild(el(doc, "p", null,
        "This file is hosted on " + host + ", outside " + (platform ? platform.name : "this site") + ". It has not been loaded yet."));
      var load = el(doc, "button", "gpr-button", "Load from " + host);
      load.type = "button";
      load.addEventListener("click", function () {
        confirmedExternal[asset.src] = true;
        var fresh = viewerFor(doc, asset, confirmedExternal, platform);
        viewer.replaceWith(fresh);
      });
      gate.appendChild(load);
      stageBody.appendChild(gate);
      if (asset.caption) stageBody.appendChild(el(doc, "p", "gpr-caption", asset.caption));
      return viewer;
    }

    var failed = function (node) {
      node.replaceWith(el(doc, "p", "gpr-blankslate", "Could not load this file here. Use Open or Download instead."));
    };
    var viewerFrame = function (src, kind) {
      var frame = doc.createElement("iframe");
      frame.className = "gpr-frame" + (kind === "video" ? " gpr-frame-video" : "");
      frame.setAttribute("referrerpolicy", "no-referrer");
      frame.title = asset.title;
      frame.src = src;
      return frame;
    };
    if (asset.kind === "image") {
      var img = doc.createElement("img");
      if (isExternal(asset.src, platform)) img.referrerPolicy = "no-referrer";
      img.addEventListener("error", function () { failed(img); });
      img.src = asset.src;
      img.alt = asset.title;
      img.className = "gpr-img-fit";
      img.addEventListener("click", function () {
        img.classList.toggle("gpr-img-fit");
      });
      stageBody.appendChild(img);
    } else if (asset.kind === "video") {
      var video = doc.createElement("video");
      video.controls = true;
      video.loop = !!asset.loop;
      video.preload = "metadata";
      // Chrome holds it to the page's CSP (GitHub's media-src leaves out
      // raw.githubusercontent.com): then the extension's viewer plays it.
      video.addEventListener("error", function () {
        var fallback = Ext.viewerUrl(asset.src, "video", { dark: Ext.pageIsDark(doc), loop: asset.loop });
        if (fallback && video.isConnected) video.replaceWith(viewerFrame(fallback, "video"));
        else if (video.isConnected) failed(video);
      });
      if (isExternal(asset.src, platform)) video.setAttribute("referrerpolicy", "no-referrer");
      video.src = asset.src;
      stageBody.appendChild(video);
    } else if (asset.kind === "html" || asset.kind === "pdf") {
      // GitHub's CSP blocks framing these hosts, so they open in the
      // extension's viewer page (see viewer/frame.js), which sandboxes HTML.
      var viewerSrc = Ext.viewerUrl(asset.src, asset.kind, { dark: Ext.pageIsDark(doc) });
      var frame = viewerFrame(viewerSrc || asset.src, asset.kind);
      if (!viewerSrc) frame.setAttribute("sandbox", asset.kind === "html" ? "allow-scripts" : "");
      stageBody.appendChild(frame);
    } else if (asset.kind === "markdown" || asset.kind === "text") {
      var pre = el(doc, "div", "gpr-text", "Loading\u2026");
      stageBody.appendChild(pre);
      var load = Ext.fetchText(asset.src);
      load.then(function (content) {
          if (asset.kind === "markdown") {
            pre.className = "gpr-text gpr-markdown";
            pre.innerHTML = renderMarkdown(content);
          } else {
            var pretty = content;
            if (/\.json([?#]|$)/i.test(asset.src)) {
              try { pretty = JSON.stringify(JSON.parse(content), null, 2); } catch (e) {}
            }
            pre.textContent = "";
            var code = el(doc, "pre", null, pretty);
            pre.appendChild(code);
          }
        })
        .catch(function () {
          pre.textContent = "Could not load this file here. Use Open or Download instead.";
        });
    } else {
      var card = el(doc, "div", "gpr-blankslate");
      card.appendChild(el(doc, "p", null, "No built-in viewer for this file type."));
      card.appendChild(el(doc, "p", "gpr-src", asset.src));
      stageBody.appendChild(card);
    }
    if (asset.caption) stageBody.appendChild(el(doc, "p", "gpr-caption", asset.caption));
    return viewer;
  }

  var KIND_LABEL = {
    image: "Image", video: "Video", html: "HTML", markdown: "Markdown",
    pdf: "PDF", text: "Text", other: "File",
  };

  var KIND_SHORT = {
    image: "IMG", video: "VID", html: "HTML", markdown: "MD", pdf: "PDF", text: "TXT", other: "FILE",
  };

  /* platform: whose hosts count as its own (default: the first one). */
  function buildAssetsPanel(doc, selection, platform) {
    platform = platform || Ext.platformOf(null);
    var assets = selection.active.assets.assets;
    var view = root.GuidedPRTabs.panel(doc, "assets");
    var toolbar = el(doc, "div", "gpr-toolbar");
    var title = el(doc, "div", "gpr-toolbar-title");
    title.appendChild(el(doc, "strong", null, "Review Assets"));
    title.appendChild(el(doc, "span", "gpr-muted",
      assets.length + (assets.length === 1 ? " file" : " files") +
      " \u00B7 by @" + (selection.active.author || "unknown")));
    toolbar.appendChild(title);
    view.appendChild(toolbar);
    var layout = el(doc, "div", "gpr-assets-layout");
    var rail = el(doc, "nav", "gpr-outline gpr-rail");
    rail.setAttribute("aria-label", "Assets");
    var stage = el(doc, "div", "gpr-stage");
    layout.appendChild(rail);
    layout.appendChild(stage);
    view.appendChild(layout);
    var confirmedExternal = {};
    var buttons = [];
    /* The picked file, kept in this history entry (Back, Forward, reload). */
    function remember(index) {
      var history = doc.defaultView && doc.defaultView.history;
      if (!history) return;
      try { history.replaceState(Object.assign({}, history.state, { gprAsset: assets[index].src }), ""); } catch (e) {}
    }
    function remembered() {
      var history = doc.defaultView && doc.defaultView.history;
      var inEntry = history && history.state && history.state.gprAsset;
      var src = inEntry || shownBeforeReload;
      shownBeforeReload = null;
      var index = src ? assets.map(function (a) { return a.src; }).indexOf(src) : -1;
      if (index < 0) return 0;
      if (!inEntry) remember(index);
      return index;
    }
    function show(index) {
      view.gprEntry = function () { return { gprAsset: assets[index].src }; };
      buttons.forEach(function (b, i) {
        b.classList.toggle("gpr-selected", i === index);
        if (i === index) b.setAttribute("aria-current", "true");
        else b.removeAttribute("aria-current");
      });
      stage.replaceChildren(viewerFor(doc, assets[index], confirmedExternal, platform));
      try {
        root.sessionStorage.setItem(SHOWN_KEY, JSON.stringify({ page: location.pathname + location.hash, src: assets[index].src }));
      } catch (e) {}
    }
    var lastGroup = null;
    assets.forEach(function (asset, index) {
      if (asset.group && asset.group !== lastGroup) {
        rail.appendChild(el(doc, "div", "gpr-outline-chapter", asset.group));
        lastGroup = asset.group;
      }
      var button = el(doc, "button", "gpr-outline-item gpr-rail-item");
      button.type = "button";
      if (asset.kind === "image" && !isExternal(asset.src, platform)) {
        var thumb = doc.createElement("img");
        thumb.src = asset.src;
        thumb.alt = "";
        thumb.className = "gpr-thumb";
        button.appendChild(thumb);
      } else {
        button.appendChild(el(doc, "span", "gpr-thumb gpr-thumb-kind", KIND_SHORT[asset.kind] || "FILE"));
      }
      button.appendChild(el(doc, "span", "gpr-outline-label", asset.title));
      button.addEventListener("click", function () {
        show(index);
        remember(index);
        // One column (narrow): the file shows below the list, maybe out of sight.
        var stageTop = stage.getBoundingClientRect().top;
        var win = doc.defaultView;
        if (stageTop >= rail.getBoundingClientRect().bottom - 1 && win && stageTop > win.innerHeight * 0.5) {
          stage.scrollIntoView({ block: "start", behavior: "smooth" });
        }
      });
      buttons.push(button);
      rail.appendChild(button);
    });
    if (assets.length) show(remembered());
    return view;
  }

  root.GuidedPRTabs.register({
    id: "assets",
    label: "Review Assets",
    icon: "image",
    order: 20,
    noun: "Assets",
    count: function (sel) { return sel.latest ? sel.latest.assets.assets.length : 0; },
    size: function (assets) { var n = assets.assets ? assets.assets.length : 0; return n + (n === 1 ? " file" : " files"); },
    describe: function (assets) {
      var count = assets.assets ? assets.assets.length : 0;
      return "Assets (" + count + (count === 1 ? " file" : " files");
    },
    broken: "Assets that could not be read",
    empty: function () {
      return {
        title: "No Review Assets yet",
        text: "Review Assets collect the screenshots, recordings, reports and other files that help review this " + root.GuidedPRExt.term("pr") + ", " +
          "in a gallery with a viewer for each file type.",
        hint: "Post a comment that starts with \u201C## Assets\u201D and add images, videos or links to files below it, " +
          "each with a short caption underneath.",
      };
    },
    render: function (ctx) { return buildAssetsPanel(ctx.doc, ctx.sel, ctx.platform); },
  });

  root.GuidedPRAssets = { buildAssetsPanel: buildAssetsPanel, renderMarkdown: renderMarkdown };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GuidedPRAssets;
})(typeof window !== "undefined" ? window : globalThis);
