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
4. Write the comment in the Markdown-first format:
   - `## Guide`, then `###` chapters, `####` blocks.
   - Under each block, a short plain-language description of why the
     change exists, then a `Changes:` list linking each file with its
     line range, e.g. `- [path/to/file.ts · lines 12–40](<files-url>)`.
   - End with the metadata block inside `<details>`: a fenced xml block
     with `<semantic-analysis version="1" commit="<head-sha>">` and one
     `<block title="...">` per block containing
     `<diff file="..." start="..." end="..."/>` entries whose titles
     match the `####` headings exactly.
   - Line ranges use new-file line numbers on the PR head. Split the
     same file across blocks when different parts serve different
     purposes. Do not wrap the visible part in `<details>` — reviewers
     without the extension must be able to read it as a normal comment.
5. Post it as a new PR comment with `gh pr comment <number> --body-file`.
   Do not edit earlier Guide comments; the new post supersedes them.
6. Report the comment URL, the block list with their files, and any
   changed lines you left unassigned.

## Rules

- Only post on PRs in this repository unless told otherwise.
- Use the exact head SHA from step 1 in the metadata `commit`.
- If the diff is empty or the branch has no PR, report that instead of
  posting.
