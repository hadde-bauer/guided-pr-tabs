<img src="extension/icons/logo.svg" width="96" height="96" alt="Guided PR Tabs logo" align="right">

# guided-pr-tabs

Browser extension that adds **Review Guide** and **Review Assets** tabs to pull requests,
on GitHub and GitLab, in Firefox and Chrome.

## Features

✅ works and is tested · ⚠️ implemented, not fully tested · ⬜ not yet

GitHub is the reference; GitLab (merge requests, the `glab` CLI) follows
feature by feature.

### Tabs on the pull request

| Feature | GitHub | GitLab |
| --- | --- | --- |
| Review Guide and Review Assets tabs beside the PR's own tabs, with counts (0 when empty) | ✅ | ✅ |
| Every page layout (GitHub: logged out, React, Overview preview; GitLab: signed in and out, the sticky tab bar, Rapid Diffs and the older Changes view) | ✅ | ⚠️ |
| Links that open a tab (`#guide`, `#assets`), Back/Forward, reload | ✅ | ✅ |
| Every post on its own: `#guide-<comment number>` (GitLab: the note number), a version menu in the tab, a notice on older versions; placeholders open their own post | ✅ | ✅ |
| Soft navigation between PRs; tabs come back when the page re-renders | ✅ | ✅ |
| Posts read from the comments' Markdown source (JSON), never the rendered page | ✅ | ✅ |
| Only trusted authors count (GitHub: author, owner, member, collaborator; GitLab: author, Developer and up); newest valid post wins; a broken newer post keeps the last good one with a warning | ✅ | ✅ |
| Empty states with a way to get a post | ✅ | ✅ |
| Public PRs without signing in, private ones with the browser session | ✅ | ✅ |

### Review Guide tab

| Feature                                                                                                      | GitHub | GitLab |
| ------------------------------------------------------------------------------------------------------------ | ------ | ------ |
| Chapters and blocks with short descriptions (inline code, bold, links)                                       | ✅     | ✅     |
| Diff excerpts per block, line-exact from the link anchors                                                    | ✅     | ✅     |
| Unified and Split layout                                                                                     | ✅     | ✅     |
| 3 context lines around changes; expand unchanged lines                                                       | ✅     | ✅     |
| Coverage count; Remaining changes section for lines in no block                                              | ✅     | ✅     |
| Ignored changes section (blank lines, whitespace-only changes, imports)                                      | ✅     | ✅     |
| Warning when the Guide is for an older commit                                                                | ✅     | ✅     |
| Keyboard: `j`/`k` between blocks, `x` marks reviewed                                                         | ✅     | ✅     |
| Review threads under their lines                                                                             | ✅     | ✅     |
| Comment on a line and reply to threads (through the local helper), only as the user the page is signed in as | ✅     | ✅     |
| Diff lines and threads in the platform's own look (syntax highlighting, word diff, avatars, role badges)     | —      | ✅     |

### Review Assets tab

| Feature                                                                   | GitHub | GitLab |
| ------------------------------------------------------------------------- | ------ | ------ |
| Gallery by group with captions                                            | ✅     | ✅     |
| Viewers: images, video, sandboxed HTML, Markdown, PDF/text, download card | ✅     | ✅     |
| External media only after a click                                         | ✅     | ✅     |

### Generate Guide locally

| Feature                                                                                  | GitHub | GitLab |
| ---------------------------------------------------------------------------------------- | ------ | ------ |
| Native helper, installed once with `native/install.sh` (Firefox, Chrome-family browsers) | ✅     | ✅     |
| Generate / Regenerate Guide dialog: CLI › model › effort, saved per repository           | ✅     | ✅     |
| Live steps, the agent's current action, errors                                           | ✅     | ✅     |
| Clone the PR, number the diff, check the ranges, one retry for leftover lines            | ✅     | ✅     |
| Post the Guide as your comment (`gh` / `glab`), the tab reloads in place                 | ✅     | ✅     |
| Claude CLI (sandboxed, read-only)                                                        | ✅     | ✅     |
| Antigravity CLI (agy)                                                                    | ✅     | ✅     |
| Muse CLI: isolation checked, full run not verified                                       | ⚠️     | ⚠️     |
| Codex, Grok, OpenCode: listed as untested, not offered                                   | ⬜     | ⬜     |

