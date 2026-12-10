import { test } from "node:test";
import assert from "node:assert/strict";
import { DNR_APPLIED_AT_KEY, DNR_MAP_KEY } from "../lib/controller";
import { queryMatchedRules } from "../lib/matched";
import { emptyConfig, type Config } from "../lib/types";

const sampleConfig = (): Config => ({
  ...emptyConfig(),
  rules: [
    {
      id: "uuid-api",
      environmentId: "default",
      kind: "header",
      key: "X-Api",
      value: "1",
      enabled: true,
      scope: "domain",
      pattern: "api.example.com",
      includeSubdomains: false,
      operation: "set",
    },
    {
      id: "uuid-other",
      environmentId: "default",
      kind: "header",
      key: "X-Other",
      value: "2",
      enabled: true,
      scope: "global",
      pattern: "",
      includeSubdomains: true,
      operation: "set",
    },
  ],
});

test("queryMatchedRules aggregates _dynamic rule hits by UUID and backfills missing session map", async () => {
  const sessionStore: Record<string, unknown> = {};
  const api = {
    storage: {
      session: {
        get: async (key: string) => ({ [key]: sessionStore[key] }),
        set: async (data: Record<string, unknown>) => {
          Object.assign(sessionStore, data);
        },
      },
    },
    declarativeNetRequest: {
      getMatchedRules: async ({ tabId }: { tabId: number }) => {
        assert.equal(tabId, 42);
        return {
          rulesMatchedInfo: [
            {
              rule: { ruleId: 1, rulesetId: "_dynamic" },
              timeStamp: 1000,
              tabId: 42,
            },
            {
              rule: { ruleId: 1, rulesetId: "_dynamic" },
              timeStamp: 2500,
              tabId: 42,
            },
            {
              rule: { ruleId: 99, rulesetId: "_dynamic" },
              timeStamp: 3000,
              tabId: 42,
            },
            {
              rule: { ruleId: 2, rulesetId: "static_other" },
              timeStamp: 4000,
              tabId: 42,
            },
          ],
        };
      },
    },
  } as unknown as typeof chrome;

  const report = await queryMatchedRules(
    api,
    async () => sampleConfig(),
    42,
  );
  assert.equal(report.supported, true);
  assert.deepEqual(report.hits["uuid-api"], { count: 2, lastTimeStamp: 2500 });
  assert.equal(report.hits["uuid-other"], undefined);
  assert.deepEqual(sessionStore[DNR_MAP_KEY], {
    1: "uuid-api",
    2: "uuid-other",
  });
});

test("queryMatchedRules falls back gracefully when Chrome denies getMatchedRules without activeTab gesture", async () => {
  const api = {
    storage: {
      session: {
        get: async () => ({ [DNR_MAP_KEY]: { 1: "uuid-api" } }),
        set: async () => {},
      },
    },
    declarativeNetRequest: {
      getMatchedRules: async () => {
        throw new Error(
          "The extension must have the declarativeNetRequestFeedback permission or have activeTab granted for the specified tab ID in order to call this function.",
        );
      },
    },
  } as unknown as typeof chrome;

  const report = await queryMatchedRules(
    api,
    async () => sampleConfig(),
    9,
  );
  assert.equal(report.supported, false);
  assert.deepEqual(report.hits, {});
  assert.match(report.reason || "", /activeTab/);
});

test("queryMatchedRules passes DNR_APPLIED_AT_KEY as minTimeStamp to prevent stale rule attribution", async () => {
  const seenCalls: Array<{ tabId: number; minTimeStamp?: number }> = [];
  const api = {
    storage: {
      session: {
        get: async (key: string) => {
          if (key === DNR_MAP_KEY) return { [DNR_MAP_KEY]: { 1: "uuid-api" } };
          if (key === DNR_APPLIED_AT_KEY) return { [DNR_APPLIED_AT_KEY]: 123456 };
          return {};
        },
        set: async () => {},
      },
    },
    declarativeNetRequest: {
      getMatchedRules: async (filter: { tabId: number; minTimeStamp?: number }) => {
        seenCalls.push(filter);
        return {
          rulesMatchedInfo: [
            { rule: { ruleId: 1, rulesetId: "_dynamic" }, timeStamp: 124000, tabId: 7 },
          ],
        };
      },
    },
  } as unknown as typeof chrome;

  const report = await queryMatchedRules(api, async () => sampleConfig(), 7);
  assert.equal(report.supported, true);
  assert.deepEqual(seenCalls, [{ tabId: 7, minTimeStamp: 123456 }]);
  assert.equal(report.hits["uuid-api"]?.count, 1);
});
