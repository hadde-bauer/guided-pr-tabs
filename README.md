# guided-pr-tabs

Browser extension that adds **Review Guide** and **Review Assets** tabs to pull requests,
starting with GitHub and Firefox (Chrome and GitLab come later).

## How it works

Pull request authors (or their agents) describe a change in ordinary,
Markdown-first PR descriptions or comments:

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
and the newest valid post wins per tab. See
[sample/comments](sample/comments) for copy-paste drafts and
[sample](sample) for the test material this project develops against.

It works with all three of GitHub's pull request layouts: the classic
pages (logged out), the React conversation and Files changed pages, and
the newer **Overview** preview. Everything is read from the JSON
GitHub's own pages load (`/pull/N/page_data/header`, `…/description` and
`…/issue_comments`, which also work logged out and, with your session, for
private repositories), never from the page's markup, so the layout only
decides where the tabs and placeholders go.

## Review comments in the Guide

Inline review threads show under the lines they belong to, in both the
Unified and Split layouts. Hover a diff line and click **+** to comment
on it, or **Reply…** under a thread; ⌘/Ctrl+Enter sends, Esc cancels.
Comments are posted with your `gh` login through the local helper (see
below), so no token passes through the page. Without the helper the
threads still show (public repositories), and the form links to the
line in Files changed instead.

## Install for testing

Firefox: open `about:debugging`, choose “This Firefox”, click
“Load Temporary Add-on…”, and select `extension/manifest.json`.
Then open a pull request — PR #1 of this repository is the live demo.

Chromium works too for development: “Load unpacked” with the
`extension/` folder.

## Regenerate a Guide with a local agent

The Guide tab's **Regenerate Guide** button runs an agent CLI on your
machine: it clones the PR into a temporary folder, asks the agent (Claude
CLI with Haiku by default; agy or muse when installed) for a complete
Guide, checks the line ranges against the diff, and posts it on the PR as
your comment with `gh`. The dialog then closes and the Guide tab reloads
in place. Browsers only let an extension start local programs through a
registered native-messaging helper, so install it once:

```sh
native/install.sh            # registers native/guided-pr-agent.js for Firefox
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
A user's own version of the file in the add-on's storage (key
`agentsConfig`) replaces it; an options page to edit it comes later. The
choice is saved in the add-on's storage (`browser.storage.local`) per
repository; the last one is the default elsewhere. Brand icons:
[Dashboard Icons](https://dashboardicons.com) (Apache-2.0,
`extension/icons/brands/`).

It needs `node`, an authenticated `gh` (`gh auth login`), and at least
one agent CLI. The PR's description and code are untrusted input to the
agent, so each CLI runs as isolated as it allows (checked with a probe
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
and the agent gets no GitHub token.

It still reads the PR's text, so a malicious PR could steer what the Guide
says (and with muse, quote files from `/tmp` or `/etc`). Regenerate Guides
only for repositories and pull requests you trust (the dialog says so too).

The previous Guide it hands the agent
is only ever one written by the PR author or a repository owner, member
or collaborator. The launcher keeps the `PATH` of the shell you ran it
from, so rerun it after installing a new CLI or moving the repository,
then reload the add-on. If a run fails, the dialog shows the agent's
output and the temporary folder with the prompt and diff it was given.

## Develop

```sh
npm test                 # parsers, the content script on captured pages of every layout, comments, helper
npm run lint             # syntax + manifest check
sh tools/package.sh      # build dist/guided-pr-tabs.xpi
GPT_PROFILE=dir npm run e2e   # real Firefox, fixture PRs #3–#12, in all three layouts
GPT_PROFILE=dir node tools/capture-fixtures.js   # refresh test/fixtures from GitHub
node tools/shoot.js out "https://github.com/o/r/pull/1|guide"   # screenshots
node tools/agent-client.js '{"type":"detect"}'                 # talk to the local agent helper
```

The end-to-end suite runs every scenario (tabs, switching, Back/Forward,
reload, native tabs, placeholders, Files changed, Commits, Checks, soft
navigation between PRs, layout menu, expanding, review state, images,
review threads) in each layout: `loggedout` (a fresh profile), `react`
(`?overview=false`) and `overview` (the account's Overview preview).
`GPT_PROFILE` is a Firefox profile signed in to GitHub
(`GPT_PROFILE=dir HEADFUL=1 node tools/shoot.js login` creates one: sign in in the window that opens); `GPT_LAYOUTS=overview,react`
picks layouts, `GPT_ONLY=regex` picks scenarios, and `GPT_E2E_WRITE=1`
also posts a review comment and a reply on PR #12 from the Guide and
deletes them afterwards.

Two agent skills in `.agents/skills/` maintain PR content:

- `pr-review-guide` posts a complete, updated Review Guide for the
  current branch's PR. Its `## Format` section is the Guide format
  (every changed line in exactly one block), and `scripts/guide.js`
  numbers the diff and finishes a draft: exact anchors, checked ranges,
  the coverage check, the commit line. The local generation in the
  extension uses both: the helper puts the Format section into its
  prompt and finishes the agent's answer with the same code.
- `pr-review-asset` adds, replaces or removes Assets by reposting the
  full set; `scripts/assets.js check` checks a post.

Each skill has a hook (Claude Code, `PreToolUse` on Bash) that runs its
check on any `gh` command posting a Guide or Assets and blocks the post if
the check fails. Claude Code finds the skills through the
`.claude/skills/` symlinks; other agents read `.agents/skills/` directly
and run the checks as the skills' steps say.