### Agent skills

| Feature | GitHub | GitLab |
| --- | --- | --- |
| `pr-review-guide`: write and post a Guide (`scripts/guide.js` numbers the diff, finishes and checks) | ✅ | ✅ |
| `pr-review-asset`: add, replace or remove Assets | ✅ | ✅ |
| Checked posting (`guide.js post`, `assets.js post`) | ✅ | ✅ |

### Settings page

| Feature                                                                                                                      | GitHub | GitLab |
| ---------------------------------------------------------------------------------------------------------------------------- | ------ | ------ |
| A page in its own tab: the toolbar button's popup (lamps at a glance, **Open settings**), or the browser's extensions page   | ✅     | ✅     |
| Lamps with a Test button and the fixing command: local helper, git, `gh`/`glab` and their user, browser sessions, agent CLIs | ✅     | ✅     |
| Self-managed hosts: add, Test connection (reachable, access, tabs, `glab` login, browser session), grant, remove             | ⬜     | ✅     |
| Agents: default model, efforts, model ids, add and remove models, restore the built-in config                                | ✅     | ✅     |
| Settings as one JSON document (the Spellbook; [schema](#settings))                                                           | ✅     | ✅     |
| "Open settings" from the Generate dialog and the Guide's helper notes                                                        | ✅     | ✅     |

### Browsers and testing

| Feature                                                                                                                                         | GitHub | GitLab |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------ |
| Firefox                                                                                                                                         | ✅     | ✅     |
| Chrome (load unpacked; tested in Google Chrome)                                                                                                 | ✅     | ✅     |
| Unit tests on captured pages (`npm test`)                                                                                                       | ✅     | ✅     |
| End-to-end suite in a real Firefox or Chrome (`npm run e2e`; GitLab: `npm run e2e:gitlab` on the local GitLab; `GPR_BROWSER=chrome` for Chrome) | ✅     | ✅     |
| Dev Firefox an agent can drive (`npm run dev`)                                                                                                  | ✅     | ✅     |

## How it works

Pull request authors (or their agents) describe a change in ordinary,
Markdown-first PR comments (never the PR description):

- A **Guide** comment breaks the diff into semantic blocks — a short
  explanation per block, with links to the files and line ranges it
  covers. In the extension, those ranges become cloned excerpts of
  GitHub's own diff, grouped under each block, with a
  Remaining-changes section for anything unclaimed.
- An **Assets** comment embeds images, videos, and linked files. In
  the extension it becomes a gallery with a viewer per file type:
  images, video, sandboxed HTML, rendered Markdown, PDF/text, and a
  download card for everything else.

Without the extension both comments still read as normal, useful
Markdown, and the Markdown is all there is: no hidden metadata.

- Guide: `## Guide`, `### Chapter`, `#### Block`, a few sentences, then
  the block's changes as links to Files changed. A link's anchor
  (`#diff-<sha256 of the path>R8-R20`, what GitHub's own line links use)
  names the file and range exactly; without one, the link text
  (`pricing.ts · lines 8–20`) does. A line `<sub>Guide for commit
  <sha></sub>` lets the tab warn when the PR has moved on.
- Assets: `## Assets`, `### Group`, then images, uploads (`<img>` tags,
  bare upload URLs for videos) and links to files, each captioned by
  the paragraph after it. The kind follows from the file extension.

Posts are read from their Markdown source in GitHub's comment JSON,
never from the rendered page. Both tabs are on every pull request: until
there is a post, Review Guide offers **Generate Guide locally** (see below)
and Review Assets shows how to post one; if the newest post is broken, the
tab says why. Only posts
whose GitHub badge is Author, Owner, Member, or Collaborator count,
and the newest valid post wins per tab. Older posts stay readable: the
tab's version menu switches between them, each placeholder's Open button
opens its own post, and `#guide-<comment number>` (or `#assets-…`)
links to one; `#guide` and `#assets` always mean the
newest. See
[sample/comments](sample/comments) for copy-paste drafts and
[sample](sample) for the test material this project develops against.

On GitLab merge requests (gitlab.com and the self-managed instances
added on the settings page, see below) the same Markdown works. A Guide link points into the
Changes tab the way GitLab's own line links do,
`…/-/merge_requests/N/diffs?file_path=<path>#line_<sha1 of the path,
9 digits>_A<line>` (the older Changes view: `#<sha1 of the path>_<old>_<new>`):
the link names the file exactly and its text (`pricing.ts · lines 8–20`)
the range, since GitLab has no range anchors. Uploads (`/uploads/…`)
are the project's. Comments come from `discussions.json`, what GitLab's
own MR page loads (also signed out on public projects; the notes API is
not), and count when their author wrote the merge request or has
Developer access or more (the role badge on the comment).

It works with all three of GitHub's pull request layouts: the classic
pages (logged out), the React conversation and Files changed pages, and
the newer **Overview** preview. Everything is read from the JSON
GitHub's own pages load (`/pull/N/page_data/header` and
`…/issue_comments`, which also work logged out and, with your session, for
private repositories), never from the page's markup, so the layout only
decides where the tabs and placeholders go.

## Review comments in the Guide

Inline review threads show under the lines they belong to, in both the
Unified and Split layouts. Hover a diff line and click **+** to comment
on it, or **Reply…** under a thread; ⌘/Ctrl+Enter sends, Esc cancels.
Comments are posted with your `gh` or `glab` login through the local
helper (see below), so no token passes through the page. They go out
as that CLI user, so the Guide offers them only when the page is signed
in as the same user: signed out it shows **Please sign in to reply**
and no **+**, and with a different user it says which two differ (the
helper refuses such a post too). Without the helper the threads still
show (public repositories), and the form links to the line in Files
changed (GitLab: Changes) instead.

On GitLab the diff takes GitLab's own syntax highlighting and word diff
(the data its Changes tab renders) and its theme's colours, and threads
show names, avatars and the Author / role badges as GitLab does.

## Install for testing

Firefox: open `about:debugging`, choose “This Firefox”, click
“Load Temporary Add-on…”, and select `extension/manifest.json`.
Then open a pull request — PR #1 of this repository is the live demo.

Chrome (or another Chromium-based browser): open `chrome://extensions`,
turn on Developer mode, click “Load unpacked”, and select the
`extension/` folder.

GitLab: gitlab.com works as is. For a self-managed GitLab, plant it in
the host garden of the add-on's [settings](#settings).

## Settings

The settings page opens in a tab of its own: the toolbar button's popup
shows the lamps at a glance and **Open settings** (or, in Firefox,
`about:addons` › Guided PR Tabs › Preferences; in Chrome,
`chrome://extensions` › Details › Extension options). Its **Vibe check**
has a lamp for each thing the add-on needs (the local helper, git, `gh`
and `glab` with the user each is signed in as, the browser's sessions on
github.com and gitlab.com, the agent CLIs with their versions), each
with a **Test** button and the command that fixes it. The **Host
garden** adds and removes self-managed GitLab instances, each with a
**Test connection** (reachable, browser access, tabs switched on, `glab`
login, browser session). **Agent pals** edit the CLIs, models and
efforts of Generate Guide and save at once. With reduced motion, nothing
on the page moves.

Underneath, the settings are one JSON document, which the **Spellbook**
shows and takes as a whole:

```json
{
  "hosts": [
    { "url": "https://gitlab.example.com", "platform": "gitlab" },
    { "url": "http://127.0.0.1:8929", "platform": "gitlab" }
  ],
  "agents": {
    "tools": [
      {
        "id": "claude",
        "label": "Claude CLI",
        "brand": "anthropic",
        "model": "sonnet",
        "isolation": ["sandboxed", "read-only"],
        "models": [
          { "id": "sonnet", "label": "Sonnet", "target": "sonnet", "efforts": ["medium", "high"], "effort": "high" },
          { "id": "opus", "label": "Opus", "target": "opus", "efforts": ["high", "max"], "effort": "high" }
        ]
      }
    ]
  }
}
```

- `hosts`: self-managed GitLab instances the tabs run on, besides
  github.com and gitlab.com. The browser asks for access to a host when
  it is added, and a removed host loses it. Access covers the host over
  http and https, on every port (Firefox's match patterns match nothing
  when they name a port). Regenerate Guide and comments use `glab`, so
  sign in to the host there too (`glab auth login --hostname
  gitlab.example.com`). Only GitLab for now: `platform` leaves room for
  GitHub Enterprise.
- `agents` (optional): replaces
  [`extension/config/agents.json`](extension/config/agents.json), the
  CLIs, models and efforts of Regenerate Guide (see below), also after
  updates; leave it out for the built-in one.

`npm run dev` and `npm run e2e:gitlab` save the local test instance from
[tools/gitlab-local](tools/gitlab-local/README.md) as a host themselves
(`GPR_DEV_HOSTS`, see `tools/dev-hosts.js`).

<details>
<summary>JSON Schema</summary>

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "Guided PR Tabs settings",
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "hosts": {
      "description": "Self-managed instances the tabs run on, besides github.com and gitlab.com.",
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["url", "platform"],
        "properties": {
          "url": { "type": "string", "description": "The instance's address, e.g. https://gitlab.example.com. Path and port do not matter." },
          "platform": { "enum": ["gitlab"] }
        }
      }
    },
    "agents": {
      "description": "Replaces extension/config/agents.json.",
      "type": "object",
      "required": ["tools"],
      "properties": {
        "version": { "type": "integer" },
        "about": { "type": "string" },
        "efforts": { "description": "Menu labels by effort id.", "type": "object", "additionalProperties": { "type": "string" } },
        "tools": { "type": "array", "items": { "$ref": "#/$defs/tool" } }
      }
    }
  },
  "$defs": {
    "tool": {
      "type": "object",
      "required": ["id", "label", "models"],
      "properties": {
        "id": { "description": "A CLI the local helper can run.", "enum": ["claude", "agy", "muse", "codex", "grok", "opencode"] },
        "label": { "type": "string" },
        "brand": { "description": "Icon: extension/icons/brands/<brand>.svg.", "type": "string" },
        "model": { "description": "The default model: one of models[].id.", "type": "string" },
        "isolation": { "description": "Chips: how the CLI is isolated.", "type": "array", "items": { "enum": ["sandboxed", "partly sandboxed", "read-only"] } },
        "detail": { "description": "The chips' tooltip.", "type": "string" },
        "tested": { "description": "false marks the CLI untested.", "type": "boolean" },
        "models": { "type": "array", "items": { "$ref": "#/$defs/model" } }
      }
    },
    "model": {
      "type": "object",
      "required": ["id"],
      "properties": {
        "id": { "description": "The nickname the dialog saves.", "type": "string" },
        "label": { "type": "string" },
        "brand": { "type": "string" },
        "target": { "description": "The model id the CLI gets (default: id).", "type": "string" },
        "efforts": { "description": "Effort ids in menu order.", "type": "array", "items": { "type": "string" } },
        "effort": { "description": "The default effort: one of efforts.", "type": "string" }
      }
    }
  }
}
```

</details>

## Regenerate a Guide with a local agent

The Guide tab's **Regenerate Guide** button runs an agent CLI on your
machine: it clones the PR into a temporary folder, asks the agent (Claude
CLI with Haiku by default; agy or muse when installed) for a complete
Guide, checks the line ranges against the diff, and posts it on the PR as
your comment with `gh` (GitLab: `glab`). The dialog then closes and the Guide tab reloads
in place. Browsers only let an extension start local programs through a
registered native-messaging helper, so install it once:

```sh
native/install.sh            # registers native/guided-pr-agent.js for Firefox and Chrome-family browsers
native/install.sh --uninstall
```

The Agent menu cascades: CLI › model › effort. Gray chips show how each
CLI is isolated (sandboxed, partly sandboxed, read-only; hover for
details), a yellow one marks CLIs whose isolation is untested. Its lists come from
[`extension/config/agents.json`](extension/config/agents.json): models by
nickname (Claude: Haiku, Sonnet, Opus, Fable, which always mean the latest
version; agy: Neon, Carbon, Helium; muse: Wonder, Ember, Spark), the model
id each runs as, its efforts and default effort. muse only accepts
versioned ids, so its entries need updating when muse ships new versions.
The settings' `agents` replaces it (see [Settings](#settings)). The
choice is saved in the add-on's storage (`browser.storage.local`) per
repository; the last one is the default elsewhere. Brand icons:
[Dashboard Icons](https://dashboardicons.com) (Apache-2.0,
`extension/icons/brands/`).

It needs `node`, an authenticated `gh` (`gh auth login`) for GitHub or
`glab` for GitLab (`glab auth login --hostname <host>`, one login per
GitLab host), and at least one agent CLI. The agent gets the PR's title
and diff, nothing else: no description, no comments, no earlier Guide.
The title and the code are untrusted input to the agent, so each CLI runs as isolated as it allows (checked with a probe
that asks the agent to read outside the checkout, run a command and write
a file):

| CLI | Reads | Shell, writes, web, MCP |
| --- | --- | --- |
| Claude (`--restricted --safe-mode`, tools Read/Grep/Glob only, `dontAsk`, `--strict-mcp-config`) | the checkout only | none |
| agy (deny rules via `--settings`: commands, writes, URLs, MCP, and reads of every folder beside the path to the checkout; `--sandbox`) | the checkout only | none |
| muse (`--permission-profile :read-only`, `--disable-shell/-write/-web-tools`, untrusted workspace) | not the home folder, but `/tmp` and `/etc` can be read | none |

Codex (reads are not limited without a custom permission profile), Grok
(sandbox untested; it runs unsandboxed when the sandbox is unavailable)
and OpenCode (no sandbox) are not offered until that is verified. Before
any agent runs, the helper also removes agent configuration from the
checkout (every dot-entry except git's, `AGENTS.md`, `CLAUDE.md`,
`GEMINI.md`, `opencode.json`, …) and symbolic links that lead out of it,
and the agent gets no GitHub or GitLab token.

The helper fetches only the PR's head commit, with `git` over the protocol
`gh` / `glab` is set to (`glab config get git_protocol --host <host>`): SSH
with your own keys and agent, or HTTPS with the CLI's login (plain HTTP
only for loopback hosts such as the local test instance).

On GitLab the helper names a project with its host
(`gitlab.example.com/group/sub/project`) and runs `glab` with
`GITLAB_HOST` set to it. It reads the MR,
and its raw diff through `glab api`, and posts the Guide as a note. A line comment becomes a
discussion with a position at the MR's current diff refs (both line
numbers for an unchanged line, from the MR's diff); a reply goes into the
discussion of the note replied to. Threads whose position is at older diff
refs are outdated, as on GitLab's own pages, and show under no line. It
needs a current GitLab: the raw diff comes from
`merge_requests/:iid/raw_diffs`, which older self-managed versions lack.

It still reads the PR's title and code, so a malicious PR could steer what the Guide
says (and with muse, quote files from `/tmp` or `/etc`). Regenerate Guides
only for repositories and pull requests you trust (the dialog says so too).

The launcher keeps the `PATH` of the shell you ran it
from, so rerun it after installing a new CLI or moving the repository,
then reload the add-on. If a run fails, the dialog shows the agent's
output and the temporary folder with the prompt and diff it was given.

## Develop

```sh
npm test                 # parsers, the content script on captured pages of every layout, comments, helper
npm run lint             # syntax + manifest check
sh tools/package.sh      # build dist/guided-pr-tabs.xpi
sh tools/icons.sh        # render the PNG icons from extension/icons/logo.svg
GPR_PROFILE=dir npm run e2e   # real Firefox, fixture PRs #4–#12, in all three layouts
GPR_PROFILE=dir node tools/capture-fixtures.js   # refresh test/fixtures from GitHub
node tools/capture-gitlab-fixtures.js            # refresh test/fixtures/gitlab-* from the local GitLab
tools/gitlab-local/gitlab.sh up                  # the local GitLab (see tools/gitlab-local/README.md)
npm run e2e:gitlab                               # real Firefox on the local GitLab, signed out and in
GPR_DEV_PORT=9334 GPR_DEV_DIR=dir npm run dev    # a second dev Firefox beside the first
node tools/shoot.js out "https://github.com/o/r/pull/1|guide"   # screenshots
node tools/agent-client.js '{"type":"detect"}'                 # talk to the local agent helper
```

The end-to-end suite runs every scenario (tabs, switching, Back/Forward,
reload, native tabs, placeholders, Files changed, Commits, Checks, soft
navigation between PRs, layout menu, expanding, review state, images,
review threads) in each layout: `loggedout` (a fresh profile), `react`
(`?overview=false`) and `overview` (the account's Overview preview).
`GPR_PROFILE` is a Firefox profile signed in to GitHub
(`GPR_PROFILE=dir HEADFUL=1 node tools/shoot.js login` creates one: sign in in the window that opens); `GPR_LAYOUTS=overview,react`
picks layouts, `GPR_ONLY=regex` picks scenarios, and `GPR_E2E_WRITE=1`
also posts a review comment and a reply on PR #12 from the Guide and
deletes them afterwards. `GPR_BROWSER=chrome` runs either suite in a
headless Google Chrome instead (`CHROME` names another binary); the
signed-in GitHub layouts need a Firefox profile.

### Structure

Content scripts load in manifest order; each module is a global
(`GuidedPRCore`, `GuidedPRExt`, …) without a build step.

- `core.js`: posts, diffs and Guide plans, which post version a tab
  shows and its URL hash (`#guide`, `#guide-123`); no DOM and no
  platform (also runs in Node).
