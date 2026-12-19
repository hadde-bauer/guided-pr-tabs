<!-- Copy this into a test PR description or comment.
     Replace <FILES_URL> with the PR's Files-changed URL and <HEAD_SHA>
     with the PR head commit. Line ranges refer to sample/app as of main;
     adjust them to the test branch's diff when you create the test PR. -->

## Guide

### Define cancellation fees

#### Cancellation label

The quote and receipt wording now covers a free-window cancellation,
a charged cancellation, and a late-car waiver.

Changes:

- [pricing.ts · lines 27–35](<FILES_URL>#diff-PRICING)
- [checkout.html · lines 15–19](<FILES_URL>#diff-CHECKOUT)

#### Fee scenarios in fixtures

History fixtures include cancelled trips so screens and earnings views
can display each outcome. This block and the next one deliberately use
different parts of the same file.

Changes:

- [history.ts · lines 16–28](<FILES_URL>#diff-HISTORY-A)

#### Earnings exclude cancelled trips

Only completed trips count towards owner earnings.

Changes:

- [history.ts · lines 30–36](<FILES_URL>#diff-HISTORY-B)

<details>
<summary>Plugin metadata — Guide</summary>

```xml
<semantic-analysis version="1" commit="<HEAD_SHA>">
  <block title="Cancellation label">
    <diff file="sample/app/pricing.ts" start="27" end="35"/>
    <diff file="sample/app/checkout.html" start="15" end="19"/>
  </block>
  <block title="Fee scenarios in fixtures">
    <diff file="sample/app/history.ts" start="16" end="28"/>
  </block>
  <block title="Earnings exclude cancelled trips">
    <diff file="sample/app/history.ts" start="30" end="36"/>
  </block>
</semantic-analysis>
```

</details>
