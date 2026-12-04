"use strict";
// Colocated tests for scripts/check-store-listing.js — the release guard that
// stops a store zip being built while docs/store-listing.md disagrees with
// manifest.json: names an older version, or lacks a justification entry for
// a permission or host the manifest declares.
//
// Three layers, for both checks:
//   1. the comparison logic on synthetic manifests and drafts,
//   2. the real repo files (fails `npm test` the moment a version bump or a
//      permission change leaves the draft behind),
//   3. the wiring: package-zip.sh itself refuses to write a zip when the
//      draft lags, and still builds when it agrees.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const {
  listingVersions,
  compareStoreListing,
  manifestAccess,
  justifiedAccess,
  justificationCoverage,
  checkStoreListing,
} = require("./check-store-listing.js");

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

// --- permission justifications ---------------------------------------------
// The dashboard wants a justification per permission and per host of the
// uploaded package; the draft is where the owner copies each one from.

const realManifest = () => JSON.parse(fs.readFileSync(path.join(REPO, "manifest.json"), "utf8"));
const realListing = () => fs.readFileSync(LISTING, "utf8");

const SYNTHETIC = {
  version: "2.2.5",
  permissions: ["storage", "tabs"],
  host_permissions: ["https://api.example.com/*", "https://speech.example.com/*", "wss://speech.example.com/*"],
  content_scripts: [{ matches: ["<all_urls>"], js: ["content.js"] }],
};
const SECTION = (entries) =>
  `# Listing\n\nTarget version: **v2.2.5**\n\n## Privacy tab answers\n\n- text\n\n## Permission justifications\n\n` +
  `One entry per permission.\n\n${entries.join("\n")}\n\n## Review risk notes\n\n- text\n`;
const entry = (name) => `- **\`${name}\`** — because.`;
const hostEntry = (...names) => `- **Host ${names.map((n) => `\`${n}\``).join(" and ")}** — because.`;
const FULL_ENTRIES = [
  entry("storage"),
  entry("tabs"),
  hostEntry("https://api.example.com/*"),
  // Two patterns in one entry, split across lines as in the real draft.
  "- **Host `https://speech.example.com/*` and\n  `wss://speech.example.com/*`** — because.",
  hostEntry("<all_urls>"),
];

test("manifestAccess: permissions, host permissions and content-script matches", () => {
  const { permissions, hosts } = manifestAccess(SYNTHETIC);
  assert.deepEqual(permissions, ["storage", "tabs"]);
  assert.deepEqual(hosts, [
    "https://api.example.com/*",
    "https://speech.example.com/*",
    "wss://speech.example.com/*",
    "<all_urls>",
  ]);
  // A host that is both a host permission and a content-script match counts once.
  assert.deepEqual(manifestAccess({ host_permissions: ["https://a.example/*"], content_scripts: [{ matches: ["https://a.example/*"] }] }).hosts, ["https://a.example/*"]);
  // Boundary: no manifest, or no access lists at all.
  assert.deepEqual(manifestAccess(null), { permissions: [], hosts: [] });
  assert.deepEqual(manifestAccess({ permissions: "storage", host_permissions: null, content_scripts: [{}] }), { permissions: [], hosts: [] });
});

test("justifiedAccess: only bold entries under the justification section count", () => {
  const listing = SECTION([
    entry("storage"),
    "- **Host `https://a.example/*` and `wss://a.example/*`** — because.",
    `- **\`tabs\`** — the body may name a file (\`rules/x.json\`) or a host (\`https://b.example/*\`); neither is an entry.`,
    "- **not a permission entry** — a bold span that opens without a backticked name.",
    "Prose mentioning `clipboardWrite` in backticks is not an entry.",
  ]);
  const { hasSection, names } = justifiedAccess(listing);
  assert.equal(hasSection, true);
  assert.deepEqual([...names].sort(), ["https://a.example/*", "storage", "tabs", "wss://a.example/*"]);
  // Names outside the section (before it, or under a later heading) do not count.
  const outside = `# Listing\n\n${entry(" alarms ")}\n\n## Permission justifications\n\n${entry("storage")}\n\n## Review risk notes\n\n${hostEntry("<all_urls>")}\n`;
  assert.deepEqual([...justifiedAccess(outside).names], ["storage"]);
  // Boundary: no section, an empty draft, null.
  assert.deepEqual(justifiedAccess("# Listing\n\nno section\n"), { hasSection: false, names: new Set() });
  assert.deepEqual(justifiedAccess(""), { hasSection: false, names: new Set() });
  assert.deepEqual(justifiedAccess(null), { hasSection: false, names: new Set() });
});

