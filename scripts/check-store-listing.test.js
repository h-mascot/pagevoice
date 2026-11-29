"use strict";
// Colocated tests for scripts/check-store-listing.js — the release guard that
// stops a store zip being built while docs/store-listing.md names an older
// version than manifest.json.
//
// Three layers:
//   1. the comparison logic on synthetic drafts,
//   2. the real repo files (fails `npm test` the moment a version bump leaves
//      the draft behind),
//   3. the wiring: package-zip.sh itself refuses to write a zip when the
//      draft lags, and still builds when it matches.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { listingVersions, compareStoreListing } = require("./check-store-listing.js");

const REPO = path.join(__dirname, "..");
const CHECK = path.join(__dirname, "check-store-listing.js");
const PACKAGE = path.join(__dirname, "package-zip.sh");
const LISTING = path.join(REPO, "docs", "store-listing.md");

const draft = (target, extra = "") =>
  `# Chrome Web Store Listing — Draft\n\nEverything needed. Target version: **${target}** (see CHANGELOG.md).\n${extra}\n`;

test("listingVersions reads the target line, zip names and backticked tags", () => {
  const text = draft(
    "v2.2.5",
    "- `bash scripts/package-zip.sh` from the `v2.2.4` tag → `dist/pagevoice-2.2.3.zip`"
  );
  assert.deepEqual(listingVersions(text), { target: "2.2.5", zips: ["2.2.3"], tags: ["2.2.4"] });
});

test("listingVersions: empty or missing draft, no false matches", () => {
  assert.deepEqual(listingVersions(""), { target: null, zips: [], tags: [] });
  assert.deepEqual(listingVersions(null), { target: null, zips: [], tags: [] });
  // Unbackticked tags and two-part versions are not release references.
  assert.deepEqual(listingVersions("see v2.2 and 2.2.5 notes, pagevoice-2.2.zip"), {
    target: null,
    zips: [],
    tags: [],
  });
});

test("compareStoreListing: matching draft passes", () => {
  const text = draft("v2.2.5", "checkout of the `v2.2.5` tag) → `dist/pagevoice-2.2.5.zip`");
  assert.deepEqual(compareStoreListing("2.2.5", text), { ok: true, message: null });
});

test("compareStoreListing: the v2.2.5-vs-stale-draft failure that shipped three times", () => {
  // docs/store-listing.md as it stood while v2.2.3-v2.2.5 were released.
  const text = draft("v2.2.0", "checkout of the `v2.2.2` tag) → `dist/pagevoice-2.2.2.zip`");
  const result = compareStoreListing("2.2.5", text);
  assert.equal(result.ok, false);
  assert.match(result.message, /v2\.2\.0, v2\.2\.2/);
  assert.match(result.message, /manifest\.json is 2\.2\.5/);
});

test("compareStoreListing: a lagging zip name or tag alone fails", () => {
  assert.equal(compareStoreListing("2.2.5", draft("v2.2.5", "→ `dist/pagevoice-2.2.4.zip`")).ok, false);
  assert.equal(compareStoreListing("2.2.5", draft("v2.2.5", "the `v2.2.4` tag")).ok, false);
});

test("compareStoreListing: no prefix confusion between 2.2.1 and 2.2.10", () => {
  assert.equal(compareStoreListing("2.2.10", draft("v2.2.1")).ok, false);
  assert.equal(compareStoreListing("2.2.1", draft("v2.2.10")).ok, false);
  assert.equal(compareStoreListing("2.2.10", draft("v2.2.10")).ok, true);
});

test("compareStoreListing: a draft without a Target version line fails", () => {
  const result = compareStoreListing("2.2.5", "# Listing\n\nno target here\n");
  assert.equal(result.ok, false);
  assert.match(result.message, /no "Target version/);
});

test("real repo files: the store-listing draft names only the manifest version", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "manifest.json"), "utf8"));
  const result = compareStoreListing(manifest.version, fs.readFileSync(LISTING, "utf8"));
  assert.equal(
    result.ok,
    true,
    result.message ? `check-store-listing: ${result.message}` : undefined
  );
});

// --- wiring: the CLI and package-zip.sh -------------------------------------

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// Only the files the guard reads. package-zip.sh stops at the guard, before
// the runtime file set is checked or any output is written.
function minimalRepo(listingText) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pagevoice-check-store-listing-"));
  fs.mkdirSync(path.join(tmp, "docs"));
  fs.mkdirSync(path.join(tmp, "scripts"));
  fs.copyFileSync(path.join(REPO, "manifest.json"), path.join(tmp, "manifest.json"));
  fs.copyFileSync(CHECK, path.join(tmp, "scripts", "check-store-listing.js"));
  fs.copyFileSync(PACKAGE, path.join(tmp, "scripts", "package-zip.sh"));
  fs.writeFileSync(path.join(tmp, "docs", "store-listing.md"), listingText);
  return tmp;
}

// docs/store-listing.md as it stood while v2.2.3-v2.2.5 were released.
const STALE_DRAFT = draft("v2.2.0", "checkout of the `v2.2.2` tag) → `dist/pagevoice-2.2.2.zip`");
const MANIFEST_VERSION = JSON.parse(fs.readFileSync(path.join(REPO, "manifest.json"), "utf8")).version;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("CLI: exit 1 and a message naming both versions when the draft lags", () => {
  const tmp = minimalRepo(STALE_DRAFT);
  try {
    const r = run(process.execPath, [CHECK, tmp], tmp);
    assert.equal(r.status, 1);
    assert.match(
      r.stderr,
      new RegExp(`check-store-listing: .*v2\\.2\\.0, v2\\.2\\.2.*manifest\\.json is ${escapeRe(MANIFEST_VERSION)}`)
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("CLI: exit 0 on the real repo's matching draft", () => {
  const r = run(process.execPath, [CHECK, REPO], REPO);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /matches manifest\.json/);
});

test("package-zip.sh: refuses to build and writes no zip while the draft lags", () => {
  const tmp = minimalRepo(STALE_DRAFT);
  try {
    const out = path.join(tmp, "dist", "lagging.zip");
    // The script resolves its own location, so run the copy inside the temp repo.
    const r = run("bash", [path.join(tmp, "scripts", "package-zip.sh"), out], tmp);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /check-store-listing: /);
    assert.equal(fs.existsSync(out), false, "no zip may be written when the guard fails");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("package-zip.sh: still builds the full runtime set when the draft matches", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pagevoice-package-zip-"));
  try {
    const out = path.join(tmp, "matching.zip");
    // Runs against the real checkout; the only write is the zip at `out`.
    const r = run("bash", [PACKAGE, out], REPO);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /check-store-listing: .*matches manifest\.json/);
    assert.equal(fs.existsSync(out), true);
    const names = run("unzip", ["-Z1", out], tmp).stdout.trim().split("\n");
    assert.ok(names.includes("manifest.json"));
    assert.ok(names.includes("lib/pv-transport.js"));
    assert.ok(!names.some((n) => n.endsWith(".test.js")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
