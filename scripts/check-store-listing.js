#!/usr/bin/env node
// Refuse to package a store zip while the store-listing draft still names an
// older release.
//
// Why: v2.2.3, v2.2.4 and v2.2.5 all shipped while docs/store-listing.md
// kept telling the owner to upload v2.2.0 / the v2.2.2 zip — builds that were
// later withdrawn (dead Edge handshake, offscreen torn down mid-fetch). The
// listing draft is the checklist the owner follows at submission time, so a
// stale version there is exactly how a withdrawn build reaches the store.
// package-zip.sh runs this before writing any output; the colocated test
// also runs it against the real files, so a version bump that leaves the
// draft behind fails `npm test`.
//
// Usage: node scripts/check-store-listing.js [repoRoot]
"use strict";

const fs = require("fs");
const path = require("path");

// Every version the draft is allowed to name: the "Target version" line,
// zip file names (pagevoice-X.Y.Z.zip) and backticked release tags (`vX.Y.Z`).
function listingVersions(text) {
  const src = text || "";
  const target = (/Target version:\s*\*\*v(\d+\.\d+\.\d+)\*\*/.exec(src) || [])[1] || null;
  const zips = Array.from(src.matchAll(/pagevoice-(\d+\.\d+\.\d+)\.zip/g), (m) => m[1]);
  const tags = Array.from(src.matchAll(/`(v\d+\.\d+\.\d+)`/g), (m) => m[1].slice(1));
  return { target, zips, tags };
}

function compareStoreListing(manifestVersion, listingText) {
  const { target, zips, tags } = listingVersions(listingText);
  if (target === null) {
    return {
      ok: false,
      message: 'the store listing draft has no "Target version: **vX.Y.Z**" line',
    };
  }
  const stale = Array.from(new Set([target, ...zips, ...tags].filter((v) => v !== manifestVersion)));
  if (stale.length) {
    return {
      ok: false,
      message:
        `the store listing draft names v${stale.join(", v")} but manifest.json is ` +
        `${manifestVersion} — update the "Target version" line, the zip name and ` +
        "the release tag in docs/store-listing.md before building the store zip",
    };
  }
  return { ok: true, message: null };
}

function main(root) {
  const listingPath = path.join(root, "docs", "store-listing.md");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const result = compareStoreListing(manifest.version, fs.readFileSync(listingPath, "utf8"));
  if (!result.ok) {
    console.error(`check-store-listing: ${result.message}`);
    return 1;
  }
  console.log(`check-store-listing: docs/store-listing.md targets v${manifest.version} (matches manifest.json)`);
  return 0;
}

if (require.main === module) {
  process.exit(main(path.resolve(process.argv[2] || ".")));
}

module.exports = { listingVersions, compareStoreListing, main };
