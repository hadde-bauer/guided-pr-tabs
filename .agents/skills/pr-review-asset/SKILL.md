---
name: pr-review-asset
description: Adds, replaces or removes screenshots, recordings, reports and other files in the Review Assets comment of the current branch's GitHub pull request or GitLab merge request by reposting the complete asset set. Use when asked to attach, update or remove PR review assets, screenshots, videos or reports for the Guided PR Tabs Review Assets tab.
hooks:
  PreToolUse:
    - matcher: "Bash"
      hooks:
        - type: command
          command: 'node "$CLAUDE_PROJECT_DIR/.agents/skills/pr-review-asset/scripts/hook.js"'
---

# PR Review Asset

Posts the complete Review Assets set as a new comment on the current
branch's pull request (on GitLab: merge request). The post follows
[Format](#format) below.

In the commands, `<skill-dir>` is this skill's directory and `<work>` a
scratch directory outside the repository (create one with `mktemp -d`).
Run them from the repository root. Needs Node 18+ and, signed in, `gh`
for GitHub or `glab` for GitLab.

**GitHub or GitLab.** Ask the script once: `node <skill-dir>/scripts/assets.js
platform` prints `github` or `gitlab`. It is GitLab when the origin
remote's host has `gitlab` in its name or `glab` is signed in to it, and
GitHub otherwise (github.com, GitHub Enterprise, SSH host aliases); pass
`--platform github|gitlab` to the scripts if that is wrong. Where a step
has two commands, run the one for that platform. On GitLab, `<n>` is the
merge request's number (`iid`).

## Flow

```
 find the PR ──── none ──────────────▶ stop and report
      │
 read the newest earlier Assets
      │
 decide the complete set (keep, add, replace, remove)
      │
 every file hosted? ── no ──▶ ask the user to upload it ──┐
      │ yes  ▲                                            │
      │      └────────────────────────────────────────────┘
 write <work>/assets.md  (Format)
      │
 check ── problem ──▶ fix ──┐
      │  ▲                  │
      │  └──────────────────┘
      │ OK
 post <work>/assets.md as a new comment
      │
 report the URL and the final list
```

## Steps

Copy this checklist and tick it off:

```
- [ ] 1. Find the PR
- [ ] 2. Read the newest earlier Assets
- [ ] 3. Decide the complete set
- [ ] 4. Get a hosted URL for every file
- [ ] 5. Write the post
- [ ] 6. Check it
- [ ] 7. Post
- [ ] 8. Report
```

**1. Find the PR.** Stop and report if there is none.

```sh
gh pr view --json number,url                                                          # GitHub
glab mr view -F json | node -e 'const m = JSON.parse(require("fs").readFileSync(0, "utf8")); console.log(m.iid, m.web_url)'   # GitLab
```

**2. Read the newest earlier Assets.** The extension shows only the
newest Assets post by the PR author or a repository owner, member or
collaborator (GitLab: the MR author or a member with Developer access or
more), and it replaces earlier ones as a whole.

GitLab (the notes, then the members with their access level):

```sh
glab api --paginate "projects/:id/merge_requests/<n>/notes?sort=asc&per_page=100"
glab api --paginate "projects/:id/members/all?per_page=100"
```

Take the newest note or the MR description whose body has a `## Assets`
heading, by the MR author or a member with `access_level` 30 or more.

GitHub:

```sh
gh pr view --json author,body,comments --jq '
  .author.login as $a
  | ([{author: $a, at: "description", association: "AUTHOR", body: .body}]
     + [.comments[] | {author: .author.login, at: .createdAt, association: .authorAssociation, body}])
  | map(select((.body | test("(^|\n)## Assets[ \t]*(\r?\n|$)"))
               and (.author == $a or (.association | test("OWNER|MEMBER|COLLABORATOR")))))
  | last
  | if . == null then "No earlier Assets." else "Newest Assets: \(.author), \(.at)\n\n\(.body)" end'
```

**3. Decide the complete set.** The new post replaces the earlier one:

- keep every asset that is still current, with its caption;
- add the new files;
- replace a file by dropping its old URL and putting the new one under
  the same title;
- remove a file by leaving it out.

**4. Get a hosted URL for every file.** Reviewers must be able to open
each one, so never link a local path.

GitLab: upload each local file to the project; the command prints the
URL to use (`/uploads/<hash>/<name>`, GitLab's own form for uploads):

```sh
node <skill-dir>/scripts/assets.js upload <path/to/file>
```

GitHub: `gh` cannot upload attachments:
for a file that only exists locally, ask the user to drag it into the
PR's comment box on GitHub and send you the URL GitHub inserts
(`https://github.com/user-attachments/…`), without posting that comment.
Files already on GitHub can be used as they are. Before using a URL
hosted outside GitHub, warn the user: the Assets tab loads those only
after a reviewer clicks.

**5. Write the post** to `<work>/assets.md` in the [Format](#format).

**6. Check it.** Lists what to fix: missing groups or captions, local
paths, duplicate URLs, URLs without a known file type. It also notes
files hosted outside GitHub or the project's GitLab (tell the user). Fix the post and run it
again until it prints `OK`; then compare with step 2 that nothing was
removed by accident.

```sh
node <skill-dir>/scripts/assets.js check <work>/assets.md
```

**7. Post** as a new comment. Do not edit earlier Assets comments; the
new one supersedes them. The command prints the comment URL. In Claude
Code, this skill's hook runs the same check first and blocks the post
if it fails.

```sh
gh pr comment --body-file <work>/assets.md                                             # GitHub
glab api -X POST "projects/:id/merge_requests/<n>/notes" -F body=@<work>/assets.md      # GitLab
```

On GitLab the comment URL is the MR's URL with `#note_<id>`, the `id` the
command prints. Post Assets only as a new note like this, never by
editing a note.

**8. Report** the comment URL and the final asset list with each type,
noting what was added, replaced and removed.

Post only on pull requests of the current repository unless told
otherwise, and never while a file still lacks a hosted URL.

## Format

Review Assets collect the files that help review a pull request:
screenshots, recordings, reports and other files. It is an ordinary
Markdown comment; the Guided PR Tabs extension reads that same Markdown
and shows the files in a gallery with a viewer for each type. There is
no hidden metadata.

### Template

Use exactly this structure:

~~~markdown
## Assets

### <Group>

![<Title>](<image-url>)

<One-line caption.>

<video-url on its own line>

<One-line caption.>

[<Title>](<file-url>)

<One-line caption.>

### <Next group>

…
~~~

### Rules

- `## Assets` first, then `###` groups (for example `### Checkout flow`,
  `### Reports`).
- One asset per paragraph, each followed by a one-line caption
  paragraph.
- Images: `![Title](url)`. The alt text is the title.
- Videos: the bare URL on its own line, so GitHub plays it inline.
- Other files: `[Title](url)`. The link text is the title.
- The type comes from the URL's file extension:

  | Extension | Shown as |
  | --- | --- |
  | png, jpg, jpeg, gif, webp, svg, avif | image |
  | mp4, webm, mov | video |
  | html, htm | page |
  | md, markdown | rendered Markdown |
  | pdf | PDF |
  | txt, log, json | text |
  | zip | download card |

- On GitLab, an upload's URL is `/uploads/<hash>/<name>`, as the upload
  printed it; the file name gives the type.
- Without an extension: `![…](url)` is an image, and a bare
  `https://github.com/user-attachments/assets/<id>` URL is a video. A
  `[link](url)` without one of these extensions is an ordinary link,
  not an asset.
- Each URL counts once. To replace a file, drop the old URL and put the
  new one under the same title.
- No HTML wrappers, `<details>`, XML or other metadata sections.

### Example

~~~markdown
## Assets

### Checkout

![Checkout before](https://github.com/user-attachments/assets/3f2a…)

Before: flat fee, no policy shown.

https://github.com/user-attachments/assets/9c41…

Booking a ride with the new busy-time pricing.

### Reports

[Refund trace](https://github.com/user-attachments/files/18234/refund-trace.log)

Log of one refund through the new engine.
~~~