test("justificationCoverage: passes when every permission and host has an entry", () => {
  assert.deepEqual(justificationCoverage(SYNTHETIC, SECTION(FULL_ENTRIES)), {
    ok: true,
    message: null,
    permissions: ["storage", "tabs"],
    hosts: [
      "https://api.example.com/*",
      "https://speech.example.com/*",
      "wss://speech.example.com/*",
      "<all_urls>",
    ],
  });
  // An entry that is not in the manifest is harmless: the dashboard never asks for it.
  assert.equal(justificationCoverage(SYNTHETIC, SECTION([...FULL_ENTRIES, entry("clipboardWrite")])).ok, true);
});

test("justificationCoverage: names a permission that has no entry", () => {
  const manifest = { ...SYNTHETIC, permissions: [...SYNTHETIC.permissions, "contextMenus"] };
  const result = justificationCoverage(manifest, SECTION(FULL_ENTRIES));
  assert.equal(result.ok, false);
  assert.match(result.message, /no justification entry for permission `contextMenus`/);
  // All of them, when several are missing.
  const both = justificationCoverage({ ...SYNTHETIC, permissions: ["a", "b"] }, SECTION(FULL_ENTRIES));
  assert.match(both.message, /permission `a`, permission `b`/);
});

test("justificationCoverage: names a host that has no entry", () => {
  const manifest = { ...SYNTHETIC, host_permissions: [...SYNTHETIC.host_permissions, "http://127.0.0.1:8881/*"] };
  const result = justificationCoverage(manifest, SECTION(FULL_ENTRIES));
  assert.equal(result.ok, false);
  assert.match(result.message, /no justification entry for host `http:\/\/127\.0\.0\.1:8881\/\*`/);
});

test("justificationCoverage: content-script match patterns count as hosts", () => {
  const manifest = { ...SYNTHETIC, content_scripts: [{ matches: ["<all_urls>", "https://docs.example.com/*"], js: ["content.js"] }] };
  const result = justificationCoverage(manifest, SECTION(FULL_ENTRIES));
  assert.equal(result.ok, false);
  assert.match(result.message, /host `https:\/\/docs\.example\.com\/\*`/);
  assert.equal(justificationCoverage(manifest, SECTION([...FULL_ENTRIES, hostEntry("https://docs.example.com/*")])).ok, true);
});

test("justificationCoverage: one host entry may carry several patterns, a backticked mention may not", () => {
  const wssOnly = { version: "2.2.5", host_permissions: ["wss://speech.example.com/*"] };
  assert.equal(justificationCoverage(wssOnly, SECTION(FULL_ENTRIES)).ok, true);
  // The wss pattern named only in the body of another entry is not an entry.
  const mention = SECTION([entry("storage"), `- **\`tabs\`** — see \`wss://speech.example.com/*\`.`]);
  const result = justificationCoverage(wssOnly, mention);
  assert.equal(result.ok, false);
  assert.match(result.message, /no justification entry for host `wss:\/\/speech\.example\.com\/\*`/);
});

test("justificationCoverage: no justification section fails naming every item", () => {
  const result = justificationCoverage(SYNTHETIC, "# Listing\n\nTarget version: **v2.2.5**\n\n- text\n");
  assert.equal(result.ok, false);
  assert.match(result.message, /no "## Permission justifications" section/);
  assert.match(result.message, /permission `storage`, permission `tabs`, host `https:\/\/api\.example\.com\/\*`/);
  assert.match(result.message, /host `<all_urls>`/);
  // Empty and null drafts are the same case.
  assert.equal(justificationCoverage(SYNTHETIC, "").ok, false);
  assert.equal(justificationCoverage(SYNTHETIC, null).ok, false);
});

test("justificationCoverage: a manifest that declares no access passes", () => {
  for (const manifest of [{}, null, { permissions: [], host_permissions: [] }, { permissions: "storage" }]) {
    assert.deepEqual(justificationCoverage(manifest, "# nothing here\n"), {
      ok: true,
      message: null,
      permissions: [],
      hosts: [],
    });
  }
});

test("checkStoreListing: the version check still runs first", () => {
  // A stale draft is reported as stale even when its justifications are also missing.
  const stale = "# Listing\n\nTarget version: **v2.2.4**\n\n- text\n";
  const result = checkStoreListing({ ...SYNTHETIC, version: "2.2.5" }, stale);
  assert.equal(result.ok, false);
  assert.match(result.message, /manifest\.json is 2\.2\.5/);
  // Agrees on both: the version result passes through untouched.
  assert.deepEqual(checkStoreListing(SYNTHETIC, SECTION(FULL_ENTRIES)), {
    ok: true,
    message: null,
    permissions: ["storage", "tabs"],
    hosts: [
      "https://api.example.com/*",
      "https://speech.example.com/*",
      "wss://speech.example.com/*",
      "<all_urls>",
    ],
  });
  // A missing manifest object fails closed rather than throwing.
  assert.equal(checkStoreListing(null, SECTION(FULL_ENTRIES)).ok, false);
});

