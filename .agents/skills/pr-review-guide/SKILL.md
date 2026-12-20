---
name: pr-review-guide
description: Writes and posts a Review Guide for the current branch's GitHub pull request or GitLab merge request, a Markdown comment that walks reviewers through the changes in semantic blocks, each linked to its exact lines in Files changed (GitLab: Changes), with every changed line in exactly one block. Use when asked to add, update, refresh or regenerate a PR or MR review guide, walkthrough or Guide comment, or to prepare a pull request or merge request for review with Guided PR Tabs.
hooks:
  PreToolUse:
    - matcher: "Bash"
      hooks:
        - type: command
          command: 'node "$CLAUDE_PROJECT_DIR/.agents/skills/pr-review-guide/scripts/hook.js"'
---

# PR Review Guide

Posts a complete Review Guide as a new comment on the current branch's
pull request (on GitLab: merge request). The Guide follows
[Format](#format) below; `scripts/guide.js` numbers the diff, and
finishes a draft: exact Files changed anchors, checked ranges, the
coverage check, and the commit line.

In the commands, `<skill-dir>` is this skill's directory and `<work>` a
scratch directory outside the repository (create one with `mktemp -d`).
Run them from the repository root. Needs Node 18+ and, signed in, `gh`
for GitHub or `glab` for GitLab.

**GitHub or GitLab.** Ask the script once: `node <skill-dir>/scripts/guide.js
platform` prints `github` or `gitlab`. It is GitLab when the origin
remote's host has `gitlab` in its name or `glab` is signed in to it, and
GitHub otherwise (github.com, GitHub Enterprise, SSH host aliases); pass
`--platform github|gitlab` to the scripts if that is wrong. Where a step
has two commands, run the one for that platform. On GitLab, `<n>` is the
merge request's number (`iid`).

## Flow

```
 find the PR ──── none ────────────▶ stop and report
      │
 number the diff ── no changes ────▶ stop and report
      │
 read the newest earlier Guide
      │
 write <work>/draft.md  (Format)
      │
 finish ── NOT FINISHED ──▶ fix the draft ──┐
      │  ▲                                  │
      │  └──────────────────────────────────┘
      │ OK
 post <work>/guide.md as a new comment
      │
 report the URL and the blocks
```

## Steps

Copy this checklist and tick it off:

```
- [ ] 1. Find the PR
- [ ] 2. Number the diff
- [ ] 3. Read the newest earlier Guide
- [ ] 4. Write the draft
- [ ] 5. Finish (repeat until OK)
- [ ] 6. Post
- [ ] 7. Report
```

**1. Find the PR.** Stop and report if there is none.

```sh
gh pr view --json number,url,headRefOid,baseRefName              # GitHub
glab mr view -F json | node -e 'const m = JSON.parse(require("fs").readFileSync(0, "utf8")); console.log(m.iid, m.web_url, m.sha, m.target_branch)'   # GitLab
```

**2. Number the diff.** Read all of it; stop and report if the PR has no
changes.

```sh
node <skill-dir>/scripts/guide.js diff --out <work>/diff.txt
```

**3. Read the newest earlier Guide.** The extension shows only the newest
Guide by the PR author or a repository owner, member or collaborator
(GitLab: the MR author or a member with Developer access or more), and
it replaces earlier ones as a whole.

GitLab:

```sh
node <skill-dir>/scripts/guide.js previous
```

GitHub:

```sh
gh pr view --json author,body,comments --jq '
  .author.login as $a
  | ([{author: $a, at: "description", association: "AUTHOR", body: .body}]
     + [.comments[] | {author: .author.login, at: .createdAt, association: .authorAssociation, body}])
  | map(select((.body | test("(^|\n)## Guide[ \t]*(\r?\n|$)"))
               and (.author == $a or (.association | test("OWNER|MEMBER|COLLABORATOR")))))
  | last
  | if . == null then "No earlier Guide." else "Newest Guide: \(.author), \(.at)\n\n\(.body)" end'
```

**4. Write the draft** to `<work>/draft.md` in the [Format](#format). The
new Guide replaces the earlier one completely: keep its blocks that are
still right, update the ones later commits changed, and move ranges to
the current head. Never post a partial Guide.

**5. Finish.** Checks every link against the diff and that every changed
line is in exactly one block, then adds the anchors and the
`Guide for commit` line.

```sh
node <skill-dir>/scripts/guide.js finish <work>/draft.md --out <work>/guide.md
```

`NOT FINISHED` lists what to fix: paths not in the diff, ranges past the
last changed line, changed lines in no block, lines in more than one
block. Fix the draft and run it again. Only continue when it prints `OK`.

**6. Post** as a new comment. Do not edit earlier Guide comments; the
new one supersedes them. The command prints the comment URL. In Claude
Code, this skill's hook runs `guide.js check` on the file first and
blocks the post if it is not a finished, complete Guide for the PR's
current head; fix what it lists, finish again, and post again. Elsewhere,
run the check yourself:
`node <skill-dir>/scripts/guide.js check <work>/guide.md`.

```sh
gh pr comment --body-file <work>/guide.md                                              # GitHub
glab api -X POST "projects/:id/merge_requests/<n>/notes" -F body=@<work>/guide.md       # GitLab
```

On GitLab the comment URL is the MR's URL with `#note_<id>`, the `id` the
command prints. Post a Guide only as a new note like this, never with
`--file`/`--reply` (line notes) or by editing a note.

**7. Report** the comment URL and the chapters and blocks with their
files.

Post only on pull requests of the current repository unless told
otherwise, nothing when step 1 or 2 stops (say why instead), and only
`<work>/guide.md` as `finish` wrote it, never the draft.

## Format

A Review Guide walks a reviewer through a pull request in semantic
blocks: each block says what changed and why, and links to its exact
lines in Files changed. It is an ordinary Markdown comment; the Guided
PR Tabs extension reads that same Markdown, so there is no hidden
metadata.

### Every changed line in exactly one block

The blocks split the diff: each changed line (added or deleted) belongs
to exactly one block.

- No line left out: lines that fit no block go into a final block that
  describes them honestly.
- Blank lines, whitespace-only changes and imports do not count: a range
  may include them or skip them. Don't make a block for them alone.
- No line in two blocks: when ranges would meet, end one block's range
  where the next begins.
- Split one file across blocks when its parts serve different purposes.

### Blocks

- Order: the core change first, then its consequences, then tests,
  fixtures, docs and glue.
- Group blocks into chapters by topic, often two to five.

### The numbered diff

Every line of the numbered diff starts with the number a range uses for
it:

- `R<n>`: its line number in the new file.
- A deleted line (`-`) shows the number of the line it counts with: the
  next line of its hunk (the previous one at a hunk's end). The range
  covering that number covers the deletion too.
- In a deleted file: `L<n>`, its old line numbers.

### Template

Use exactly this structure:

~~~markdown
## Guide

### <Chapter>

#### <Block title>

<One or two plain sentences, at most 35 words: what changed and why it
matters to a reviewer.>

Changes:

- [<full/path/from/repo/root> · lines <start>–<end>](<files-url>)
- [<full/path/from/repo/root> · line <n>](<files-url>)

#### <Next block title>

…
~~~

### Rules

- `## Guide`, `###` chapters, `####` blocks; nothing before `## Guide`.
- Every block ends with its `Changes:` list, one link per line range.
- Link text: the file's full path as in the diff header, ` · `, then
  `lines <start>–<end>` or `line <n>`, using the numbers of the numbered
  diff. A link with only the path takes the whole file (needed for
  binary files, which have no lines).
- Link target: the PR's Files changed URL (GitLab: the MR's Changes
  URL, `…/-/merge_requests/<n>/diffs`). The exact anchor (GitHub:
  `#diff-<sha256 of the path>R<start>-R<end>`; GitLab:
  `?file_path=<path>#line_<sha1 of the path, 9 digits>_A<start>`) and
  the `Guide for commit <sha>` line are added when the Guide is
  finished: do not write them yourself.
- Keep descriptions short: say what the reviewer can't see in the
  diff (the purpose, a risk, what to check), not a line-by-line retelling.
  A block that needs more words is two blocks.
- Descriptions may use `code`, **bold** and links. No HTML, no
  `<details>`, no XML or other metadata sections.
- It must read well as a normal GitHub comment or GitLab note.

### Example

~~~markdown
## Guide

### Cancellation fees

#### Cancellation label

The quote and receipt wording now covers a free-window cancellation, a
charged cancellation, and a late-car waiver.

Changes:

- [sample/app/pricing.ts · lines 27–35](https://github.com/acme/rides/pull/42/files)
- [sample/app/checkout.html · lines 15–19](https://github.com/acme/rides/pull/42/files)

#### Earnings exclude cancelled trips

Only completed trips count towards owner earnings.

Changes:

- [sample/app/history.ts · lines 30–36](https://github.com/acme/rides/pull/42/files)
~~~
