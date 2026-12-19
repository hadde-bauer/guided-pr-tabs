# guided-pr-tabs

Browser extension that adds **Guide** and **Assets** tabs to pull requests,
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
Markdown. A `<details>` block at the bottom carries the machine
metadata (exact line ranges, head commit, asset types). Only posts
whose GitHub badge is Author, Owner, Member, or Collaborator count,
and the newest valid post wins per tab. See
[sample/comments](sample/comments) for copy-paste drafts and
[sample](sample) for the test material this project develops against.

## Install for testing

Firefox: open `about:debugging`, choose “This Firefox”, click
“Load Temporary Add-on…”, and select `extension/manifest.json`.
Then open a pull request — PR #1 of this repository is the live demo.

Chromium works too for development: “Load unpacked” with the
`extension/` folder.

## Develop

```sh
npm test                 # parser, precedence, and DOM fixture tests
npm run lint             # syntax + manifest check
tools/package.sh         # build dist/guided-pr-tabs.xpi
tools/e2e.sh hadde-bauer/guided-pr-tabs 1   # headless browser check
```

Two project skills help agents maintain PR content:
`/review-guide` posts a complete updated Guide for the current
branch's PR, and `/review-asset` adds or replaces Assets by reposting
the full asset set.
