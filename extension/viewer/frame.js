/* Extension-owned viewer for assets the page cannot show itself: GitHub's
   CSP only allows frames from two of its own hosts and media from a few
   (Chrome applies it to elements a content script adds), and
   raw.githubusercontent.com forbids framing. The asset is fetched here and
   shown from memory:
   - html: nested data: iframe, sandbox="allow-scripts" without
     allow-same-origin: its scripts get an opaque origin.
   - pdf: data: URL, rendered by the browser PDF viewer.
   - video: played from its URL.
   Only https, and plain http from the self-managed hosts in the settings
   (which the user gave access to). theme=dark: a dark page around it. */
(function () {
  "use strict";
  var api = typeof browser !== "undefined" ? browser : typeof chrome !== "undefined" ? chrome : null;
  var params = new URLSearchParams(location.hash.slice(1));
  var src = params.get("src") || "";
  var kind = params.get("kind") || "";
  var stage = document.getElementById("stage");
  if (params.get("theme") === "dark") document.documentElement.classList.add("dark");

  function note(text) {
    stage.textContent = "";
    var p = document.createElement("p");
    p.className = "note";
    p.textContent = text;
    stage.appendChild(p);
  }

  /* The hostnames of the settings' hosts. */
  function settingsHosts() {
    if (!api || !api.storage || !api.storage.local) return Promise.resolve([]);
    return Promise.resolve(api.storage.local.get("hosts")).then(function (items) {
      return ((items && items.hosts) || []).map(function (h) {
        try { return new URL(h.url).hostname; } catch (e) { return null; }
      }).filter(Boolean);
    }, function () { return []; });
  }

  function dataUrl(blob, type) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsDataURL(new Blob([blob], { type: type }));
    });
  }

  function play(url) {
    stage.textContent = "";
    var video = document.createElement("video");
    video.controls = true;
    video.loop = params.get("loop") === "1";
    video.preload = "metadata";
    video.addEventListener("error", function () { note("Could not play this video. Use Open or Download instead."); });
    video.src = url.href;
    stage.appendChild(video);
  }

  /* data: URLs, not blob: or srcdoc: Firefox's PDF viewer ignores blob:
     PDFs inside extension frames, and srcdoc would inherit this page's CSP
     (which blocks the asset's own scripts). Cookies go only to the
     platform's own hosts. */
  function show(url, own) {
    fetch(url.href, { credentials: own ? "include" : "omit" })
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
  }

  var url;
  try { url = new URL(src); } catch (e) { note("Invalid asset URL."); return; }
  if (url.protocol !== "https:" && url.protocol !== "http:") { note("Only web addresses can be shown."); return; }
  settingsHosts().then(function (hosts) {
    var configured = hosts.indexOf(url.hostname) !== -1;
    if (url.protocol === "http:" && !configured) { note("Only https assets can be shown."); return; }
    if (kind === "video") play(url);
    else show(url, configured || /^(github|gitlab)\.com$/.test(url.hostname));
  });
})();
