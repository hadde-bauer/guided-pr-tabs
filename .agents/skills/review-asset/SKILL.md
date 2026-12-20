---
name: review-asset
description: Add, replace, or remove files in the Assets comment of the pull request for the current branch by reposting the complete asset set.
---

# Review Asset

Use this skill when asked to add, update, replace, or remove PR assets
(screenshots, recordings, reports, or other files) shown in the Assets
tab of the pull request for the current branch.

## Steps

1. Find the PR for the current branch with
   `gh pr view --json number,url,headRefName`. Stop and report if
   there is no PR.
2. Read the current winning Assets post (the PR description and the
   comments, newest trusted one wins) with
   `gh pr view <number> --json body,comments`. Your new post replaces
   it as a whole, so build the complete asset set first:
   - keep every asset that is still current,
   - add the new files,
   - for a replacement, drop the old file and include the new upload
     under the same title,
   - for a removal, leave the file out.
3. Prepare the files to attach. Images, video, HTML, Markdown, PDF and
   text files get viewers in the Assets tab; anything else gets a
   download card. Files must be uploaded to GitHub so the comment can
   reference their `user-attachments` (or other hosted) URLs — if the
   file only exists locally and cannot be uploaded from here, say so
   and ask the user to attach it, instead of posting dead links.
4. Write the comment in the Markdown-first format:
   - `## Assets`, then `###` group headings (for example
     `### Checkout flow`, `### Reports`).
   - Embed images as `![Title](url)` and videos as the bare URL on its
     own line, so reviewers without the extension still see them.
     Link HTML, Markdown, PDF, and other files as `[Title](url)`.
   - Put a one-line caption paragraph under each asset.
   - There is no hidden metadata: the type comes from the URL's file
     extension (png/jpg/gif/webp/svg/avif, mp4/webm/mov, html, md, pdf,
     txt/log/json, zip). A bare `github.com/user-attachments/assets/…`
     URL on its own line is a video. A link whose URL has none of these
     extensions is treated as an ordinary link, not an asset.
   - No `<details>`, XML or other hidden sections.
5. Post it as a new PR comment with `gh pr comment <number> --body-file`.
   Do not edit earlier Assets comments; the new post supersedes them.
6. Report the comment URL and the final asset list with types, noting
   anything you removed.

## Rules

- Only post on PRs in this repository unless told otherwise.
- Never link local filesystem paths; every asset needs a URL that
  other reviewers can open.
- Warn before posting assets hosted outside GitHub, because the
  Assets tab loads those only after a reviewer clicks.
