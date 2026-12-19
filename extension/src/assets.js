/* Assets tab: gallery + per-type viewers.
   HTML assets run only in a sandboxed iframe without same-origin access;
   SVGs render through <img>; external hosts load only after a click. */
(function (root) {
  "use strict";

  function el(doc, tag, cls, textValue) {
    var node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (textValue != null) node.textContent = textValue;
    return node;
  }

  var TRUSTED_HOST = /(^|\.)(github\.com|githubusercontent\.com|githubassets\.com)$/;

  function isExternal(src) {
    try {
      var url = new URL(src, location.href);
      return /^https?:$/.test(url.protocol) && !TRUSTED_HOST.test(url.hostname);
    } catch (e) {
      return false;
    }
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  /* Minimal Markdown renderer: escapes everything first, then applies a
     small safe subset. Raw HTML in Markdown assets never reaches the DOM. */
  function renderMarkdown(markdown) {
    var html = escapeHtml(markdown)
      .replace(/^### (.*)$/gm, "<h3>$1</h3>")
      .replace(/^## (.*)$/gm, "<h2>$1</h2>")
      .replace(/^# (.*)$/gm, "<h1>$1</h1>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
      .replace(/^- (.*)$/gm, "<li>$1</li>")
      .replace(/\n{2,}/g, "</p><p>");
    return "<p>" + html + "</p>";
  }

  function filenameFor(asset) {
    var base = (asset.title || "download").replace(/[^\w.\-]+/g, "-").replace(/^-+|-+$/g, "");
    var ext = (asset.src.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i) || [])[1];
    if (ext && base.toLowerCase().indexOf("." + ext.toLowerCase()) === -1) base += "." + ext;
    return base || "download";
  }

  function download(asset) {
    fetch(asset.src, { credentials: "include" })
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

  function viewerFor(doc, asset, confirmedExternal) {
    var viewer = el(doc, "div", "gpt-viewer");
    var bar = el(doc, "div", "gpt-viewer-bar");
    bar.appendChild(el(doc, "strong", null, asset.title));
    bar.appendChild(el(doc, "span", "gpt-kind", asset.kind));
    var open = el(doc, "a", "gpt-btn", "Open");
    open.href = asset.src;
    open.target = "_blank";
    open.rel = "noreferrer";
    bar.appendChild(open);
    var dl = el(doc, "button", "gpt-btn", "Download");
    dl.type = "button";
    dl.addEventListener("click", function () { download(asset); });
    bar.appendChild(dl);
    viewer.appendChild(bar);

    if (isExternal(asset.src) && !confirmedExternal[asset.src]) {
      var host = new URL(asset.src, location.href).hostname;
      var gate = el(doc, "div", "gpt-gate");
      gate.appendChild(el(doc, "p", null,
        "This file is hosted on " + host + ", outside GitHub. It has not been loaded yet."));
      var load = el(doc, "button", "gpt-btn", "Load from " + host);
      load.type = "button";
      load.addEventListener("click", function () {
        confirmedExternal[asset.src] = true;
        var fresh = viewerFor(doc, asset, confirmedExternal);
        viewer.replaceWith(fresh);
      });
      gate.appendChild(load);
      viewer.appendChild(gate);
      if (asset.caption) viewer.appendChild(el(doc, "p", "gpt-caption", asset.caption));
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
      viewer.appendChild(img);
    } else if (asset.kind === "video") {
      var video = doc.createElement("video");
      video.src = asset.src;
      video.controls = true;
      video.loop = !!asset.loop;
      video.preload = "metadata";
      viewer.appendChild(video);
    } else if (asset.kind === "html") {
      var frame = doc.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.setAttribute("referrerpolicy", "no-referrer");
      frame.className = "gpt-frame";
      frame.src = asset.src;
      viewer.appendChild(frame);
    } else if (asset.kind === "pdf") {
      var pdf = doc.createElement("iframe");
      pdf.className = "gpt-frame";
      pdf.src = asset.src;
      viewer.appendChild(pdf);
    } else if (asset.kind === "markdown" || asset.kind === "text") {
      var pre = el(doc, "div", "gpt-text", "Loading\u2026");
      viewer.appendChild(pre);
      fetch(asset.src, { credentials: "include" })
        .then(function (res) { if (!res.ok) throw new Error("fetch failed"); return res.text(); })
        .then(function (content) {
          if (asset.kind === "markdown") {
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
      var card = el(doc, "div", "gpt-card");
      card.appendChild(el(doc, "p", null, "No built-in viewer for this file type."));
      card.appendChild(el(doc, "p", "gpt-src", asset.src));
      viewer.appendChild(card);
    }
    if (asset.caption) viewer.appendChild(el(doc, "p", "gpt-caption", asset.caption));
    return viewer;
  }

  function buildAssetsPanel(doc, selection) {
    var assets = selection.active.assets.assets;
    var panel = el(doc, "div", "gpt-panel");
    panel.id = "gpt-assets-panel";
    var header = el(doc, "div", "gpt-panel-header");
    header.appendChild(el(doc, "h2", null, "Assets"));
    header.appendChild(el(doc, "span", "gpt-source",
      assets.length + " files \u00B7 by @" + (selection.active.author || "unknown")));
    panel.appendChild(header);
    if (selection.warning) {
      panel.appendChild(el(doc, "p", "gpt-banner gpt-banner-warn",
        "A newer Assets post by @" + (selection.warning.author || "unknown") +
        " could not be parsed, so the last valid version is shown."));
    }
    var layout = el(doc, "div", "gpt-assets-layout");
    var rail = el(doc, "div", "gpt-rail");
    var stage = el(doc, "div", "gpt-stage");
    layout.appendChild(rail);
    layout.appendChild(stage);
    panel.appendChild(layout);
    var confirmedExternal = {};
    var buttons = [];
    function show(index) {
      buttons.forEach(function (b, i) { b.classList.toggle("gpt-selected", i === index); });
      stage.replaceChildren(viewerFor(doc, assets[index], confirmedExternal));
    }
    var lastGroup = null;
    assets.forEach(function (asset, index) {
      if (asset.group && asset.group !== lastGroup) {
        rail.appendChild(el(doc, "div", "gpt-rail-group", asset.group));
        lastGroup = asset.group;
      }
      var button = el(doc, "button", "gpt-rail-item");
      button.type = "button";
      if (asset.kind === "image") {
        var thumb = doc.createElement("img");
        thumb.src = asset.src;
        thumb.alt = "";
        thumb.className = "gpt-thumb";
        button.appendChild(thumb);
      }
      button.appendChild(el(doc, "span", null, asset.title));
      button.appendChild(el(doc, "span", "gpt-kind", asset.kind));
      button.addEventListener("click", function () { show(index); });
      buttons.push(button);
      rail.appendChild(button);
    });
    if (assets.length) show(0);
    return panel;
  }

  root.GPTAssets = { buildAssetsPanel: buildAssetsPanel, renderMarkdown: renderMarkdown };
  if (typeof module !== "undefined" && module.exports) module.exports = root.GPTAssets;
})(typeof window !== "undefined" ? window : globalThis);
