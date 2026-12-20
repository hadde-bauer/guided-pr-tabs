# Sample test material

This folder is test material for guided-pr-tabs — not the extension
itself. It gives us stable files to diff, reference, and upload before
the implementation starts.

## Layout

- `app/` — small source files a test PR branch can modify. They are
  written so one file can be split across Guide blocks:
  `history.ts` lines 16–28 generate trips, lines 30–36 compute
  earnings, and `pricing.ts` lines 27–35 hold the cancellation label.
- `assets/` — one file per Assets viewer type:
  PNG images (`checkout-before.png`, `checkout-after.png`),
  SVG (`flow.svg`), video (`cancellation-flow.mp4`),
  HTML (`coverage-report.html`, contains a script on purpose, to prove
  the sandboxed iframe), Markdown (`release-notes.md`),
  JSON/log text (`metrics.json`, `trace.log`),
  PDF (`notes.pdf`), and an unknown type (`bundle.zip`) that should
  only ever get a download button.
- `comments/` — copy-paste drafts for a test PR:
  `guide-comment.md` and `assets-comment.md`. Replace the
  `<FILES_URL>`, `<HEAD_SHA>`, and `<UPLOAD_URL_...>` placeholders as
  described at the top of each file.

## Making a test PR

1. Branch from `main` and change something in each `app/` file —
   for example change the fee in `pricing.ts`, the trip cadence in
   `history.ts`, and the button text in `checkout.html`.
2. Open the PR, then post the Guide draft as a comment (the
   description never counts).
3. Upload the `assets/` files into a PR comment and post the Assets
   draft with the real upload URLs.
4. Post a second, changed Guide comment to exercise
   latest-valid-wins, and a deliberately broken one to exercise the
   keep-last-good fallback.

Without the extension, both drafts should still read as ordinary,
useful Markdown.