- `ext.js`: what every module shares: the browser API, the local helper,
  DOM helpers, fetching, and the **platform registry**, with the adapter
  interface documented at its top.
- `github.js`: the GitHub adapter: URLs, page_data JSON, the diff, nav
  tabs and selection, Files changed links, review comments without the
  helper. **A new platform** is one sibling file that registers the
  same interface, plus its hosts in the manifest.
- `options/`: the settings page (`happy.js`: the checks behind its
  lamps, shared with `popup/`, the toolbar button's popup);
  `background.js` registers the content scripts for the hosts added
  there.
- `gitlab.js`: the GitLab adapter: the same interface for merge
  requests, its own anchor scheme for Guide links (core takes it from
  the adapter), the tabs in GitLab's tab bar and its sticky copy.
- `tabs.js`: the **tab registry** and the views every tab shares (empty
  state, message, the version menu and its notices). `guide.js` and `assets.js` each register their tab
  (label, icon, count, empty state, render). **A new tab** is one module
  that registers here, plus its manifest line.
- `comments.js` (review threads), `agent.js` (the Generate Guide dialog),
  `main.js` (wiring: picks the platform, loops over the tabs; knows
  neither).
- `native/guided-pr-agent.js` runs the agents; `native/platforms/github.js`
  does everything with `gh` (read the PR, clone, post, review comments),
  `native/platforms/gitlab.js` the same with `glab`.

Two agent skills in `.agents/skills/` maintain PR content:

- `pr-review-guide` posts a complete, updated Review Guide for the
  current branch's PR. Its `## Format` section is the Guide format
  (every changed line in exactly one block), and `scripts/guide.js`
  numbers the diff and finishes a draft: exact anchors, checked ranges,
  the coverage check, the commit line. The local generation in the
  extension uses both: the helper puts the Format section into its
  prompt and finishes the agent's answer with the same code.
- `pr-review-asset` adds, replaces or removes Assets by reposting the
  full set; `scripts/assets.js check` checks a post, and on GitLab
  `scripts/assets.js upload` uploads a file to the project.

Each skill posts through its script: `guide.js post <file>` and
`assets.js post <file>` run the check (a finished, complete Guide for the
PR's current head; Assets that pass `assets.js check`) and post the file
as a new comment only if it passes, printing its URL. `guide.js previous`
and `assets.js previous` print the newest post the extension would show.

Both work on GitHub (`gh`) and GitLab (`glab`): GitHub unless the
command has `--gitlab` or names a merge request URL. On GitLab the Guide links Changes
(`/diffs?file_path=…#line_…`), posts go up as new MR notes and Assets use
GitLab's own `/uploads/…` URLs.

Claude Code finds the skills through the `.claude/skills/`
symlinks; other agents read `.agents/skills/` directly and post with the
scripts as the skills' steps say.
