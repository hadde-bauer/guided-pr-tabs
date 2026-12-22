/* The toolbar button's popup: the vibe check at a glance, and the way to
   the settings page. */
(function () {
  "use strict";
  var Happy = window.GuidedPRHappy;
  var Options = window.GuidedPROptions;
  var api = Happy.api();
  var h = Happy.h;
  var state = { hosts: [], granted: [], registered: [], ownAgents: null, builtInAgents: null, helper: null, sessions: {},
    busy: { helper: true, sessions: true, hosts: {} } };
  var SAYS = {
    curious: "Peeking at your setup… 👀",
    happy: "Everything's glowing! Happy reviewing 💚",
    hopeful: "Almost there! Some lamps want a hug 🤗",
    worried: "A lamp went dark. Settings has the fix 🔧",
  };

  function render() {
    var tiles = Options.vibeTiles(state);
    var list = document.getElementById("lamps");
    list.textContent = "";
    tiles.forEach(function (tile) {
      list.appendChild(h("li", { class: "row", dataset: { state: tile.state } }, [
        Happy.lamp(tile.state, tile.title),
        h("div", { class: "row-text" }, [h("span", { class: "row-title" }, tile.title), h("span", { class: "row-headline" }, tile.headline)]),
      ]));
    });
    var mood = Options.moodOf(tiles);
    document.querySelector(".mascot").setAttribute("data-mood", mood.mood === "hopeful" ? "curious" : mood.mood);
    document.getElementById("says").textContent = SAYS[mood.mood];
  }

  function host(url) {
    var found = Happy.address(url);
    return found ? found.host : String(url);
  }

  function open(hash) {
    var page = api.runtime.getURL("options/options.html") + (hash || "");
    Promise.resolve(hash ? api.tabs.create({ url: page }) : api.runtime.openOptionsPage()).then(function () { window.close(); });
  }

  document.getElementById("mascot-wrap").appendChild(Happy.mascot());
  document.getElementById("open").addEventListener("click", function () { open(); });
  document.getElementById("add-host").addEventListener("click", function () { open("#add-host"); });

  Promise.all([
    api.storage.local.get(["hosts", "agentsConfig"]),
    fetch(api.runtime.getURL("config/agents.json")).then(function (res) { return res.json(); }),
    api.permissions.getAll(),
    api.scripting.getRegisteredContentScripts({ ids: ["gpr-hosts"] }),
  ]).then(function (found) {
    state.hosts = found[0].hosts || [];
    state.ownAgents = found[0].agentsConfig || null;
    state.builtInAgents = found[1];
    state.granted = found[2].origins || [];
    state.registered = [].concat.apply([], found[3].map(function (s) { return s.matches || []; }));
    render();
    var all = Options.BUILT_IN_HOSTS.concat(state.hosts);
    var accounts = all.map(function (e) { return { platform: e.platform, host: host(e.url) }; });
    Happy.helperStatus(accounts).then(function (status) {
      state.helper = status;
      state.busy.helper = false;
      render();
    });
    Promise.all(all.map(function (entry) {
      var probe = entry.platform === "github" ? Happy.githubSession()
        : Happy.gitlabProbe(Happy.address(entry.url).origin, entry.builtIn || state.granted.indexOf(safePattern(entry.url)) !== -1);
      return probe.then(function (result) { state.sessions[host(entry.url)] = result; });
    })).then(function () {
      state.busy.sessions = false;
      render();
    });
  });

  function safePattern(url) { try { return Options.hostPattern(url); } catch (e) { return null; } }
})();
