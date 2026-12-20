/* Extension-owned viewer for assets GitHub's page cannot frame: GitHub's
   CSP only allows frames from two of its own hosts, and
   raw.githubusercontent.com forbids framing. The asset is fetched here and
   shown from memory:
   - html: nested data: iframe, sandbox="allow-scripts" without
     allow-same-origin: its scripts get an opaque origin.
   - pdf: data: URL, rendered by the browser PDF viewer. */
(function () {
  "use strict";
  var params = new URLSearchParams(location.hash.slice(1));
  var src = params.get("src") || "";
  var kind = params.get("kind") || "";
  var stage = document.getElementById("stage");

  function note(text) {
    stage.textContent = "";
    var p = document.createElement("p");
    p.className = "note";
    p.textContent = text;
    stage.appendChild(p);
  }

  var url;
  try { url = new URL(src); } catch (e) { note("Invalid asset URL."); return; }
  if (url.protocol !== "https:") { note("Only https assets can be shown."); return; }

  function dataUrl(blob, type) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsDataURL(new Blob([blob], { type: type }));
    });
  }

  // data: URLs, not blob: or srcdoc: Firefox's PDF viewer ignores blob:
  // PDFs inside extension frames, and srcdoc would inherit this page's CSP
  // (which blocks the asset's own scripts).
  fetch(url.href, { credentials: url.hostname === "github.com" ? "include" : "omit" })
    .then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.blob();
    })
    .then(function (blob) {
      if (kind !== "pdf" && kind !== "html") throw new Error("unsupported type");
      return dataUrl(blob, kind === "pdf" ? "application/pdf" : "text/html;charset=utf-8");
    })
    .then(function (href) {
      stage.textContent = "";
      var frame = document.createElement("iframe");
      if (kind === "html") {
        frame.setAttribute("sandbox", "allow-scripts");
        frame.setAttribute("referrerpolicy", "no-referrer");
      }
      frame.src = href;
      stage.appendChild(frame);
    })
    .catch(function (error) {
      note("Could not load this file (" + error.message + "). Use Open or Download instead.");
    });
})();
