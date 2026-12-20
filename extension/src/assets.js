/* Assets tab: gallery + per-type viewers.
   HTML assets run only in a sandboxed iframe without same-origin access;
   SVGs render through <img>; hosts other than the platform's own load
   only after a click. Registers the "assets" tab (tabs.js). */
(function (root) {
  "use strict";
  var Ext = root.GPTExt;
  var el = Ext.el;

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
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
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
    var viewer = el(doc, "div", "gpt-file gpt-viewer");
    var bar = el(doc, "div", "gpt-file-header");
    bar.appendChild(el(doc, "span", "gpt-file-path", asset.title));
    bar.appendChild(el(doc, "span", "gpt-label", KIND_LABEL[asset.kind] || asset.kind));
    if (asset.kind === "html") {
      var noScripts = el(doc, "span", "gpt-muted", "Sandboxed · scripts disabled");
      noScripts.title = "HTML assets are shown in a sandbox. The browser's extension security policy keeps their scripts from running.";
      bar.appendChild(noScripts);
    }
    var spacer = el(doc, "span", "gpt-spacer");
    bar.appendChild(spacer);
    var open = el(doc, "a", "gpt-button gpt-button-sm", "Open");
    open.href = asset.src;
    open.target = "_blank";
    open.rel = "noreferrer";
    bar.appendChild(open);
    var dl = el(doc, "button", "gpt-button gpt-button-sm", "Download");
    dl.type = "button";
    dl.addEventListener("click", function () { download(asset); });
    bar.appendChild(dl);
    viewer.appendChild(bar);
    var stageBody = el(doc, "div", "gpt-viewer-body");
    viewer.appendChild(stageBody);

    if (isExternal(asset.src, platform) && !confirmedExternal[asset.src]) {
      var host = new URL(asset.src, location.href).hostname;
      var gate = el(doc, "div", "gpt-blankslate");
      gate.appendChild(el(doc, "p", null,
        "This file is hosted on " + host + ", outside " + (platform ? platform.name : "this site") + ". It has not been loaded yet."));
      var load = el(doc, "button", "gpt-button", "Load from " + host);
      load.type = "button";
      load.addEventListener("click", function () {
        confirmedExternal[asset.src] = true;
        var fresh = viewerFor(doc, asset, confirmedExternal, platform);
        viewer.replaceWith(fresh);
      });
      gate.appendChild(load);
      stageBody.appendChild(gate);
      if (asset.caption) stageBody.appendChild(el(doc, "p", "gpt-caption", asset.caption));
      return viewer;
    }

    if (asset.kind === "image") {
      var img = doc.createElement("img");
      img.src = asset.src;
      img.alt = asset.title;
      img.className = "gpt-img-fit";
      img.addEventListener("click", function () {
        img.classList.toggle("gpt-img-fit");
      });
      stageBody.appendChild(img);
    } else if (asset.kind === "video") {
      var video = doc.createElement("video");
      video.src = asset.src;
      video.controls = true;
      video.loop = !!asset.loop;
      video.preload = "metadata";
      stageBody.appendChild(video);
    } else if (asset.kind === "html" || asset.kind === "pdf") {
      // GitHub's CSP blocks framing these hosts, so they open in the
      // extension's viewer page (see viewer/frame.js), which sandboxes HTML.
      var frame = doc.createElement("iframe");
      frame.className = "gpt-frame";
      frame.setAttribute("referrerpolicy", "no-referrer");
      frame.title = asset.title;
      var viewerSrc = Ext.viewerUrl(asset.src, asset.kind);
      if (viewerSrc) {
        frame.src = viewerSrc;
      } else {
        frame.setAttribute("sandbox", asset.kind === "html" ? "allow-scripts" : "");
        frame.src = asset.src;
      }
      stageBody.appendChild(frame);
    } else if (asset.kind === "markdown" || asset.kind === "text") {
      var pre = el(doc, "div", "gpt-text", "Loading\u2026");
      stageBody.appendChild(pre);
      var load = Ext.fetchText(asset.src);
      load.then(function (content) {
          if (asset.kind === "markdown") {
            pre.className = "gpt-text gpt-markdown";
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
      var card = el(doc, "div", "gpt-blankslate");
      card.appendChild(el(doc, "p", null, "No built-in viewer for this file type."));
      card.appendChild(el(doc, "p", "gpt-src", asset.src));
      stageBody.appendChild(card);
    }
    if (asset.caption) stageBody.appendChild(el(doc, "p", "gpt-caption", asset.caption));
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
    var view = root.GPTTabs.panel(doc, "assets");
    var toolbar = el(doc, "div", "gpt-toolbar");
    var title = el(doc, "div", "gpt-toolbar-title");
    title.appendChild(el(doc, "strong", null, "Review Assets"));
    title.appendChild(el(doc, "span", "gpt-muted",
      assets.length + (assets.length === 1 ? " file" : " files") +
      " \u00B7 by @" + (selection.active.author || "unknown")));
    toolbar.appendChild(title);
    view.appendChild(toolbar);
    if (selection.warning) {
      view.appendChild(el(doc, "div", "gpt-flash gpt-flash-warn",
        "A newer Assets post by @" + (selection.warning.author || "unknown") +
        " could not be read, so the last valid version is shown."));
    }
    var layout = el(doc, "div", "gpt-assets-layout");
    var rail = el(doc, "nav", "gpt-outline gpt-rail");
    rail.setAttribute("aria-label", "Assets");
    var stage = el(doc, "div", "gpt-stage");
    layout.appendChild(rail);
    layout.appendChild(stage);
    view.appendChild(layout);
    var confirmedExternal = {};
    var buttons = [];
    function show(index) {
      buttons.forEach(function (b, i) {
        b.classList.toggle("gpt-selected", i === index);
        if (i === index) b.setAttribute("aria-current", "true");
        else b.removeAttribute("aria-current");
      });
      stage.replaceChildren(viewerFor(doc, assets[index], confirmedExternal, platform));
    }
    var lastGroup = null;
    assets.forEach(function (asset, index) {
      if (asset.group && asset.group !== lastGroup) {
        rail.appendChild(el(doc, "div", "gpt-outline-chapter", asset.group));
        lastGroup = asset.group;
      }
      var button = el(doc, "button", "gpt-outline-item gpt-rail-item");
      button.type = "button";
      if (asset.kind === "image" && !isExternal(asset.src, platform)) {
        var thumb = doc.createElement("img");
        thumb.src = asset.src;
        thumb.alt = "";
        thumb.className = "gpt-thumb";
        button.appendChild(thumb);
      } else {
        button.appendChild(el(doc, "span", "gpt-thumb gpt-thumb-kind", KIND_SHORT[asset.kind] || "FILE"));
      }
      button.appendChild(el(doc, "span", "gpt-outline-label", asset.title));
      button.addEventListener("click", function () { show(index); });
      buttons.push(button);
      rail.appendChild(button);
    });
    if (assets.length) show(0);
    return view;
  }

  root.GPTTabs.register({
    id: "assets",
    label: "Review Assets",
    icon: "image",
    order: 20,
    noun: "Assets",
    count: function (sel) { return sel.active ? sel.active.assets.assets.length : 0; },
    describe: function (assets) { return "Assets (" + (assets.assets ? assets.assets.length : 0) + " files)"; },
    empty: function () {
      return {
        title: "No Review Assets yet",
        text: "Review Assets collect the screenshots, recordings, reports and other files that help review this " + root.GPTExt.term("pr") + ", " +
          "in a gallery with a viewer for each file type.",
        hint: "Post a comment that starts with \u201C## Assets\u201D and add images, videos or links to files below it, " +
          "each with a short caption underneath.",
      };
    },
    render: function (ctx) { return buildAssetsPanel(ctx.doc, ctx.sel, ctx.platform); },
  });

  root.GPTAssets = { buildAssetsPanel: buildAssetsPanel, renderMarkdown: renderMarkdown };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GPTAssets;
})(typeof window !== "undefined" ? window : globalThis);
