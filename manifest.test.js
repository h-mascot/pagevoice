/**
 * manifest.test.js — colocated tests for the manifest's static
 * declarativeNetRequest contract (Edge TTS User-Agent rule).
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
