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

`.guided-pr/diff-annotated.txt` holds the complete diff of the pull
request. Every line is prefixed with its line number: `R<n>` is the line
number in the new file (use these for ranges), `L<n>` a deleted line's
number in the old file. {{diffNote}}

{{diffInline}}

## Previous Guide

{{previousGuide}}

If there is a previous Guide, your post replaces it completely: keep
blocks that are still correct, update ranges to the current head, and
add what is missing. A previous Guide often leaves changed lines
unassigned: check every file in the diff and give those lines a block
too. Do not just repeat the previous Guide.

## What to write

Group the changes into semantic blocks: the core change first, then its
consequences, then tests, fixtures, docs and glue. Every changed line
should belong to a block you can name; whatever does not fit goes into a
final block you describe honestly. The same file may be split across
blocks when different parts serve different purposes.

Output exactly this Markdown format and nothing else (no preamble, no
closing remarks, no code fence around the whole answer). All blocks come
first; then ONE metadata section at the very end lists every block:

~~~
## Guide

### <Chapter>

#### <Block title>

<Two to four plain sentences: what changed and why it matters to a
reviewer.>

Changes:

- [<file name> · lines <start>–<end>]({{filesUrl}})

#### <Next block title>

<Description.>

Changes:

- [<file name> · lines <start>–<end>]({{filesUrl}})

### <Next chapter>

…more blocks…

<details>
<summary>Plugin metadata — Guide</summary>

```xml
<semantic-analysis version="1" commit="{{headSha}}">
  <block title="<Block title>">
    <diff file="<full/path/from/repo/root>" start="<start>" end="<end>"/>
  </block>
  <block title="<Next block title>">
    <diff file="<full/path/from/repo/root>" start="<start>" end="<end>"/>
  </block>
</semantic-analysis>
```

</details>
~~~

Rules:

- `##` Guide, `###` chapters, `####` blocks. Block titles in the
  metadata must match the `####` headings exactly.
- Exactly one `<details>` metadata section, after the last block.
- Ranges are new-file line numbers (`R<n>`) on the head commit, and
  `file` is the full path as it appears in the diff header.
- For a deleted file use its old line numbers.
- The visible part must read well as a normal GitHub comment.
