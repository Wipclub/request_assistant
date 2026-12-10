import { test } from "node:test";
import assert from "node:assert/strict";
import { computeBadge, refreshActionBadge } from "../lib/badge";
import { emptyConfig, type Rule } from "../lib/types";

const sampleRule = (id: string, overrides: Partial<Rule> = {}): Rule => ({
  id,
  environmentId: "default",
  kind: "header",
  key: `X-${id}`,
  value: "1",
  enabled: true,
  scope: "domain",
  pattern: "app.example.com",
  includeSubdomains: true,
  operation: "set",
  ...overrides,
});

test("computeBadge reflects errors, paused state, matched rule counts and non-http pages", () => {
  const cfg = {
    ...emptyConfig(),
    rules: [
      sampleRule("1"),
      sampleRule("2", { enabled: false }),
      sampleRule("3", { scope: "global", pattern: "" }),
    ],
  };

  const errBadge = computeBadge(cfg, "https://app.example.com/", "sync err");
  assert.equal(errBadge.text, "!");
  assert.equal(errBadge.bgColor, "#dc2626");

  const offBadge = computeBadge(
    { ...cfg, enabled: false },
    "https://app.example.com/",
    "",
  );
  assert.equal(offBadge.text, "OFF");
  assert.equal(offBadge.bgColor, "#64748b");

  const activeBadge = computeBadge(cfg, "https://app.example.com/orders", "");
  assert.equal(activeBadge.text, "2");
  assert.equal(activeBadge.bgColor, "#0f766e");
  assert.match(activeBadge.title, /匹配 2 条规则/);

  const zeroMatch = computeBadge(
    { ...cfg, rules: [sampleRule("only-app")] },
    "https://unrelated.test/",
    "",
  );
  assert.equal(zeroMatch.text, "");

  const nonHttp = computeBadge(cfg, "chrome://extensions/", "");
  assert.equal(nonHttp.text, "");

  const overflowCfg = {
    ...emptyConfig(),
    rules: Array.from({ length: 105 }, (_, i) =>
      sampleRule(`r${i}`, { scope: "global", pattern: "" }),
    ),
  };
  assert.equal(
    computeBadge(overflowCfg, "https://app.example.com/", "").text,
    "99+",
  );
});

test("refreshActionBadge syncs global badge on paused/error state and clears stale global badge when healthy", async () => {
  const texts: Array<{ text: string; tabId?: number }> = [];
  const api = {
    action: {
      setBadgeText: async (opts: { text: string; tabId?: number }) => {
        texts.push(opts);
      },
      setBadgeBackgroundColor: async () => {},
      setBadgeTextColor: async () => {},
      setTitle: async () => {},
    },
  } as unknown as typeof chrome;

  const cfg = {
    ...emptyConfig(),
    rules: [sampleRule("1")],
  };
  await refreshActionBadge(api, { ...cfg, enabled: false }, "", {
    id: 10,
    url: "https://app.example.com/",
  });
  assert.deepEqual(texts, [
    { text: "OFF", tabId: 10 },
    { text: "OFF" },
  ]);

  texts.length = 0;
  await refreshActionBadge(api, cfg, "", {
    id: 10,
    url: "https://app.example.com/",
  });
  assert.deepEqual(texts, [
    { text: "1", tabId: 10 },
    { text: "" },
  ]);
});
