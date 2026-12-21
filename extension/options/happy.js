/* What the settings page and the toolbar popup share: the checks behind
   their lamps (the local helper, the browser's sessions, a host's
   reachability) and the happy bits (lamps with faces, the mascot).
   Loaded before options.js / popup.js as window.GuidedPRHappy. */
(function (root) {
  "use strict";
  var HELPER = "guided_pr_tabs_agent";
  var SVG = "http://www.w3.org/2000/svg";

  function api() {
    if (typeof browser !== "undefined" && browser.runtime) return browser;
    if (typeof chrome !== "undefined" && chrome.runtime) return chrome;
    return null;
  }

  /* An address as typed ("gitlab.example.com", "http://127.0.0.1:8929")
     -> { origin, host (with port), hostname }, or null. */
  function address(input) {
    var text = String(input || "").trim();
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = "https://" + text;
    try {
      var url = new URL(text);
      return { origin: url.origin, host: url.host, hostname: url.hostname };
    } catch (e) { return null; }
  }

  /* ---------- the local helper ---------- */

  /* One question to the helper: its first answer. Errors carry code
     "missing" (not registered for this browser), "forbidden" (registered
     for another copy of the add-on) or "timeout". */
  function askHelper(message, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var browserApi = api();
      var port = null;
      var done = false;
      var timer = setTimeout(function () { fail("The helper did not answer in time.", "timeout"); }, timeoutMs || 45000);
      function finish(fn, value) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { if (port) port.disconnect(); } catch (e) {}
        fn(value);
      }
      function fail(text, code) {
        var error = new Error(text);
        error.code = code || (/forbidden/i.test(text) ? "forbidden" : "missing");
        finish(reject, error);
      }
      try { port = browserApi.runtime.connectNative(HELPER); } catch (e) { fail(String(e && e.message || e)); return; }
      port.onMessage.addListener(function (answer) { finish(resolve, answer); });
      port.onDisconnect.addListener(function (p) {
        var error = (p && p.error) || browserApi.runtime.lastError;
        fail(error ? String(error.message || error) : "The helper closed without answering.");
      });
      port.postMessage(message);
    });
  }

  /* The helper's status ({ type: "status", helper, git, clis, tools,
     accounts }) plus installed/outdated. accounts: [{ platform, host }].
     A helper from before "status" knows "detect" only: then there are no
     versions and no logins (outdated). */
  function helperStatus(accounts) {
    return askHelper({ type: "status", accounts: accounts || [] }).then(function (answer) {
      if (answer && answer.type === "status") return Object.assign({ installed: true, outdated: false }, answer);
      if (answer && answer.type === "error" && /unknown request/i.test(String(answer.message))) {
        return askHelper({ type: "detect" }).then(function (found) {
          var clis = found.clis || {};
          return {
            installed: true, outdated: true, helper: null, git: null, accounts: null,
            clis: Object.keys(clis).map(function (id) { return { id: id, platform: id === "gh" ? "github" : "gitlab", path: clis[id] ? id : null, version: null }; }),
            tools: (found.tools || []).map(function (t) { return Object.assign({ path: t.note === "not installed" ? null : t.id, version: null }, t); }),
          };
        });
      }
      throw new Error((answer && answer.message) || "The helper gave an unexpected answer.");
    }).catch(function (e) {
      return { installed: false, error: String(e && e.message || e), code: e && e.code || "error" };
    });
  }

  /* ---------- the browser's own view ---------- */

  function timed(ms) {
    if (typeof AbortController === "undefined") return {};
    var controller = new AbortController();
    setTimeout(function () { controller.abort(); }, ms);
    return { signal: controller.signal };
  }

  /* Who the browser is signed in to github.com as: { reachable, user }. */
  function githubSession() {
    return fetch("https://github.com/", Object.assign({ credentials: "include", cache: "no-store" }, timed(15000))).then(function (res) {
      return res.text().then(function (html) {
        var found = /<meta name="user-login" content="([^"]*)"/.exec(html);
        return { reachable: true, user: found && found[1] ? found[1] : null };
      });
    }, function (e) { return { reachable: false, error: String(e && e.message || e) }; });
  }

  /* A GitLab instance as the browser sees it: { reachable, gitlab, user,
     status }. Without access to the host only whether it answers at all
     (an opaque response). */
  function gitlabProbe(origin, withAccess) {
    if (!withAccess) {
      return fetch(origin + "/", Object.assign({ mode: "no-cors", credentials: "omit", cache: "no-store" }, timed(10000)))
        .then(function () { return { reachable: true, gitlab: null, user: null }; },
          function (e) { return { reachable: false, error: String(e && e.message || e) }; });
    }
    return fetch(origin + "/api/v4/user", Object.assign({ credentials: "include", cache: "no-store", headers: { Accept: "application/json" } }, timed(15000))).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = JSON.parse(text); } catch (e) {}
        var signedIn = res.status === 200 && !!data && !!data.username;
        var gitlab = signedIn || (!!data && /401/.test(String(data.message || "")));
        return { reachable: true, status: res.status, gitlab: gitlab, user: signedIn ? String(data.username) : null };
      });
    }, function (e) { return { reachable: false, error: String(e && e.message || e) }; });
  }

  /* ---------- happy bits ---------- */

  /* A tiny element builder: h("div", { class: "x", onclick: fn }, [children]).
     Strings become text nodes, never markup. */
  function h(tag, attrs, children) {
    var doc = root.document;
    var node = tag === "svg" || attrs && attrs.svg ? doc.createElementNS(SVG, tag) : doc.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      var value = attrs[key];
      if (value == null || value === false || key === "svg") return;
      if (/^on/.test(key) && typeof value === "function") node.addEventListener(key.slice(2), value);
      else if (key === "text") node.textContent = value;
      else if (key === "dataset") Object.keys(value).forEach(function (k) { node.dataset[k] = value[k]; });
      else node.setAttribute(key, value === true ? "" : String(value));
    });
    [].concat(children == null ? [] : children).forEach(function (child) {
      if (child == null || child === false) return;
      node.appendChild(typeof child === "string" || typeof child === "number" ? doc.createTextNode(String(child)) : child);
    });
    return node;
  }

  function fromMarkup(markup) {
    var parsed = new root.DOMParser().parseFromString(markup, "image/svg+xml").documentElement;
    return root.document.importNode(parsed, true);
  }

  /* A lamp: a glowing bulb with a face. state: ok, warn, bad, off (asleep:
     not applicable or unknown) or busy (checking). */
  var FACE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" class="lamp-face" aria-hidden="true">' +
    '<g class="eyes-open"><ellipse cx="14" cy="17" rx="2.6" ry="3.4"/><ellipse cx="26" cy="17" rx="2.6" ry="3.4"/>' +
    '<circle cx="14.9" cy="15.6" r="1" fill="#fff"/><circle cx="26.9" cy="15.6" r="1" fill="#fff"/></g>' +
    '<g class="eyes-shut" fill="none" stroke-width="2.2" stroke-linecap="round"><path d="M10.5 17.5q3.5 2.6 7 0"/><path d="M22.5 17.5q3.5 2.6 7 0"/></g>' +
    '<g class="cheeks"><ellipse cx="9.5" cy="23" rx="3" ry="1.8"/><ellipse cx="30.5" cy="23" rx="3" ry="1.8"/></g>' +
    '<path class="m m-ok" d="M13.5 23.5q6.5 7 13 0" fill="none" stroke-width="2.4" stroke-linecap="round"/>' +
    '<path class="m m-warn" d="M14 26q2-2 4 0t4 0t4 0" fill="none" stroke-width="2.2" stroke-linecap="round"/>' +
    '<path class="m m-bad" d="M14 28q6-6 12 0" fill="none" stroke-width="2.4" stroke-linecap="round"/>' +
    '<ellipse class="m m-busy" cx="20" cy="26" rx="2.6" ry="3"/>' +
    '<path class="m m-off" d="M17 26h6" fill="none" stroke-width="2.2" stroke-linecap="round"/>' +
    '<text class="zzz" x="29" y="9">z</text></svg>';

  var LAMP_WORDS = { ok: "all good", warn: "needs a look", bad: "not working", off: "not in use", busy: "checking" };

  function lamp(state, label) {
    var node = h("span", { class: "lamp", role: "img" });
    node.appendChild(fromMarkup(FACE));
    setLamp(node, state || "off", label);
    return node;
  }

  function setLamp(node, state, label) {
    node.dataset.state = state;
    node.setAttribute("aria-label", (label ? label + ": " : "") + LAMP_WORDS[state]);
  }

  /* Gippy, the logo's shield with a face and a party hat; data-mood:
     happy, worried or curious. */
  var MASCOT = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 230" class="mascot" data-mood="curious" aria-hidden="true">' +
    '<defs><linearGradient id="gippy-rim" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f1f5fb"/><stop offset="1" stop-color="#aebfd2"/></linearGradient>' +
    '<linearGradient id="gippy-hat" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ff7ac0"/><stop offset="1" stop-color="#ffb3dc"/></linearGradient>' +
    '<radialGradient id="gippy-planet" cx=".35" cy=".35" r=".7"><stop offset="0" stop-color="#e9ffcf"/><stop offset=".5" stop-color="#8af356"/><stop offset="1" stop-color="#3fbf5f"/></radialGradient></defs>' +
    '<g class="gippy-orbit-back"><ellipse cx="110" cy="138" rx="100" ry="34" transform="rotate(-18 110 138)" fill="none" stroke="#7be37f" stroke-width="7" stroke-dasharray="4 13" stroke-linecap="round"/></g>' +
    '<g class="gippy-body">' +
    '<g class="gippy-hat"><path d="M110 18 L134 66 L86 66Z" fill="url(#gippy-hat)" stroke="#2a1f4f" stroke-width="4" stroke-linejoin="round"/>' +
    '<path d="M98 42 L122 42 M92 54 L128 54" stroke="#ffe066" stroke-width="5" stroke-linecap="round"/>' +
    '<circle cx="110" cy="16" r="9" fill="#ffe066" stroke="#2a1f4f" stroke-width="4"/></g>' +
    '<path d="M110 58 L170 78 L170 142 C170 174 140 198 110 210 C80 198 50 174 50 142 L50 78Z" fill="url(#gippy-rim)" stroke="#2a1f4f" stroke-width="5" stroke-linejoin="round"/>' +
    '<path d="M110 72 L158 88 L158 142 C158 167 134 187 110 197 C86 187 62 167 62 142 L62 88Z" fill="#1e2b3b"/>' +
    '<g class="gippy-brows" stroke-width="6" stroke-linecap="round"><line class="brow-l" x1="76" y1="104" x2="98" y2="104" stroke="#f4585c"/><line class="brow-r" x1="122" y1="104" x2="144" y2="104" stroke="#53cf7d"/></g>' +
    '<g class="gippy-eyes"><ellipse cx="88" cy="124" rx="10" ry="12" fill="#fff"/><ellipse cx="132" cy="124" rx="10" ry="12" fill="#fff"/>' +
    '<g class="gippy-pupils"><circle cx="90" cy="126" r="5.5" fill="#2a1f4f"/><circle cx="134" cy="126" r="5.5" fill="#2a1f4f"/>' +
    '<circle cx="92" cy="123" r="1.8" fill="#fff"/><circle cx="136" cy="123" r="1.8" fill="#fff"/></g></g>' +
    '<ellipse cx="74" cy="148" rx="8" ry="5" fill="#ff7ac0" opacity=".75"/><ellipse cx="146" cy="148" rx="8" ry="5" fill="#ff7ac0" opacity=".75"/>' +
    '<path class="mouth mouth-happy" d="M94 150 Q110 170 126 150 Z" fill="#ff8fa3" stroke="#8af356" stroke-width="4" stroke-linejoin="round"/>' +
    '<path class="mouth mouth-worried" d="M96 160 q7 -7 14 0 t14 0" fill="none" stroke="#ffe066" stroke-width="4.5" stroke-linecap="round"/>' +
    '<ellipse class="mouth mouth-curious" cx="110" cy="157" rx="7" ry="8" fill="#ff8fa3" stroke="#8af356" stroke-width="4"/>' +
    '</g>' +
    '<g class="gippy-orbit-front"><path d="M14 168 A100 34 -18 0 0 206 108" fill="none" stroke="#7be37f" stroke-width="7" stroke-linecap="round"/></g>' +
    '<g class="gippy-planet"><circle r="13" fill="url(#gippy-planet)" stroke="#2a1f4f" stroke-width="3"/>' +
    '<animateMotion dur="7s" repeatCount="indefinite" path="M15 169 A100 34 -18 1 0 205 107 A100 34 -18 1 0 15 169"/></g>' +
    '<g class="gippy-sparkles" fill="#ffe066" stroke="#2a1f4f" stroke-width="2.5" stroke-linejoin="round">' +
    '<path class="sp sp1" d="M28 40 l5 11 l11 5 l-11 5 l-5 11 l-5 -11 l-11 -5 l11 -5Z"/>' +
    '<path class="sp sp2" d="M186 28 l4 8 l8 4 l-8 4 l-4 8 l-4 -8 l-8 -4 l8 -4Z"/>' +
    '<path class="sp sp3" d="M196 196 l3 7 l7 3 l-7 3 l-3 7 l-3 -7 l-7 -3 l7 -3Z"/></g></svg>';

  function mascot() { return fromMarkup(MASCOT); }

  var exported = {
    api: api, address: address, askHelper: askHelper, helperStatus: helperStatus,
    githubSession: githubSession, gitlabProbe: gitlabProbe,
    h: h, lamp: lamp, setLamp: setLamp, mascot: mascot,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  else root.GuidedPRHappy = exported;
})(typeof window !== "undefined" ? window : globalThis);
