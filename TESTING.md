# Testing Guide

How PageVoice is tested. The extension has **no build step** — what is committed
is what ships — and `package.json` exists only for the test runner.

## Run

```bash
npm test                           # node --test, no dependencies (Node >= 20)
bash scripts/ctrl-gate-runner.sh   # syntax checks + unit tests; this IS CI (.github/workflows/ctrl.yml)
```

The desktop apps have their own checks: see [macos/README.md](macos/README.md#development),
[windows/README.md](windows/README.md#development), [ios/README.md](ios/README.md#development)
and [android/README.md](android/README.md#development).
`.github/workflows/macos.yml`, `windows.yml`, `ios.yml` and `android.yml` run them on every change to those folders.

## Pattern

- **Colocated:** `name.test.js` next to the source it covers — `lib/pv-queue.test.js`,
  `background.test.js`, `scripts/check-store-listing.test.js`. Plain JavaScript
  with `node:test` + `node:assert`; no TypeScript, no framework, no bundler.
- **Pure logic lives in `lib/pv-*.js`** so it is testable without a browser. DOM
  wiring (`popup.js`, `content.js`) and the `chrome.*` surface stay thin.
- **Real assertions on real inputs.** Cover the boundary values (0, 1, max,
  empty, null) and the error paths. A test that cannot fail is not a test.

## What to test

- **Pure functions:** text chunking, queue operations, highlight alignment,
  PDF validation, transport encoding, speed clamps, engine probing and
  failure classification — data transformation, validation, parsing.
- **Real vendored artifacts where it is cheap:** `lib/pv-pdf.test.js` runs the
  actual pinned pdf.js files (`vendor/pdfjs/`, see `VENDOR.md`) on the
  deterministic fixtures from `scripts/make-pdf-fixtures.py`, not a
  hand-written stand-in.
- **Message wiring without a browser:** `background.test.js` loads the real
  `background.js` / `offscreen.js` into a Node `vm` context with `chrome`
  faked as in-memory stores and drives the real message routers.
- **Repo guards:** `manifest.test.js` (every host permission needs a live
  caller) and `scripts/check-store-listing.test.js` (the store-listing draft
  must name the manifest's version and justify every permission and host in
  it).

## What not to test

- UI layout and visuals — real-browser smokes cover those.
- Anything that needs the network. No test may depend on Bing, OpenAI,
  ElevenLabs or a local Kokoro server being reachable.

## Rules learned the hard way

1. **Close the loop.** Code change and its test land in the same commit;
   `npm test` is green before anything is called done. Never merge on a red
   or skipped suite.
2. **Green at baseline speed.** The bar is under 10 s from a clean clone
   (about a second on an idle host). A green run that balloons is hiding a
   fixture waiting on a real timer — compare wall time with the previous
   release, not just the OK line.
3. **Prove a regression test fails on the old code.** Run it against
   `git show <old-ref>:<file>` in a scratch worktree. A test that also passes
   on the broken build is either a deliberate unchanged-behaviour guard or it
   is not testing the fix.
4. **The vm harness calls routers directly, so it cannot see message
   serialization.** Anything that crosses `chrome.runtime.sendMessage` is
   tested through a JSON-serializing channel — request and response through
   `JSON.parse(JSON.stringify(...))`. An `ArrayBuffer` arrives as `{}` on that
   hop (issue #20).
5. **A bug reported from the live extension closes only with live-path
   proof:** an integration test that exercises the real channel semantics in
   CI, plus a real-browser smoke with recorded output on the PR. A green
   `npm test` alone does not close it.
6. **A release has three surfaces that must agree:** `manifest.json`, the zip
   (`scripts/package-zip.sh` → `scripts/verify-zip-contents.js`) and
   `docs/store-listing.md` (`scripts/check-store-listing.js`). Bump the
   version in the manifest, `CHANGELOG.md` and the store listing together.
   A permission or host change lands in the manifest and the store listing
   together, too: the dashboard wants a justification for each.
7. **Glob, never hardcode, file lists in scripts.** A new `lib/pv-*.js` module
   must never skip the gate or the zip by omission.

## Anti-patterns

- ❌ Tests that always pass (no real assertion)
- ❌ Testing implementation details instead of behavior
- ❌ Skipping tests to "save time"