test("justifiedAccess on the real draft: covers the manifest, ignores non-entry backticks", () => {
  const { names } = justifiedAccess(realListing());
  const { permissions, hosts } = manifestAccess(realManifest());
  for (const item of [...permissions, ...hosts]) {
    assert.ok(names.has(item), `the real draft has no bold entry for ${item}`);
  }
  // The real draft names these in backticks outside entries; neither may count.
  assert.equal(names.has("rules/edge-tts-user-agent.json"), false);
  assert.equal(names.has("manifest.test.js"), false);
  assert.ok(names.has("wss://speech.platform.bing.com/*"), "second pattern of a two-host entry");
});

test("real repo files: every manifest permission and host has a justification entry", () => {
  const result = justificationCoverage(realManifest(), realListing());
  assert.equal(result.ok, true, result.message ? `check-store-listing: ${result.message}` : undefined);
  assert.equal(result.permissions.length, realManifest().permissions.length);
  // 6 host_permissions + <all_urls> from the content script.
  assert.equal(result.hosts.length, realManifest().host_permissions.length + 1);
});

// --- wiring: the CLI and package-zip.sh -------------------------------------

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// Only the files the guard reads. package-zip.sh stops at the guard, before
// the runtime file set is checked or any output is written.
function minimalRepo(listingText, mutateManifest) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pagevoice-check-store-listing-"));
  fs.mkdirSync(path.join(tmp, "docs"));
  fs.mkdirSync(path.join(tmp, "scripts"));
  const manifestPath = path.join(tmp, "manifest.json");
  fs.copyFileSync(path.join(REPO, "manifest.json"), manifestPath);
  if (mutateManifest) {
    fs.writeFileSync(manifestPath, JSON.stringify(mutateManifest(JSON.parse(fs.readFileSync(manifestPath, "utf8")))));
  }
  fs.copyFileSync(CHECK, path.join(tmp, "scripts", "check-store-listing.js"));
  fs.copyFileSync(PACKAGE, path.join(tmp, "scripts", "package-zip.sh"));
  fs.writeFileSync(path.join(tmp, "docs", "store-listing.md"), listingText);
  return tmp;
}

// docs/store-listing.md as it stood while v2.2.3-v2.2.5 were released.
const STALE_DRAFT = draft("v2.2.0", "checkout of the `v2.2.2` tag) → `dist/pagevoice-2.2.2.zip`");
const REAL_MANIFEST = JSON.parse(fs.readFileSync(path.join(REPO, "manifest.json"), "utf8"));
const MANIFEST_VERSION = REAL_MANIFEST.version;
const REAL_LISTING = fs.readFileSync(LISTING, "utf8");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The real draft against a manifest that declares one permission more than it
// justifies: the state a permission addition leaves behind (issue #40).
const UNJUSTIFIED = "clipboardWrite";
const addUnjustifiedPermission = (m) => {
  m.permissions.push(UNJUSTIFIED);
  return m;
};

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
  const n = `\\(${REAL_MANIFEST.permissions.length} permissions, ${REAL_MANIFEST.host_permissions.length + 1} hosts\\)`;
  assert.match(r.stdout, new RegExp(`every manifest permission and host has a justification entry ${n}`));
});

test("CLI: exit 1 naming the permission when the manifest has one the draft does not justify", () => {
  const tmp = minimalRepo(REAL_LISTING, addUnjustifiedPermission);
  try {
    const r = run(process.execPath, [CHECK, tmp], tmp);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    // The version agrees, so only the justification check can be what failed.
    assert.doesNotMatch(r.stderr, /manifest\.json is/);
    assert.match(r.stderr, new RegExp(`check-store-listing: .*no justification entry for permission \`${UNJUSTIFIED}\``));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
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

test("package-zip.sh: refuses to build and writes no zip while a manifest permission has no justification entry", () => {
  const tmp = minimalRepo(REAL_LISTING, addUnjustifiedPermission);
  try {
    const out = path.join(tmp, "dist", "unjustified.zip");
    // The script resolves its own location, so run the copy inside the temp repo.
    const r = run("bash", [path.join(tmp, "scripts", "package-zip.sh"), out], tmp);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, new RegExp(`check-store-listing: .*no justification entry for permission \`${UNJUSTIFIED}\``));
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
