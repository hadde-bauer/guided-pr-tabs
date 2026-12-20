<!-- Copy this into a test PR description or comment.
     Replace <FILES_URL> with the PR's Files-changed URL and <HEAD_SHA>
     with the PR head commit. Line ranges refer to sample/app as of main;
     adjust them to the test branch's diff when you create the test PR.
     Best: copy each link from Files changed (click a line number, then
     shift-click the last): GitHub's #diff-<hash>R27-R35 anchor names the
     file and range exactly. Without an anchor, the link text
     ("pricing.ts · lines 27–35") does. -->

## Guide

### Define cancellation fees

#### Cancellation label

The quote and receipt wording now covers a free-window cancellation,
a charged cancellation, and a late-car waiver.

Changes:

- [sample/app/pricing.ts · lines 27–35](<FILES_URL>)
- [sample/app/checkout.html · lines 15–19](<FILES_URL>)

#### Fee scenarios in fixtures

History fixtures include cancelled trips so screens and earnings views
can display each outcome. This block and the next one deliberately use
different parts of the same file.

Changes:

- [sample/app/history.ts · lines 16–28](<FILES_URL>)

#### Earnings exclude cancelled trips

Only completed trips count towards owner earnings.

Changes:

- [sample/app/history.ts · lines 30–36](<FILES_URL>)

<sub>Guide for commit <HEAD_SHA></sub>
