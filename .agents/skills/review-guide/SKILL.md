---
name: review-guide
description: Review the current changeset and post or update a Markdown-first Guide comment on the pull request for the current branch.
---

# Review Guide

Use this skill when asked to add, update, or refresh the guided review
for the pull request associated with the current branch.

## Steps

1. Find the PR for the current branch with
   `gh pr view --json number,url,headRefName,headRefOid,baseRefName`.
   Stop and report if there is no PR.
2. Read the full diff with `gh pr diff <number>` and the changed file
   list with `gh pr view <number> --json files`. Identify the semantic
   blocks: the core change first, then its consequences, then tests,
   fixtures, docs, and glue. Every changed line should belong to a
   block you can name; anything left over goes in a final block you
   describe honestly rather than being silently dropped.
3. Check earlier Guide versions on the PR with
   `gh pr view <number> --json body,comments` (and the description).
   The newest trusted Guide wins as a whole, so your post must be a
   complete replacement: carry over blocks that are still correct,
   update the ones the new commits changed, and adjust line ranges to
   the current head. Never post a partial Guide.
4. Write the comment in Markdown. There is no hidden metadata: the
   extension reads exactly what a reviewer sees.
   - `## Guide`, then `###` chapters, `####` blocks.
   - Under each block, two to four plain sentences on what changed and
     why it matters, then a `Changes:` list with one link per range:

     ```
     - [sample/app/pricing.ts · lines 8–27](<pr-url>/files#diff-<sha256>R8-R27)
     ```

     - The link text is the file's full path from the repo root, `·`,
       then `lines <start>–<end>` (or `line <n>`).
     - The anchor is GitHub's own: `#diff-` + the SHA-256 hex of the
       full path (`printf '%s' sample/app/pricing.ts | sha256sum`),
       then `R<start>-R<end>` (`R<n>` for one line). It names the file
       and range exactly; the text is only the fallback.
     - Ranges are new-file line numbers on the PR head. For a deleted
       file use old-file numbers with `L` (`L4-L19`).
     - A link with just `#diff-<sha256>` (no range) means the whole file.
   - Split the same file across blocks when different parts serve
     different purposes.
   - End the Guide with `<sub>Guide for commit <head-sha></sub>` on its
     own line; the extension warns when newer commits arrive.
   - No `<details>`, XML or other hidden sections.
5. Post it as a new PR comment with `gh pr comment <number> --body-file`.
   Do not edit earlier Guide comments; the new post supersedes them.
6. Report the comment URL, the block list with their files, and any
   changed lines you left unassigned.

## Rules

- Only post on PRs in this repository unless told otherwise.
- Use the exact head SHA from step 1 in the `Guide for commit` line.
- Check each anchor against the path you wrote: a wrong hash falls back
  to matching the link text, a wrong path and hash drops the link.
- If the diff is empty or the branch has no PR, report that instead of
  posting.
