You are writing the Guide for pull request #{{number}} in {{repo}}: a
semantic walkthrough a reviewer reads instead of a flat file list.

The pull request branch is checked out in the current directory. You may
read any file. Do not modify files, run builds, or post anything: your
final answer is the comment text, and it is posted for you.

## The pull request

- Title: {{title}}
- URL: {{url}}
- Head commit: {{headSha}}
- Files changed URL (use it for links): {{filesUrl}}

Description:

{{body}}

## The diff

`.guided-pr/diff-annotated.txt` holds the complete numbered diff of the
pull request (see "The numbered diff" below). {{diffNote}}

{{diffInline}}

## Previous Guide

{{previousGuide}}

If there is a previous Guide, your post replaces it completely: keep
blocks that are still correct, update ranges to the current head, and
add what is missing. A previous Guide often leaves changed lines out or
in two blocks: check every file in the diff. Do not just repeat the
previous Guide.

## Format

The Files changed URL for links is {{filesUrl}}.

{{format}}

Your final answer is the Guide's Markdown and nothing else: no preamble,
no closing remarks, no code fence around the whole answer.
