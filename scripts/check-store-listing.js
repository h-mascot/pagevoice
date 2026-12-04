#!/usr/bin/env node
// Refuse to package a store zip while the store-listing draft disagrees with
// manifest.json.
//
// Two checks, both against the draft the owner follows at submission time:
//
// 1. Version. v2.2.3, v2.2.4 and v2.2.5 all shipped while
//    docs/store-listing.md kept telling the owner to upload v2.2.0 / the
//    v2.2.2 zip — builds that were later withdrawn (dead Edge handshake,
//    offscreen torn down mid-fetch). A stale version there is exactly how a
//    withdrawn build reaches the store.
// 2. Permission justifications. The dashboard asks for a justification per
//    permission and per host of the uploaded package. manifest.test.js only
//    checks that each host permission has a live caller, so a permission
//    added to the manifest used to pass the whole suite while the draft had
//    no entry for it (issue #40).
//
// package-zip.sh runs this before writing any output; the colocated test
// also runs it against the real files, so a change that leaves the draft
// behind fails `npm test`.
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

// Every permission and host the dashboard lists for the package: the
// manifest's permissions and host_permissions, plus the content-script match
// patterns (<all_urls> is host access too).
function manifestAccess(manifest) {
  const list = (v) => (Array.isArray(v) ? v : []);
  const m = manifest || {};
  const permissions = list(m.permissions);
  const hosts = new Set(list(m.host_permissions));
  for (const cs of list(m.content_scripts)) {
    for (const p of list(cs && cs.matches)) hosts.add(p);
  }
  return { permissions, hosts: [...hosts] };
}

// The permission names and host patterns that have a justification entry in
// the draft. An entry is a bold span that opens with an optional "Host " and
// a backticked name; a host entry may carry several patterns in one span
// ("https://…/*` and `wss://…/*`"). Backticked names elsewhere (prose, or
// the body of an entry, e.g. a ruleset path) are not entries.
function justifiedAccess(listingText) {
  const names = new Set();
  const lines = String(listingText == null ? "" : listingText).split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+Permission justifications\b/.test(l));
  if (start === -1) return { hasSection: false, names };
  let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  if (end === -1) end = lines.length;
  const section = lines.slice(start + 1, end).join("\n");
  for (const m of section.matchAll(/\*\*([\s\S]+?)\*\*/g)) {
    if (!/^(?:Host\s+)?`[^`]+`/.test(m[1])) continue;
    for (const t of m[1].matchAll(/`([^`]+)`/g)) names.add(t[1].trim());
  }
  return { hasSection: true, names };
}

function justificationCoverage(manifest, listingText) {
  const { permissions, hosts } = manifestAccess(manifest);
  if (!permissions.length && !hosts.length) return { ok: true, message: null, permissions, hosts };
  const { hasSection, names } = justifiedAccess(listingText);
  const missing = [
    ...permissions.filter((p) => !names.has(p)).map((p) => `permission \`${p}\``),
    ...hosts.filter((h) => !names.has(h)).map((h) => `host \`${h}\``),
  ];
  if (!missing.length) return { ok: true, message: null, permissions, hosts };
  return {
    ok: false,
    message: hasSection
      ? `the store listing draft has no justification entry for ${missing.join(", ")} — ` +
        "add one bold entry per permission and per host under \"## Permission justifications\" " +
        "in docs/store-listing.md (the dashboard asks for each)"
      : `the store listing draft has no "## Permission justifications" section, so nothing ` +
        `justifies ${missing.join(", ")} — add one bold entry per permission and per host in ` +
        "docs/store-listing.md (the dashboard asks for each)",
    permissions,
    hosts,
  };
}

function checkStoreListing(manifest, listingText) {
  const version = compareStoreListing(manifest && manifest.version, listingText);
  if (!version.ok) return version;
  return justificationCoverage(manifest, listingText);
}

function main(root) {
  const listingPath = path.join(root, "docs", "store-listing.md");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const result = checkStoreListing(manifest, fs.readFileSync(listingPath, "utf8"));
  if (!result.ok) {
    console.error(`check-store-listing: ${result.message}`);
    return 1;
  }
  console.log(`check-store-listing: docs/store-listing.md targets v${manifest.version} (matches manifest.json)`);
  console.log(
    `check-store-listing: every manifest permission and host has a justification entry ` +
      `(${result.permissions.length} permissions, ${result.hosts.length} hosts)`
  );
  return 0;
}

if (require.main === module) {
  process.exit(main(path.resolve(process.argv[2] || ".")));
}

module.exports = {
  listingVersions,
  compareStoreListing,
  manifestAccess,
  justifiedAccess,
  justificationCoverage,
  checkStoreListing,
  main,
};
