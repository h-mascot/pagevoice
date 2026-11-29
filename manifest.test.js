/**
 * manifest.test.js — colocated tests for the manifest's static
 * declarativeNetRequest contract (Edge TTS User-Agent rule) and for the
 * host-permission set (every host must be referenced by shipped code).
 *
 * Microsoft's Edge TTS WebSocket handshake returns HTTP 403 unless the URL
 * carries a v2 Sec-MS-GEC token AND the User-Agent looks like Edge. A page
 * cannot set WebSocket headers, so the UA is applied by a static DNR rule.
 * Three things must stay in sync or playback silently drops to the Google
 * fallback: the rule file, the manifest (permission + wss host access), and
 * EDGE_USER_AGENT in lib/pv-utils.js. Per TESTING.md: pure logic, no DOM.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { EDGE_USER_AGENT } = require("./lib/pv-utils.js");

const ROOT = __dirname;
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));

describe("manifest: Edge TTS declarativeNetRequest contract", () => {
  const resources = (manifest.declarative_net_request || {}).rule_resources || [];
  const edgeRule = resources.find((r) => r.id === "edge-tts-user-agent");

  it("declares the host-scoped DNR permission and an enabled ruleset", () => {
    // Controlled in real Chromium 151.0.7922.34 (2026-11-29): with either
    // DNR permission the handshake goes out as Edge and answers 101; with no
    // DNR rule it goes out as HeadlessChrome and fails. So the host-scoped
    // permission is enough — the broad `declarativeNetRequest` permission
    // would only add the store's "Block content on any page" warning.
    assert.ok(manifest.permissions.includes("declarativeNetRequestWithHostAccess"));
    assert.ok(!manifest.permissions.includes("declarativeNetRequest"),
      "broad DNR permission: not needed for the Edge TTS rule");
    assert.ok(edgeRule, "ruleset edge-tts-user-agent missing");
    assert.equal(edgeRule.enabled, true);
    assert.equal(edgeRule.path, "rules/edge-tts-user-agent.json");
  });

  it("ships one websocket-only modifyHeaders rule for the Edge speech host", () => {
    const rules = JSON.parse(fs.readFileSync(path.join(ROOT, edgeRule.path), "utf8"));
    assert.equal(rules.length, 1);
    const rule = rules[0];
    assert.equal(rule.action.type, "modifyHeaders");
    assert.equal(rule.condition.urlFilter, "||speech.platform.bing.com/");
    assert.deepEqual(rule.condition.resourceTypes, ["websocket"]);
    const ua = rule.action.requestHeaders.find((h) => h.header === "User-Agent");
    assert.ok(ua, "User-Agent header missing");
    assert.equal(ua.operation, "set");
    assert.equal(ua.value, EDGE_USER_AGENT, "rule UA drifted from EDGE_USER_AGENT");
  });

  it("the pinned User-Agent looks like Edge (Mozilla + Chrome/ + Edg/)", () => {
    // Probed 2026-11-28: Chrome-without-Edg → 403, Edg-without-Mozilla → 403.
    assert.match(EDGE_USER_AGENT, /^Mozilla\/5\.0 .*Chrome\/\d+/);
    assert.match(EDGE_USER_AGENT, /Edg\/[\d.]+$/);
  });

  it("grants host access for wss:// — https:// patterns do not cover WebSockets", () => {
    assert.ok(manifest.host_permissions.includes("wss://speech.platform.bing.com/*"));
    assert.ok(manifest.host_permissions.includes("https://speech.platform.bing.com/*"));
  });
});

describe("manifest: every host permission is used by shipped code", () => {
  // Chrome shows each host permission to the user at install ("Read and
  // change your data on <host>"), and the Web Store dashboard wants a
  // justification per permission under "request the minimum permissions". A
  // host no shipped file references has no honest justification. This guard
  // cannot tell a live reference from a dead constant (v2.2.5 shipped
  // api.streamelements.com on the strength of one — issue #30); that is code
  // review's job. It stops a permission outliving its last reference.
  const shipped = new Set();
  const rel = (p) => p.replace(/^\//, "");
  const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
  const addScripts = (html) => {
    for (const m of html.matchAll(/<script[^>]+src=["']([^"']+)["']/g)) shipped.add(rel(m[1]));
  };

  const worker = read(manifest.background.service_worker);
  shipped.add(rel(manifest.background.service_worker));
  for (const m of worker.matchAll(/importScripts\(([^)]*)\)/g)) {
    for (const s of m[1].matchAll(/["']([^"']+)["']/g)) shipped.add(rel(s[1]));
  }
  for (const cs of manifest.content_scripts || []) {
    for (const f of cs.js || []) shipped.add(rel(f));
  }
  addScripts(read(manifest.action.default_popup));
  // The offscreen document is named in code, not the manifest; the worker
  // passes a constant, so resolve string literals and `const NAME = "…"`.
  const offscreenDoc = worker.match(/createDocument\(\s*\{\s*url:\s*([^,}\n]+)/);
  if (offscreenDoc) {
    const raw = offscreenDoc[1].trim();
    const init = /^["']/.test(raw)
      ? raw
      : ((worker.match(new RegExp(`\\b(?:const|let|var)\\s+${raw}\\s*=\\s*([^\\n;]+)`)) || [])[1] || "");
    // Either a bare literal or `chrome.runtime.getURL("offscreen.html")`.
    const lit = (init.match(/["']([^"']+)["']/) || [])[1];
    assert.ok(lit, `offscreen document url not resolvable from the worker: ${raw}`);
    addScripts(read(lit));
  }
  for (const r of (manifest.declarative_net_request || {}).rule_resources || []) {
    shipped.add(rel(r.path));
  }

  const source = [...shipped].map(read).join("\n");
  const hostOf = (pattern) => pattern.replace(/^[a-z*]+:\/\//, "").split("/")[0];

  it("collects the shipped scripts (worker, content, popup, offscreen, rules)", () => {
    for (const f of ["background.js", "content.js", "popup.js", "offscreen.js",
                     "lib/pv-kokoro.js", "rules/edge-tts-user-agent.json"]) {
      assert.ok(shipped.has(f), `shipped set is missing ${f}`);
    }
  });

  it("every host_permissions entry names a host that a shipped file references", () => {
    const unused = manifest.host_permissions.filter((p) => !source.includes(hostOf(p)));
    assert.deepEqual(unused, [],
      `host permissions no shipped file references: ${unused.join(", ")}`);
  });
});
